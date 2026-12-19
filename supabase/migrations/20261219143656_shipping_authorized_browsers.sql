-- Only the service role may match a browser or approve a request. The short
-- number is a display label. Neither it nor the row ID grants any access.
create table bormex_shipping.devices (
  id uuid primary key default gen_random_uuid(),
  browser_hash text not null unique check (browser_hash ~ '^[0-9a-f]{64}$'),
  code text not null unique check (code ~ '^[0-9]{8}$'),
  created_at timestamptz not null default now(),
  approved_at timestamptz
);
alter table bormex_shipping.devices enable row level security;
revoke all on bormex_shipping.devices from public, anon, authenticated;
grant select, insert, update, delete on bormex_shipping.devices to service_role;

create function public.bormex_shipping_device(p_action text,p_hash text,p_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item bormex_shipping.devices%rowtype;
  cutoff timestamptz := now() - interval '15 minutes';
  number_label text;
begin
  if p_action in ('check','request') then
    if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
      return '{"approved":false}'::jsonb;
    end if;
    select * into item from bormex_shipping.devices where browser_hash=p_hash;
    if item.approved_at is not null then return '{"approved":true}'::jsonb; end if;
    if p_action='check' then return '{"approved":false}'::jsonb; end if;

    if item.id is null or item.created_at <= cutoff then
      -- Bound pending rows, and make simultaneous opens in two tabs idempotent.
      perform pg_catalog.pg_advisory_xact_lock(701944201);
      delete from bormex_shipping.devices where approved_at is null and created_at <= cutoff;
      select * into item from bormex_shipping.devices where browser_hash=p_hash;
      if item.approved_at is not null then return '{"approved":true}'::jsonb; end if;
      if item.id is null then
        if (select count(*) from bormex_shipping.devices where approved_at is null) >= 50 then
          return '{"full":true}'::jsonb;
        end if;
        loop
          number_label := lpad(floor(random()*100000000)::int::text,8,'0');
          insert into bormex_shipping.devices(browser_hash,code)
            values(p_hash,number_label) on conflict do nothing returning * into item;
          exit when found;
        end loop;
      end if;
    end if;
    return jsonb_build_object('approved',false,'code',item.code,'expiresAt',item.created_at+interval '15 minutes');
  end if;

  if p_action='approve-device' then
    update bormex_shipping.devices set approved_at=now()
      where id=p_id and approved_at is null and created_at>cutoff;
    if not found then return '{"stale":true}'::jsonb; end if;
  elsif p_action='revoke-device' then
    delete from bormex_shipping.devices where id=p_id;
    if not found then return '{"stale":true}'::jsonb; end if;
  elsif p_action is distinct from 'devices' then
    raise exception 'Invalid operation';
  end if;

  return jsonb_build_object('devices',coalesce((
    select jsonb_agg(jsonb_build_object('id',id,'code',code,'createdAt',created_at,
      'approved',approved_at is not null,'approvedAt',approved_at)
      order by (approved_at is null) desc,created_at desc)
      from bormex_shipping.devices where approved_at is not null or created_at>cutoff
  ),'[]'::jsonb));
end
$$;
revoke all on function public.bormex_shipping_device(text,text,uuid) from public, anon, authenticated;
grant execute on function public.bormex_shipping_device(text,text,uuid) to service_role;
