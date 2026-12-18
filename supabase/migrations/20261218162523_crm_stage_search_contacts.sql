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
    'conversations',coalesce((select jsonb_agg(c.data order by p.at desc nulls last, p.id)
       from page p join public.bormex_conversations c on c.id=p.id),'[]')
  ) from tally;
$$;
