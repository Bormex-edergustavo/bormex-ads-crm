-- Synthetic inbox only. Exercise paging, visibility and context without keeping writes.
begin isolation level repeatable read;
set local role service_role;
do $test$
declare
  tag text := replace(gen_random_uuid()::text,'-','');
  t text := '2026-12-19T13:00:00.000Z';
  q text := 'cotizacion '||tag;
  page jsonb;
  hit jsonb;
  ctx jsonb;
  who text;
begin
  foreach who in array array['anon','authenticated'] loop
    if has_function_privilege(who,'public.bormex_search_messages(text,text,text,text,text)','execute')
       or has_function_privilege(who,'public.bormex_message_context(text,text)','execute') then
      raise exception 'rpc grants'; end if;
  end loop;
  insert into public.bormex_conversations(id,data)
    select cid,jsonb_build_object('id',cid,'channel',channel,'name',cid,'lastAt',t,'unread',unread)
    from (values (tag,'whatsapp',1),(tag||'b','instagram',0)) x(cid,channel,unread);
  insert into public.bormex_messages(id,data)
    select mid,jsonb_build_object('id',mid,'conversationId',tag,'channel','whatsapp',
      'direction',case when i%2=0 then 'inbound' else 'outbound' end,
      'text',case when i between 21 and 54 then 'Cotización '||tag||' 50%_!' else tag end,
      'at',t,'status',case when i=53 then 'deleted' else 'received' end,
      'type',case when i=54 then 'reaction' else 'text' end)
    from (select i,tag||lpad(i::text,3,'0') mid from generate_series(1,80) i) x;
  insert into public.bormex_messages(id,data) values(tag||'b1',jsonb_build_object(
    'id',tag||'b1','conversationId',tag||'b','channel','instagram','direction','inbound',
    'text',q||' 500x!','at',t,'status','received'));
  page := public.bormex_search_messages(q,'all','all','','');
  if not (page->>'hasMore')::boolean or jsonb_array_length(page->'matches')<>30 then
    raise exception 'page size'; end if;
  hit := page#>'{matches,29}';
  page := public.bormex_search_messages(q,'all','all',hit->>'at',hit->>'id');
  if (page->>'hasMore')::boolean or jsonb_array_length(page->'matches')<>3
     or page#>>'{matches,2,id}' <> tag||'021' then raise exception 'ties or hidden messages'; end if;
  page := public.bormex_search_messages(q,'all','read','','');
  if jsonb_array_length(page->'matches')<>1 or page#>>'{matches,0,conversation,id}'<>tag||'b' then
    raise exception 'read filter'; end if;
  if jsonb_array_length(public.bormex_search_messages(q||' 50%_!','instagram','all','','')->'matches')<>0
    or jsonb_array_length(public.bormex_search_messages(q,'whatsapp','read','','')->'matches')<>0
    or jsonb_array_length(public.bormex_search_messages(q||' 50%_!','whatsapp','unread','','')->'matches')<>30
    then raise exception 'literal characters or filters'; end if;
  ctx := public.bormex_message_context(tag,tag||'040');
  if jsonb_array_length(ctx->'messages')<>51 or ctx#>>'{messages,25,id}'<>tag||'040'
    or not (ctx->>'hasMore')::boolean or not (ctx->>'hasNewer')::boolean
    or ctx->>'nextBeforeId'<>tag||'015' then raise exception 'bad context bounds'; end if;
  if public.bormex_message_context(tag||'b',tag||'040') <> '{"missing":true}' or
     public.bormex_message_context(tag,tag||'053') <> '{"missing":true}' then raise exception 'target scope'; end if;
end;
$test$;
rollback;
