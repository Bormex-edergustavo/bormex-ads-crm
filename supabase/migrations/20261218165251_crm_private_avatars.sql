-- Only a versioned reference is returned in the inbox. No image bytes in
-- chat exports, webhook traffic, search responses or the public API schema.
create table bormex_inbox.avatars (
  conversation_id text primary key references public.bormex_conversations(id) on delete cascade,
  version uuid not null unique default gen_random_uuid(),
  jpeg bytea not null check (octet_length(jpeg) between 4 and 65536
    and substring(jpeg from 1 for 3) = decode('ffd8ff','hex')
    and substring(jpeg from octet_length(jpeg)-1) = decode('ffd9','hex'))
);
alter table bormex_inbox.avatars enable row level security;
revoke all on bormex_inbox.avatars from public, anon, authenticated;
grant select, insert, update, delete on bormex_inbox.avatars to service_role;

create function public.bormex_avatar(p_version uuid) returns text
language sql stable security invoker set search_path = '' as $$
  select encode(jpeg, 'base64') from bormex_inbox.avatars where version=p_version;
$$;

-- Reconcile only when a concurrent conversation upsert carries an outdated
-- reference. Never let an incoming message reinstate a removed photo.
create function bormex_inbox.keep_avatar() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare ref text;
begin
  select '/api/media/avatar/' || version into ref from bormex_inbox.avatars where conversation_id=new.id;
  new.data := jsonb_set(new.data,'{crmAvatarUrl}',to_jsonb(coalesce(ref,'')));
  return new;
end;
$$;
revoke all on function bormex_inbox.keep_avatar() from public, anon, authenticated;
grant execute on function bormex_inbox.keep_avatar() to service_role;
create trigger bormex_keep_avatar before update of data on public.bormex_conversations
for each row when (old.data->>'crmAvatarUrl' is distinct from new.data->>'crmAvatarUrl')
execute function bormex_inbox.keep_avatar();

create function public.bormex_set_avatar(p_id text, p_previous text, p_base64 text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  chat jsonb;
  ref text := '';
begin
  select data into chat from public.bormex_conversations where id=p_id for update;
  if not found then return '{"missing":true}'::jsonb; end if;
  if coalesce(chat->>'crmAvatarUrl','') is distinct from p_previous then
    return '{"conflict":true}'::jsonb;
  end if;
  if p_base64 = '' then
    delete from bormex_inbox.avatars where conversation_id=p_id;
  else
    insert into bormex_inbox.avatars(conversation_id,jpeg) values(p_id,decode(p_base64,'base64'))
    on conflict(conversation_id) do update set jpeg=excluded.jpeg, version=excluded.version
    returning '/api/media/avatar/' || version into ref;
  end if;
  update public.bormex_conversations set data=jsonb_set(data,'{crmAvatarUrl}',to_jsonb(ref))
    where id=p_id returning data into chat;
  return jsonb_build_object('conversation',chat);
end;
$$;
revoke all on function public.bormex_avatar(uuid), public.bormex_set_avatar(text,text,text) from public, anon, authenticated;
grant execute on function public.bormex_avatar(uuid), public.bormex_set_avatar(text,text,text) to service_role;
