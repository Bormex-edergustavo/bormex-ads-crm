-- Reprice an existing quote without creating a second purchasable record.
-- Keep the original proposal, addresses, parcel identifiers and folio intact.
create or replace function public.bormex_shipping_coverage(p_chat text, p_data jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item bormex_shipping.labels%rowtype;
  selected jsonb;
  updated_parcel jsonb;
  insured boolean;
begin
  select * into item from bormex_shipping.labels
    where id=(p_data->>'id')::uuid and chat=p_chat for update;
  if not found then return '{"missing":true}'::jsonb; end if;
  if item.status <> 'quoted' or item.revision is distinct from (p_data->>'revision')::integer then
    return '{"stale":true}'::jsonb;
  end if;
  if item.choice->>'id' is null or jsonb_typeof(p_data->'insured') is distinct from 'boolean'
    or jsonb_typeof(p_data->'rates') is distinct from 'array' or nullif(p_data->>'quotationId','') is null
    or not exists (select 1 from jsonb_array_elements(item.rates) r where r=item.choice)
    then return '{"invalid":true}'::jsonb; end if;
  insured := (p_data->>'insured')::boolean;
  updated_parcel := (item.draft->'parcel') - 'insured' - 'declaredValue';
  if insured then
    if jsonb_typeof(p_data->'declaredValue') is distinct from 'number'
      or (p_data->>'declaredValue')::numeric <= 0
      or round((p_data->>'declaredValue')::numeric,2) <> (p_data->>'declaredValue')::numeric
      then return '{"invalid":true}'::jsonb; end if;
    updated_parcel := updated_parcel || jsonb_build_object('insured',true,'declaredValue',p_data->'declaredValue');
  end if;
  -- The provider may return different service IDs. Do not guess on duplicates.
  select r into selected from jsonb_array_elements(p_data->'rates') r
    where r->>'id'=p_data->>'rateId' and r->>'carrier'=item.choice->>'carrier'
      and r->>'service'=item.choice->>'service' and r->>'currency'='MXN';
  if selected is null or (select count(*) from jsonb_array_elements(p_data->'rates') r
      where r->>'carrier'=item.choice->>'carrier' and r->>'service'=item.choice->>'service'
        and r->>'currency'='MXN') <> 1
    or exists (select 1 from jsonb_array_elements(p_data->'rates') r
      where coalesce(r->'insured','false'::jsonb) is distinct from p_data->'insured'
        or (insured and (r->'declaredValue' is distinct from p_data->'declaredValue'
          or jsonb_typeof(r->'protectionAmount') is distinct from 'number')))
    then return '{"invalid":true}'::jsonb; end if;
  update bormex_shipping.labels set draft=jsonb_set(draft,'{parcel}',updated_parcel),
    quotation=p_data->>'quotationId',rates=p_data->'rates',choice=selected,
    refreshed_at=now(),revision=revision+1 where id=item.id returning * into item;
  return jsonb_build_object('item',to_jsonb(item));
end $$;
revoke all on function public.bormex_shipping_coverage(text,jsonb) from public, anon, authenticated;
grant execute on function public.bormex_shipping_coverage(text,jsonb) to service_role;
