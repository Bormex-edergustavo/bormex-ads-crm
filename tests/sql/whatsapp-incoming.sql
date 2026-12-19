-- Private fixtures only. Never contact a provider or persist any test data.
begin;
set local role service_role;
do $test$
declare
  phone text := '000' || lpad(floor(random()*1e12)::bigint::text,12,'0');
  cid text := 'whatsapp_' || phone;
  other_phone text := '001' || substr(phone,4);
  other_cid text := 'whatsapp_' || other_phone;
  mid text := 'wamid.' || replace(gen_random_uuid()::text,'-','') || '.';
  t text := '2026-12-19T12:00:00.000Z';
  t1 text := '2026-12-19T12:00:01.000Z';
  t2 text := '2026-12-19T12:00:02.000Z';
  msg jsonb := jsonb_build_object('id',mid||'1','conversationId',cid,'at',t,'channel','whatsapp',
    'direction','inbound','from',phone,'to','0000000000','type','text','text','uno',
    'status','received','sourceField','messages','attachments','[]'::jsonb);
  chat jsonb := jsonb_build_object('id',cid,'channel','whatsapp','name','Perfil','phone',phone,
    'contactId',phone,'lastAt',t,'lastMessage','uno','unread',1,'unreadDelta',1,'unreadReset',false);
  first_event jsonb := jsonb_build_object('message',msg,'chat',chat);
  second_event jsonb := jsonb_build_object('message',msg||jsonb_build_object('id',mid||'2','text','dos'),
    'chat',chat||'{"lastMessage":"dos"}');
  batch jsonb := jsonb_build_array(first_event,second_event,first_event);
  photo jsonb := '[{"type":"image","id":"00001","storagePath":"qa/private.jpg"}]';
  incoming jsonb;
  echo jsonb;
  outgoing jsonb;
  preview jsonb;
  saved jsonb;
  marked jsonb;
  refused boolean := false;
