begin;
set local role service_role;
do $$
declare r jsonb; old_cfg jsonb; parent_id text:='faq_media_rollback_'||gen_random_uuid()::text; cid text:='whatsapp_520000000001'; m jsonb;
begin
  select value into old_cfg from public.bormex_settings where key='whatsappAdsFaq';
  update public.bormex_settings set value=jsonb_set(value,'{enabled}','true') where key='whatsappAdsFaq';
  insert into public.bormex_faq_sessions(conversation_id,phone,source_ad_id,opening_event_id,status,last_event_at)
  values(cid,'520000000001','120123456789001',parent_id,'active',now());
  insert into public.bormex_faq_dispatches(event_id,conversation_id,kind,status,provider_message_id,payload)
  values(parent_id,cid,'reply','sent',parent_id,jsonb_build_object('faqMedia',jsonb_build_array(
    jsonb_build_object('storagePath','uploads/first/photo.png','questionId','19','caption','First'),
    jsonb_build_object('storagePath','uploads/second/video.mp4','questionId','19','caption','Second'))));
  r:=public.bormex_claim_ads_faq_media(parent_id,0);
  if r->>'claimed'<>'true' or r->'media'->>'caption'<>'First' then raise exception 'First file not claimed in order'; end if;
  if (public.bormex_claim_ads_faq_media(parent_id,0))->>'claimed'<>'false' then raise exception 'Duplicate file claimed'; end if;
  if (public.bormex_authorize_ads_faq(r->>'eventId'))->>'allowed'<>'true' then raise exception 'File not authorized'; end if;
  perform public.bormex_finish_ads_faq(r->>'eventId','sent',parent_id||'_file','[]');
  update public.bormex_settings set value=jsonb_set(value,'{enabled}','false') where key='whatsappAdsFaq';
  if (public.bormex_claim_ads_faq_media(parent_id,1))->>'claimed'<>'false' then raise exception 'Global pause ignored'; end if;
  update public.bormex_settings set value=jsonb_set(value,'{enabled}','true') where key='whatsappAdsFaq';
  r:=public.bormex_claim_ads_faq_media(parent_id,1);
  if r->>'claimed'<>'true' or r->'media'->>'caption'<>'Second' then raise exception 'Second snapshot lost'; end if;
  perform public.bormex_pause_ads_faq(cid);
  if (public.bormex_authorize_ads_faq(r->>'eventId'))->>'allowed'<>'false' then raise exception 'Human pause ignored'; end if;
  if (public.bormex_claim_ads_faq_media(parent_id,2))->>'claimed'<>'false' then raise exception 'Human pause failed'; end if;
  if has_function_privilege('anon','public.bormex_claim_ads_faq_media(text,integer)','execute')
    or has_function_privilege('authenticated','public.bormex_claim_ads_faq_media(text,integer)','execute') then raise exception 'Media RPC public'; end if;
end;
$$;
rollback;
select 'FAQ attachment snapshot, order, once-only reservations, global/human pause, private privileges passed; changes rolled back' as verification;

