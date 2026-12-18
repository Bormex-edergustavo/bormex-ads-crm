-- New and existing conversations share one inbox until someone moves them.
-- The default follows its ID through edits and adopts the first remaining
-- stage only if the team explicitly deletes the previous default.
alter table bormex_inbox.board add column default_stage text not null default 'new';
update bormex_inbox.board set default_stage = coalesce(stages->0->>'id','new')
  where not stages @> '[{"id":"new"}]';
alter table bormex_inbox.board add constraint default_stage_present
  check (stages @> jsonb_build_array(jsonb_build_object('id', default_stage)));

create or replace view bormex_inbox.membership with (security_invoker = true) as
select c.id, c.data, coalesce(nullif(a.stage_id,''), b.default_stage) as stage_id
from public.bormex_conversations c
cross join bormex_inbox.board b
left join bormex_inbox.assignments a on a.conversation_id = c.id;

create or replace function public.bormex_stage_board() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with members as materialized (
    select id, stage_id, coalesce(data->>'channel', 'other') as channel from bormex_inbox.membership
  ), totals as (
    select channel, stage_id, count(*) as n from members group by channel, stage_id
  ), channels as (
    select channel, jsonb_object_agg(stage_id, n) as counts from totals group by channel
  ), by_stage as (
    select stage_id, sum(n) as n from totals group by stage_id
  )
  select jsonb_build_object(
    'revision',b.revision, 'since',b.started_at, 'stages',b.stages, 'defaultStageId',b.default_stage,
    'assignments', coalesce((select jsonb_object_agg(id, stage_id) from members where stage_id <> b.default_stage),'{}'),
    'counts', coalesce((select jsonb_object_agg(stage_id, n) from by_stage),'{}'),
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
        'lastDirection', latest.data->>'direction',
        'lastMessage', coalesce(nullif(latest.data->>'text',''),
          '[' || (latest.data#>>'{attachments,0,type}') || ']', c.data->>'lastMessage'),
        'lastAt',latest.data->>'at'
      )) order by p.at desc nulls last, p.id)
       from page p join public.bormex_conversations c on c.id=p.id
       -- Only fetch messages for this page, using bormex_messages_conversation_at_idx.
       left join lateral (
         select m.data from public.bormex_messages m
         where m.data->>'conversationId'=p.id order by m.data->>'at' desc limit 1
       ) latest on true),'[]')
  ) from tally;
$$;

create or replace function public.bormex_change_stage(p_revision integer, p_stages jsonb,
    p_conversation text, p_previous text, p_target text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  current_board bormex_inbox.board%rowtype;
  current_stage text;
begin
  -- Serialize moves with removal of a column. Independent moves only compare
  -- the chat's previous stage. Revision tracks edits to the columns themselves.
  select * into strict current_board from bormex_inbox.board for update;
  if p_revision is distinct from current_board.revision then
    return '{"conflict":true}'::jsonb;
  end if;
  if p_stages is not null then
    if jsonb_typeof(p_stages) <> 'array' or jsonb_array_length(p_stages) not between 1 and 30
      or exists(select 1 from jsonb_array_elements(p_stages) s
        where coalesce(s->>'id','') !~ '^[a-z0-9_-]{1,50}$'
        or coalesce(s->>'color','') !~ '^#[0-9a-fA-F]{6}$'
        or length(trim(coalesce(s->>'name',''))) not between 1 and 40)
      or (select count(distinct s->>'id') from jsonb_array_elements(p_stages) s) <> jsonb_array_length(p_stages)
      or (select count(distinct lower(trim(s->>'name'))) from jsonb_array_elements(p_stages) s) <> jsonb_array_length(p_stages)
      then return '{"invalid":true}'::jsonb;
    end if;
    update bormex_inbox.assignments a set stage_id = ''
      where stage_id <> '' and not exists (select 1 from jsonb_array_elements(p_stages) s where s->>'id' = a.stage_id);
    update bormex_inbox.board set stages = p_stages, revision = revision + 1,
      default_stage = case when p_stages @> jsonb_build_array(jsonb_build_object('id', current_board.default_stage))
        then current_board.default_stage else p_stages->0->>'id' end
      where singleton;
  else
    select stage_id into current_stage from bormex_inbox.membership where id = p_conversation;
    if not found then return '{"missing":true}'::jsonb; end if;
    if current_stage is distinct from p_previous or p_target is null or
      (p_target <> '' and not exists(select 1 from jsonb_array_elements(current_board.stages) s where s->>'id' = p_target))
      then return '{"conflict":true}'::jsonb;
    end if;
    insert into bormex_inbox.assignments(conversation_id,stage_id) values(p_conversation, p_target)
      on conflict (conversation_id) do update set stage_id = excluded.stage_id;
  end if;
  return public.bormex_stage_board();
end;
$$;
