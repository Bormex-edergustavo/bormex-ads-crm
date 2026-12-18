-- A profile edit must not replace the rest of a chat (unread, attribution, latest message).
create or replace function public.bormex_set_contact_name(p_id text,p_name text,p_previous text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item jsonb;
  stamp text;
begin
  if p_name is null or p_previous is null or length(btrim(p_name)) not between 1 and 120
      or p_name ~ '[[:cntrl:]]' then raise exception 'Invalid contact name'; end if;
  select data into item from public.bormex_conversations where id=p_id for update;
  if not found then return '{"missing":true}'::jsonb; end if;
  if coalesce(item->>'customName','')=p_name then return item; end if;
  if coalesce(item->>'customName','')<>p_previous then return '{"conflict":true}'::jsonb; end if;
  stamp := to_char(greatest(clock_timestamp(), (item->>'customNameUpdatedAt')::timestamptz + interval '1 millisecond')
    at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  update public.bormex_conversations set data=data || jsonb_build_object(
    'customName',p_name,'name',p_name,'customNameUpdatedAt',stamp,'updatedAt',stamp)
    where id=p_id returning data into item;
  return item;
end;
$$;
revoke all on function public.bormex_set_contact_name(text,text,text) from public, anon, authenticated;
grant execute on function public.bormex_set_contact_name(text,text,text) to service_role;

-- A webhook may have read the old name just before the change.
create or replace function bormex_inbox.keep_contact_name()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if coalesce(new.data->>'customNameUpdatedAt','') <= old.data->>'customNameUpdatedAt' then
    new.data := new.data || jsonb_build_object('customName',old.data->>'customName',
      'name',old.data->>'customName','customNameUpdatedAt',old.data->>'customNameUpdatedAt');
  end if;
  return new;
end;
$$;
revoke all on function bormex_inbox.keep_contact_name() from public,anon,authenticated;
create trigger bormex_keep_contact_name before update of data on public.bormex_conversations
for each row when (old.data ? 'customNameUpdatedAt')
execute function bormex_inbox.keep_contact_name();
