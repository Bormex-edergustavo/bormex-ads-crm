-- Internal notes never enter the customer inbox, sales or payment review tables.
create schema bormex_team;
revoke all on schema bormex_team from public, anon, authenticated;
grant usage on schema bormex_team to service_role;

create table bormex_team.threads (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('preview','purchase')),
  title text not null check (length(btrim(title)) between 1 and 120),
  conversation_id text references public.bormex_conversations(id) on delete set null,
  status text not null default 'open' check (
    status in ('open','working','closed') or (kind='preview' and status='ready') or (kind='purchase' and status='paid')
  ),
  author text not null check (length(btrim(author)) between 1 and 60),
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index team_pages on bormex_team.threads(kind,(status='closed'),updated_at desc,id);
create index team_contact on bormex_team.threads(conversation_id) where conversation_id is not null;

create table bormex_team.entries (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references bormex_team.threads(id),
  request_id uuid not null unique,
  request_hash bytea not null,
  author text not null check (length(btrim(author)) between 1 and 60),
  body text not null check (length(body)<=4000),
  status text check (status in ('open','working','ready','paid','closed')),
  created_at timestamptz not null,
  file_id uuid unique,
  file_meta jsonb,
  check ((file_id is null)=(file_meta is null))
);
create unique index team_history on bormex_team.entries(thread_id,created_at);
create index team_recent on bormex_team.entries(created_at);

-- Every upload has its own non-reusable storage key. Committing consumes its
-- reservation atomically. Abandoned reservations are safe to remove, even if
-- the Edge Function was interrupted before learning the result of a commit.
create table bormex_team.uploads (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  request_hash bytea not null,
  expires_at timestamptz not null default (clock_timestamp()+interval '15 minutes')
);
create index team_expiry on bormex_team.uploads(expires_at);

alter table bormex_team.threads enable row level security;
alter table bormex_team.entries enable row level security;
alter table bormex_team.uploads enable row level security;
revoke all on all tables in schema bormex_team from public, anon, authenticated;
grant select, insert, update on bormex_team.threads to service_role;
grant select, insert on bormex_team.entries to service_role;
grant select, insert, update, delete on bormex_team.uploads to service_role;

create view bormex_team.overview with (security_invoker=true) as
select t.id, t.kind, t.status, t.updated_at, c.data as conversation,
  jsonb_build_object('id',t.id, 'kind',t.kind, 'title',t.title, 'conversationId',t.conversation_id,
    'contactName',coalesce(nullif(c.data->>'customName',''),nullif(c.data->>'whatsappContactName',''),
      nullif(c.data->>'name',''),nullif(c.data->>'phone',''),c.data->>'contactId',''),
    'status',t.status, 'author',t.author, 'createdAt',t.created_at, 'updatedAt',t.updated_at,
    'lastAuthor',e.author, 'lastBody',coalesce(nullif(e.body,''),e.file_meta->>'name',
      case e.status when 'open' then 'Reabierto' when 'working' then 'En proceso' when 'ready' then 'Previa lista'
        when 'paid' then 'Compra pagada' when 'closed' then 'Cerrado' else t.title end)) as item
from bormex_team.threads t
join bormex_team.entries e on e.thread_id=t.id and e.created_at=t.updated_at
left join public.bormex_conversations c on c.id=t.conversation_id;
revoke all on bormex_team.overview from public, anon, authenticated;
grant select on bormex_team.overview to service_role;

create function public.bormex_team_list(p_kind text,p_closed boolean,p_offset int,p_limit int)
returns jsonb language sql stable security invoker set search_path='' as $$
  with page as materialized (
    select id,updated_at from bormex_team.threads
    where kind=p_kind and (status='closed')=p_closed
    order by updated_at desc,id offset greatest(0,p_offset) limit least(greatest(1,p_limit),100)+1
  ), shown as (
    select * from page order by updated_at desc,id limit least(greatest(1,p_limit),100)
  )
  select jsonb_build_object(
    'items',coalesce((select jsonb_agg(o.item order by s.updated_at desc,s.id)
      from shown s join bormex_team.overview o on o.id=s.id),'[]'::jsonb),
    'hasMore',(select count(*) from page)>least(greatest(1,p_limit),100),
    'counts',(select jsonb_build_object('preview',count(*) filter(where kind='preview'),
      'purchase',count(*) filter(where kind='purchase')) from bormex_team.threads where status<>'closed'),
    'cleanup',exists(select 1 from bormex_team.uploads where expires_at<=now())
  );
$$;

