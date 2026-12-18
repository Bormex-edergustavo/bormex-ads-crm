-- Private CRM shipping ledger. Only the existing authenticated Edge function
-- can call these routines. Never put addresses or credentials in bormex_settings.
create schema bormex_shipping;
revoke all on schema bormex_shipping from public, anon, authenticated;
grant usage on schema bormex_shipping to service_role;
create table bormex_shipping.labels (
  id uuid primary key default gen_random_uuid(),
  chat text not null,
  created_at timestamptz not null default now(),
  ordered_at timestamptz,
  status text not null default 'quoted' check (status in ('quoted','buying','pending','ready','failed','uncertain')),
  draft jsonb not null,
  quotation text not null,
  rates jsonb not null,
  chosen jsonb,
  shipment text,
  tracking text,
  label_url text,
  message text
);
create index shipping_by_chat on bormex_shipping.labels(chat,ordered_at desc);
create index shipping_expiration on bormex_shipping.labels(created_at) where status='quoted';
create index shipping_origin on bormex_shipping.labels(ordered_at desc) where status in ('ready','pending');
create unique index shipping_provider_id on bormex_shipping.labels(shipment) where shipment is not null;
alter table bormex_shipping.labels enable row level security;
revoke all on bormex_shipping.labels from public, anon, authenticated;
grant select, insert, update, delete on bormex_shipping.labels to service_role;

-- One fixed Vault entry per CRM, never a generic Vault accessor. Linking a
-- second account must not silently take over existing shipments.
create function public.bormex_shipping_account(p_mode text, p_credentials jsonb default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  key_name constant text := 'bormex_crm_skydropx_production';
begin
  if p_mode='check' then
    return jsonb_build_object('configured',exists(select 1 from vault.secrets where name=key_name));
  elsif p_mode='read' then
    return (select decrypted_secret::jsonb from vault.decrypted_secrets where name=key_name);
  elsif p_mode='link' and length(p_credentials->>'clientId') between 1 and 512
      and length(p_credentials->>'clientSecret') between 1 and 1024 then
    perform vault.create_secret(p_credentials::text,key_name,'Skydropx MX · CRM Bormex');
    return '{"configured":true}'::jsonb;
  end if;
  return null;
exception when unique_violation then return '{"conflict":true}'::jsonb;
end;
$$;
revoke all on function public.bormex_shipping_account(text,jsonb) from public, anon, authenticated;
grant execute on function public.bormex_shipping_account(text,jsonb) to service_role;

create function public.bormex_shipping_ledger(p_chat text,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item bormex_shipping.labels%rowtype;
  selected_rate jsonb;
  current_id uuid;
begin
  if not exists(select 1 from public.bormex_conversations where id=p_chat) then
    return '{"missing":true}'::jsonb;
  end if;
  if p_action='history' then
    return jsonb_build_object(
      'origin',(select draft->'from' from bormex_shipping.labels where status in ('pending','ready') order by ordered_at desc limit 1),
      'recipient',(select draft->'to' from bormex_shipping.labels where chat=p_chat and status in ('pending','ready') order by ordered_at desc limit 1),
      'items',coalesce((select jsonb_agg(to_jsonb(h) order by h.ordered_at desc) from (
        select id,ordered_at,status,chosen,tracking,label_url is not null as has_label,shipment is not null as can_refresh,
               draft->>'folio' as folio,draft#>>'{to,name}' as recipient_name,message
        from bormex_shipping.labels where chat=p_chat and ordered_at is not null order by ordered_at desc limit 100
      ) h),'[]'::jsonb));
  elsif p_action='quote' then
    delete from bormex_shipping.labels where status='quoted' and created_at < now()-interval '24 hours';
    insert into bormex_shipping.labels(chat,draft,quotation,rates) values(p_chat,p_data->'draft',p_data->>'quotationId',p_data->'rates')
      returning id into current_id;
    return jsonb_build_object('id',current_id);
  end if;
  current_id := (p_data->>'id')::uuid;
  if p_action='reserve' then
    -- Serialise even distinct quotes for the same package from two windows.
    perform pg_advisory_xact_lock(hashtextextended('shipping:'||p_chat,0));
  end if;
  select * into item from bormex_shipping.labels where id=current_id and chat=p_chat for update;
  if not found then return '{"missing":true}'::jsonb; end if;
  if p_action='reserve' then
    if item.status <> 'quoted' then return jsonb_build_object('existing',true,'item',to_jsonb(item)); end if;
    if item.created_at < now()-interval '24 hours' then return '{"expired":true}'::jsonb; end if;
    select rate into selected_rate from jsonb_array_elements(item.rates) rate
       where rate->>'id'=p_data->>'rateId' and rate->'amount'=p_data->'amount' and rate->>'currency'='MXN' limit 1;
    if selected_rate is null then return '{"invalid":true}'::jsonb; end if;
    if exists(select 1 from bormex_shipping.labels where chat=p_chat and id<>current_id
       and draft=item.draft and (status in ('buying','uncertain','pending') or (status='ready' and ordered_at > now()-interval '5 minutes'))) then
      return '{"duplicate":true}'::jsonb;
    end if;
    update bormex_shipping.labels set chosen=selected_rate,rates='[]',status='buying',ordered_at=now()
      where id=current_id returning * into item;
  elsif p_action='finish' then
    if item.status <> 'buying' or p_data->>'status' not in ('ready','failed','pending','uncertain') then return '{"invalid":true}'::jsonb; end if;
    update bormex_shipping.labels set status=p_data->>'status',shipment=nullif(p_data->>'shipmentId',''),
        tracking=nullif(p_data->>'tracking',''),label_url=nullif(p_data->>'labelUrl',''),message=nullif(p_data->>'message','')
      where id=current_id returning * into item;
  elsif p_action='refresh' then
    if item.shipment is null or item.shipment is distinct from p_data->>'shipmentId' or p_data->>'status' not in ('ready','pending','failed') then
      return '{"invalid":true}'::jsonb;
    end if;
    update bormex_shipping.labels set
      status=case when status='ready' and p_data->>'status'='pending' then status else p_data->>'status' end,
      tracking=coalesce(nullif(p_data->>'tracking',''),tracking),
      label_url=coalesce(nullif(p_data->>'labelUrl',''),label_url),message=nullif(p_data->>'message','')
      where id=current_id returning * into item;
  elsif p_action<>'get' or item.status='quoted' then
    return '{"missing":true}'::jsonb;
  end if;
  return jsonb_build_object('item',to_jsonb(item));
end;
$$;
revoke all on function public.bormex_shipping_ledger(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.bormex_shipping_ledger(text,text,jsonb) to service_role;
