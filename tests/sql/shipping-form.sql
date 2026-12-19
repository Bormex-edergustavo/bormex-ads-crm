-- No provider calls, only random test chats and transaction-local addresses.
begin;
set local role service_role;
do $$
declare
  c text := 'qa-form-'||gen_random_uuid();
  c2 text := c||'-other';
  fid uuid := gen_random_uuid();
  link text := replace(fid::text,'-','')||replace(gen_random_uuid()::text,'-','');
  other text := reverse(link);
  a jsonb := '{"name":"Prueba","phone":"5500000001","email":"qa@example.org","street":"Sur 1","postalCode":"06000","state":"Ciudad de México","city":"Cuauhtémoc","colony":"Centro","reference":"Local azul","interior":"B"}';
  r jsonb;
  row_data jsonb;
begin
  if has_function_privilege('anon','public.bormex_shipping_form(text,text,uuid,text,jsonb)','execute')
    or has_function_privilege('authenticated','public.bormex_shipping_form(text,text,uuid,text,jsonb)','execute')
    then raise exception 'private only'; end if;
  insert into public.bormex_conversations(id,data) select k,jsonb_build_object('id',k,'channel','whatsapp','unread',2,'lastMessage','prueba') from unnest(array[c,c2]) k;
  r:=public.bormex_shipping_form('link',c,fid,link);
  if r->>'hash' is distinct from link or r->>'id'<>fid::text then raise exception 'link'; end if;
  if public.bormex_shipping_form('link',c,gen_random_uuid(),other) is distinct from r then raise exception 'duplicate link'; end if;
  if public.bormex_shipping_form('cancel',c2,fid) <> '{"changed":true}' then raise exception 'cancel wrong chat'; end if;
  if public.bormex_shipping_form('submit',c2,null,link,a) <> '{"gone":true}' then raise exception 'retarget'; end if;
  if public.bormex_shipping_form('submit',null,null,other,a) <> '{"gone":true}' then raise exception 'bad token'; end if;
  if public.bormex_shipping_form('submit',null,null,link,a-'reference') <> '{"invalid":true}' then raise exception 'missing'; end if;
  if public.bormex_shipping_form('status',null,null,link)->>'status' <> 'pending' then raise exception 'incomplete consumed'; end if;
  if public.bormex_shipping_form('submit',null,null,link,a) <> '{"status":"submitted"}' then raise exception 'submit'; end if;
  if public.bormex_shipping_form('submit',null,null,link,a||'{"name":"Otro"}') <> '{"used":true}' then raise exception 'replay'; end if;
  if public.bormex_shipping_form('status',null,null,link) <> '{"status":"submitted"}' then raise exception 'status exposes data'; end if;
  if public.bormex_shipping_form('read',c2) <> '{"pending":null,"latest":null}' then raise exception 'chat isolation'; end if;
  if public.bormex_shipping_form('read',c)#>'{latest,address}' is distinct from a then raise exception 'data'; end if;
  select data into row_data from public.bormex_conversations where id=c;
  if not row_data ? 'shippingFormAt' or not (row_data @> '{"lastMessage":"prueba","unread":2}')
    or row_data::text like '%example.org%' then raise exception 'unsafe chat notification'; end if;
  perform public.bormex_shipping_form('seen',c,fid);
  if (select data ? 'shippingFormAt' from public.bormex_conversations where id=c) then raise exception 'seen'; end if;
  fid:=gen_random_uuid();
  perform public.bormex_shipping_form('link',c,fid,other);
  update bormex_shipping.recipient_forms set expires_at=now()-interval '1 minute' where id=fid;
  if public.bormex_shipping_form('submit',null,null,other,a) <> '{"gone":true}' then raise exception 'expiry'; end if;
  fid:=gen_random_uuid();
  perform public.bormex_shipping_form('link',c,fid,other);
  perform public.bormex_shipping_form('cancel',c,fid);
  if public.bormex_shipping_form('status',null,null,other) <> '{"gone":true}' then raise exception 'not cancelled'; end if;
end;
$$;
select true as forms_passed;
rollback;
