-- Serialize editor saves, reject stale revisions and keep one recoverable version.
create function public.bormex_save_ads_faq_content(p_expected_revision bigint,p_content jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare previous jsonb; current_revision bigint; saved jsonb;
begin
  if p_expected_revision is null or p_expected_revision < 0 or jsonb_typeof(p_content) is distinct from 'object'
    or jsonb_typeof(p_content->'categories') is distinct from 'array'
    or jsonb_typeof(p_content->'questions') is distinct from 'array'
    or jsonb_array_length(p_content->'categories') > 50 or jsonb_array_length(p_content->'questions') > 300
    or octet_length(p_content::text) > 2000000 then raise exception 'Invalid FAQ content'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('bormex-ads-faq-content',0));
  select value into previous from public.bormex_settings where key='whatsappAdsFaqContent' for update;
  current_revision := coalesce((previous->>'revision')::bigint,0);
  if current_revision <> p_expected_revision then return jsonb_build_object('conflict',true,'currentRevision',current_revision); end if;
  saved := p_content || jsonb_build_object('revision',current_revision+1,'updatedAt',pg_catalog.clock_timestamp(),'schemaVersion',1);
  if previous is not null then
    insert into public.bormex_settings(key,value) values ('whatsappAdsFaqContent:previous',previous)
      on conflict(key) do update set value=excluded.value;
  end if;
  insert into public.bormex_settings(key,value) values ('whatsappAdsFaqContent',saved)
    on conflict(key) do update set value=excluded.value;
  return jsonb_build_object('conflict',false,'revision',current_revision+1);
end;
$$;
revoke all on function public.bormex_save_ads_faq_content(bigint,jsonb) from public,anon,authenticated;
grant execute on function public.bormex_save_ads_faq_content(bigint,jsonb) to service_role;

