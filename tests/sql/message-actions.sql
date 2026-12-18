begin;
set local role service_role;
insert into public.bormex_conversations(id,data) values ('wa_actions_fixture','{"id":"wa_actions_fixture","unread":7,"lastMessage":"foto"}');
insert into public.bormex_messages(id,data) values ('wamid.fixture-ref','{"id":"wamid.fixture-ref","conversationId":"wa_actions_fixture","channel":"whatsapp","replyToId":"wamid.fixture-other"}');
do $test$
declare
  event jsonb := '{"targetId":"wamid.fixture-ref","actor":"outbound","at":"2026-12-18T13:00:00Z","emoji":"👍","eventId":"wamid.fixture-a","conversationId":"wa_actions_fixture"}';
  current_event jsonb;
  state jsonb;
  revision bigint;
begin
  perform public.bormex_record_reactions(jsonb_build_array(event,event,event||'{"actor":"inbound","eventId":"wamid.fixture-b","emoji":"❤️"}'::jsonb),'{}');
  state := public.bormex_chat_reactions('wa_actions_fixture')->'wamid.fixture-ref';
  if state->'reactions' is distinct from '{"outbound":"👍","inbound":"❤️"}'::jsonb
      or (select count(*) from bormex_inbox.reactions where conversation_id='wa_actions_fixture')<>2
      or public.bormex_chat_reactions('other-fixture') <> '{}'::jsonb then raise exception 'scope or retry'; end if;
  revision := (state->>'reactionVersion')::bigint;
  current_event := event||'{"eventId":"wamid.fixture-c","at":"2026-12-18T13:00:02Z","emoji":"🎉"}'::jsonb;
  perform public.bormex_record_reactions(jsonb_build_array(current_event),'{}');
  state := public.bormex_chat_reactions('wa_actions_fixture')->'wamid.fixture-ref';
  if state#>>'{reactions,outbound}' is distinct from '🎉' or (state->>'reactionVersion')::bigint<=revision then raise exception 'replace'; end if;
  perform public.bormex_record_reactions('[]',array['wamid.fixture-c']);
  state := public.bormex_chat_reactions('wa_actions_fixture')->'wamid.fixture-ref';
  if state#>>'{reactions,outbound}' is distinct from '👍' or state->>'reactionError'='' then raise exception 'failed delivery'; end if;
  perform public.bormex_record_reactions(jsonb_build_array(event||'{"eventId":"wamid.fixture-d","at":"2026-12-18T13:00:04Z","emoji":""}'::jsonb),'{}');
  perform public.bormex_record_reactions(jsonb_build_array(event||'{"eventId":"wamid.fixture-e","at":"2026-12-18T13:00:03Z"}'::jsonb),'{}');
  state := public.bormex_chat_reactions('wa_actions_fixture')->'wamid.fixture-ref';
  if state->'reactions' is distinct from '{"inbound":"❤️"}'::jsonb or state->>'reactionError'<>'' then raise exception 'remove or out of order'; end if;
  perform public.bormex_store_whatsapp_messages('[{"id":"wamid.fixture-f","status":"failed","failedAt":"2026-12-18T13:00:06Z"}]',true);
  perform public.bormex_record_reactions(jsonb_build_array(event||'{"eventId":"wamid.fixture-f","at":"2026-12-18T13:00:05Z"}'::jsonb),'{}');
  if (public.bormex_chat_reactions('wa_actions_fixture')#>>'{wamid.fixture-ref,reactionError}')='' then raise exception 'early failure'; end if;
  if (select data from public.bormex_conversations where id='wa_actions_fixture') is distinct from '{"id":"wa_actions_fixture","unread":7,"lastMessage":"foto"}'::jsonb then raise exception 'changed chat'; end if;
  update public.bormex_messages set data=data-'replyToId' where id='wamid.fixture-ref';
  if (select data->>'replyToId' from public.bormex_messages where id='wamid.fixture-ref') is distinct from 'wamid.fixture-other' then raise exception 'reply lost'; end if;
  if has_function_privilege('anon','public.bormex_chat_reactions(text)','execute') or has_function_privilege('authenticated','public.bormex_record_reactions(jsonb,text[])','execute') then raise exception 'access'; end if;
end;
$test$;
select true as message_actions_passed;
rollback;
