-- Only synthetic member IDs are revoked. Run the entire script with rollback.
begin isolation level repeatable read;
set local role service_role;
do $$
declare
  baseline jsonb := public.bormex_team_member('list',null,null,null);
  digest text := encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex');
  fake_id uuid := gen_random_uuid();
  member jsonb;
  member_id uuid;
  role_name text;
begin
  foreach role_name in array array['anon','authenticated'] loop
    if has_schema_privilege(role_name,'bormex_team','usage')
      or has_table_privilege(role_name,'bormex_team.members','select')
      or has_function_privilege(role_name,'public.bormex_team_member(text,text,uuid,text)','execute') then
      raise exception 'Unexpected team access for %',role_name;
    end if;
  end loop;
  if public.bormex_team_member('access',null,null,digest) is distinct from '{"denied":true}'::jsonb
    or public.bormex_team_member('access',null,null,null) is distinct from '{"denied":true}'::jsonb
    or public.bormex_team_member('create',' ',null,digest) is distinct from '{"invalid":true}'::jsonb
    or public.bormex_team_member('create',repeat('x',61),null,digest) is distinct from '{"invalid":true}'::jsonb
    or public.bormex_team_member('create','Prueba',null,'invalid') is distinct from '{"invalid":true}'::jsonb
    or public.bormex_team_member('revoke',null,fake_id,null) is distinct from '{"missing":true}'::jsonb then
    raise exception 'Missing credential or invalid request accepted';
  end if;

  member := public.bormex_team_member('create','  Integrante de prueba  ',null,digest);
  member_id := (member->>'id')::uuid;
  if member_id is null or member is distinct from jsonb_build_object('id',member_id,'name','Integrante de prueba')
    or public.bormex_team_member('access',null,null,digest) is distinct from '{"name":"Integrante de prueba"}'::jsonb
    or public.bormex_team_member('list',null,null,null) is distinct from
      jsonb_build_object('members',(baseline->'members')||jsonb_build_array(member))
    or not exists(select from bormex_team.members where id=member_id and key_hash=decode(digest,'hex')) then
    raise exception 'Member creation, digest storage, access or redaction mismatch';
  end if;
  if public.bormex_team_member('revoke',null,member_id,null) is distinct from '{"ok":true}'::jsonb
    or public.bormex_team_member('access',null,null,digest) is distinct from '{"denied":true}'::jsonb
    or public.bormex_team_member('revoke',null,member_id,null) is distinct from '{"ok":true}'::jsonb
    or public.bormex_team_member('create','Otra persona',null,digest) is distinct from '{"invalid":true}'::jsonb
    or public.bormex_team_member('list',null,null,null) is distinct from baseline then
    raise exception 'Revocation or key reuse mismatch';
  end if;
end;
$$;
select true as team_members_verified;
rollback;
