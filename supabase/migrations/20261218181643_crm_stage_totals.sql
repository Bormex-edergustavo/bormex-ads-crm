-- Run after installing the triggers, outside the DDL lock on messages.
-- Project the minimal fields before sorting to avoid writing message bodies
-- and attachment metadata to temporary files. Live writes win over this snapshot.
-- Sort only identifiers and timestamps. The snapshot was validated for ISO timestamps.
set local work_mem = '48MB';
with events as materialized (
  select data->>'conversationId' as cid, id, created_at, case
    when data->>'type'='reaction' or data ? 'reaction' then 0
    when data->>'direction' in ('inbound','in') then 1
    when data->>'direction' in ('outbound','out') and
      coalesce(data->>'status','sent') in ('sent','received','delivered','read') then -1
    else 0 end as side, coalesce((data->>'at')::timestamptz,created_at) as stamp
  from public.bormex_messages where data->>'conversationId' is not null
), ordered as (
  select cid,side,bool_or(side=-1) over (
    partition by cid order by stamp desc, created_at desc, id desc rows unbounded preceding
  ) as answered from events
)
insert into bormex_inbox.reply_counts(conversation_id,unanswered)
  select cid, count(*) filter (where side=1 and not answered)
  from ordered group by cid
  on conflict do nothing;
set local work_mem = default;

create or replace function public.bormex_stage_board() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with members as materialized (
    select id, stage_id, coalesce(data->>'channel', 'other') as channel, coalesce(r.unanswered,0) as pending
    from bormex_inbox.membership m left join bormex_inbox.reply_counts r on r.conversation_id=m.id
  ), totals as (
    select channel, stage_id, count(*) as n, sum(pending) as pending from members group by channel, stage_id
  ), channels as (
    select channel, jsonb_object_agg(stage_id, n) as counts, jsonb_object_agg(stage_id,pending) as unanswered from totals group by channel
  ), by_stage as (
    select stage_id, sum(n) as n, sum(pending) as pending from totals group by stage_id
  )
  select jsonb_build_object(
    'revision',b.revision, 'since',b.started_at, 'stages',b.stages, 'defaultStageId',b.default_stage,
    'assignments', coalesce((select jsonb_object_agg(id, stage_id) from members where stage_id <> b.default_stage),'{}'),
    'counts', coalesce((select jsonb_object_agg(stage_id, n) from by_stage),'{}'),
    'unanswered', coalesce((select jsonb_object_agg(stage_id, pending) from by_stage),'{}'),
    'unansweredByChannel', coalesce((select jsonb_object_agg(channel, unanswered) from channels),'{}'),
    'countsByChannel', coalesce((select jsonb_object_agg(channel, counts) from channels),'{}')
  ) from bormex_inbox.board b;
$$;

create or replace function public.bormex_stage_chats(p_stage text, p_channel text, p_search text, p_offset int, p_limit int)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with matched as materialized (
    select id, data->>'lastAt' as at from bormex_inbox.membership
    where (p_stage is null or stage_id = p_stage)
      and (p_channel = 'all' or data->>'channel' = p_channel)
      and (p_search = '' or strpos(translate(lower(concat_ws(' ',
          data->>'name',data->>'customName',data->>'whatsappContactName',data->>'whatsappProfileName',
          data->>'phone',data->>'contactId',
          data->>'lastMessage',data->>'ad',data->>'adset',data->>'campaign'
        )), 'áéíóúüñ','aeiouun'), p_search) > 0)
  ), page as (
    select id, at from matched order by at desc nulls last, id
      offset greatest(p_offset,0) limit least(greatest(p_limit,1),200)
  ), tally as (select count(*) as n from matched)
  select jsonb_build_object(
    'total',tally.n, 'hasMore',tally.n > p_offset + (select count(*) from page),
    'conversations',coalesce((select jsonb_agg(c.data || jsonb_strip_nulls(jsonb_build_object(
        'unansweredCount',coalesce(r.unanswered,0),
        'lastDirection', latest.data->>'direction',
        'lastMessage', coalesce(nullif(latest.data->>'text',''),
          '[' || (latest.data#>>'{attachments,0,type}') || ']', c.data->>'lastMessage'),
        'lastAt',latest.data->>'at'
      )) order by p.at desc nulls last, p.id)
       from page p join public.bormex_conversations c on c.id=p.id
       left join bormex_inbox.reply_counts r on r.conversation_id=c.id
       -- Only fetch messages for this page, using bormex_messages_conversation_at_idx.
       left join lateral (
         select m.data from public.bormex_messages m
         where m.data->>'conversationId'=p.id order by m.data->>'at' desc limit 1
       ) latest on true),'[]')
  ) from tally;
$$;