begin
  if has_function_privilege('anon','public.bormex_receive_whatsapp(jsonb)','execute')
     or has_function_privilege('authenticated','public.bormex_receive_whatsapp(jsonb)','execute')
     or (select prosecdef from pg_proc where oid='public.bormex_receive_whatsapp(jsonb)'::regprocedure)
    then raise exception 'receive must be service-only and security invoker'; end if;
  if exists(select from public.bormex_conversations where id in (cid,other_cid))
     or exists(select from public.bormex_messages where data->>'conversationId' in (cid,other_cid))
    then raise exception 'fixture collision'; end if;

  -- A malformed second pair rejects the whole batch, including its valid first row.
  begin
    perform public.bormex_receive_whatsapp(jsonb_build_array(first_event,
      jsonb_set(second_event,'{chat,id}',to_jsonb(cid||'0'))));
  exception when raise_exception or invalid_parameter_value or check_violation then
    refused := true;
  end;
  if not refused or exists(select from public.bormex_messages where id in (mid||'1',mid||'2'))
    or exists(select from public.bormex_conversations where id=cid)
    or exists(select from bormex_inbox.reply_counts where conversation_id=cid)
    then raise exception 'partial batch'; end if;

  -- Force failure after the message rows and the first preview have been written.
  insert into public.bormex_conversations(id,data) values(other_cid,
    jsonb_build_object('id',other_cid,'channel','messenger','name','unrelated'));
  refused := false;
  begin
    perform public.bormex_receive_whatsapp(jsonb_build_array(first_event,jsonb_build_object(
      'message',msg||jsonb_build_object('id',mid||'2','conversationId',other_cid,'from',other_phone),
      'chat',chat||jsonb_build_object('id',other_cid,'phone',other_phone,'contactId',other_phone))));
  exception when raise_exception then
    refused := true;
  end;
  if not refused or exists(select from public.bormex_messages where id in (mid||'1',mid||'2'))
    or exists(select from public.bormex_conversations where id=cid)
    or exists(select from bormex_inbox.reply_counts where conversation_id=cid)
    or (select data->>'name' from public.bormex_conversations where id=other_cid) is distinct from 'unrelated'
    then raise exception 'preview failure did not roll back messages and counts'; end if;

  -- Two distinct messages in the same second, one repeated in this batch and both redelivered.
  if public.bormex_receive_whatsapp(batch) is distinct from 2 then raise exception 'batch count'; end if;
  if public.bormex_receive_whatsapp(batch) is distinct from 0 then raise exception 'retry count'; end if;
  select data into strict preview from public.bormex_conversations where id=cid;
  if preview->>'unread' is distinct from '2' or preview->>'lastMessage' is distinct from 'dos'
    or preview ?| array['unreadDelta','unreadReset']
    or (select count(*) from public.bormex_messages where data->>'conversationId'=cid) <> 2
    or (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) is distinct from 2
    then raise exception 'retry changed counters'; end if;

  perform public.bormex_set_contact_name(cid,'Alias','');
  update public.bormex_conversations set data=data||'{"tags":["qa"],"followUpNote":"keep","adId":"123"}' where id=cid;
  marked := public.bormex_mark_chat_read(cid,t,2,array[mid||'1',mid||'2']);
  if marked->>'manualReadAt' is null then raise exception 'manual read'; end if;
  incoming := jsonb_build_object('message',msg||jsonb_build_object('id',mid||'3','type','image',
    'text','foto','attachments',photo),'chat',chat||'{"lastMessage":"foto"}');
  if public.bormex_receive_whatsapp(jsonb_build_array(first_event,incoming,second_event)) is distinct from 1
    then raise exception 'new image after manual read'; end if;
  select data into strict preview from public.bormex_conversations where id=cid;
  select data into strict saved from public.bormex_messages where id=mid||'3';
  if not preview @> '{"unread":1,"name":"Alias","customName":"Alias","tags":["qa"],"followUpNote":"keep","adId":"123"}'
    or preview->>'manualReadAt' is distinct from marked->>'manualReadAt'
    or saved->'attachments' is distinct from photo
    or (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) is distinct from 1
    then raise exception 'lost manual read, alias or photo'; end if;

  -- Provider receipt and phone echo precede the local send commit. Later echo lacks the file.
  outgoing := msg || jsonb_build_object('id',mid||'4','direction','outbound','status','sent',
    'from','0000000000','to',phone,'at',t1,'text','archivo','type','image','attachments',photo);
  chat := chat || jsonb_build_object('lastAt',t1,'lastMessage','archivo','unread',0,'unreadDelta',0,'unreadReset',true);
  echo := jsonb_build_object('message',outgoing||'{"sourceField":"smb_message_echoes","text":"[image]","attachments":[]}',
    'chat',chat||'{"lastMessage":"[image]"}');
  perform public.bormex_store_whatsapp_messages(jsonb_build_array(jsonb_build_object(
    'id',mid||'fail','status','failed','failedAt',t1)),true);
  if public.bormex_receive_whatsapp(jsonb_build_array(jsonb_set(echo,'{message,id}',to_jsonb(mid||'fail')))) <> 1
    then raise exception 'failed echo'; end if;
  if (select data->>'unread' from public.bormex_conversations where id=cid) is distinct from '1'
    or (select data->>'status' from public.bormex_messages where id=mid||'fail') is distinct from 'failed'
    then raise exception 'early failure hid an unanswered message'; end if;
  perform public.bormex_store_whatsapp_messages(jsonb_build_array(jsonb_build_object(
    'id',mid||'4','status','delivered','deliveredAt',t1)),true);
  if public.bormex_receive_whatsapp(jsonb_build_array(echo)) is distinct from 1
    then raise exception 'first echo'; end if;
  if (select data->>'status' from public.bormex_messages where id=mid||'4') is distinct from 'delivered'
    or (select data->>'unread' from public.bormex_conversations where id=cid) is distinct from '0'
    then raise exception 'early receipt or echo reset'; end if;
  perform public.bormex_commit_sent_message(outgoing,chat);
  perform public.bormex_store_whatsapp_messages(jsonb_build_array(jsonb_build_object(
    'id',mid||'4','status','read','readAt',t2)),true);
  if public.bormex_receive_whatsapp(jsonb_build_array(echo)) is distinct from 0
    then raise exception 'duplicate echo'; end if;
  select data into strict saved from public.bormex_messages where id=mid||'4';
  if not saved @> '{"text":"archivo","status":"read"}' or saved->'attachments' is distinct from photo
    or saved->>'deliveredAt' is distinct from t1 or saved->>'readAt' is distinct from t2
    then raise exception 'echo erased delivery, caption or file'; end if;

  -- New reply, delayed older event and repeated echo must leave the latest preview intact.
  incoming := jsonb_build_object('message',msg||jsonb_build_object('id',mid||'5','at',t2,'text','último'),
    'chat',(first_event->'chat')||jsonb_build_object('lastAt',t2,'lastMessage','último'));
  perform public.bormex_receive_whatsapp(jsonb_build_array(incoming));
  if public.bormex_receive_whatsapp(jsonb_build_array(
    jsonb_set(first_event,'{message,id}',to_jsonb(mid||'6')),echo)) is distinct from 1
    then raise exception 'late original'; end if;
  select data into strict preview from public.bormex_conversations where id=cid;
  if preview->>'lastAt' is distinct from t2 or preview->>'lastMessage' is distinct from 'último'
    or coalesce((preview->>'unread')::int,0)<1
    or (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) is distinct from 1
    then raise exception 'preview regressed or new reply lost'; end if;

  -- A revoke can arrive before or after its original. Neither retry may expose content.
  perform public.bormex_revoke_messages(jsonb_build_array(
    jsonb_build_object('conversationId',cid,'targetId',mid||'5','actor','inbound','eventId',mid||'r5','at',t2),
    jsonb_build_object('conversationId',cid,'targetId',mid||'7','actor','inbound','eventId',mid||'r7','at',t2)));
  select data into strict preview from public.bormex_conversations where id=cid;
  if preview->>'lastMessage' is distinct from 'Mensaje eliminado' then raise exception 'revoke preview'; end if;
  if public.bormex_receive_whatsapp(jsonb_build_array(incoming,
    jsonb_set(incoming,'{message,id}',to_jsonb(mid||'7')))) is distinct from 0
    then raise exception 'revoked originals counted as new'; end if;
  select data into strict saved from public.bormex_conversations where id=cid;
  if saved->>'lastMessage' is distinct from preview->>'lastMessage' or saved->'unread' is distinct from preview->'unread'
    or exists(select from public.bormex_messages where id in (mid||'5',mid||'7')
      and not data @> '{"deleted":true,"text":"","attachments":[]}')
    or (select unanswered from bormex_inbox.reply_counts where conversation_id=cid) is distinct from 0
    then raise exception 'revoked content restored'; end if;
end;
$test$;
select true as whatsapp_incoming_passed;
rollback;
