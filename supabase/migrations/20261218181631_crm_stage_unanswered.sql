-- One row per chat keeps board reads independent of history size. Messages
-- can be written before their conversation, so don't require a parent row.
create table bormex_inbox.reply_counts (
  conversation_id text primary key,
  unanswered int not null default 0 check (unanswered >= 0)
);
alter table bormex_inbox.reply_counts enable row level security;
revoke all on bormex_inbox.reply_counts from public, anon, authenticated;
grant select, insert, update on bormex_inbox.reply_counts to service_role;

-- Social history stores "received" for both directions. Neither a read
-- receipt on an inbound message nor a failed outbound message is a reply.
create function bormex_inbox.reply_kind(m jsonb) returns smallint
language sql immutable parallel safe security invoker set search_path='' as $$
  select (case
    when m->>'type'='reaction' or m ? 'reaction' then 0
    when m->>'direction' in ('inbound','in') then 1
    when m->>'direction' in ('outbound','out') and
      coalesce(m->>'status','sent') in ('sent','received','delivered','read') then -1
    else 0 end)::smallint;
$$;
revoke all on function bormex_inbox.reply_kind(jsonb) from public, anon, authenticated;
grant execute on function bormex_inbox.reply_kind(jsonb) to service_role;

-- Use event time, then arrival order for messages in the same second.
-- A filter on conversation_id can be pushed into the window partition.
create view bormex_inbox.reply_history with (security_invoker = true) as
select conversation_id, (count(*) filter (where side=1 and not answered))::int as unanswered
from (
  select data->>'conversationId' as conversation_id, bormex_inbox.reply_kind(data) as side,
    bool_or(bormex_inbox.reply_kind(data)=-1) over (
      partition by data->>'conversationId'
      order by case when pg_input_is_valid(data->>'at','timestamptz') then (data->>'at')::timestamptz
                    else created_at end desc, created_at desc, id desc rows unbounded preceding
    ) as answered
  from public.bormex_messages where data->>'conversationId' is not null
) ranked group by conversation_id;
revoke all on bormex_inbox.reply_history from public, anon, authenticated;
grant select on bormex_inbox.reply_history to service_role;

-- Batch imports and duplicated receipts must not increment counters twice.
-- Lock only affected chats in stable order, then recompute from stored rows
-- with a fresh snapshot. Late failures and out-of-order imports self-correct.
create function bormex_inbox.refresh_reply_counts() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  touched text[];
  cid text;
begin
  if tg_op='INSERT' then
    select array_agg(distinct data->>'conversationId') into touched from inserted;
  elsif tg_op='DELETE' then
    select array_agg(distinct data->>'conversationId') into touched from removed;
  else
    select array_agg(distinct x.chat) into touched from removed o full join inserted n using(id)
      cross join lateral (values (o.data->>'conversationId'),(n.data->>'conversationId')) x(chat)
    where (o.data->>'conversationId',o.data->>'at',o.created_at,bormex_inbox.reply_kind(o.data))
      is distinct from (n.data->>'conversationId',n.data->>'at',n.created_at,bormex_inbox.reply_kind(n.data));
  end if;
  for cid in select unnest(touched) order by 1 loop
    continue when cid is null or cid='';
    insert into bormex_inbox.reply_counts(conversation_id) values(cid)
      on conflict do nothing;
    perform 1 from bormex_inbox.reply_counts where conversation_id=cid for update;
    update bormex_inbox.reply_counts
      set unanswered=coalesce((select h.unanswered from bormex_inbox.reply_history h where h.conversation_id=cid),0)
      where conversation_id=cid;
  end loop;
  return null;
end;
$$;
revoke all on function bormex_inbox.refresh_reply_counts() from public,anon,authenticated;
grant execute on function bormex_inbox.refresh_reply_counts() to service_role;

create trigger bormex_reply_insert after insert on public.bormex_messages
  referencing new table as inserted for each statement execute function bormex_inbox.refresh_reply_counts();
create trigger bormex_reply_update after update on public.bormex_messages
  referencing old table as removed new table as inserted for each statement execute function bormex_inbox.refresh_reply_counts();
create trigger bormex_reply_delete after delete on public.bormex_messages
  referencing old table as removed for each statement execute function bormex_inbox.refresh_reply_counts();
