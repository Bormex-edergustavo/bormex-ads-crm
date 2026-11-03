begin;
set local role service_role;
do $$
declare
  r jsonb; before_config jsonb; after_config jsonb;
  a jsonb:='{"messages":{"welcome":"Version A"},"categories":[{"id":"cat_a","title":"Section A"}],"questions":[{"id":"q_a","categoryId":"cat_a","answer":"Answer A"}],"revision":999}';
  b jsonb:='{"messages":{"welcome":"Version B"},"categories":[{"id":"cat_b","title":"Section B"}],"questions":[{"id":"q_b","categoryId":"cat_b","answer":"Answer B"}]}';
begin
  select value into before_config from public.bormex_settings where key='whatsappAdsFaq';
  delete from public.bormex_settings where key in ('whatsappAdsFaqContent','whatsappAdsFaqContent:previous');
  r:=public.bormex_save_ads_faq_content(0,a);
  if r->>'revision'<>'1' or r->>'conflict'<>'false' then raise exception 'Initial revision not saved'; end if;
  if (select value->>'revision' from public.bormex_settings where key='whatsappAdsFaqContent')<>'1' then raise exception 'Client revision was trusted'; end if;
  r:=public.bormex_save_ads_faq_content(1,b);
  if r->>'revision'<>'2' then raise exception 'Second revision not saved'; end if;
  if (select value->'messages'->>'welcome' from public.bormex_settings where key='whatsappAdsFaqContent:previous')<>'Version A' then raise exception 'Backup lost'; end if;
  r:=public.bormex_save_ads_faq_content(1,a);
  if r->>'conflict'<>'true' then raise exception 'Stale update not rejected'; end if;
  if (select value->'messages'->>'welcome' from public.bormex_settings where key='whatsappAdsFaqContent')<>'Version B' then raise exception 'Stale save overwrote content'; end if;
  begin
    perform public.bormex_save_ads_faq_content(2,'{}');
    raise exception 'Invalid object accepted';
  exception when others then
    if sqlerrm='Invalid object accepted' then raise; end if;
  end;
  select value into after_config from public.bormex_settings where key='whatsappAdsFaq';
  if after_config is distinct from before_config then raise exception 'Save changed automation activation or ad settings'; end if;
  if has_function_privilege('anon','public.bormex_save_ads_faq_content(bigint,jsonb)','execute')
    or has_function_privilege('authenticated','public.bormex_save_ads_faq_content(bigint,jsonb)','execute') then raise exception 'Save RPC is public'; end if;
end;
$$;
rollback;
select 'FAQ editor persistence, backup, revision conflict and private privileges passed; changes rolled back' as verification;
