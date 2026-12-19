-- Only private, randomly named fixtures. No provider requests or writes left behind.
begin isolation level repeatable read;
set local role service_role;
do $test$
declare
  cid text := 'readqa' || replace(gen_random_uuid()::text,'-','');
  ids text[] := array[cid||'-1',cid||'-2'];
  t text := '2026-12-19T13:00:00.000Z';
  initial jsonb := jsonb_build_object('id',cid,'channel','whatsapp','name',cid,'customName',cid,
    'lastAt',t,'lastMessage','gracias','unread',2,'followUpNote','keep','adId','123');
  original jsonb;
  saved jsonb;
  board jsonb;
  home text;
  preview jsonb;
  result jsonb;
  before_mark timestamptz := statement_timestamp();
begin
  if has_function_privilege('anon','public.bormex_mark_chat_read(text,text,int,text[])','execute')
     or has_function_privilege('authenticated','public.bormex_mark_chat_read(text,text,int,text[])','execute')
     or has_table_privilege('anon','bormex_inbox.manual_reads','select')
     or has_table_privilege('authenticated','bormex_inbox.manual_reads','insert') then raise exception 'access'; end if;
  if public.bormex_mark_chat_read(cid,t,0,'{}') <> '{"missing":true}' then raise exception 'missing'; end if;
  insert into public.bormex_conversations(id,data) values(cid,initial);
  insert into public.bormex_messages(id,data)
    select mid,jsonb_build_object('id',mid,'conversationId',cid,'channel','whatsapp','direction','inbound',
      'text','gracias','at',t,'status','received') from unnest(ids) mid;
  select jsonb_agg(data order by id) into original from public.bormex_messages where id=any(ids);
  board := public.bormex_stage_board();
  home := board->>'defaultStageId';
  -- Equal timestamps do not make two messages interchangeable.
  if public.bormex_mark_chat_read(cid,t,2,array[ids[1]]) <> '{"conflict":true}' or
     public.bormex_mark_chat_read(cid,t,1,ids) <> '{"conflict":true}' or
     public.bormex_mark_chat_read(cid,'',2,ids) <> '{"conflict":true}' or
     exists(select from bormex_inbox.manual_reads where conversation_id=cid)
    then raise exception 'stale view cleared a new message'; end if;
  saved := public.bormex_mark_chat_read(cid,t,2,ids);
  if not saved @> (initial || '{"unread":0,"unansweredCount":0}') or saved->>'manualReadAt' is null or
      public.bormex_mark_chat_read(cid,t,2,ids) is distinct from saved then raise exception 'clear or repeat'; end if;
  if (select jsonb_agg(data order by id) from public.bormex_messages where data->>'conversationId'=cid) is distinct from original
    then raise exception 'history changed'; end if;
  result := public.bormex_inbox_changes(before_mark,cid);
  if not (result->'conversations' @> jsonb_build_array(jsonb_build_object('id',cid,'unread',0)))
    then raise exception 'other devices'; end if;
  result := public.bormex_stage_board();
  if board->'counts' is distinct from result->'counts' or
     (board#>>array['unanswered',home])::int - (result#>>array['unanswered',home])::int <> 2 or
     (board#>>array['unansweredByChannel','whatsapp',home])::int -
       (result#>>array['unansweredByChannel','whatsapp',home])::int <> 2 then raise exception 'totals'; end if;
  preview := public.bormex_stage_chats(home,'whatsapp',cid,0,1);
  if preview#>>'{conversations,0,unansweredCount}' is distinct from '0'
    or preview#>>'{conversations,0,unread}' is distinct from '0' then raise exception 'preview'; end if;

  -- A concurrent webhook read the previous counter. A third inbound
  -- message, even with the same timestamp, must be the only pending one.
  insert into public.bormex_messages(id,data) values(cid||'-3',(original->0)||jsonb_build_object('id',cid||'-3'));
  update public.bormex_conversations set data=initial||'{"unread":3}' where id=cid;
  if (select data->>'unread' from public.bormex_conversations where id=cid) <> '1' or
     (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) <> 1 or
     public.bormex_mark_chat_read(cid,t,2,ids) <> '{"conflict":true}' then raise exception 'new inbound'; end if;
  ids := array_append(ids,cid||'-3');
  -- A genuine answer can subsequently fail. Already acknowledged questions
  -- stay cleared. The action must work even if only the stage shows pending.
  insert into public.bormex_messages(id,data) values(cid||'-4',jsonb_build_object(
    'id',cid||'-4','conversationId',cid,'direction','outbound','at','2026-12-19T13:01:00.000Z','status','sent'));
  update public.bormex_conversations set data=data||'{"unread":0}' where id=cid;
  if (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) <> 0 then raise exception 'reply'; end if;
  update public.bormex_messages set data=data||'{"status":"failed"}' where id=cid||'-4';
  if (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) <> 1 then raise exception 'late failure'; end if;
  saved := public.bormex_mark_chat_read(cid,t,0,array_append(ids,cid||'-4'));
  if saved->>'unansweredCount' is distinct from '0' or
     (select unanswered from bormex_inbox.reply_history where conversation_id=cid) <> 0 then raise exception 'pending only'; end if;
  insert into public.bormex_messages(id,data) values(cid||'-5',(original->0)||jsonb_build_object('id',cid||'-5','type','reaction'));
  if (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) <> 0 then raise exception 'reaction'; end if;
end;
$test$;
select true as mark_read_passed;
rollback;
