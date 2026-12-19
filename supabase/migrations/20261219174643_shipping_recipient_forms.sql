-- Only the server receives a hash of the private single-use link.
-- The address never becomes message text or a public conversation field.
set local lock_timeout = '2s';
create table bormex_shipping.recipient_forms (
  id uuid primary key,
  chat text not null references public.bormex_conversations(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '72 hours',
  submitted_at timestamptz,
  address jsonb,
  constraint form_complete check ((submitted_at is null) = (address is null))
);
create unique index shipping_pending_form on bormex_shipping.recipient_forms(chat) where submitted_at is null;
create index shipping_forms_by_chat on bormex_shipping.recipient_forms(chat,submitted_at desc);
create index shipping_forms_expiry on bormex_shipping.recipient_forms(expires_at);
alter table bormex_shipping.recipient_forms enable row level security;
revoke all on bormex_shipping.recipient_forms from public,anon,authenticated;
grant select,insert,update,delete on bormex_shipping.recipient_forms to service_role;

create function public.bormex_shipping_form(p_action text,p_chat text default null,p_id uuid default null,
    p_hash text default null,p_address jsonb default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item bormex_shipping.recipient_forms%rowtype;
begin
  if p_action in ('status','submit') then
    -- Public requests never supply a conversation, previous answers or a target ID.
    if p_chat is not null or p_id is not null or p_hash is null then return '{"gone":true}'; end if;
    select * into item from bormex_shipping.recipient_forms where token_hash=p_hash for update;
    if not found or item.expires_at<=clock_timestamp() then return '{"gone":true}'; end if;
    if item.submitted_at is not null then
      if p_action='submit' then return '{"used":true}'; end if;
      return '{"status":"submitted"}';
    end if;
    if p_action='status' then
      return jsonb_build_object('status','pending','expiresAt',item.expires_at);
    end if;
    if jsonb_typeof(p_address) is distinct from 'object' or exists(
      select 1 from unnest(array['name','street','postalCode','colony','city','state','phone','email','reference']) k
      where jsonb_typeof(p_address->k) is distinct from 'string' or trim(p_address->>k)=''
    ) or (p_address->>'postalCode') !~ '^[0-9]{5}$' or (p_address->>'phone') !~ '^[0-9]{10}$'
      then return '{"invalid":true}'; end if;
    update bormex_shipping.recipient_forms set submitted_at=clock_timestamp(),address=p_address
      where id=item.id returning * into item;
    -- A CRM indicator, never a WhatsApp event. It cannot open a messaging
    -- window, alter the previous message or affect unread/reply counters.
    update public.bormex_conversations set data=data||jsonb_build_object(
      'shippingFormAt',item.submitted_at,'updatedAt',clock_timestamp()) where id=item.chat;
    return '{"status":"submitted"}';
  end if;
  if p_chat is null or not exists(select from public.bormex_conversations where id=p_chat) then
    return '{"missing":true}';
  end if;
  if p_action='link' then
    perform pg_advisory_xact_lock(hashtextextended('shipping-form:'||p_chat,0));
    delete from bormex_shipping.recipient_forms where chat=p_chat and submitted_at is null and expires_at<=now();
    -- Remove old responses independently of the immutable quotes and purchases.
    delete from bormex_shipping.recipient_forms where expires_at<now()-interval '30 days';
    insert into bormex_shipping.recipient_forms(id,chat,token_hash) values(p_id,p_chat,p_hash)
      on conflict (chat) where submitted_at is null do nothing;
    select * into item from bormex_shipping.recipient_forms where chat=p_chat and submitted_at is null;
    if not found then return '{"changed":true}'; end if;
    return jsonb_build_object('id',item.id,'expiresAt',item.expires_at,'hash',item.token_hash);
  elsif p_action='cancel' then
    delete from bormex_shipping.recipient_forms where chat=p_chat and id=p_id and submitted_at is null;
    if not found then return '{"changed":true}'; end if;
  elsif p_action='seen' then
    update public.bormex_conversations c set data=(c.data-'shippingFormAt')||jsonb_build_object('updatedAt',clock_timestamp())
    from bormex_shipping.recipient_forms f where f.chat=p_chat and f.id=p_id and c.id=p_chat
      and f.submitted_at is not null and c.data->'shippingFormAt'=to_jsonb(f.submitted_at);
  elsif p_action<>'read' then
    raise exception 'Invalid form operation';
  end if;
  return jsonb_build_object(
    'pending',(select jsonb_build_object('id',id,'expiresAt',expires_at) from bormex_shipping.recipient_forms
      where chat=p_chat and submitted_at is null and expires_at>now()),
    'latest',(select jsonb_build_object('id',id,'submittedAt',submitted_at,'address',address)
      from bormex_shipping.recipient_forms where chat=p_chat and submitted_at>now()-interval '30 days'
      order by submitted_at desc limit 1));
end;
$$;
revoke all on function public.bormex_shipping_form(text,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.bormex_shipping_form(text,text,uuid,text,jsonb) to service_role;

-- Preserve the ledger and its locking order. Changing protection alone
-- does not create a different physical package.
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
      if jsonb_typeof(p_data->'rateIds') is distinct from 'array' or jsonb_array_length(p_data->'rateIds')>3
        then return '{"invalid":true}'::jsonb; end if;
      -- Preserve the numbering shown in the customer's message. The server
      -- resolves every selection, accepting neither prices nor foreign IDs.
      select coalesce(jsonb_agg(r.rate order by ids.position),'[]'::jsonb) into selected_options
        from jsonb_array_elements_text(p_data->'rateIds') with ordinality ids(id,position)
        join lateral (
          select rate from jsonb_array_elements(item.rates) rate where rate->>'id'=ids.id limit 1
        ) r on true;
      if (select count(distinct rate->>'id') from jsonb_array_elements(selected_options) rate) <> jsonb_array_length(p_data->'rateIds')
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