create function public.bormex_team_detail(p_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('item',o.item, 'conversation',o.conversation, 'entries',
    (select jsonb_agg(jsonb_build_object('id',e.id,'author',e.author,'body',e.body,
      'createdAt',e.created_at,'status',e.status,'file',e.file_meta) order by e.created_at)
     from bormex_team.entries e where e.thread_id=o.id))
  from bormex_team.overview o where o.id=p_id;
$$;

create function public.bormex_team_file(p_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select file_meta || jsonb_build_object('id',file_id)
  from bormex_team.entries where id=p_id and file_id is not null;
$$;

-- Only service-side cleanup may expire a reservation early. Do not forget it
-- until Storage confirms deletion. A committed object's ID is never returned.
create function public.bormex_team_cleanup(p_abort uuid,p_removed uuid[])
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  update bormex_team.uploads set expires_at=now() where id=p_abort;
  delete from bormex_team.uploads where id=any(p_removed) and expires_at<=now();
  return coalesce((select jsonb_agg(q.id) from (
    select id from bormex_team.uploads where expires_at<=now() order by expires_at limit 20
  ) q),'[]'::jsonb);
end;
$$;

create function public.bormex_team_write(p_request uuid,p_input jsonb,p_upload uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  op text := coalesce(p_input->>'action','');
  who text := btrim(coalesce(p_input->>'author',''));
  content text := coalesce(p_input->>'body','');
  task_title text := btrim(coalesce(p_input->>'title',''));
  linked text := nullif(p_input->>'conversationId','');
  target text := coalesce(p_input->>'status','');
  attachment jsonb := nullif(p_input->'file','null'::jsonb);
  fingerprint bytea := sha256(convert_to(p_input::text,'UTF8'));
  entry bormex_team.entries%rowtype;
  task bormex_team.threads%rowtype;
  stamp timestamptz;
  upload_id uuid;
begin
  if p_request is null or op not in ('create','comment','status')
    or length(who) not between 1 and 60 or who ~ '[[:cntrl:]]' or length(content)>4000
    or (op='comment' and content !~ '[^[:space:]]' and attachment is null)
    or (attachment is null and p_upload is not null)
    or (op='create' and (length(task_title) not between 1 and 120 or task_title ~ '[[:cntrl:]]'
        or coalesce(p_input->>'kind','') not in ('preview','purchase'))) then
    return '{"invalid":true}'::jsonb;
  end if;
  if attachment is not null and (coalesce(attachment->>'type','') not in ('image/jpeg','image/png','image/webp','application/pdf')
      or length(coalesce(attachment->>'name','')) not between 1 and 180
      or (attachment->>'name') ~ '[[:cntrl:]/\\]'
      or coalesce(attachment->>'digest','') !~ '^[a-f0-9]{64}$'
      or coalesce(attachment->>'size','') !~ '^[1-9][0-9]{0,6}$'
      or length(attachment->>'size')=7 and (attachment->>'size')>'8388608') then
    return '{"invalid":true}'::jsonb;
  end if;

  -- A retry must match the complete original request including the file digest.
  -- Check before any status precondition, since the original may have changed it.
  perform pg_advisory_xact_lock(hashtextextended(p_request::text,7242));
  select * into entry from bormex_team.entries where request_id=p_request;
  if found then
    if entry.request_hash<>fingerprint then return '{"conflict":true}'::jsonb; end if;
    return public.bormex_team_detail(entry.thread_id) || '{"duplicate":true}'::jsonb;
  end if;
  if p_upload is null and (
    (select count(*) from bormex_team.entries where created_at>now()-interval '1 minute')>=120
    or (attachment is not null and (select count(*) from bormex_team.uploads where expires_at>now())>=60)
  ) then return '{"limited":true}'::jsonb; end if;

  if op='create' then
    if linked is not null then
      perform 1 from public.bormex_conversations where id=linked for key share;
      if not found then return '{"missing":true}'::jsonb; end if;
    end if;
  else
    select * into task from bormex_team.threads where id=(p_input->>'itemId')::uuid for update;
    if not found then return '{"missing":true}'::jsonb; end if;
    if op='status' and (p_input->>'previousStatus' is distinct from task.status
          or task.status=target or (task.status='closed' and target<>'open'))
       or (op='comment' and task.status='closed') then return '{"conflict":true}'::jsonb; end if;
    if op='status' and target not in ('open','working','closed',
        case task.kind when 'preview' then 'ready' else 'paid' end) then return '{"invalid":true}'::jsonb; end if;
  end if;

  if attachment is not null then
    if p_upload is null then
      insert into bormex_team.uploads(request_id,request_hash) values(p_request,fingerprint)
      returning id into upload_id;
      return jsonb_build_object('upload',upload_id);
    end if;
    delete from bormex_team.uploads where id=p_upload and request_id=p_request
      and request_hash=fingerprint and expires_at>clock_timestamp();
    if not found then return '{"conflict":true}'::jsonb; end if;
    attachment := jsonb_build_object('name',attachment->>'name','type',attachment->>'type','size',(attachment->>'size')::integer);
  end if;

  stamp := greatest(clock_timestamp(),task.updated_at+interval '1 microsecond');
  if op='create' then
    insert into bormex_team.threads(kind,title,conversation_id,author,created_at,updated_at)
      values(p_input->>'kind',task_title,linked,who,stamp,stamp) returning * into task;
  else
    update bormex_team.threads set updated_at=stamp,
      status=case when op='status' then target else task.status end where id=task.id;
  end if;
  insert into bormex_team.entries(thread_id,request_id,request_hash,author,body,status,created_at,file_id,file_meta)
    values(task.id,p_request,fingerprint,who,content,case when op='status' then target end,stamp,p_upload,attachment);
  return public.bormex_team_detail(task.id);
end;
$$;

revoke all on function public.bormex_team_list(text,boolean,int,int),public.bormex_team_detail(uuid),
  public.bormex_team_write(uuid,jsonb,uuid),public.bormex_team_file(uuid),public.bormex_team_cleanup(uuid,uuid[])
  from public,anon,authenticated;
grant execute on function public.bormex_team_list(text,boolean,int,int),public.bormex_team_detail(uuid),
  public.bormex_team_write(uuid,jsonb,uuid),public.bormex_team_file(uuid),public.bormex_team_cleanup(uuid,uuid[])
  to service_role;
