-- Delivery retries and a revoke may arrive out of order. Match the provider's
-- original ID, conversation AND sender. Never infer a target from event time.
set local lock_timeout = '2s';
create table bormex_inbox.revocations (
  target_id text not null,
  conversation_id text not null,
  actor text not null check (actor in ('inbound','outbound')),
  event_id text unique not null,
  revoked_at timestamptz not null,
  primary key (target_id,conversation_id,actor)
);
alter table bormex_inbox.revocations enable row level security;
revoke all on bormex_inbox.revocations from public,anon,authenticated;
grant select,insert on bormex_inbox.revocations to service_role;

create function public.bormex_revoked_ids(p_ids text[]) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('targetId',target_id,
    'conversationId',conversation_id,'actor',actor)),'[]'::jsonb)
    from bormex_inbox.revocations where target_id=any(p_ids);
$$;

-- Omit technical events and removed content when counting replies. A genuine
-- message with type=text and the literal string "[revoke]" is still a message.
create or replace function bormex_inbox.reply_kind(m jsonb) returns smallint
language sql immutable parallel safe security invoker set search_path='' as $$
  select (case
    when m->>'type' in ('reaction','revoke','deleted') or m ? 'reaction'
      or m->>'deleted'='true' or m->>'status'='deleted' then 0
    when m->>'direction' in ('inbound','in') then 1
    when m->>'direction' in ('outbound','out') and
      coalesce(m->>'status','sent') in ('sent','received','delivered','read') then -1
    else 0 end)::smallint;
$$;

-- Older webhooks stored just the placeholder. Preserve these rows without
-- linking them to any original. Update only old, untyped WhatsApp events.
-- Do the history scan before installing triggers to keep the DDL lock short.
create temporary table old_revoke_events on commit drop as
  select id,data->>'conversationId' as cid,data->>'at' as stamp
  from public.bormex_messages
  where data->>'text'='[revoke]' and data->>'channel'='whatsapp'
    and id like 'wamid.%' and data->'attachments'='[]'::jsonb
    and not (data ?| array['type','replyToId','replyTo','reaction','mediaTemplate'])
    and (data->>'direction',data->>'sourceField') in (('inbound','messages'),('outbound','smb_message_echoes'));

update public.bormex_messages m set data=m.data ||
  '{"type":"revoke","text":"","windowEligible":false}'::jsonb
  from old_revoke_events e where m.id=e.id and m.data->>'text'='[revoke]'
    and not (m.data ? 'type') and m.data->>'conversationId'=e.cid;

-- Restore the latest actual preview, preserving newer activity, profile and
-- manual read state. Only subtract events inside the current unread suffix.
with affected as (
  select distinct cid from old_revoke_events
), fixes as (
  select c.id,c.data->>'lastAt' as stamp,c.data->'unread' as before_read,
    case when c.data->>'lastMessage'='[revoke]' and exists (
      select from old_revoke_events e where e.cid=c.id and e.stamp=c.data->>'lastAt'
    ) then jsonb_build_object('lastAt',coalesce(real.data->>'at',c.data->>'lastAt'),
      'lastMessage',coalesce(nullif(real.data->>'text',''),'Mensaje eliminado')) else '{}'::jsonb end as preview,
    (select count(*) from (
      select m.data->>'type' as kind from public.bormex_messages m
        where m.data->>'conversationId'=c.id and m.data->>'direction'='inbound'
        order by m.data->>'at' desc,m.created_at desc,m.id desc
        limit greatest(0,coalesce((c.data->>'unread')::int,0))
    ) tail where kind='revoke') as decrement
  from affected a join public.bormex_conversations c on c.id=a.cid
  left join lateral (
    select m.data from public.bormex_messages m where m.data->>'conversationId'=c.id
      and coalesce(m.data->>'type','') not in ('revoke','reaction')
      order by m.data->>'at' desc,m.created_at desc,m.id desc limit 1
  ) real on c.data->>'lastMessage'='[revoke]'
  where c.data->>'channel'='whatsapp'
)
update public.bormex_conversations c set data=c.data || f.preview ||
  case when f.decrement>0 then jsonb_build_object('unread',greatest(0,(c.data->>'unread')::int-f.decrement))
  else '{}'::jsonb end
