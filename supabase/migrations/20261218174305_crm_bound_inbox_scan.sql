-- A generic function plan can choose the history index and inspect thousands of
-- old messages in an active chat. Bound the time slice before filtering on JSON.
create or replace function public.bormex_inbox_changes(p_since timestamptz, p_chat text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with window_start as (
    select greatest(statement_timestamp() - interval '10 minutes',
      least(p_since,statement_timestamp()) - interval '5 seconds') as cutoff
  ), chats as materialized (
    select c.id,c.data,c.updated_at from public.bormex_conversations c
    where c.updated_at >= (select cutoff from window_start)
    order by c.updated_at desc, c.id limit 301
  ), recent as materialized (
    select m.id,m.data,m.updated_at from public.bormex_messages m
    where p_chat <> '' and m.updated_at >= (select cutoff from window_start)
    order by m.updated_at desc limit 1001
  ), messages as materialized (
    select id,data,updated_at from recent where data->>'conversationId'=p_chat
    order by updated_at desc, id limit 201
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
      or (select count(*) from recent)>1000 or (select count(*) from chats)>300 or (select count(*) from messages)>200
  );
$$;
