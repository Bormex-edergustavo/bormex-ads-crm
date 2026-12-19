-- A manual decision is internal to the inbox. Never synthesize a response
-- or a provider read receipt. Acknowledge exact IDs, not a client timestamp:
-- late messages and photos arriving in the same second must still count.
set local lock_timeout = '2s';

create table bormex_inbox.manual_reads (
  conversation_id text not null references public.bormex_conversations(id) on delete cascade,
  message_id text not null,
  primary key (conversation_id, message_id)
);
alter table bormex_inbox.manual_reads enable row level security;
revoke all on bormex_inbox.manual_reads from public, anon, authenticated;
grant select, insert on bormex_inbox.manual_reads to service_role;

-- Keep the ordering and the reply rules used by the existing count triggers.
-- A late delivery failure can reopen only questions that were not dismissed.
create or replace view bormex_inbox.reply_history with (security_invoker = true) as
select conversation_id, (count(*) filter (where side=1 and not answered and not acknowledged))::int as unanswered
from (
  select m.data->>'conversationId' as conversation_id, bormex_inbox.reply_kind(m.data) as side,
    r.message_id is not null as acknowledged,
    bool_or(bormex_inbox.reply_kind(m.data)=-1) over (
      partition by m.data->>'conversationId'
      order by case when pg_input_is_valid(m.data->>'at','timestamptz') then (m.data->>'at')::timestamptz
                    else m.created_at end desc, m.created_at desc, m.id desc rows unbounded preceding
    ) as answered
  from public.bormex_messages m
  left join bormex_inbox.manual_reads r on r.conversation_id=m.data->>'conversationId' and r.message_id=m.id
  where m.data->>'conversationId' is not null
) ranked group by conversation_id;

-- A webhook may have read the preview before a manual clear, then committed
-- its increment afterwards. Discard the old baseline, not the new increment.
create function bormex_inbox.keep_manual_read() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  delta int := greatest(0, coalesce((new.data->>'unread')::int,0) - (old.data->>'manualReadCleared')::int);
begin
  new.data := new.data || jsonb_build_object(
    'manualReadAt',old.data->'manualReadAt','manualReadCleared',old.data->'manualReadCleared',
    'unread',coalesce((old.data->>'unread')::int,0) + delta,'updatedAt',clock_timestamp());
  return new;
end;
$$;
revoke all on function bormex_inbox.keep_manual_read() from public,anon,authenticated;
grant execute on function bormex_inbox.keep_manual_read() to service_role;
create trigger bormex_keep_manual_read before update of data on public.bormex_conversations
  for each row when (coalesce(new.data->>'manualReadAt','') < old.data->>'manualReadAt')
  execute function bormex_inbox.keep_manual_read();

create function public.bormex_mark_chat_read(p_id text, p_last_at text, p_unread int, p_message_ids text[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  chat jsonb;
  pending integer;
  stamp text;
  latest text;
  visible boolean;
begin
  if p_id is null or p_last_at is null or p_unread is null or p_unread < 0 or
     p_message_ids is null or cardinality(p_message_ids)>200 or array_position(p_message_ids,null) is not null
    then raise exception 'Invalid chat snapshot'; end if;
  if not exists(select from public.bormex_conversations where id=p_id) then return '{"missing":true}'; end if;

  -- Match the lock order of bormex_commit_sent_message and refresh_reply_counts.
  insert into bormex_inbox.reply_counts(conversation_id) values(p_id) on conflict do nothing;
  select unanswered into pending from bormex_inbox.reply_counts where conversation_id=p_id for update;
  select data into chat from public.bormex_conversations where id=p_id for update;
  if not found then return '{"missing":true}'; end if;
  if pending=0 and coalesce((chat->>'unread')::int,0)=0 then
    return chat || '{"unread":0,"unansweredCount":0}'::jsonb;
  end if;

  -- Messages and preview can commit independently. Check both. The stage
  -- preview can use the latest message time instead of the chat time.
  select max(recent.at), bool_and(recent.id=any(p_message_ids)) into latest, visible
    from (select id,data->>'at' as at from public.bormex_messages
      where data->>'conversationId'=p_id order by data->>'at' desc,id desc limit 200) recent;
  if visible is false or (p_last_at<>coalesce(chat->>'lastAt','') and p_last_at is distinct from latest)
     or p_unread<>coalesce((chat->>'unread')::int,0) then
    return '{"conflict":true}';
  end if;

  insert into bormex_inbox.manual_reads(conversation_id,message_id)
    select p_id, m.id from public.bormex_messages m
    where m.data->>'conversationId'=p_id and bormex_inbox.reply_kind(m.data)=1
    on conflict do nothing;
  update bormex_inbox.reply_counts set unanswered=0 where conversation_id=p_id;
  stamp := to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  update public.bormex_conversations set data=data || jsonb_build_object(
    'unread',0,'manualReadAt',stamp,'manualReadCleared',p_unread,'updatedAt',stamp)
    where id=p_id returning data into chat;
  return chat || '{"unansweredCount":0}'::jsonb;
end;
$$;
revoke all on function public.bormex_mark_chat_read(text,text,int,text[]) from public,anon,authenticated;
grant execute on function public.bormex_mark_chat_read(text,text,int,text[]) to service_role;
