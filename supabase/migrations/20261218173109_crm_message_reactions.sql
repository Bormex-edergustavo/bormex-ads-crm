-- Reactions are not new messages. Keep events so a rejected update can reveal
-- the previous emoji, and an out-of-order delivery cannot resurrect a removal.
create table bormex_inbox.reactions (
  event_id text primary key check (length(event_id) between 1 and 1024),
  conversation_id text not null check (length(conversation_id) between 1 and 256),
  target_id text not null check (length(target_id) between 1 and 512),
  actor text not null check (actor in ('inbound','outbound')),
  emoji text not null check (char_length(emoji) <= 32),
  occurred_at timestamptz not null,
  ordinal bigint generated always as identity,
  failed boolean not null default false,
  changed_at timestamptz not null default clock_timestamp()
);
create index bormex_reactions_chat on bormex_inbox.reactions
  (conversation_id,target_id,actor,occurred_at desc,ordinal desc);
alter table bormex_inbox.reactions enable row level security;
revoke all on bormex_inbox.reactions from public, anon, authenticated;
grant select, insert, update on bormex_inbox.reactions to service_role;

create function public.bormex_record_reactions(p_events jsonb, p_failed_ids text[])
returns void language plpgsql security invoker set search_path = '' as $$
declare
  item jsonb;
  eid text;
  touched text[] := '{}';
  cid text;
begin
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events)>1000 then
    raise exception 'Invalid reaction batch';
  end if;
  for item in select value from jsonb_array_elements(p_events) order by value->>'eventId' loop
    eid := item->>'eventId';
    -- Same lock as bormex_store_whatsapp_messages. A failed status can
    -- arrive before the request which first records this reaction.
    if item->>'actor'='outbound' and eid like 'wamid.%' then
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('bormex-wa:' || eid,0));
    end if;
    insert into bormex_inbox.reactions(event_id,conversation_id,target_id,actor,emoji,occurred_at,failed)
      values (eid,item->>'conversationId',item->>'targetId',item->>'actor',item->>'emoji',(item->>'at')::timestamptz,
        item->>'actor'='outbound' and eid like 'wamid.%' and exists(
          select 1 from public.bormex_settings where key='whatsappReceipt:' || eid and value->>'status'='failed'))
      on conflict(event_id) do nothing returning conversation_id into cid;
    if found then touched := array_append(touched,cid); end if;
  end loop;
  for cid in update bormex_inbox.reactions set failed=true, changed_at=clock_timestamp()
    where event_id=any(p_failed_ids) and actor='outbound' and not failed
    returning conversation_id loop
    touched := array_append(touched,cid);
  end loop;
  -- Signal compact inbox sync, leaving lastAt, lastMessage and unread intact.
  for cid in select distinct unnest(touched) order by 1 loop
    update public.bormex_conversations set updated_at=clock_timestamp() where id=cid;
  end loop;
end;
$$;

create function public.bormex_chat_reactions(p_chat text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with latest as (
    select r.target_id, r.actor,
      (array_agg(r.emoji order by r.occurred_at desc,r.ordinal desc) filter(where not r.failed))[1] as emoji,
      (array_agg(r.failed order by r.occurred_at desc,r.ordinal desc))[1] as failed,
      max(r.changed_at) as changed
    from bormex_inbox.reactions r
    where r.conversation_id=p_chat
    group by r.target_id,r.actor
  ), per_message as (
    select target_id, jsonb_build_object(
      'reactions',coalesce(jsonb_object_agg(actor,emoji) filter(where emoji<>''),'{}'::jsonb),
      'reactionVersion', (extract(epoch from max(changed))*1000000)::bigint,
      'reactionError', case when bool_or(failed) then 'WhatsApp no entregó tu reacción.' else '' end
    ) as state from latest group by target_id
  )
  select coalesce(jsonb_object_agg(target_id,state),'{}'::jsonb) from per_message
$$;

-- A provider echo can omit the reply reference. Only preserve it within
-- the same conversation and channel.
create function bormex_inbox.keep_reply() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if old.data->>'conversationId'=new.data->>'conversationId' and old.data->>'channel'=new.data->>'channel' then
    new.data := jsonb_set(new.data,'{replyToId}',old.data->'replyToId');
  end if;
  return new;
end;
$$;
create trigger bormex_keep_reply before update of data on public.bormex_messages
for each row when (old.data->>'replyToId' is not null and new.data->>'replyToId' is null)
execute function bormex_inbox.keep_reply();

revoke all on function public.bormex_record_reactions(jsonb,text[]), public.bormex_chat_reactions(text),
  bormex_inbox.keep_reply() from public, anon, authenticated;
grant execute on function public.bormex_record_reactions(jsonb,text[]), public.bormex_chat_reactions(text),
  bormex_inbox.keep_reply() to service_role;
