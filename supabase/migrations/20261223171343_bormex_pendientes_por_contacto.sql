-- Una fila de membership por contacto. reply_counts mantiene el número de
-- mensajes del chat. Sólo se agrega la presencia de pendientes en el tablero.
set local lock_timeout = '2s';
do $check$
begin
  if (select encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') from pg_proc
        where oid='public.bormex_stage_board()'::regprocedure)
        is distinct from '476d2b437c9564276efed475c3585783ba9aa75bd37392df6a1f2c719bf42b4d' then
    raise exception 'Cambió el tablero de estatus. Revisar antes de aplicar.';
  end if;
end;
$check$;

create or replace function public.bormex_stage_board() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with members as materialized (
    select id, stage_id, coalesce(data->>'channel', 'other') as channel, coalesce(r.unanswered,0) as pending
    from bormex_inbox.membership m left join bormex_inbox.reply_counts r on r.conversation_id=m.id
  ), totals as (
    select channel, stage_id, count(*) as n, count(*) filter (where pending > 0) as pending from members group by channel, stage_id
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
