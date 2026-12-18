-- A conversation's stage belongs to the team. Keep it out of the conversation
-- JSON so a webhook, a new message or a label edit can never overwrite it.
create schema bormex_inbox;
revoke all on schema bormex_inbox from public, anon, authenticated;
grant usage on schema bormex_inbox to service_role;

create table bormex_inbox.board (
  singleton boolean primary key default true check (singleton),
  revision integer not null default 1,
  started_at timestamptz not null default now(),
  stages jsonb not null check (jsonb_typeof(stages) = 'array' and jsonb_array_length(stages) <= 30)
);
create table bormex_inbox.assignments (
  conversation_id text primary key references public.bormex_conversations(id) on delete cascade,
  stage_id text not null check (stage_id ~ '^[a-z0-9_-]{0,50}$')
);
alter table bormex_inbox.board enable row level security;
alter table bormex_inbox.assignments enable row level security;
revoke all on bormex_inbox.board, bormex_inbox.assignments from public, anon, authenticated;
grant select, update on bormex_inbox.board to service_role;
grant select, insert, update on bormex_inbox.assignments to service_role;

insert into bormex_inbox.board(stages) values ('[
  {"id":"new",       "name":"Prospectos nuevos", "color":"#0284c7"},
  {"id":"interested","name":"Muy interesados",  "color":"#d97706"},
  {"id":"preview",   "name":"Previas en proceso","color":"#9333ea"},
  {"id":"order",     "name":"Pedido en proceso", "color":"#2563eb"},
  {"id":"shipping",  "name":"En envío",          "color":"#0d9488"},
  {"id":"client",    "name":"Clientes",          "color":"#16a34a"}
]');

-- Only chats first created after deployment default to New. An explicit
-- empty string overrides that default, even if the chat receives a new reply.
create view bormex_inbox.membership with (security_invoker = true) as
select c.id, c.data, coalesce(a.stage_id,
  case when c.created_at >= b.started_at and b.stages @> '[{"id":"new"}]' then 'new' else '' end) as stage_id
from public.bormex_conversations c
cross join bormex_inbox.board b
left join bormex_inbox.assignments a on a.conversation_id = c.id;
grant select on bormex_inbox.membership to service_role;

create function public.bormex_stage_board() returns jsonb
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
    'revision',b.revision, 'since',b.started_at, 'stages',b.stages,
    'assignments', coalesce((select jsonb_object_agg(id, stage_id) from members where stage_id <> ''),'{}'),
    'counts', coalesce((select jsonb_object_agg(stage_id, n) from by_stage),'{}'),
    'countsByChannel', coalesce((select jsonb_object_agg(channel, counts) from channels),'{}')
  ) from bormex_inbox.board b;
$$;

create function public.bormex_stage_chats(p_stage text, p_channel text, p_search text, p_offset int, p_limit int)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with matched as materialized (
    select id, data->>'lastAt' as at from bormex_inbox.membership
    where (p_stage is null or stage_id = p_stage)
      and (p_channel = 'all' or data->>'channel' = p_channel)
      and (p_search = '' or strpos(translate(lower(concat_ws(' ',
          data->>'name',data->>'customName',data->>'phone',data->>'contactId',
          data->>'lastMessage',data->>'ad',data->>'adset',data->>'campaign'
        )), 'áéíóúüñ','aeiouun'), p_search) > 0)
  ), page as (
    select id, at from matched order by at desc nulls last, id
      offset greatest(p_offset,0) limit least(greatest(p_limit,1),200)
  ), tally as (select count(*) as n from matched)
  select jsonb_build_object(
    'total',tally.n, 'hasMore',tally.n > p_offset + (select count(*) from page),
    'conversations',coalesce((select jsonb_agg(c.data order by p.at desc nulls last, p.id)
       from page p join public.bormex_conversations c on c.id=p.id),'[]')
  ) from tally;
$$;

create function public.bormex_change_stage(p_revision integer, p_stages jsonb,
    p_conversation text, p_previous text, p_target text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  board bormex_inbox.board%rowtype;
  current_stage text;
begin
  -- Serialize moves with removal of a column. Independent moves only compare
  -- the chat's previous stage. Revision tracks edits to the columns themselves.
  select * into strict board from bormex_inbox.board for update;
  if p_revision is distinct from board.revision then
    return '{"conflict":true}'::jsonb;
  end if;
  if p_stages is not null then
    if jsonb_typeof(p_stages) <> 'array' or jsonb_array_length(p_stages) > 30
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
    update bormex_inbox.board set stages = p_stages, revision = revision + 1 where singleton;
  else
    select stage_id into current_stage from bormex_inbox.membership where id = p_conversation;
    if not found then return '{"missing":true}'::jsonb; end if;
    if current_stage is distinct from p_previous or p_target is null or
      (p_target <> '' and not exists(select 1 from jsonb_array_elements(board.stages) s where s->>'id' = p_target))
      then return '{"conflict":true}'::jsonb;
    end if;
    insert into bormex_inbox.assignments(conversation_id,stage_id) values(p_conversation, p_target)
      on conflict (conversation_id) do update set stage_id = excluded.stage_id;
  end if;
  return public.bormex_stage_board();
end;
$$;

revoke all on function public.bormex_stage_board(), public.bormex_stage_chats(text,text,text,int,int),
  public.bormex_change_stage(integer,jsonb,text,text,text) from public, anon, authenticated;
grant execute on function public.bormex_stage_board(), public.bormex_stage_chats(text,text,text,int,int),
  public.bormex_change_stage(integer,jsonb,text,text,text) to service_role;
