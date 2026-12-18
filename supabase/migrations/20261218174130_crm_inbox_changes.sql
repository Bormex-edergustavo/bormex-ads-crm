-- The conversation preview and message/receipt can commit independently.
-- Read both using database time. Re-read a small overlap for concurrent commits.
set local lock_timeout = '1500ms';

create index bormex_messages_changed_idx on public.bormex_messages (updated_at desc);

create function public.bormex_inbox_changes(p_since timestamptz, p_chat text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with window_start as (
    select greatest(statement_timestamp() - interval '10 minutes',
      least(p_since,statement_timestamp()) - interval '5 seconds') as cutoff
  ), chats as materialized (
    select c.id,c.data,c.updated_at from public.bormex_conversations c
    where c.updated_at >= (select cutoff from window_start)
    order by c.updated_at desc, c.id limit 301
  ), messages as materialized (
    select m.id,m.data,m.updated_at from public.bormex_messages m
    where p_chat <> '' and m.updated_at >= (select cutoff from window_start)
      and m.data->>'conversationId' = p_chat
    order by m.updated_at desc, m.id limit 201
  )
  select jsonb_build_object(
    'serverTime',statement_timestamp(), 'conversationId',p_chat, 'partial',true,
    'conversations',coalesce((select jsonb_agg(data) from chats),'[]'::jsonb),
    'messages',coalesce((select jsonb_agg(data order by updated_at,id) from messages),'[]'::jsonb),
    'versions',jsonb_build_object(
      'conversations',coalesce((select jsonb_object_agg(id, updated_at) from chats),'{}'::jsonb),
      'messages',coalesce((select jsonb_object_agg(id, updated_at) from messages),'{}'::jsonb)
    ),
    'reactionsByMessage',case when exists(select from bormex_inbox.reactions
        where conversation_id=p_chat and changed_at >= (select cutoff from window_start))
      then public.bormex_chat_reactions(p_chat) else '{}'::jsonb end,
    'overflow',p_since < statement_timestamp() - interval '10 minutes'
      or (select count(*) from chats)>300 or (select count(*) from messages)>200
  );
$$;

-- Once the provider has accepted a manual send, persist it and its preview
-- in one round trip. Keep profile, tags and any newer customer reply intact.
create function public.bormex_commit_sent_message(p_message jsonb, p_chat jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  saved jsonb;
  cid text := p_chat->>'id';
  preview jsonb;
  stamp timestamptz := (p_message->>'at')::timestamptz;
begin
  if coalesce(cid,'')='' or cid is distinct from p_message->>'conversationId'
    or coalesce(p_message->>'id','')='' or p_message->>'direction' is distinct from 'outbound'
    or p_chat->>'channel' is distinct from p_message->>'channel'
    or coalesce(p_message->>'channel','') not in ('whatsapp','messenger','instagram')
    or stamp is null then raise exception 'Invalid outgoing message'; end if;
  if p_message->>'channel'='whatsapp' then
    saved := public.bormex_store_whatsapp_messages(jsonb_build_array(p_message),false)->0;
  else
    insert into public.bormex_messages as m(id,data) values(p_message->>'id',p_message)
      on conflict(id) do update set data=m.data || excluded.data
      where m.data->>'conversationId'=cid returning data into saved;
    if saved is null then raise exception 'Unexpected message ID'; end if;
  end if;
  insert into public.bormex_conversations as c(id,data)
    values(cid,(p_chat-'unreadReset'-'unreadDelta') || jsonb_build_object('unread',0,'updatedAt',clock_timestamp()))
    on conflict(id) do update set data=c.data || jsonb_build_object(
      'lastMessage',excluded.data->'lastMessage','lastAt',excluded.data->'lastAt',
      'unread',0,'updatedAt',clock_timestamp())
    where c.data->>'channel'=p_chat->>'channel'
      and coalesce(nullif(c.data->>'lastAt','')::timestamptz,'-infinity') <= stamp
    returning data into preview;
  if preview is null then select data into preview from public.bormex_conversations where id=cid; end if;
  return jsonb_build_object('conversation',preview,'record',saved);
end;
$$;
revoke all on function public.bormex_inbox_changes(timestamptz,text),
  public.bormex_commit_sent_message(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.bormex_inbox_changes(timestamptz,text),
  public.bormex_commit_sent_message(jsonb,jsonb) to service_role;
