create or replace function public.bormex_claim_ads_faq(p_event jsonb,p_payload jsonb)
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
    or p_payload->>'type' not in ('text','interactive') or length(p_payload::text)>30000 then
    raise exception 'Invalid FAQ payload';
  end if;
  if (select count(*) from public.bormex_faq_dispatches where conversation_id=cid and kind<>'media' and created_at>now()-interval '1 minute')>=15
    or (select count(*) from public.bormex_faq_dispatches where conversation_id=cid and kind<>'media' and created_at>now()-interval '1 hour')>=120 then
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

-- Each attachment is reserved before delivery, independently of its text answer.
create function public.bormex_claim_ads_faq_media(p_parent_id text,p_index integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare parent public.bormex_faq_dispatches%rowtype; session_status text; cfg jsonb; media jsonb; child_id text; made text;
begin
  if p_index is null or p_index<0 or p_index>=10 then return '{"claimed":false}'::jsonb; end if;
  select * into parent from public.bormex_faq_dispatches where event_id=p_parent_id;
  if not found or parent.status<>'sent' or parent.kind not in ('reply','welcome')
    or parent.created_at<now()-interval '24 hours' then return '{"claimed":false}'::jsonb; end if;
  select status into session_status from public.bormex_faq_sessions where conversation_id=parent.conversation_id for update;
  select value into cfg from public.bormex_settings where key='whatsappAdsFaq';
  if session_status<>'active' or cfg->>'enabled' is distinct from 'true' then return '{"claimed":false}'::jsonb; end if;
  media:=parent.payload->'faqMedia'->p_index;
  if media is null then return '{"claimed":false}'::jsonb; end if;
  if coalesce(media->>'storagePath','')='' or coalesce(media->>'questionId','')='' then raise exception 'Invalid FAQ attachment'; end if;
  child_id:=p_parent_id||':media:'||p_index;
  insert into public.bormex_faq_dispatches(event_id,conversation_id,kind,payload)
    values(child_id,parent.conversation_id,'media',media) on conflict do nothing returning event_id into made;
  if made is null then return '{"claimed":false,"reason":"duplicate"}'::jsonb; end if;
  return jsonb_build_object('claimed',true,'eventId',child_id,'media',media);
end;
$$;
revoke all on function public.bormex_claim_ads_faq_media(text,integer) from public,anon,authenticated;
grant execute on function public.bormex_claim_ads_faq_media(text,integer) to service_role;

