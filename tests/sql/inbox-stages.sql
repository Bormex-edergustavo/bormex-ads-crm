-- Use two fictional contacts. Everything, including the board edits, is rolled back.
begin;
set local role service_role;
insert into public.bormex_conversations(id,data,created_at)
values ('crm_stage_check_old', '{"id":"crm_stage_check_old","channel":"whatsapp","whatsappContactName":"Prueba árbol 7900","tags":["test"],"unread":4}', '2001-01-01'),
       ('crm_stage_check_new', '{"id":"crm_stage_check_new","channel":"whatsapp","name":"Prueba árbol 7900"}', now());
insert into public.bormex_messages(id,data)
values ('crm_stage_msg_a','{"id":"crm_stage_msg_a","conversationId":"crm_stage_check_old","direction":"inbound","text":"antes","at":"2026-01-01T00:00:00Z"}'),
       ('crm_stage_msg_b','{"id":"crm_stage_msg_b","conversationId":"crm_stage_check_old","direction":"outbound","text":"reciente","at":"2026-01-02T00:00:00Z"}');
do $test$
declare
  initial jsonb := public.bormex_stage_board();
  rev integer := (initial->>'revision')::integer;
  edited jsonb;
  stage_list jsonb;
  before jsonb;
begin
  if initial->>'defaultStageId' is distinct from 'new'
    or initial->'assignments' ?| array['crm_stage_check_old','crm_stage_check_new']
    or public.bormex_stage_chats('new','whatsapp','arbol 7900',0,1)->>'total' <> '2' then raise exception 'default'; end if;
  select data into before from public.bormex_conversations where id='crm_stage_check_old';
  edited := public.bormex_change_stage(rev,null,'crm_stage_check_old','new','order');
  if edited#>>'{assignments,crm_stage_check_old}' is distinct from 'order' then raise exception 'move'; end if;
  if public.bormex_change_stage(rev,null,'crm_stage_check_old','new','client') is distinct from '{"conflict":true}'::jsonb then raise exception 'stale move'; end if;
  edited := public.bormex_change_stage(rev,null,'crm_stage_check_new','new','');
  if edited->'assignments' ? 'crm_stage_check_new' then raise exception 'explicit unset'; end if;
  if (public.bormex_stage_chats('order','whatsapp','arbol 7900',0,200)#>>'{conversations,0,id}') is distinct from 'crm_stage_check_old' then raise exception 'search'; end if;
  if (public.bormex_stage_chats(null,'whatsapp','arbol 7900',0,1)->>'hasMore') is distinct from 'true' then raise exception 'pagination'; end if;
  if not (public.bormex_stage_chats('order','whatsapp','arbol 7900',0,1)#>'{conversations,0}'
       @> '{"lastDirection":"outbound","lastMessage":"reciente"}') then raise exception 'last message'; end if;
  stage_list := '[{"id":"demo","color":"#112233","name":"Separado"},{"id":"new","name":"Renombrado","color":"#abcdef"}]';
  edited := public.bormex_change_stage(rev,stage_list,null,null,null);
  if edited->'stages' is distinct from stage_list or edited->'assignments' ? 'crm_stage_check_old' then raise exception 'edit or delete'; end if;
  if public.bormex_change_stage(rev,stage_list,null,null,null) is distinct from '{"conflict":true}'::jsonb then raise exception 'stale config'; end if;
  edited := public.bormex_change_stage(rev+1,null,'crm_stage_check_new','new','demo');
  if edited#>>'{countsByChannel,whatsapp,demo}' is distinct from '1' then raise exception 'counts'; end if;
  edited := public.bormex_change_stage(rev+1,'[]',null,null,null);
  if edited is distinct from '{"invalid":true}'::jsonb then raise exception 'empty config'; end if;
  edited := public.bormex_change_stage(rev+1,stage_list - 1,null,null,null);
  if edited->>'defaultStageId' is distinct from 'demo' or
    (public.bormex_stage_chats('demo','whatsapp','arbol 7900',0,10)->>'total') <> '2' then raise exception 'remove default'; end if;
  edited := public.bormex_change_stage(rev+2,jsonb_build_array(stage_list->1,stage_list->0),null,null,null);
  if edited->>'defaultStageId' is distinct from 'demo' then raise exception 'preserve default on reorder'; end if;
  if before is distinct from (select data from public.bormex_conversations where id='crm_stage_check_old') then raise exception 'changed chat fields'; end if;
  if has_function_privilege('anon','public.bormex_stage_board()','execute')
    or has_function_privilege('authenticated','public.bormex_change_stage(integer,jsonb,text,text,text)','execute')
    or has_schema_privilege('anon','bormex_inbox','usage') then raise exception 'access'; end if;
end;
$test$;
select true as board_checks_passed;
rollback;
