-- Separate from the CRM panel password. The Edge Function generates the key,
-- returns it once to the owner, and sends only its SHA-256 digest to this RPC.
create table bormex_team.members (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 60 and name !~ '[[:cntrl:]]'),
  key_hash bytea not null unique check (octet_length(key_hash)=32),
  created_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz
);
create index team_active_members on bormex_team.members(created_at,id) where revoked_at is null;
alter table bormex_team.members enable row level security;
revoke all on bormex_team.members from public, anon, authenticated;
grant select, insert, update(revoked_at) on bormex_team.members to service_role;

create function public.bormex_team_member(p_action text,p_name text,p_id uuid,p_hash text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  member_name text := btrim(coalesce(p_name,''));
  result jsonb;
begin
  if p_action='access' then
    if coalesce(p_hash,'') !~ '^[0-9a-f]{64}$' then return '{"denied":true}'::jsonb; end if;
    select jsonb_build_object('name',name) into result from bormex_team.members
      where key_hash=decode(p_hash,'hex') and revoked_at is null;
    return coalesce(result,'{"denied":true}'::jsonb);
  elsif p_action='list' then
    return jsonb_build_object('members',coalesce((
      select jsonb_agg(jsonb_build_object('id',id,'name',name) order by created_at,id)
      from bormex_team.members where revoked_at is null
    ),'[]'::jsonb));
  elsif p_action='revoke' then
    update bormex_team.members set revoked_at=clock_timestamp() where id=p_id and revoked_at is null;
    if not found and not exists(select from bormex_team.members where id=p_id) then
      return '{"missing":true}'::jsonb;
    end if;
    return '{"ok":true}'::jsonb;
  elsif p_action='create' then
    if length(member_name) not between 1 and 60 or member_name ~ '[[:cntrl:]]'
        or coalesce(p_hash,'') !~ '^[0-9a-f]{64}$' then return '{"invalid":true}'::jsonb; end if;
    -- Serialize only creation of credentials so concurrent clicks cannot exceed the cap.
    perform pg_advisory_xact_lock(7242,1);
    if (select count(*) from bormex_team.members where revoked_at is null)>=100 then
      return '{"limited":true}'::jsonb;
    end if;
    insert into bormex_team.members(name,key_hash) values(member_name,decode(p_hash,'hex'))
      on conflict (key_hash) do nothing returning jsonb_build_object('id',id,'name',name) into result;
    return coalesce(result,'{"invalid":true}'::jsonb);
  end if;
  return '{"invalid":true}'::jsonb;
end;
$$;
revoke all on function public.bormex_team_member(text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.bormex_team_member(text,text,uuid,text) to service_role;
