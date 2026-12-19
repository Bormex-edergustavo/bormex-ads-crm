-- On populated instances first build the index concurrently outside this
-- transaction and confirm indisvalid to keep inbound messages flowing.
set local lock_timeout='2s';
create index if not exists bormex_messages_search_trgm_idx
  on public.bormex_messages using gin
  (translate(lower(normalize(data->>'text', NFC)), 'áéíóúüñ', 'aeiouun') extensions.gin_trgm_ops)
  where nullif(data->>'text','') is not null;

create index if not exists bormex_messages_search_at_idx
  on public.bormex_messages ((data->>'at') desc)
  where nullif(data->>'text','') is not null;

create function public.bormex_search_messages(
  p_query text, p_channel text, p_read text, p_before text, p_before_id text
) returns jsonb language sql stable security invoker set search_path='' set plan_cache_mode=force_custom_plan as $$
  -- Most searches finish in the newest block. A short term such as "CP"
  -- cannot use trigrams, so continue it by keyset instead of scanning the
  -- entire inbox on each keystroke. For sparse words use the trigram index.
  with recent as materialized (
    select m.id, m.data->>'at' as stamp, m.data
    from public.bormex_messages m
    where char_length(p_query) between 2 and 160 and nullif(m.data->>'text','') is not null
      and m.data->>'at' is not null
      and (p_before='' or (m.data->>'at',m.id)<(p_before,p_before_id))
    order by m.data->>'at' desc, m.id desc limit 3500
  ), boundary as materialized (
    select stamp,id from recent order by stamp desc,id desc offset 3499
  ), found as materialized (
    select id,stamp,data from recent
    where strpos(translate(lower(data->>'text'), U&'áéíóúüñ\0301\0308\0303','aeiouun'),p_query)>0
  ), strategy as materialized (
    select exists(select from boundary) and p_query ~ '[[:alnum:]]{3}'
      and (select count(*) from found)<8 as use_trigrams
  ), candidates as (
    select * from found where not (select use_trigrams from strategy)
    union all
    select m.id, m.data->>'at' as stamp, m.data from public.bormex_messages m
    where (select use_trigrams from strategy) and nullif(m.data->>'text','') is not null
      and translate(lower(normalize(m.data->>'text', NFC)), 'áéíóúüñ','aeiouun')
        like '%'||replace(replace(replace(p_query,'!','!!'),'%','!%'),'_','!_')||'%' escape '!'
      and m.data->>'at' is not null
      and (p_before='' or (m.data->>'at',m.id)<(p_before,p_before_id))
  ), page as materialized (
    select m.id, m.stamp, c.id as cid
    from candidates m
    cross join lateral (
      select c.id from public.bormex_conversations c where c.id=m.data->>'conversationId'
        and c.data->>'channel' in ('whatsapp','messenger','instagram')
        and (p_channel='all' or c.data->>'channel'=p_channel)
        and (p_read='all' or (p_read='unread')=(coalesce((c.data->>'unread')::int,0)>0))
      limit 1
    ) c
    where m.data->>'direction' in ('inbound','outbound','in','out')
      and coalesce(m.data->>'type','') not in ('reaction','revoke','deleted')
      and not m.data ? 'reaction' and coalesce(m.data->>'status','')<>'deleted'
      and coalesce(m.data->>'deleted','')<>'true'
      and lower(btrim(m.data->>'text')) not in ('[image]','[video]','[audio]','[document]','[sticker]')
    order by m.stamp desc,m.id desc limit 31
  ), continuation as (
    select jsonb_build_object('at',stamp,'id',id) as cursor from boundary
    where not (select use_trigrams from strategy) and (select count(*)<=30 from page)
  ), hits as (
    select p.*,m.data->>'direction' as direction, c.data as chat,
      normalize(m.data->>'text', NFC) as body
    from (select * from page order by stamp desc,id desc limit 30) p
    join public.bormex_messages m on m.id=p.id join public.bormex_conversations c on c.id=p.cid
  ), parts as (
    select *,greatest(1,strpos(translate(lower(body),'áéíóúüñ','aeiouun'),p_query)-42) as start_at from hits
  )
  select jsonb_build_object('hasMore',(select count(*)>30 from page) or exists(select from continuation),
    'nextCursor',(select cursor from continuation),
    'matches',coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'conversationId',cid,'direction',direction,'at',stamp,'conversation',chat,
      'text',case when start_at>1 then '…' else '' end || substr(body,start_at,110+length(p_query)) ||
        case when length(body)>=start_at+110+length(p_query) then '…' else '' end
    ) order by stamp desc,id desc),'[]'::jsonb)) from parts;
$$;

-- Seek around one exact message ID in its own chat, including same-second ties.
create function public.bormex_message_context(p_chat text,p_id text)
returns jsonb language sql stable security invoker set search_path='' as $$
  with target as materialized (
    select id, data->>'at' as stamp from public.bormex_messages
    where id=p_id and data->>'conversationId'=p_chat
      and coalesce(data->>'type','') not in ('reaction','revoke','deleted')
      and coalesce(data->>'deleted','')<>'true' and coalesce(data->>'status','')<>'deleted'
  ), prior as materialized (
    select m.id,m.data from public.bormex_messages m,target t
    where m.data->>'conversationId'=p_chat and (m.data->>'at',m.id)<=(t.stamp,t.id)
    order by m.data->>'at' desc,m.id desc limit 27
  ), following as materialized (
    select m.id,m.data from public.bormex_messages m,target t
    where m.data->>'conversationId'=p_chat and (m.data->>'at',m.id)>(t.stamp,t.id)
    order by m.data->>'at',m.id limit 26
  ), combined as (
    (select * from prior order by data->>'at' desc,id desc limit 26)
    union all (select * from following order by data->>'at',id limit 25)
  )
  select case when not exists(select from target) then '{"missing":true}'::jsonb else
    jsonb_build_object('conversationId',p_chat,'messages',jsonb_agg(data order by data->>'at',id),
       'hasMore',(select count(*)>26 from prior),'hasNewer',(select count(*)>25 from following),
       'nextBefore',min(data->>'at'),'nextBeforeId',(array_agg(id order by data->>'at',id))[1]) end
  from combined;
$$;

revoke all on function public.bormex_search_messages(text,text,text,text,text),
  public.bormex_message_context(text,text) from public,anon,authenticated;
grant execute on function public.bormex_search_messages(text,text,text,text,text),
  public.bormex_message_context(text,text) to service_role;
