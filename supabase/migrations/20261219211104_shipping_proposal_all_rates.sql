-- Keep the current ledger, quote revisions and purchase protections.
-- Proposal size follows the available services on the saved quote.
create or replace function public.bormex_shipping_ledger(p_chat text,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item bormex_shipping.labels%rowtype;
  selected_rate jsonb;
  selected_options jsonb;
  current_id uuid;
begin
  if not exists(select 1 from public.bormex_conversations where id=p_chat) then
    return '{"missing":true}'::jsonb;
  end if;
  if p_action='history' then
    return jsonb_build_object(
      'origin',(select draft->'from' from bormex_shipping.labels where status in ('pending','ready') order by ordered_at desc limit 1),
      'recipient',(select draft->'to' from bormex_shipping.labels where chat=p_chat and status in ('pending','ready') order by ordered_at desc limit 1),
      'quotes',coalesce((select jsonb_agg(to_jsonb(q) order by q.created_at desc) from (
        select id,created_at,refreshed_at,draft,rates,options,choice,revision
        from bormex_shipping.labels where chat=p_chat and status='quoted' order by created_at desc limit 100
      ) q),'[]'::jsonb),
      'items',coalesce((select jsonb_agg(to_jsonb(h) order by h.ordered_at desc) from (
        select id,ordered_at,status,chosen,tracking,label_url is not null as has_label,shipment is not null as can_refresh,
               case when status='failed' then draft end as retry_draft,
               draft->>'folio' as folio,draft#>>'{to,name}' as recipient_name,message
        from bormex_shipping.labels where chat=p_chat and ordered_at is not null order by ordered_at desc limit 100
      ) h),'[]'::jsonb));
  elsif p_action='quote' then
    insert into bormex_shipping.labels(chat,draft,quotation,rates) values(p_chat,p_data->'draft',p_data->>'quotationId',p_data->'rates')
      returning * into item;
    return jsonb_build_object('id',item.id,'item',to_jsonb(item));
  end if;
  current_id := (p_data->>'id')::uuid;
  if p_action='reserve' then
    -- Serialise even distinct quotes for the same package from two windows.
    perform pg_advisory_xact_lock(hashtextextended('shipping:'||p_chat,0));
  end if;
  select * into item from bormex_shipping.labels where id=current_id and chat=p_chat for update;
  if not found then return '{"missing":true}'::jsonb; end if;
  if p_action in ('proposal','choose','requote','read_quote') then
    if item.status <> 'quoted' or item.revision is distinct from (p_data->>'revision')::integer then
      return '{"stale":true}'::jsonb;
    end if;
    if p_action='proposal' then
      if jsonb_typeof(p_data->'rateIds') is distinct from 'array'
        then return '{"invalid":true}'::jsonb; end if;
      -- Empty clears the selection. Otherwise only allow available rates from
      -- this locked quote, in the order presented to the customer.
      if jsonb_array_length(p_data->'rateIds') > jsonb_array_length(item.rates)
         or exists (select 1 from jsonb_array_elements(p_data->'rateIds') x where jsonb_typeof(x)<>'string')
        then return '{"invalid":true}'::jsonb; end if;
      select coalesce(jsonb_agg(r.rate order by ids.position),'[]'::jsonb) into selected_options
        from jsonb_array_elements_text(p_data->'rateIds') with ordinality ids(id,position)
        join jsonb_array_elements(item.rates) r(rate) on r.rate->>'id'=ids.id;
      if jsonb_array_length(selected_options) <> jsonb_array_length(p_data->'rateIds')
         or (select count(distinct rate->>'id') from jsonb_array_elements(selected_options) rate) <> jsonb_array_length(p_data->'rateIds')
        then return '{"invalid":true}'::jsonb; end if;
      update bormex_shipping.labels set options=selected_options,revision=revision+1
        where id=current_id returning * into item;
    elsif p_action='choose' then
      select rate into selected_rate from jsonb_array_elements(item.rates) rate where rate->>'id'=p_data->>'rateId' limit 1;
      if selected_rate is null then return '{"invalid":true}'::jsonb; end if;
      update bormex_shipping.labels set choice=selected_rate,revision=revision+1
        where id=current_id returning * into item;
    elsif p_action='requote' then
      if jsonb_typeof(p_data->'rates') is distinct from 'array' or jsonb_array_length(p_data->'rates')=0
        then return '{"invalid":true}'::jsonb; end if;
      update bormex_shipping.labels set rates=p_data->'rates',quotation=p_data->>'quotationId',
        refreshed_at=now(),revision=revision+1 where id=current_id returning * into item;
    end if;
  elsif p_action='reserve' then
    if item.status <> 'quoted' then return jsonb_build_object('existing',true,'item',to_jsonb(item)); end if;
    if item.revision <> coalesce((p_data->>'revision')::integer,0) then return '{"stale":true}'::jsonb; end if;
    if coalesce(item.refreshed_at,item.created_at) <= now()-interval '24 hours' then return '{"expired":true}'::jsonb; end if;
    select rate into selected_rate from jsonb_array_elements(item.rates) rate
       where rate->>'id'=p_data->>'rateId' and rate->'amount'=p_data->'amount' and rate->>'currency'='MXN' limit 1;
    if selected_rate is null then return '{"invalid":true}'::jsonb; end if;
    -- An older tab still displays "sin protección". Require affirmative
    -- confirmation of the protected quote and its declared value as well.
    if coalesce(item.draft#>'{parcel,insured}','false') is distinct from coalesce(selected_rate->'insured','false')
      or coalesce(item.draft#>'{parcel,insured}','false') is distinct from coalesce(p_data->'insured','false')
      or (item.draft#>'{parcel,insured}'='true' and (
          jsonb_typeof(selected_rate->'protectionAmount') is distinct from 'number'
          or jsonb_typeof(item.draft#>'{parcel,declaredValue}') is distinct from 'number'
          or selected_rate->'declaredValue' is distinct from item.draft#>'{parcel,declaredValue}'
          or p_data->'declaredValue' is distinct from item.draft#>'{parcel,declaredValue}')) then
      return '{"protectionChanged":true}'::jsonb;
    end if;
    if exists(select 1 from bormex_shipping.labels where chat=p_chat and id<>current_id
       and (draft#-'{parcel,insured}'#-'{parcel,declaredValue}') =
           (item.draft#-'{parcel,insured}'#-'{parcel,declaredValue}') and (status in ('buying','uncertain','pending') or (status='ready' and ordered_at > now()-interval '5 minutes'))) then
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
