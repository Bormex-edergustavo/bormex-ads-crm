begin;
set local role service_role;
insert into public.bormex_settings(key,value) values ('whatsappAdsFaq',jsonb_build_object('enabled',true,'activatedAt',now()-interval '2 minutes','phoneNumberId','faq-sql-phone','wabaId','faq-sql-waba')) on conflict(key) do update set value=excluded.value;
do $$
declare
  suffix text:=gen_random_uuid()::text;
  cid text:='whatsapp_525500000000';
  e jsonb;
  p jsonb:='{"messaging_product":"whatsapp","to":"525500000000","type":"interactive","interactive":{"type":"list"}}';
  r jsonb;
begin
  e:=jsonb_build_object('id','sql-'||suffix,'conversationId',cid,'phone','525500000000','at',now()-interval '2 seconds','kind','welcome','sourceIsAd',true,'adId','120123456789001','phoneNumberId','faq-sql-phone','wabaId','faq-sql-waba');
  r:=public.bormex_claim_ads_faq(e||'{"sourceIsAd":false}',p);
  if r->>'claimed'<>'false' then raise exception 'Non-ad accepted'; end if;
  r:=public.bormex_claim_ads_faq(e||jsonb_build_object('at',now()-interval '25 hours'),p);
  if r->>'reason'<>'stale_event' then raise exception 'Old event accepted'; end if;
  r:=public.bormex_claim_ads_faq(e||'{"wabaId":"other"}',p);
  if r->>'reason'<>'wrong_account' then raise exception 'Wrong account accepted'; end if;
  r:=public.bormex_claim_ads_faq(e,p);
  if r->>'claimed'<>'true' then raise exception 'Valid ad not claimed: %',r; end if;
  r:=public.bormex_claim_ads_faq(e,p);
  if r->>'claimed'<>'false' then raise exception 'Welcome duplicated'; end if;
  r:=public.bormex_authorize_ads_faq(e->>'id');
  if r->>'allowed'<>'true' then raise exception 'Valid reservation denied'; end if;
  perform public.bormex_finish_ads_faq(e->>'id','sent','sql-provider-'||suffix,'["bormex:faq:v1:q:19","bormex:faq:v1:human"]');
  e:=e||jsonb_build_object('id','reply-'||suffix,'at',now()-interval '1 second','kind','reply','sourceIsAd',false,'replyId','bormex:faq:v1:q:19','contextId','wrong-context');
  r:=public.bormex_claim_ads_faq(e,p);
  if r->>'reason'<>'unknown_reply_context' then raise exception 'Forged context accepted'; end if;
  e:=e||jsonb_build_object('contextId','sql-provider-'||suffix);
  r:=public.bormex_claim_ads_faq(e,p);
  if r->>'claimed'<>'true' then raise exception 'Valid reply refused: %',r; end if;
  r:=public.bormex_claim_ads_faq(e,p);
  if r->>'reason'<>'duplicate' then raise exception 'Reply duplicated'; end if;
  perform public.bormex_pause_ads_faq(cid);
  r:=public.bormex_authorize_ads_faq(e->>'id');
  if r->>'allowed'<>'false' then raise exception 'Manual handoff did not cancel pending send'; end if;
  if has_function_privilege('anon','public.bormex_claim_ads_faq(jsonb,jsonb)','execute')
    or has_function_privilege('authenticated','public.bormex_claim_ads_faq(jsonb,jsonb)','execute')
    or has_table_privilege('anon','public.bormex_faq_sessions','select')
    or has_table_privilege('authenticated','public.bormex_faq_dispatches','select') then raise exception 'Public automation access'; end if;
end;
$$;
rollback;
select 'FAQ RPC checks passed; all fixtures and temporary config rolled back' as verification;
