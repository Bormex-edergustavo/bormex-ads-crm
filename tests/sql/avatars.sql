begin;
set local role service_role;
insert into public.bormex_conversations(id,data) values('test_avatar_bx_1','{"id":"test_avatar_bx_1","unread":12}');
do $test$
declare
  chat_id text := 'test_avatar_bx_1';
  ref text;
  fixture text := encode(decode('ffd8ff0000ffd9','hex'),'base64');
  saved jsonb;
begin
  saved := public.bormex_set_avatar(chat_id,'',fixture);
  ref := saved#>>'{conversation,crmAvatarUrl}';
  if ref is null or public.bormex_avatar(split_part(ref,'/',5)::uuid) is distinct from fixture then raise exception 'retrieve'; end if;
  if public.bormex_set_avatar(chat_id,'','') is distinct from '{"conflict":true}'::jsonb then raise exception 'conflict'; end if;
  update public.bormex_conversations set data=data-'crmAvatarUrl' where id=chat_id;
  if ref is distinct from (select data->>'crmAvatarUrl' from public.bormex_conversations where id=chat_id) then raise exception 'race'; end if;
  saved := public.bormex_set_avatar(chat_id,ref,fixture);
  if ref is not distinct from saved#>>'{conversation,crmAvatarUrl}' or public.bormex_avatar(split_part(ref,'/',5)::uuid) is not null then raise exception 'replace'; end if;
  saved := public.bormex_set_avatar(chat_id,saved#>>'{conversation,crmAvatarUrl}','');
  if saved#>>'{conversation,crmAvatarUrl}' is distinct from '' or saved#>>'{conversation,unread}' is distinct from '12'
    or exists(select 1 from bormex_inbox.avatars where conversation_id=chat_id) then raise exception 'remove'; end if;
  if has_function_privilege('anon','public.bormex_avatar(uuid)','execute') or
    has_function_privilege('authenticated','public.bormex_set_avatar(text,text,text)','execute') then raise exception 'access'; end if;
end;
$test$;
select true as avatar_checks_passed;
rollback;