from fixes f where c.id=f.id and c.data->>'lastAt'=f.stamp and c.data->'unread' is not distinct from f.before_read
  and (f.decrement>0 or f.preview<>'{}'::jsonb);

-- The placeholder keeps its original ID and position for existing replies. A
-- later echo, delivery receipt or history import must never restore its body.
create function bormex_inbox.mask_revoked_message() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' and old.data->>'deleted'='true' then
    new.data := old.data;
  elsif exists (select from bormex_inbox.revocations r
    where r.target_id=new.id and r.conversation_id=new.data->>'conversationId'
      and r.actor=new.data->>'direction') then
    new.data := jsonb_strip_nulls(jsonb_build_object(
      'id',new.id,'channel','whatsapp','conversationId',new.data->'conversationId',
      'at',new.data->'at','direction',new.data->'direction','sourceField',new.data->'sourceField',
      'status','deleted','type','deleted','deleted',true,'windowEligible',false,
      'text','','attachments','[]'::jsonb));
  end if;
  return new;
end;
$$;

create function public.bormex_revoke_messages(p_events jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  e jsonb;
  cid text;
  target text;
  sender text;
  message jsonb;
  applied integer := 0;
begin
  if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events)>1000 then
    raise exception 'Invalid event batch';
  end if;
  for e in select value from jsonb_array_elements(p_events) order by value->>'targetId' loop
    cid := e->>'conversationId';
    target := e->>'targetId';
    sender := e->>'actor';
    if coalesce(target,'') !~ '^wamid\.[^[:space:]]+$' or length(target)>512
      or coalesce(cid,'') !~ '^whatsapp_[0-9]{7,15}$' or coalesce(sender,'') not in ('inbound','outbound')
      or length(coalesce(e->>'eventId','')) not between 1 and 1024 or e->>'at' is null then
      raise exception 'Invalid WhatsApp revoke';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('bormex-wa:' || target,0));
    select m.data into message from public.bormex_messages m where m.id=target for update;
    if found and ((message->>'channel',message->>'conversationId',message->>'direction')
      is distinct from ('whatsapp'::text,cid,sender) or message->>'type'='revoke') then continue; end if;
    insert into bormex_inbox.revocations(target_id,conversation_id,actor,event_id,revoked_at)
      values(target,cid,sender,e->>'eventId',(e->>'at')::timestamptz) on conflict do nothing;
    if not found or message is null then continue; end if;
    -- The same BEFORE trigger handles already-stored and late originals.
    update public.bormex_messages m set data=m.data where m.id=target;
    applied := applied+1;
    update public.bormex_conversations c set data=c.data || jsonb_build_object('lastMessage','Mensaje eliminado')
      || case when sender='inbound' and (c.data->>'unread')::int>0 then
        jsonb_build_object('unread',(c.data->>'unread')::int-1) else '{}'::jsonb end
      where c.id=cid and c.data->>'channel'='whatsapp' and c.data->>'lastAt'=message->>'at'
        and case when c.data->>'lastMessageId' is not null then c.data->>'lastMessageId'=target
          else c.data->>'lastMessage'=message->>'text' or not exists (
            select from public.bormex_messages other where other.data->>'conversationId'=cid
              and other.data->>'at'=message->>'at' and other.id<>target
          ) end;
  end loop;
  return jsonb_build_object('applied',applied);
end;
$$;
revoke all on function public.bormex_revoked_ids(text[]),public.bormex_revoke_messages(jsonb),
  bormex_inbox.mask_revoked_message() from public,anon,authenticated;
grant execute on function public.bormex_revoked_ids(text[]),public.bormex_revoke_messages(jsonb),
  bormex_inbox.mask_revoked_message() to service_role;
create trigger bormex_mask_revoked before insert or update of data on public.bormex_messages
  for each row when (new.data->>'channel'='whatsapp')
  execute function bormex_inbox.mask_revoked_message();
