-- Transactional regression check: no external provider or messages.
begin;
set local role service_role;
do $$
declare
  a text := 'qa-shipping-' || gen_random_uuid();
  b text := 'qa-shipping-' || gen_random_uuid();
  data jsonb := '{"draft":{"from":{"name":"Demo"},"to":{"name":"Prueba","postalCode":"06000"},"parcel":{"weight":2}},
      "rates":[{"id":"a","amount":125.50,"currency":"MXN"},{"id":"b","amount":145,"currency":"MXN"},
               {"id":"c","amount":160,"currency":"MXN"},{"id":"d","amount":175,"currency":"MXN"}],"quotationId":"qa-original"}';
  q jsonb;
  result jsonb;
  opts jsonb;
  next_rates jsonb := '{"rates":[{"id":"e","amount":180,"currency":"MXN"}],"quotationId":"qa-new"}';
  test_id uuid;
begin
  assert not has_function_privilege('anon','public.bormex_shipping_ledger(text,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','public.bormex_shipping_ledger(text,text,jsonb)','execute');
  assert not has_schema_privilege('anon','bormex_shipping','usage');
  assert not has_table_privilege('authenticated','bormex_shipping.labels','select');
  insert into public.bormex_conversations(id,data)
    select x,jsonb_build_object('id',x,'name','QA','channel','whatsapp') from unnest(array[a,b]) x;
  test_id:=(public.bormex_shipping_ledger(a,'quote',data)->>'id')::uuid;
  q:=jsonb_build_object('id',test_id,'revision',0);
  opts:=q||'{"rateIds":["c","a","b"]}';
  assert public.bormex_shipping_ledger(b,'proposal',opts) ? 'missing';
  assert public.bormex_shipping_ledger(b,'read_quote',q) ? 'missing';
  assert public.bormex_shipping_ledger(a,'proposal',q||'{"rateIds":["a","a"]}') ? 'invalid';
  assert public.bormex_shipping_ledger(a,'proposal',q||'{"rateIds":["a","x"]}') ? 'invalid';
  assert public.bormex_shipping_ledger(a,'proposal',q||'{"rateIds":["a","b","c","d"]}') ? 'invalid';
  result:=public.bormex_shipping_ledger(a,'proposal',opts);
  assert result#>>'{item,options,0,id}'='c' and result#>>'{item,options,2,id}'='b';
  assert public.bormex_shipping_ledger(a,'proposal',opts) ? 'stale';
  assert public.bormex_shipping_ledger(a,'choose',q||'{"revision":1,"rateId":"b"}')#>>'{item,choice,id}'='b';
  update bormex_shipping.labels set created_at=now()-interval '8 days' where id=test_id;
  perform public.bormex_shipping_ledger(b,'quote',data);
  result:=public.bormex_shipping_ledger(a,'history');
  assert jsonb_array_length(result->'quotes')=1 and result#>>'{quotes,0,id}'=test_id::text;
  assert result#>>'{quotes,0,draft,to,postalCode}'='06000';
  assert result#>>'{quotes,0,choice,id}'='b';
  assert not (result#>'{quotes,0}' ?| array['label_url','shipment','quotation','chat']);
  q:=q||'{"revision":2}';
  assert public.bormex_shipping_ledger(a,'reserve',q||'{"amount":145,"rateId":"b"}') ? 'expired';
  assert public.bormex_shipping_ledger(a,'requote',q||'{"rates":[]}') ? 'invalid';
  result:=public.bormex_shipping_ledger(a,'requote',q||next_rates);
  assert result#>>'{item,rates,0,id}'='e' and result#>>'{item,options,1,id}'='a';
  assert result#>>'{item,choice,amount}'='145' and result#>'{item,draft}'=data->'draft';
  assert public.bormex_shipping_ledger(a,'requote',q||next_rates) ? 'stale';
  q:=q||'{"revision":3,"rateId":"e","amount":180}';
  assert public.bormex_shipping_ledger(a,'reserve',q||'{"amount":145}') ? 'invalid';
  assert public.bormex_shipping_ledger(a,'reserve',q||'{"rateId":"b","amount":145}') ? 'invalid';
  assert public.bormex_shipping_ledger(a,'reserve',q)#>>'{item,status}'='buying';
  assert public.bormex_shipping_ledger(a,'reserve',q) ? 'existing';
  assert public.bormex_shipping_ledger(a,'requote',q||next_rates) ? 'stale';
  assert public.bormex_shipping_ledger(a,'finish',q||'{"status":"failed"}')#>>'{item,status}'='failed';
  result:=public.bormex_shipping_ledger(a,'history');
  assert jsonb_array_length(result->'quotes')=0;
  assert result#>'{items,0,retry_draft}'=data->'draft';
  -- A stored protected tariff must never be confirmed from an older,
  -- unprotected UI. Changing protection must not bypass duplicate checks.
  data:=jsonb_set(data,'{draft,parcel}', '{"weight":2,"insured":true,"declaredValue":2500}');
  data:=jsonb_set(data,'{rates}', '[{"id":"ins","amount":180,"currency":"MXN","insured":true,"declaredValue":2500,"protectionAmount":25}]');
  test_id:=(public.bormex_shipping_ledger(b,'quote',data)->>'id')::uuid;
  q:=jsonb_build_object('id',test_id,'revision',0,'rateId','ins','amount',180);
  assert public.bormex_shipping_ledger(b,'reserve',q) ? 'protectionChanged';
  assert public.bormex_shipping_ledger(b,'reserve',q||'{"insured":true,"declaredValue":2400}') ? 'protectionChanged';
  assert public.bormex_shipping_ledger(b,'reserve',q||'{"insured":true,"declaredValue":2500}')#>>'{item,status}'='buying';
  q:=jsonb_build_object('id',(public.bormex_shipping_ledger(b,'history')#>>'{quotes,0,id}'),'revision',0,'rateId','b','amount',145);
  assert public.bormex_shipping_ledger(b,'reserve',q) ? 'duplicate';
end
$$;
select 'ok' as saved_quotes;
rollback;
