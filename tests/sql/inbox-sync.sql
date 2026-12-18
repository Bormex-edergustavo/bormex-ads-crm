begin;
set local role service_role;
do $test$
declare
  cid text := 'chat-speed-fixture';
  mid text := 'wamid.speed-fixture';
  stamp timestamptz := statement_timestamp();
  incoming jsonb := jsonb_build_object('channel','whatsapp','conversationId',cid,'id','wamid.speed-incoming','direction','inbound','text','uno','at',stamp);
  msg jsonb := jsonb_build_object('id',mid,'conversationId',cid,'channel','whatsapp','direction','outbound','text','dos','at',stamp,'status','sent');
  chat jsonb := jsonb_build_object('id',cid,'lastAt',stamp,'channel','whatsapp','lastMessage','dos','unread',0,'unreadReset',true);
  snapshot jsonb;
  result jsonb;
begin
  insert into public.bormex_conversations (id,data) values (cid,chat||'{"tags":["uno"],"customName":"Tienda","unread":3,"lastMessage":"uno"}'::jsonb);
  snapshot:=public.bormex_inbox_changes(stamp,cid);
  if not (snapshot->'conversations' @> jsonb_build_array(jsonb_build_object('id',cid))) or jsonb_array_length(snapshot->'messages')<>0 then raise exception 'preview without message'; end if;
  insert into public.bormex_messages (id,data) values(incoming->>'id',incoming);
  result:=public.bormex_inbox_changes((snapshot->>'serverTime')::timestamptz,cid);
  if result#>>'{messages,0,text}' is distinct from 'uno' or result#>>'{versions,messages,wamid.speed-incoming}' is null then raise exception 'late message'; end if;
  if public.bormex_inbox_changes(stamp,'other-test-chat')->'messages' <> '[]'::jsonb then raise exception 'wrong recipient'; end if;
  perform public.bormex_store_whatsapp_messages(jsonb_build_array(jsonb_build_object('id',mid,'status','delivered','deliveredAt',stamp)),true);
  result:=public.bormex_commit_sent_message(msg,chat);
  if result#>>'{record,status}' is distinct from 'delivered'
    or result#>>'{conversation,customName}' is distinct from 'Tienda'
    or result#>>'{conversation,tags,0}' is distinct from 'uno'
    or result#>>'{conversation,unread}' is distinct from '0' then raise exception 'outbound merge'; end if;
  perform public.bormex_store_whatsapp_messages(jsonb_build_array(jsonb_build_object('id',mid,'status','read','readAt',stamp)),true);
  result:=public.bormex_inbox_changes(stamp,cid);
  if not (result->'messages' @> jsonb_build_array(jsonb_build_object('id',mid,'status','read'))) then raise exception 'lost receipt'; end if;
  update public.bormex_conversations set data=data||jsonb_build_object('lastMessage','tres','lastAt',stamp+interval '1 second','unread',1) where id=cid;
  result:=public.bormex_commit_sent_message(msg,chat);
  if result#>>'{conversation,lastMessage}' is distinct from 'tres' or result#>>'{conversation,unread}' is distinct from '1' then raise exception 'overwrote later reply'; end if;
  if (select count(*) from public.bormex_messages where id=mid)<>1 then raise exception 'duplicate'; end if;
  perform public.bormex_record_reactions(jsonb_build_array(jsonb_build_object('eventId','wamid.speed-emoji','targetId',mid,'actor','inbound','emoji','👍','conversationId',cid,'at',stamp)),'{}');
  if public.bormex_inbox_changes(stamp,cid)#>>'{reactionsByMessage,wamid.speed-fixture,reactions,inbound}' is distinct from '👍' then raise exception 'missing emoji'; end if;
  result:=public.bormex_commit_sent_message(msg||'{"channel":"messenger","id":"mid.speed-fixture","conversationId":"social-speed-fixture"}',chat||'{"channel":"messenger","id":"social-speed-fixture"}');
  if result#>>'{record,id}' is distinct from 'mid.speed-fixture' or result#>'{conversation,unreadReset}' is not null then raise exception 'social message'; end if;
  if not (public.bormex_inbox_changes(stamp-interval '2 hours',cid)->>'overflow')::boolean then raise exception 'gap'; end if;
  if has_function_privilege('anon','public.bormex_inbox_changes(timestamptz,text)','execute')
    or has_function_privilege('authenticated','public.bormex_commit_sent_message(jsonb,jsonb)','execute') then raise exception 'access'; end if;
end;
$test$;
select true as inbox_changes_passed;
rollback;
