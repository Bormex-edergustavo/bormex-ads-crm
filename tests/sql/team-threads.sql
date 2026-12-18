-- Synthetic records only. Run the full script together, never without rollback.
begin isolation level repeatable read;
set local role service_role;
set local time zone 'UTC';

do $$
declare
  contact text := 'team-test-' || gen_random_uuid();
  contact_data jsonb := jsonb_build_object('id',contact,'channel','whatsapp','name','Perfil',
    'customName','Contacto de prueba','unread',4,'lastMessage','Prueba de control');
  req uuid := gen_random_uuid();
  create_input jsonb := jsonb_build_object('action','create','author','Diseño','kind','preview',
    'title','Prueba de previa','conversationId',contact);
  meta jsonb := jsonb_build_object('name','prueba.jpg','type','image/jpeg','size',100,'digest',repeat('a',64));
  id_preview uuid;
  id_second uuid;
  id_purchase uuid;
  attachment_id uuid;
  reservation uuid;
  other_reservation uuid;
  file_req uuid := gen_random_uuid();
  state_req uuid := gen_random_uuid();
  before_counts jsonb;
  start_messages bigint;
  start_sales bigint;
  payload jsonb;
  detail jsonb;
  result jsonb;
  change jsonb;
  role_name text;
  routine text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    if has_schema_privilege(role_name,'bormex_team','usage') then raise exception 'Unexpected schema access'; end if;
    foreach routine in array array[
      'public.bormex_team_list(text,boolean,integer,integer)','public.bormex_team_write(uuid,jsonb,uuid)',
      'public.bormex_team_detail(uuid)','public.bormex_team_file(uuid)','public.bormex_team_cleanup(uuid,uuid[])'
    ] loop
      if has_function_privilege(role_name,routine,'execute') then raise exception 'RPC available to %',role_name; end if;
    end loop;
  end loop;

  insert into public.bormex_conversations(id,data) values(contact,contact_data);
  select count(*) into start_messages from public.bormex_messages;
  select count(*) into start_sales from public.bormex_sales;
  before_counts := public.bormex_team_list('preview',false,0,1)->'counts';
  if public.bormex_team_write(gen_random_uuid(),create_input||'{"author":""}',null) <> '{"invalid":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),create_input||'{"title":" "}',null) <> '{"invalid":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),create_input||'{"kind":"other"}',null) <> '{"invalid":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),create_input||jsonb_build_object('conversationId',contact||'-missing'),null)
      <> '{"missing":true}'::jsonb then raise exception 'Invalid create accepted'; end if;

  detail := public.bormex_team_write(req,create_input,null);
  id_preview := (detail#>>'{item,id}')::uuid;
  if id_preview is null or detail->'conversation' is distinct from contact_data
    or detail#>>'{item,contactName}' is distinct from 'Contacto de prueba'
    or detail#>>'{item,status}' is distinct from 'open'
    or jsonb_array_length(detail->'entries') is distinct from 1
    or public.bormex_team_detail(id_preview) is distinct from detail
    or public.bormex_team_write(req,create_input,null)-'duplicate' is distinct from detail
    or public.bormex_team_write(req,create_input||'{"author":"Otra persona"}',null) <> '{"conflict":true}'::jsonb then
    raise exception 'Linked thread, detail or idempotency mismatch';
  end if;
  result := public.bormex_team_write(gen_random_uuid(),create_input-'conversationId',null);
  id_second := (result#>>'{item,id}')::uuid;
  result := public.bormex_team_write(gen_random_uuid(),(create_input-'conversationId')||'{"kind":"purchase"}',null);
  id_purchase := (result#>>'{item,id}')::uuid;
  if id_purchase is null or result->'conversation' is distinct from 'null'::jsonb then raise exception 'Unlinked thread mismatch'; end if;
  result := public.bormex_team_list('preview',false,0,1);
  if (result#>>'{counts,preview}')::int is distinct from (before_counts->>'preview')::int+2
    or (result#>>'{counts,purchase}')::int is distinct from (before_counts->>'purchase')::int+1
    or (result#>>'{items,0,id}')::uuid is distinct from id_second or result->>'hasMore' is distinct from 'true'
    or (public.bormex_team_list('preview',false,1,1)#>>'{items,0,id}')::uuid is distinct from id_preview
    or (public.bormex_team_list('purchase',false,0,1)#>>'{items,0,id}')::uuid is distinct from id_purchase then
    raise exception 'Pagination, ordering or counts mismatch';
  end if;

  payload := jsonb_build_object('action','comment','author','Equipo','itemId',id_preview);
  if public.bormex_team_write(gen_random_uuid(),payload,null) <> '{"invalid":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),payload||jsonb_build_object('body',repeat('x',4001)),null) <> '{"invalid":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),payload||jsonb_build_object('file',meta||'{"size":8388609}'),null) <> '{"invalid":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),payload||jsonb_build_object('file',meta||'{"type":"image/svg+xml"}'),null) <> '{"invalid":true}'::jsonb
    then raise exception 'Invalid comment accepted'; end if;

  payload := payload||jsonb_build_object('file',meta);
  reservation := (public.bormex_team_write(file_req,payload,null)->>'upload')::uuid;
  other_reservation := (public.bormex_team_write(file_req,payload,null)->>'upload')::uuid;
  if reservation is null or other_reservation is null or reservation=other_reservation
    or public.bormex_team_detail(id_preview) is distinct from detail
    or public.bormex_team_write(file_req,payload||'{"body":"cambio"}',reservation) <> '{"conflict":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),payload,reservation) <> '{"conflict":true}'::jsonb then
    raise exception 'Upload was made visible early or assigned to a different request';
  end if;
  detail := public.bormex_team_write(file_req,payload,reservation);
  attachment_id := (detail#>>'{entries,1,id}')::uuid;
  if attachment_id is null or detail#>'{entries,1,file}' is distinct from meta-'digest'
    or detail#>>'{item,lastBody}' is distinct from 'prueba.jpg'
    or detail#>>'{item,lastAuthor}' is distinct from 'Equipo'
    or detail::text like '%'||reservation::text||'%' or detail::text like '%'||file_req::text||'%'
    or public.bormex_team_file(attachment_id) is distinct from (meta-'digest')||jsonb_build_object('id',reservation)
    or public.bormex_team_file((detail#>>'{entries,0,id}')::uuid) is not null
    or public.bormex_team_write(file_req,payload,other_reservation)-'duplicate' is distinct from detail
    or public.bormex_team_write(file_req,payload||jsonb_build_object('file',meta||jsonb_build_object('digest',repeat('b',64))),null)
      <> '{"conflict":true}'::jsonb then raise exception 'File metadata, privacy or duplicate write mismatch'; end if;
  if public.bormex_team_cleanup(reservation,'{}') ? reservation::text then raise exception 'Committed file offered for deletion'; end if;
  -- Only expire our own reservation. Existing queued objects must not be acknowledged.
  perform public.bormex_team_cleanup(other_reservation,'{}');
  if public.bormex_team_list('preview',false,0,1)->>'cleanup' is distinct from 'true'
    or not exists(select from bormex_team.uploads where id=other_reservation and expires_at<=now()) then
    raise exception 'Abandoned upload not marked';
  end if;
  perform public.bormex_team_cleanup(null,array[other_reservation]);
  if exists(select from bormex_team.uploads where id=other_reservation) then raise exception 'Cleanup acknowledgment failed'; end if;

  change := jsonb_build_object('action','status','itemId',id_preview,'author','Diseño','previousStatus','open');
  if public.bormex_team_write(gen_random_uuid(),change||'{"status":"paid"}',null) <> '{"invalid":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),change||jsonb_build_object('itemId',id_purchase,'status','ready'),null)
      <> '{"invalid":true}'::jsonb then raise exception 'Invalid cross-kind status accepted'; end if;
  detail := public.bormex_team_write(state_req,change||'{"status":"working"}',null);
  if detail#>>'{entries,2,status}' is distinct from 'working'
    or public.bormex_team_write(state_req,change||'{"status":"working"}',null)-'duplicate' is distinct from detail
    or public.bormex_team_write(gen_random_uuid(),change||'{"status":"ready"}',null) <> '{"conflict":true}'::jsonb then
    raise exception 'Status retry or stale transition mismatch';
  end if;
  detail := public.bormex_team_write(gen_random_uuid(),change||'{"previousStatus":"working","status":"ready","body":"Lista"}',null);
  if detail#>>'{item,lastBody}' is distinct from 'Lista' or detail#>>'{item,status}' is distinct from 'ready'
    or jsonb_array_length(detail->'entries') is distinct from 4 then raise exception 'Preview history mismatch'; end if;
  result := public.bormex_team_write(gen_random_uuid(),change||jsonb_build_object('itemId',id_purchase,'status','paid'),null);
  if result#>>'{entries,1,status}' is distinct from 'paid' then raise exception 'Purchase status mismatch'; end if;
  perform public.bormex_team_write(gen_random_uuid(),change||'{"previousStatus":"ready","status":"closed"}',null);
  result := public.bormex_team_list('preview',true,0,1);
  if (result#>>'{items,0,id}')::uuid is distinct from id_preview
    or (result#>>'{counts,preview}')::int is distinct from (before_counts->>'preview')::int+1
    or public.bormex_team_write(gen_random_uuid(),(payload-'file')||'{"body":"texto"}',null) <> '{"conflict":true}'::jsonb
    or public.bormex_team_write(gen_random_uuid(),change||'{"previousStatus":"closed","status":"ready"}',null)
      <> '{"conflict":true}'::jsonb then raise exception 'Closed thread mismatch'; end if;
  detail := public.bormex_team_write(gen_random_uuid(),change||'{"previousStatus":"closed","status":"open"}',null);
  if detail#>>'{item,status}' is distinct from 'open' then raise exception 'Could not reopen'; end if;
  detail := public.bormex_team_write(gen_random_uuid(),(payload-'file')||'{"body":"Seguimiento"}',null);
  if detail#>>'{entries,6,body}' is distinct from 'Seguimiento'
    or detail#>>'{entries,4,status}' is distinct from 'closed' or detail#>>'{entries,5,status}' is distinct from 'open'
    or (public.bormex_team_list('preview',false,0,1)#>>'{items,0,id}')::uuid is distinct from id_preview
    or (select data from public.bormex_conversations where id=contact) is distinct from contact_data
    or (select count(*) from public.bormex_messages)<>start_messages or (select count(*) from public.bormex_sales)<>start_sales
    then raise exception 'History lost or customer-facing data modified'; end if;

  delete from public.bormex_conversations where id=contact;
  result := public.bormex_team_detail(id_preview);
  if result->'conversation' is distinct from 'null'::jsonb or result#>'{item,conversationId}' is distinct from 'null'::jsonb
    or result->'entries' is distinct from detail->'entries' then raise exception 'Deleting contact lost internal history'; end if;
end;
$$;

select true as team_threads_verified;
rollback;
