-- Store a WhatsApp batch and its chat previews in one transaction. An HTTP
-- retry may arrive after commit, so only newly inserted IDs change unread.
set local lock_timeout = '2s';
create function public.bormex_receive_whatsapp(p_events jsonb)
returns integer language plpgsql security invoker set search_path=''
set lock_timeout = '2500ms' as $$
declare
  event jsonb;
  msg jsonb;
  chat jsonb;
  mid text;
  cid text;
  fresh_ids text[];
  inbound boolean;
  prior jsonb;
  newer boolean;
  patch jsonb;
begin
  if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events)>50 then
    raise exception 'Invalid WhatsApp batch';
  end if;
  -- Same key and acquisition order as the receipt, send and revoke paths.
  for event in select value from jsonb_array_elements(p_events) order by value#>>'{message,id}' loop
    msg:=event->'message'; chat:=event->'chat'; mid:=msg->>'id'; cid:=msg->>'conversationId';
    if length(coalesce(mid,'')) not between 1 and 512 or coalesce(cid,'')=''
       or chat->>'id' is distinct from cid or (msg->>'channel') is distinct from 'whatsapp'
       or (chat->>'channel') is distinct from 'whatsapp'
       or coalesce(msg->>'direction','') not in ('inbound','outbound')
       or msg->>'at' is null or not pg_input_is_valid(msg->>'at','timestamptz')
       or chat->>'lastAt' is distinct from msg->>'at' then
      raise exception 'Invalid WhatsApp event';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('bormex-wa:'||mid,0));
  end loop;

  -- One statement per batch lets the reply-count trigger recalculate each
  -- chat once. Retain delivery receipts which arrived before an outbound echo.
  with events as (
    select distinct on (v#>>'{message,id}') v->'message' as m
    from jsonb_array_elements(p_events) with ordinality as t(v,n)
    order by v#>>'{message,id}',n
  ), inserted as (
    insert into public.bormex_messages(id,data)
    select m->>'id', case when m->>'direction'='outbound' and s.value is not null
      then public.bormex_merge_whatsapp_delivery(m,s.value) else m end
    from events left join public.bormex_settings s on s.key='whatsappReceipt:'||(m->>'id')
    where not exists (select from bormex_inbox.revocations r
      where r.target_id=m->>'id' and r.conversation_id=m->>'conversationId' and r.actor=m->>'direction')
    on conflict (id) do nothing returning id
  ) select array_agg(id) into fresh_ids from inserted;
  if fresh_ids is null then return 0; end if;

  -- Ordered inserts have already locked each affected reply-count row.
  -- Keep owner edits, contact names, newer previews and manual reads intact.
  for event in
    select v from (select distinct on (v#>>'{message,id}') v,n
      from jsonb_array_elements(p_events) with ordinality as t(v,n)
      where v#>>'{message,id}'=any(fresh_ids) order by v#>>'{message,id}',n) unique_events
    order by v#>>'{message,conversationId}',(v#>>'{message,at}')::timestamptz,n
  loop
    msg:=event->'message'; chat:=event->'chat'; cid:=msg->>'conversationId';
    inbound:=msg->>'direction'='inbound';
    if not inbound then
      -- The receipt may have reported a failure before this echo arrived.
      mid:=msg->>'id';
      select data into strict msg from public.bormex_messages where id=mid;
    end if;
    select data into prior from public.bormex_conversations where id=cid for update;
    if found and prior->>'channel' is distinct from 'whatsapp' then raise exception 'Conflicting channel'; end if;
    prior:=coalesce(prior,'{}'::jsonb);
    newer:=case when pg_input_is_valid(prior->>'lastAt','timestamptz')
      then (msg->>'at')::timestamptz >= (prior->>'lastAt')::timestamptz else true end;
    patch:=case when newer then chat - array['unread','unreadReset','unreadDelta','tags','customName','manualReadAt','manualReadCleared']
                else '{}'::jsonb end;
    if coalesce(prior->>'whatsappAvatarAt','')>coalesce(chat->>'whatsappAvatarAt','') or coalesce(chat->>'avatarUrl','')='' then
      patch:=patch-'avatarUrl'-'whatsappAvatarAt';
    end if;
    if newer then
      patch:=patch||jsonb_build_object('name',coalesce(nullif(prior->>'customName',''),
        nullif(prior->>'whatsappContactName',''),nullif(chat->>'whatsappProfileName',''),
        nullif(prior->>'name',''),chat->>'name',chat->>'phone'));
    end if;
    patch:=patch||jsonb_build_object('updatedAt',clock_timestamp(),'unread',
      case when not inbound and newer and msg->>'status' is distinct from 'failed' then 0
           else greatest(coalesce((prior->>'unread')::integer,0),0)+inbound::integer end);
    insert into public.bormex_conversations as c(id,data)
      values(cid,'{"tags":[]}'::jsonb||patch)
      on conflict (id) do update set data=(case when newer then c.data-'lastMessageId' else c.data end)||patch;
  end loop;
  return cardinality(fresh_ids);
end;
$$;
revoke all on function public.bormex_receive_whatsapp(jsonb) from public,anon,authenticated;
grant execute on function public.bormex_receive_whatsapp(jsonb) to service_role;
