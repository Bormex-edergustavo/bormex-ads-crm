-- Private automation state. Public clients have no table or RPC privileges.
create table public.bormex_faq_sessions (
  conversation_id text primary key,
  phone text not null,
  source_ad_id text not null,
  opening_event_id text not null unique,
  status text not null check (status in ('active','human')),
  last_event_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.bormex_faq_dispatches (
  event_id text primary key,
  conversation_id text not null references public.bormex_faq_sessions(conversation_id),
  kind text not null,
  status text not null default 'reserved' check (status in ('reserved','sent','failed','uncertain','cancelled')),
  provider_message_id text unique,
  reply_ids jsonb not null default '[]'::jsonb,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index bormex_faq_dispatches_conversation_created_idx on public.bormex_faq_dispatches(conversation_id,created_at desc);
alter table public.bormex_faq_sessions enable row level security;
alter table public.bormex_faq_dispatches enable row level security;
revoke all on public.bormex_faq_sessions,public.bormex_faq_dispatches from public,anon,authenticated;
grant select,insert,update,delete on public.bormex_faq_sessions,public.bormex_faq_dispatches to service_role;

create function public.bormex_pause_ads_faq(p_conversation_id text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.bormex_faq_sessions where conversation_id=p_conversation_id for update;
  update public.bormex_faq_sessions set status='human',updated_at=now() where conversation_id=p_conversation_id;
  update public.bormex_faq_dispatches set status='cancelled',updated_at=now()
    where conversation_id=p_conversation_id and status='reserved';
  return '{"ok":true}'::jsonb;
end;
$$;

create function public.bormex_claim_ads_faq(p_event jsonb,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  cfg jsonb;
  session_row public.bormex_faq_sessions%rowtype;
  stamp timestamptz;
  cid text := p_event->>'conversationId';
  event_id_value text := p_event->>'id';
  kind_value text := p_event->>'kind';
  made text;
begin
  select value into cfg from public.bormex_settings where key='whatsappAdsFaq';
  if cfg->>'enabled' is distinct from 'true' then return '{"claimed":false,"reason":"disabled"}'::jsonb; end if;
  if p_event->>'phoneNumberId' is distinct from cfg->>'phoneNumberId'
    or p_event->>'wabaId' is distinct from cfg->>'wabaId' then return '{"claimed":false,"reason":"wrong_account"}'::jsonb; end if;
  if coalesce(event_id_value,'')='' or length(event_id_value)>500
    or coalesce(p_event->>'phone','') !~ '^[0-9]{11,15}$'
    or cid is distinct from 'whatsapp_' || (p_event->>'phone')
    or kind_value not in ('welcome','reply','human','free_text') then
    return '{"claimed":false,"reason":"invalid_event"}'::jsonb;
  end if;
  begin stamp := (p_event->>'at')::timestamptz;
  exception when others then return '{"claimed":false,"reason":"invalid_time"}'::jsonb; end;
  if stamp is null or cfg->>'activatedAt' is null or stamp < (cfg->>'activatedAt')::timestamptz
    or stamp < now()-interval '5 minutes' or stamp > now()+interval '1 minute' then
    return '{"claimed":false,"reason":"stale_event"}'::jsonb;
  end if;
  if kind_value='welcome' then
    if p_event->>'sourceIsAd' is distinct from 'true' or coalesce(p_event->>'adId','') !~ '^[0-9]{14,20}$' then
      return '{"claimed":false,"reason":"not_an_ad"}'::jsonb;
    end if;
    insert into public.bormex_faq_sessions(conversation_id,phone,source_ad_id,opening_event_id,status,last_event_at)
      values (cid,p_event->>'phone',p_event->>'adId',event_id_value,'active',stamp)
      on conflict do nothing returning conversation_id into made;
    if made is null then return '{"claimed":false,"reason":"already_started"}'::jsonb; end if;
  end if;
  select * into session_row from public.bormex_faq_sessions where conversation_id=cid for update;
  if not found or session_row.status<>'active' then return '{"claimed":false,"reason":"no_active_ad_session"}'::jsonb; end if;
  if stamp < session_row.last_event_at then return '{"claimed":false,"reason":"out_of_order"}'::jsonb; end if;
  if exists(select 1 from public.bormex_faq_dispatches where event_id=event_id_value) then
    return '{"claimed":false,"reason":"duplicate"}'::jsonb;
  end if;
  if coalesce(p_event->>'replyId','')<>'' then
    if not exists (
      select 1 from public.bormex_faq_dispatches
      where conversation_id=cid and status='sent' and provider_message_id=p_event->>'contextId'
        and reply_ids ? (p_event->>'replyId')
    ) then return '{"claimed":false,"reason":"unknown_reply_context"}'::jsonb; end if;
  end if;
  if kind_value='free_text' then
    perform public.bormex_pause_ads_faq(cid);
    return '{"claimed":false,"reason":"human_question"}'::jsonb;
  end if;
  if p_payload is null or p_payload->>'to' is distinct from session_row.phone
    or p_payload->>'messaging_product' is distinct from 'whatsapp'
    or p_payload->>'type' not in ('text','interactive') or length(p_payload::text)>10000 then
    raise exception 'Invalid FAQ payload';
  end if;
  if (select count(*) from public.bormex_faq_dispatches where conversation_id=cid and created_at>now()-interval '1 minute')>=15
    or (select count(*) from public.bormex_faq_dispatches where conversation_id=cid and created_at>now()-interval '1 hour')>=120 then
    return '{"claimed":false,"reason":"rate_limited"}'::jsonb;
  end if;
  insert into public.bormex_faq_dispatches(event_id,conversation_id,kind,payload)
    values(event_id_value,cid,kind_value,p_payload) on conflict do nothing returning event_id into made;
  if made is null then return '{"claimed":false,"reason":"duplicate"}'::jsonb; end if;
  update public.bormex_faq_sessions set last_event_at=stamp,updated_at=now(),
    status=case when kind_value='human' then 'human' else 'active' end where conversation_id=cid;
  return '{"claimed":true}'::jsonb;
end;
$$;

create function public.bormex_authorize_ads_faq(p_event_id text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare d public.bormex_faq_dispatches%rowtype; s public.bormex_faq_sessions%rowtype; cfg jsonb;
begin
  select * into d from public.bormex_faq_dispatches where event_id=p_event_id;
  if not found then return '{"allowed":false}'::jsonb; end if;
  select * into s from public.bormex_faq_sessions where conversation_id=d.conversation_id for update;
  select value into cfg from public.bormex_settings where key='whatsappAdsFaq';
  if d.status<>'reserved' or cfg->>'enabled' is distinct from 'true'
    or (s.status<>'active' and d.kind<>'human') then
    update public.bormex_faq_dispatches set status='cancelled',updated_at=now() where event_id=p_event_id and status='reserved';
    return '{"allowed":false}'::jsonb;
  end if;
  return '{"allowed":true}'::jsonb;
end;
$$;

create function public.bormex_finish_ads_faq(p_event_id text,p_status text,p_message_id text,p_reply_ids jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare cid text;
begin
  if p_status not in ('sent','failed','uncertain','cancelled') or jsonb_typeof(p_reply_ids) is distinct from 'array'
    or (p_status='sent' and coalesce(p_message_id,'')='') then raise exception 'Invalid FAQ result'; end if;
  select conversation_id into cid from public.bormex_faq_dispatches where event_id=p_event_id;
  if cid is null then raise exception 'Unknown FAQ reservation'; end if;
  perform 1 from public.bormex_faq_sessions where conversation_id=cid for update;
  update public.bormex_faq_dispatches set status=p_status,provider_message_id=nullif(p_message_id,''),
    reply_ids=p_reply_ids,updated_at=now() where event_id=p_event_id and status in ('reserved','cancelled');
  if p_status in ('failed','uncertain') then perform public.bormex_pause_ads_faq(cid); end if;
  return '{"ok":true}'::jsonb;
end;
$$;

revoke all on function public.bormex_pause_ads_faq(text) from public,anon,authenticated;
revoke all on function public.bormex_claim_ads_faq(jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.bormex_authorize_ads_faq(text) from public,anon,authenticated;
revoke all on function public.bormex_finish_ads_faq(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.bormex_pause_ads_faq(text) to service_role;
grant execute on function public.bormex_claim_ads_faq(jsonb,jsonb) to service_role;
grant execute on function public.bormex_authorize_ads_faq(text) to service_role;
grant execute on function public.bormex_finish_ads_faq(text,text,text,jsonb) to service_role;

