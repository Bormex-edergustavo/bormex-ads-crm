begin;
set local role service_role;
insert into public.bormex_conversations(id,data)
values ('test_bx_alias_1','{"id":"test_bx_alias_1","name":"Perfil","whatsappProfileName":"Perfil","unread":2,"tags":["old"],"adId":"999"}');
do $test$
declare
  cid text:='test_bx_alias_1';
  saved jsonb;
  other jsonb;
begin
  saved := public.bormex_set_contact_name(cid,'Nuevo','');
  if not (saved @> '{"name":"Nuevo","customName":"Nuevo","whatsappProfileName":"Perfil","unread":2,"tags":["old"],"adId":"999"}')
    or saved->>'customNameUpdatedAt' is null then raise exception 'rename'; end if;
  if public.bormex_set_contact_name(cid,'Nuevo','') is distinct from saved then raise exception 'retry'; end if;
  if public.bormex_set_contact_name(cid,'Otro','') is distinct from '{"conflict":true}'::jsonb then raise exception 'stale'; end if;
  if public.bormex_set_contact_name(cid||'_missing','Otro','') is distinct from '{"missing":true}'::jsonb then raise exception 'missing'; end if;
  other := public.bormex_set_contact_name(cid,'Otro','Nuevo');
  update public.bormex_conversations set data=saved||'{"unread":3}' where id=cid;
  update public.bormex_conversations set data=(data-'customNameUpdatedAt'-'customName')||'{"name":"Perfil"}' where id=cid;
  if not (select data @> '{"name":"Otro","customName":"Otro","unread":3}' and data->>'customNameUpdatedAt'=other->>'customNameUpdatedAt'
    from public.bormex_conversations where id=cid) then raise exception 'late webhook'; end if;
  if has_function_privilege('anon','public.bormex_set_contact_name(text,text,text)','execute')
    or has_function_privilege('authenticated','public.bormex_set_contact_name(text,text,text)','execute') then raise exception 'access'; end if;
end;
$test$;
select true as contact_names_passed;
rollback;
