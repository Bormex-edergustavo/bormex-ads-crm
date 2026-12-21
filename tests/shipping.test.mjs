import test from 'node:test';
import assert from 'node:assert/strict';
import {shippingRoute} from '../supabase/functions/bormex-crm/shipping.mjs';

const id = 'd334b755-4a6c-4abe-8dd2-c685713e1683';
const from = {name:'Origen',company:'Bormex',phone:'2200000000',email:'office@example.org',street:'Calle 1',postalCode:'72000',state:'Puebla',city:'Puebla',colony:'Centro',reference:'Portón gris'};
const to = {...from,name:'Destino',company:'',postalCode:'06000',reference:''};
const parcel = {length:30,width:20,height:15,weight:1.5,consignmentNote:'53102400',packageType:'4G'};
const draft = {from,to,parcel,folio:'BM-test'};
const rate = {id:'rate1',amount:219.84,currency:'MXN',carrier:'Test',service:'Estándar'};
const buy = {quoteId:id,rateId:rate.id,amount:rate.amount,confirm:true,balanceCheckedAt:new Date().toISOString()};
const credentials = {clientId:'test-id',clientSecret:'fake-credential'};
const browser = {deviceToken:'ab'.repeat(32)};
const otherBrowser = {deviceToken:'cd'.repeat(32)};
const legacy = {PANEL_PASSWORD:'test'};

// In-memory device RPC. Keep the key out of the approval list, just as in
// production. Only the admin can turn a pending request into a grant.
function deviceRegistry() {
  const rows=new Map();
  let seq=0;
  return ({p_action,p_hash,p_id}) => {
    const now=new Date().toISOString();
    if(p_action==='check')return {approved:rows.get(p_hash)?.approved===true,canBuy:rows.get(p_hash)?.canBuy===true};
    if(p_action==='request'){
      if(!rows.has(p_hash)){
        seq++;
        rows.set(p_hash,{id:'00000000-0000-4000-8000-'+String(seq).padStart(12,'0'),
          code:String(12345677+seq),createdAt:now,approved:false,approvedAt:null});
      }
      const row=rows.get(p_hash);
      if(row.approved)return {approved:true,canBuy:row.canBuy===true};
      return {approved:false,code:row.code,expiresAt:new Date(Date.parse(row.createdAt)+15*60000).toISOString()};
    }
    if(p_action==='grant-buy'||p_action==='revoke-buy'){
      const row=[...rows.values()].find(d=>d.id===p_id);
      if(!row?.approved || !!row.canBuy===(p_action==='grant-buy'))return {stale:true};
      row.canBuy=p_action==='grant-buy';
    } else if(p_action==='approve-device'||p_action==='revoke-device'){
      const entry=[...rows].find(([,row])=>row.id===p_id);
      if(!entry||(p_action==='approve-device'&&entry[1].approved))return {stale:true};
      if(p_action==='approve-device') Object.assign(entry[1],{approved:true,approvedAt:now});
      else rows.delete(entry[0]);
    } else if(p_action!=='devices')throw new Error('Unexpected device RPC');
    return {devices:[...rows.values()]};
  };
}

function fixture({linked=true,fail,denied,env={PANEL_PASSWORD:'test',SALES_PANEL_PASSWORD:'test-sales'}}={}) {
  let account=linked?credentials:null, row, purchases=0, verified=0;
  const devices=deviceRegistry(),calls=[],orders=[];
  const db=async (url,opts) => {
    const params=JSON.parse(opts.body);
    calls.push({url,params});
    const ok = v => Response.json(v);
    if(url==='/rest/v1/rpc/bormex_shipping_device'){
      if(fail==='device')return new Response('private-internal',{status:503});
      if(fail==='device-full'&&params.p_action==='request')return ok({full:true});
      return ok(devices(params));
    }
    if(url==='/rest/v1/rpc/bormex_shipping_device_reserve'){
      if(!devices({p_hash:params.p_hash,p_action:'check'}).canBuy)return ok({purchaseDenied:true});
      params.p_action='reserve';
    }
    const {p_mode,p_credentials,p_action,p_chat,p_data:p}=params;
    if(p_mode) {
      if(p_mode==='link') account=p_credentials;
      return ok(p_mode==='read'?account:{configured:!!account});
    }
    if(p_action==='history')return ok({items:row?.ordered_at&&row.chat===p_chat?[row]:[],
      quotes:row?.status==='quoted'&&row.chat===p_chat?[row]:[]});
    if(p_action==='quote') {
      row={id,chat:p_chat,draft:p.draft,status:'quoted',rates:p.rates,options:[],choice:null,
        created_at:new Date().toISOString(),revision:0,quotation:'private-provider-reference'};
      return ok({id,item:row});
    }
    if(row?.chat!==p_chat||row.id!==p.id)return ok({missing:true});
    if(url==='/rest/v1/rpc/bormex_shipping_coverage'){
      if(fail==='coverage')return new Response('private-internal',{status:503});
      if(row.status!=='quoted'||row.revision!==p.revision)return ok({stale:true});
      const choice=p.rates.find(r=>r.id===p.rateId);
      if(!choice||!row.choice||!p.quotationId)return ok({invalid:true});
      const nextParcel={...row.draft.parcel};
      delete nextParcel.insured;
      delete nextParcel.declaredValue;
      if(p.insured)Object.assign(nextParcel,{insured:true,declaredValue:p.declaredValue});
      row.draft.parcel=nextParcel;
      Object.assign(row,{choice,rates:p.rates,quotation:p.quotationId,refreshed_at:new Date().toISOString()});
      row.revision++;
      return ok({item:row});
    }
    if(p_action==='get' && row.status==='quoted')return ok({missing:true});
    if(['proposal','choose','read_quote','requote'].includes(p_action)){
      if(row.revision!==p.revision||row.status!=='quoted')return ok({stale:true});
      if(p_action==='proposal') {
        const options=p.rateIds.map(id=>row.rates.find(x=>x.id===id));
        if(options.some(x=>!x))return ok({invalid:true});
        row.options=options;
      }
      if(p_action==='choose'){
        const chosen=row.rates.find(x=>x.id===p.rateId);
        if(!chosen)return ok({invalid:true});
        row.choice=chosen;
      }
      if(p_action==='requote')Object.assign(row,{rates:p.rates,refreshed_at:new Date().toISOString()});
      if(p_action!=='read_quote')row.revision++;
    }
    if (p_action==='reserve') {
      if(row.status!=='quoted')return ok({existing:true,item:row});
      if(row.revision!==p.revision)return ok({stale:true});
      const chosen=row.rates.find(r=>r.id===p.rateId&&r.amount===p.amount&&r.currency==='MXN');
      if(!chosen)return ok({invalid:true});
      const saved=row.draft.parcel;
      if(!!saved.insured!==!!p.insured||!!saved.insured!==!!chosen.insured||
        (saved.insured&&(saved.declaredValue!==p.declaredValue||saved.declaredValue!==chosen.declaredValue||
          !Number.isFinite(chosen.protectionAmount))))return ok({protectionChanged:true});
      Object.assign(row,{status:'buying',chosen,ordered_at:new Date().toISOString()});
    }
    if(['refresh','finish'].includes(p_action)) {
      if(fail==='finish') throw new Error('private-internal');
      Object.assign(row,{status:p.status,shipment:p.shipmentId,label_url:p.labelUrl,tracking:p.tracking,message:p.message});
    }
    return ok({item:row});
  };
  const sky = {
    async balance(){return 2000;},
    async verify(){ verified++; if(denied)throw new Error("Credenciales rechazadas."); },
    async quote(){return {rates:[rate],quotationId:'external-quote'};},
    async buy(original,r) {
      purchases++;
      orders.push({draft:original,rateId:r});
      assert.equal(original.to.name,to.name);
      assert.equal(original.to.company,to.name);
      assert.equal(original.extra,undefined);
      assert.equal(r,row.chosen.id);
      if(fail==='timeout')throw new Error('private-internal');
      if(fail==='rejected')throw Object.assign(new Error('Saldo insuficiente'),{definitive:true});
      return {shipmentId:'private-id',status:'pending'};
    },
    async refresh(shipmentId){assert.equal(shipmentId,'private-id');return {shipmentId,status:'ready',tracking:'track',labelUrl:'https://app.skydropx.com/private-pdf'};},
    async download(url){assert.equal(url,'https://app.skydropx.com/private-pdf');return new TextEncoder().encode('%PDF-1.7 test %%EOF');},
    async catalog(){return [{code:'4G',name:'Caja'}];},
    async origins(){return [from];},
  };
  async function call(action,body={},role='ads',chat='a') {
    const req=new Request('https://example.org/api/shipping',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({conversationId:chat,action,...body})});
    const res=await shippingRoute(req,role,{db,env:k=>env[k],findChat:async id=>id==='missing'?null:{id},provider:()=>sky});
    assert.match(res.headers.get('cache-control'),/no-store/);
    if(res.headers.get('content-type')==='application/pdf')return {status:res.status,pdf:await res.text()};
    const data=await res.json();
    assert.doesNotMatch(JSON.stringify(data),/fake-credential|private-|label_url|clientSecret|clientId/);
    return {status:res.status,...data};
  }
  return {call,sky,calls,orders,get purchases(){return purchases;}, get verified(){return verified;}};
}
test('Only an authenticated administrator can link the account. Sales without a device grant cannot spend.',async()=>{
  const f=fixture({linked:false});
  assert.equal((await f.call('overview',{},'guest')).status,403);
  assert.equal((await fixture({env:{}}).call('overview')).status,403);
  assert.equal((await fixture({env:{PANEL_PASSWORD:'test'}}).call('overview',{},'sales')).status,403);
  assert.equal((await f.call('connect',credentials,'sales')).status,403);
  assert.equal((await f.call('overview')).canConfigure,true);
  assert.equal((await f.call('quote',{draft})).status,409);
  assert.equal((await f.call('connect',credentials)).configured,true);
  assert.equal((await f.call('connect',credentials)).status,409);
  assert.equal(f.verified,1);
  assert.equal((await f.call('overview',{},'sales')).canBuy,false);
  assert.equal((await f.call('quote',{draft},'sales')).quoteId,id);
  assert.equal((await f.call('buy',buy,'sales')).status,403);
  assert.equal(f.purchases,0);
});

test('Fallback Sales requires a valid browser token; guest access and malformed tokens never register a device',async()=>{
  const f=fixture({env:legacy});
  for(const deviceToken of [undefined,null,'',browser.deviceToken.slice(1),browser.deviceToken+'0',
    browser.deviceToken.toUpperCase(),'g'.repeat(64),[browser.deviceToken],12345678]){
    assert.equal((await f.call('overview',{deviceToken},'sales')).status,403);
  }
  assert.equal((await f.call('overview',browser,'guest')).status,403);
  assert.equal((await fixture({env:{}}).call('overview',browser,'sales')).status,403);
  assert.equal(f.calls.length,0);
});

test('Pending browser receives only its activation code, never addresses, history, or connection details',async()=>{
  const f=fixture({env:legacy});
  assert.equal((await f.call('overview')).canManageDevices,true);
  await f.call('quote',{draft});
  f.calls.length=0;
  const pending=await f.call('overview',browser,'sales');
  assert.equal(pending.status,200);
  assert.equal(pending.activation.code,'12345678');
  assert.ok(Date.parse(pending.activation.expiresAt)>Date.now());
  for(const key of ['configured','canBuy','canConfigure'])assert.equal(pending[key],false);
  for(const key of ['shipments','quotes'])assert.deepEqual(pending[key],[]);
  assert.equal(pending.origin??null,null);
  assert.equal(pending.recipient??null,null);
  assert.equal(f.calls.length,1);
  const {url,params}=f.calls[0];
  assert.equal(url,'/rest/v1/rpc/bormex_shipping_device');
  assert.match(params.p_hash,/^[0-9a-f]{64}$/);
  assert.notEqual(params.p_hash,browser.deviceToken);
  assert.deepEqual(params,{p_action:'request',p_hash:params.p_hash,p_id:null});
  assert.deepEqual((await f.call('overview',browser,'sales')).activation,pending.activation);
  const list=await f.call('devices');
  assert.equal(list.status,200);
  assert.equal(list.devices.length,1);
  assert.equal(list.devices[0].approved,false);
  assert.equal(list.devices[0].code,pending.activation.code);
  assert.equal(Date.parse(pending.activation.expiresAt)-Date.parse(list.devices[0].createdAt),15*60000);
  assert.doesNotMatch(JSON.stringify({pending,list}),/[0-9a-f]{64}/);
  assert.deepEqual(f.calls.at(-1).params,{p_action:'devices',p_hash:null,p_id:null});
  assert.equal((await f.call('approve-device',{deviceId:pending.activation.code})).status,400);
});

async function assertRestricted(f,device) {
  const operations={
    origins:{},catalog:{kind:'package',query:'caja'},quote:{draft},
    proposal:{quoteId:id,revision:0,rateIds:[rate.id]},choose:{quoteId:id,revision:0,rateId:rate.id},
    requote:{quoteId:id,revision:0},coverage:{quoteId:id,revision:0,insured:false},refresh:{id},label:{id}
  };
  const before=f.calls.length;
  for(const [action,body] of Object.entries(operations)){
    const res=await f.call(action,{...body,...device,approved:true,canBuy:true},'sales');
    assert.equal(res.status,403,action);
  }
  const checks=f.calls.slice(before);
  assert.equal(checks.length,Object.keys(operations).length);
  for(const {url,params} of checks){
    assert.equal(url,'/rest/v1/rpc/bormex_shipping_device');
    assert.deepEqual(params,{p_action:'check',p_hash:checks[0].params.p_hash,p_id:null});
  }
}

test('Approval applies to one browser only. Sales can quote and read the chat PDF until revoked',async()=>{
  const f=fixture({env:legacy});
  const pending=await f.call('overview',browser,'sales');
  const [request]=(await f.call('devices')).devices;
  const deviceId=request.id;
  const adminActions={devices:{},'approve-device':{deviceId},'revoke-device':{deviceId},'grant-buy':{deviceId},'revoke-buy':{deviceId},connect:credentials,buy,balance:{}};
  async function denyAdmin() {
    for(const [action,body] of Object.entries(adminActions)){
      assert.equal((await f.call(action,{...browser,...body},'sales')).status,403,action);
    }
  }
  await denyAdmin();
  await assertRestricted(f,browser);
  const approved=await f.call('approve-device',{deviceId});
  assert.deepEqual(f.calls.at(-1).params,{p_action:'approve-device',p_hash:null,p_id:deviceId});
  assert.equal(approved.devices[0].approved,true);
  assert.ok(approved.devices[0].approvedAt);
  assert.doesNotMatch(JSON.stringify(approved),/[0-9a-f]{64}/);
  assert.equal((await f.call('approve-device',{deviceId})).status,409);
  const active=await f.call('overview',browser,'sales');
  assert.equal(active.configured,true);
  assert.equal(active.canBuy,false);
  assert.equal(active.canConfigure,false);
  assert.equal(active.canManageDevices,false);
  assert.ok(!active.activation);
  assert.deepEqual((await f.call('origins',browser,'sales')).origins,[from]);
  assert.equal((await f.call('quote',{...browser,draft},'sales')).quoteId,id);
  assert.equal((await f.call('overview',browser,'sales')).quotes[0].quoteId,id);
  await denyAdmin();
  assert.equal(f.purchases,0);
  assert.equal((await f.call('buy',buy)).shipment.status,'pending');
  assert.equal((await f.call('refresh',{...browser,id},'sales')).shipment.status,'ready');
  assert.equal((await f.call('label',{...browser,id},'sales')).pdf,'%PDF-1.7 test %%EOF');
  assert.equal((await f.call('label',{...browser,id},'sales','b')).status,404);
  const second=await f.call('overview',otherBrowser,'sales');
  assert.notEqual(second.activation.code,pending.activation.code);
  assert.deepEqual(second.shipments,[]);
  await assertRestricted(f,otherBrowser);
  const revoked=await f.call('revoke-device',{deviceId});
  assert.equal(revoked.status,200);
  assert.deepEqual(f.calls.at(-1).params,{p_action:'revoke-device',p_hash:null,p_id:deviceId});
  assert.ok(!revoked.devices.some(row=>row.id===deviceId));
  assert.equal((await f.call('revoke-device',{deviceId})).status,409);
  await assertRestricted(f,browser);
  await denyAdmin();
  const again=await f.call('overview',browser,'sales');
  assert.ok(again.activation);
  assert.deepEqual(again.shipments,[]);
  assert.equal(f.purchases,1);
  assert.ok(!JSON.stringify(f.calls).includes(browser.deviceToken));
});

test('Device registry errors deny fallback Sales but never block configured Sales or administrators',async()=>{
  const full=fixture({env:legacy,fail:'device-full'});
  assert.equal((await full.call('overview',browser,'sales')).status,429);
  assert.equal(full.calls.length,1);
  const f=fixture({env:legacy,fail:'device'});
  assert.equal((await f.call('overview',browser,'sales')).status,503);
  assert.equal((await f.call('label',{...browser,id},'sales')).status,503);
  assert.equal((await f.call('overview')).canBuy,true);
  const configured=fixture({fail:'device'});
  assert.equal((await configured.call('overview',{},'sales')).configured,true);
  assert.equal((await configured.call('quote',{...browser,draft},'sales')).quoteId,id);
  assert.equal((await configured.call('devices',{},'sales')).status,403);
  assert.ok(!configured.calls.some(c=>c.url.endsWith('shipping_device')));
});

test('Invalid credentials cannot replace a connection or reach the response',async()=>{
  const f=fixture({linked:false,denied:true});
  assert.equal((await f.call('connect',credentials)).status,502);
  assert.equal((await f.call('overview')).configured,false);
});
test('Quotes reject invalid customer data, incomplete package, or foreign chat',async()=>{
  const f=fixture();
  for(const patch of [{to:{...to,phone:'521234567890'}},{from:{...from,reference:''}},{to:{...to,postalCode:'123'}},
    {parcel:{...parcel,length:-1}},{parcel:{...parcel,consignmentNote:'abc'}},{parcel:{...parcel,height:2.5}}]){
    assert.equal((await f.call('quote',{draft:{...draft,...patch}})).status,400);
  }
  assert.equal((await f.call('quote',{draft},'ads','missing')).status,404);
  assert.deepEqual((await f.call('origins')).origins,[from]);
  assert.equal((await f.call('catalog',{kind:'package',query:'caja'})).items[0].code,'4G');
  assert.equal((await f.call('catalog',{kind:'secrets'})).status,400);
});
test('Quoted package, explicit confirmation and exact price are required. Duplicate requests charge once.',async()=>{
  const f=fixture();
  assert.deepEqual((await f.call('quote',{draft:{...draft,extra:true}})).rates,[rate]);
  assert.equal((await f.call('buy',{...buy,confirm:false})).status,400);
  assert.equal((await f.call('buy',{...buy,amount:1})).status,409);
  assert.equal((await f.call('buy',{...buy,rateId:'another'})).status,409);
  assert.equal((await f.call('buy',buy,'ads','b')).status,404);
  assert.equal(f.purchases,0);
  const results=await Promise.all([1,2].map(()=>f.call('buy',{...buy,draft:{to:{name:'Changed'}}})));
  assert.ok(results.some(r=>r.shipment.status==='pending'));
  assert.equal(f.purchases,1);
  assert.equal((await f.call('label',{id})).status,409);
  assert.equal((await f.call('refresh',{id,shipmentId:'other'})).shipment.tracking,'track');
  assert.equal((await f.call('overview')).shipments[0].hasLabel,true);
  assert.equal((await f.call('overview',{},'ads','b')).shipments.length,0);
  assert.equal((await f.call('label',{id},'ads','b')).status,404);
  assert.equal((await f.call('label',{id,url:'https://example.com'})).pdf,'%PDF-1.7 test %%EOF');
});
test('Saved quotes persist per chat with three ordered options, choice and unchanged draft on re-rating',async()=>{
  const f=fixture();
  const rates=[rate,{...rate,id:'other',amount:245},{...rate,id:'third',amount:299}];
  f.sky.quote=async()=>({rates,quotationId:'private-reference'});
  const quote=await f.call('quote',{draft},'sales');
  assert.equal(quote.revision,0);
  assert.equal(Date.parse(quote.expiresAt)-Date.parse(quote.createdAt),86400000);
  const p={quoteId:id,revision:0,rateIds:['third','rate1','other']};
  for(const ids of [['other','other'],['other',' other '],null,[1],['']]){
    assert.equal((await f.call('proposal',{...p,rateIds:ids})).status,400);
  }
  assert.equal((await f.call('proposal',{...p,rateIds:['bad']})).status,409);
  assert.equal((await f.call('proposal',p,'sales','b')).status,404);
  assert.equal((await f.call('proposal',p,'guest')).status,403);
  const saved=await f.call('proposal',{...p,amount:1},'sales');
  assert.deepEqual(saved.options.map(x=>x.amount),[299,219.84,245]);
  assert.equal((await f.call('proposal',p)).status,409);
  assert.equal((await f.call('choose',{quoteId:id,revision:1,rateId:'other'},'sales')).choice.amount,245);
  assert.equal((await f.call('buy',buy)).status,409);
  assert.equal((await f.call('overview',{},'ads','b')).quotes.length,0);
  assert.equal((await f.call('overview')).quotes[0].choice.id,'other');
  const attempt={quoteId:id,revision:2,draft:{...draft,folio:'bad'}};
  f.sky.quote=async()=>({rates:[]});
  assert.equal((await f.call('requote',attempt)).status,409);
  assert.equal((await f.call('requote',attempt,'sales','b')).status,404);
  f.sky.quote=async original=>{
    assert.equal(original.folio,draft.folio);
    return {rates:[rate,{...rate,id:'new',amount:310}],quotationId:'private-new'};
  };
  const fresh=await f.call('requote',attempt);
  assert.equal(fresh.revision,3);
  assert.equal(fresh.rates[1].amount,310);
  assert.deepEqual(fresh.options,saved.options);
  assert.equal(fresh.choice.amount,245);
  assert.equal(f.purchases,0);
  assert.equal((await f.call('buy',{...buy,revision:3})).shipment.status,'pending');
  assert.equal((await f.call('choose',{quoteId:id,revision:3,rateId:'rate1'})).status,409);
  assert.equal((await f.call('overview')).quotes.length,0);
});
test('Propuestas de cuatro a todas las tarifas conservan el orden, el precio y la elección entre sesiones',async()=>{
  const f=fixture();
  const rates=Array.from({length:8},(_,i)=>({...rate,id:'rate'+(i+1),amount:180+i,service:'Servicio '+i}));
  f.sky.quote=async()=>({rates,quotationId:'private-reference'});
  const quote=await f.call('quote',{draft},'sales');
  const ordered=[7,0,2,1,4,6,5,3].map(i=>rates[i]);
  const rateIds=ordered.map(r=>r.id);
  const params={quoteId:quote.quoteId,revision:0,rateIds:rateIds.slice(0,4)};
  const first=await f.call('proposal',params,'sales');
  assert.deepEqual(first.options,ordered.slice(0,4));
  assert.equal((await f.call('proposal',{...params,rateIds},'ads')).status,409);
  const all={...params,revision:first.revision,rateIds};
  assert.equal((await f.call('proposal',all,'ads','b')).status,404);
  assert.equal((await f.call('proposal',{...all,rateIds:[...rateIds,'foreign']})).status,409);
  const saved=await f.call('proposal',{...all,amount:1,options:[{amount:1}]},'ads');
  assert.deepEqual(saved.options,ordered);
  const reopened=(await f.call('overview',{},'sales')).quotes[0];
  assert.deepEqual(reopened.options,ordered);
  const choice=await f.call('choose',{quoteId:id,revision:reopened.revision,rateId:reopened.options[6].id},'sales');
  assert.deepEqual(choice.choice,ordered[6]);
  assert.deepEqual((await f.call('overview')).quotes[0].choice,ordered[6]);
  const smaller=await f.call('proposal',{...all,revision:choice.revision,rateIds:rateIds.slice(1)});
  assert.deepEqual(smaller.options,ordered.slice(1));
  const cleared=await f.call('proposal',{...all,revision:smaller.revision,rateIds:[]});
  assert.deepEqual(cleared.options,[]);
  assert.equal(f.purchases,0);
});
for (const [fail,expected] of [['timeout','uncertain'],['rejected','failed'],['finish','buying']]) {
  test('Purchase is never repeated after '+fail,async()=>{
    const f=fixture({fail});
    await f.call('quote',{draft});
    const result=await f.call('buy',buy);
    if(fail==='finish') assert.equal(result.status,503);
    else assert.equal(result.shipment.status,expected);
    assert.equal((await f.call('buy',buy)).shipment.status,expected);
    assert.equal(f.purchases,1);
  });
}

test('Captura del CRM sin correo del cliente mantiene el campo vacío al retomar y al recotizar',async()=>{
  for (const email of ["",undefined,null,"  "]) {
    const f=fixture();
    const q=await f.call("quote",{draft:{...draft,to:{...to,email}}},"sales");
    assert.equal(q.status,200);
    assert.equal(q.draft.to.email,"");
    const saved=await f.call("overview");
    assert.equal(saved.quotes[0].draft.to.email,"");
    const again=await f.call("requote",{quoteId:q.quoteId,revision:q.revision});
    assert.equal(again.draft.to.email,"");
    assert.equal(again.draft.from.email,from.email);
    assert.equal(f.purchases,0);
  }
  for (const [key,email] of [["from",""],["from","envios@"],["to","hola@"],["to","@a.com"],["to",123]]) {
    const result=await fixture().call("quote",{draft:{...draft,[key]:{...draft[key],email}}});
    assert.equal(result.status,400);
  }
});

test("Consulta de seguro devuelve los importes del proveedor sin guardar, autorizar compras ni requerir datos personales",async()=>{
  const f=fixture();
  const insured={weight:2,length:30,width:20,height:15,insured:true,declaredValue:1250};
  f.sky.quote=async data=>{
    assert.deepEqual(data.parcel,insured);
    for(const a of [data.from,data.to]) assert.deepEqual(Object.keys(a).sort(),["city","colony","postalCode","state"]);
    return {quotationId:"private-id", rates:[12.99,26.07].map(protectionAmount=>({
      ...rate,id:"private-rate",amount:rate.amount+protectionAmount,protectionAmount,insured:true,declaredValue:1250
    }))};
  };
  const query={draft:{from,to,parcel:{...parcel,...insured}}};
  for (const role of ["ads","sales"]) {
    const data=await f.call("insurance",query,role);
    assert.equal(data.preview,true);
    assert.equal(data.quoteId,undefined);
    assert.deepEqual(data.rates.map(r=>r.protectionAmount),[12.99,26.07]);
    assert(data.rates.every(r=>r.id===undefined && r.insured && r.declaredValue===1250));
  }
  assert.equal((await f.call("insurance",query,"guest")).status,403);
  assert.equal((await fixture({env:legacy}).call("insurance",query,"sales")).status,403);
  assert.equal((await f.call("insurance",query,"sales","missing")).status,404);
  for(const change of [{insured:false},{declaredValue:0},{declaredValue:5.999},{weight:0}]) {
    assert.equal((await f.call("insurance",{draft:{from,to,parcel:{...insured,...change}}})).status,400);
  }
  assert.equal((await f.call("insurance",{draft:{from,to:{...to,postalCode:"1234"},parcel:insured}})).status,400);
  assert.equal(f.calls.some(c=>c.url.endsWith("_ledger")),false);
  assert.equal(f.purchases,0);
});

test('El seguro se valida antes de cotizar y el valor se conserva sólo en cotizaciones protegidas',async()=>{
  const f=fixture();
  const insured={...parcel,insured:true,declaredValue:2500};
  const quote=values=>f.call("quote",{draft:{...draft,to:{...to,interior:"4B"},parcel:values}});
  for (const declaredValue of [undefined,null,0,-1,1.234,"5"]) {
    assert.equal((await quote({...insured,declaredValue})).status,400);
  }
  assert.equal((await quote({...insured,insured:"true"})).status,400);
  assert.equal((await f.call("quote",{draft:{...draft,to:{...to,street:"a".repeat(39),interior:"4B"}}})).status,400);
  let stored=[];
  f.sky.quote=async d=>{
    stored.push(d);
    return {rates:[d.parcel.insured?{...rate,insured:true,declaredValue:2500,protectionAmount:15}:rate],quotationId:'private-quote'};
  };
  const q=await quote(insured);
  assert.equal(q.draft.to.interior,"4B");
  assert.equal(q.draft.parcel.declaredValue,2500);
  assert.equal(q.rates[0].protectionAmount,15);
  await f.call("requote",{quoteId:q.quoteId,revision:0,draft});
  assert.deepEqual(stored[1].parcel,insured);
  await quote({...insured,insured:false});
  assert.equal("declaredValue" in stored[2].parcel,false);
  assert.equal(f.purchases,0);
});
const coverageRpc='/rest/v1/rpc/bormex_shipping_coverage';
const coverage={quoteId:id,revision:2,insured:true,declaredValue:1075.29};
const protectedRate={...rate,id:'new-standard',amount:230.59,insured:true,declaredValue:1075.29,protectionAmount:10.75};

async function reviewQuote(f){
  const express={...rate,id:'express',service:'Exprés',amount:310};
  f.sky.quote=async()=>({rates:[rate,express],quotationId:'private-original'});
  await f.call('quote',{draft:{...draft,to:{...to,email:'',interior:'4B'}}},'sales');
  await f.call('proposal',{quoteId:id,revision:0,rateIds:[express.id,rate.id]},'sales');
  const result=await f.call('choose',{quoteId:id,revision:1,rateId:rate.id},'sales');
  assert.equal(result.revision,2);
  assert.deepEqual(result.options,[express,rate]);
  return result;
}

test('Guías permite agregar, editar y quitar el seguro conservando el servicio y la propuesta original',async()=>{
  const f=fixture();
  const saved=await reviewQuote(f);
  const changes=[
    protectedRate,
    {...protectedRate,id:'edited',amount:244.84,declaredValue:2500,protectionAmount:25},
    {...rate,id:'without',amount:220.99},
  ];
  let balances=0;
  f.sky.balance=async()=>{balances++;return 5000;};
  for(const [i,next] of changes.entries()){
    const revision=saved.revision+i;
    const protection=next.insured?{insured:true,declaredValue:next.declaredValue}:{};
    const expectedDraft={...saved.draft,parcel:{...parcel,...protection}};
    const rates=[{...next,id:'different-service',service:'Exprés'},
      {...next,id:'different-carrier',carrier:'Otra paquetería'},next];
    let requested;
    f.sky.quote=async d=>{requested=d;return {rates,quotationId:'private-new'};};
    const response=await f.call('coverage',{
      quoteId:id,revision,insured:!!next.insured,declaredValue:next.declaredValue??9999,
      draft:{...draft,folio:'BM-replacement',parcel:{...parcel,weight:2}},
      rateId:'different-service',amount:1,confirm:true,protectionAmount:0,rates:[],options:[],
    },i===1?'ads':'sales');
    assert.equal(response.status,200);
    assert.deepEqual(requested,expectedDraft);
    assert.deepEqual(f.calls.at(-1),{url:coverageRpc,params:{p_chat:'a',p_data:{
      id,revision,insured:!!next.insured,...protection,rates,rateId:next.id,quotationId:'private-new',
    }}});
    assert.equal(response.quoteId,id);
    assert.equal(response.revision,revision+1);
    assert.deepEqual(response.draft,expectedDraft);
    assert.deepEqual(response.choice,next);
    assert.deepEqual(response.rates,rates);
    assert.deepEqual(response.options,saved.options);
    const {quotes}=await f.call('overview');
    assert.equal(quotes.length,1);
    assert.deepEqual(quotes[0].choice,next);
    assert.deepEqual(quotes[0].draft,expectedDraft);
  }
  assert.equal(balances,0);
  assert.equal(f.purchases,0);
  assert.equal(f.calls.filter(c=>c.params.p_action==='quote').length,1);
});

test('Guías rechaza cambios de seguro sin elección vigente, sin permiso, de otro chat o con valores inválidos',async()=>{
  const f=fixture();
  await f.call('quote',{draft});
  assert.equal((await f.call('coverage',{...coverage,revision:0,rateId:rate.id})).status,409);
  const saved=await reviewQuote(f);
  let requests=0;
  f.sky.quote=async()=>{requests++;return {rates:[protectedRate],quotationId:'private-new'};};
  for(const insured of [undefined,null,'true','false',1,0]){
    assert.equal((await f.call('coverage',{...coverage,insured})).status,400);
  }
  for(const declaredValue of [undefined,null,'200',0,-5,7.123]){
    assert.equal((await f.call('coverage',{...coverage,declaredValue})).status,400);
  }
  assert.equal((await f.call('coverage',{...coverage,revision:undefined})).status,400);
  assert.equal((await f.call('coverage',{...coverage,revision:1})).status,409);
  assert.equal((await f.call('coverage',coverage,'sales','b')).status,404);
  assert.equal((await f.call('coverage',coverage,'guest')).status,403);
  assert.equal(requests,0);
  assert.deepEqual((await f.call('overview')).quotes[0].choice,saved.choice);
  assert.equal(f.calls.some(c=>c.url===coverageRpc),false);
  assert.equal(f.purchases,0);
});

test('Guías conserva la cotización cuando falta el mismo servicio, hay ambigüedad o no se confirma la prima',async()=>{
  const f=fixture();
  const {status,...before}=await reviewQuote(f);
  assert.equal(status,200);
  for(const rates of [[],[rate],[protectedRate,{...protectedRate,id:'duplicate'}],
      ...[{currency:'USD'},{carrier:'Otra'},{service:'Otro'},{declaredValue:100},{protectionAmount:undefined},
        {protectionAmount:-5},{protectionAmount:protectedRate.amount}].map(patch=>[{...protectedRate,...patch}])]){
    f.sky.quote=async()=>({rates,quotationId:'private-new'});
    assert.equal((await f.call('coverage',coverage)).status,409);
  }
  f.sky.quote=async()=>{throw new Error('No hay servicio temporalmente.');};
  assert.equal((await f.call('coverage',coverage)).status,502);
  assert.equal(f.calls.some(c=>c.url===coverageRpc),false);
  assert.deepEqual((await f.call('overview')).quotes,[before]);
  const offline=fixture({fail:'coverage'});
  await reviewQuote(offline);
  offline.sky.quote=async()=>({rates:[protectedRate],quotationId:'private-new'});
  assert.equal((await offline.call('coverage',coverage)).status,503);
  assert.equal((await offline.call('overview')).quotes[0].revision,2);
  assert.equal(f.purchases+offline.purchases,0);
});

test('Guías descarta el cambio de seguro si otro equipo cambió la elección o pagó mientras se consultaba',async()=>{
  for(const paid of [false,true]){
    const f=fixture();
    await reviewQuote(f);
    let concurrent;
    f.sky.quote=async()=>{
      concurrent=paid?await f.call('buy',{...buy,revision:2}):
        await f.call('choose',{quoteId:id,revision:2,rateId:'express'},'sales');
      return {rates:[protectedRate],quotationId:'private-late'};
    };
    assert.equal((await f.call('coverage',coverage)).status,409);
    assert.equal(concurrent.status,200);
    const history=await f.call('overview');
    if(paid){
      assert.equal(history.quotes.length,0);
      assert.equal(history.shipments[0].amount,rate.amount);
    }else{
      assert.equal(history.quotes[0].choice.id,'express');
      assert.equal(history.quotes[0].revision,3);
    }
    assert.equal(f.purchases,paid?1:0);
  }
});

test('La compra tras cambiar el seguro exige validar la tarifa, importe, versión y valor actuales y se emite una sola vez',async()=>{
  const f=fixture();
  await reviewQuote(f);
  f.sky.quote=async()=>({rates:[protectedRate],quotationId:'private-new'});
  const updated=await f.call('coverage',coverage,'sales');
  const order={...buy,...coverage,revision:3,rateId:protectedRate.id,amount:protectedRate.amount};
  assert.equal((await f.call('buy',order,'sales')).status,403);
  for(const patch of [{revision:2},{amount:rate.amount},{rateId:rate.id},{declaredValue:2500},{insured:false}]){
    assert.equal((await f.call('buy',{...order,...patch})).status,409);
  }
  assert.equal(f.purchases,0);
  const result=await f.call('buy',order);
  assert.equal(result.shipment.status,'pending');
  assert.equal(result.shipment.amount,protectedRate.amount);
  assert.equal(result.shipment.protectionAmount,protectedRate.protectionAmount);
  assert.equal(result.shipment.declaredValue,coverage.declaredValue);
  assert.equal((await f.call('buy',order)).shipment.id,id);
  assert.equal((await f.call('coverage',{...coverage,revision:3,insured:false})).status,409);
  assert.deepEqual(f.orders,[{draft:updated.draft,rateId:protectedRate.id}]);
  assert.equal(f.purchases,1);
});

test('Un equipo de Ventas autorizado para cotizar puede retirar el seguro sin adquirir permiso de compra',async()=>{
  const f=fixture({env:legacy});
  await f.call('overview',browser,'sales');
  const [device]=(await f.call('devices')).devices;
  await f.call('approve-device',{deviceId:device.id});
  f.sky.quote=async()=>({rates:[protectedRate],quotationId:'private-original'});
  const insuredDraft={...draft,parcel:{...parcel,insured:true,declaredValue:1075.29}};
  await f.call('quote',{draft:insuredDraft});
  await f.call('choose',{quoteId:id,revision:0,rateId:protectedRate.id});
  const body={...browser,quoteId:id,revision:1,insured:false};
  assert.equal((await f.call('coverage',body,'sales')).status,409);
  f.sky.quote=async()=>({rates:[rate],quotationId:'private-new'});
  const updated=await f.call('coverage',body,'sales');
  assert.equal(updated.revision,2);
  assert.deepEqual(updated.draft.parcel,parcel);
  assert.deepEqual(updated.choice,rate);
  const order={...buy,revision:2};
  assert.equal((await f.call('buy',{...browser,...order},'sales')).status,403);
  assert.equal((await f.call('buy',{...order,insured:true,declaredValue:1075.29})).status,409);
  assert.equal(f.purchases,0);
  const paid=await f.call('buy',order);
  assert.equal(paid.shipment.amount,rate.amount);
  assert.equal(paid.shipment.insured,undefined);
  assert.deepEqual(f.orders,[{draft:updated.draft,rateId:rate.id}]);
});

test("Una vista previa de administración no crea registros de compra ni expone tarifas utilizables",async()=>{
  const f=fixture();
  const preview=await f.call("quote",{draft,previewOnly:true});
  assert.equal(preview.preview,true);
  assert.equal(preview.rates.length,1);
  assert.equal(preview.rates[0].id,undefined);
  assert.equal(f.calls.some(c=>c.params.p_action==="quote"),false);
  assert.equal(f.purchases,0);
});
async function pairedBuyer() {
  const f=fixture({env:legacy});
  const sales=(action,body={},device=browser)=>f.call(action,{...body,...device},'sales');
  await sales('overview');
  const deviceId=(await f.call('devices')).devices[0].id;
  assert.equal((await f.call('grant-buy',{deviceId})).status,409);
  await f.call('approve-device',{deviceId});
  assert.equal((await sales('balance',{canBuy:true,deviceId})).status,403);
  assert.equal((await sales('grant-buy',{deviceId})).status,403);
  const result=await f.call('grant-buy',{deviceId});
  assert.equal(result.devices[0].canBuy,true);
  assert.equal((await sales('overview')).canBuy,true);
  assert.equal((await sales('overview')).canManageDevices,false);
  assert.equal((await sales('quote',{draft})).status,200);
  return {f,sales,deviceId};
}

test('Solo el navegador con compra concedida puede ver saldo y pagar la tarifa guardada',async()=>{
  const {f,sales,deviceId}=await pairedBuyer();
  await sales('overview',{},otherBrowser);
  const other=(await f.call('devices')).devices.find(d=>d.id!==deviceId);
  await f.call('approve-device',{deviceId:other.id});
  assert.equal((await sales('overview',{},otherBrowser)).canBuy,false);
  for(const action of ['balance','buy']){
    assert.equal((await sales(action,{...buy,deviceId,canBuy:true},otherBrowser)).status,403);
    assert.equal((await sales(action,{...buy,deviceId,deviceToken:'12345678'},{})).status,403);
  }
  const b=await sales('balance');
  assert.equal(b.status,200);
  assert.equal(b.currency,'MXN');
  assert.equal(b.balance,2000);
  assert.ok(Date.parse(b.checkedAt));
  assert.equal(f.purchases,0);
  assert.equal((await sales('buy',{...buy,confirm:false})).status,400);
  assert.equal((await sales('buy',{...buy,amount:10})).status,409);
  assert.equal(f.purchases,0);
  f.sky.balance=async()=>rate.amount;
  await Promise.all([sales('buy',buy),sales('buy',buy)]);
  assert.equal(f.purchases,1);
  assert.ok(f.calls.some(c=>c.url.endsWith('device_reserve')));
  assert.ok(!JSON.stringify(f.calls).includes(browser.deviceToken));
  assert.equal((await f.call('revoke-buy',{deviceId})).devices[0].canBuy,false);
  assert.equal((await sales('balance')).status,403);
  assert.equal((await sales('overview')).canBuy,false);
  assert.equal((await sales('origins')).status,200);
});

test('Revocar mientras Skydropx consulta saldo detiene la compra antes del cargo',async()=>{
  for(const action of ['revoke-buy','revoke-device']){
    const {f,sales,deviceId}=await pairedBuyer();
    f.sky.balance=async()=>{await f.call(action,{deviceId});return 500;};
    const result=await sales('buy',buy);
    assert.equal(result.status,403);
    assert.equal(result.beforePurchase,true);
    assert.equal(f.purchases,0);
    assert.equal((await f.call('overview')).quotes.length,1);
  }
});

test('El saldo se relee antes del cobro y un fallo o saldo insuficiente conserva la cotización',async()=>{
  const f=fixture();
  await f.call('quote',{draft});
  const b=await f.call('balance');
  assert.equal(b.balance,2000);
  for(const balanceCheckedAt of [null,'invalid',new Date(Date.now()-310000).toISOString()]){
    const result=await f.call('buy',{...buy,balanceCheckedAt});
    assert.equal(result.status,412);
    assert.equal(result.beforePurchase,true);
  }
  for(const amount of [0,-1,rate.amount-0.01,undefined,NaN,Infinity,0.001,'500',null]){
    f.sky.balance=async()=>amount;
    const result=await f.call('buy',{...buy,balanceCheckedAt:b.checkedAt,balance:6000});
    assert.equal(result.status,[0,-1,rate.amount-0.01].includes(amount)?402:503);
    assert.equal(result.beforePurchase,true);
  }
  f.sky.balance=async()=>{throw new Error('private-provider-details');};
  assert.equal((await f.call('balance')).status,503);
  assert.equal((await f.call('buy',buy)).status,503);
  assert.equal(f.purchases,0);
  assert.ok(!f.calls.some(c=>c.params.p_action==='reserve'));
  f.sky.balance=async()=>rate.amount;
  assert.equal((await f.call('buy',buy)).shipment.status,'pending');
  assert.equal(f.purchases,1);
});

test('Una guía ya comprada se recupera aun si falla el saldo, sin repetir compra ni cruzar chats',async()=>{
  const f=fixture();
  await f.call('quote',{draft});
  const check={quoteId:id,revision:0};
  assert.equal((await f.call('balance',check)).balance,2000);
  assert.equal((await f.call('balance',{...check,revision:2})).status,409);
  assert.equal((await f.call('buy',buy)).shipment.status,'pending');
  await f.call('refresh',{id});
  let reads=0;
  f.sky.balance=async()=>{reads++;throw new Error('private-offline');};
  for(const [action,input] of [['balance',check],['buy',buy]]){
    const r=await f.call(action,input);
    assert.equal(r.shipment.id,id);
    assert.equal(r.shipment.hasLabel,true);
    assert.equal(r.shipment.tracking,'track');
    assert.equal(r.balance,undefined);
    assert.equal((await f.call(action,input,'ads','b')).status,404);
    assert.equal((await f.call(action,input,'sales')).status,403);
  }
  assert.equal(reads,0);
  assert.equal(f.purchases,1);
  assert.equal(f.calls.filter(c=>c.params.p_action==='reserve').length,1);
});

test('Una reserva incierta permanece bloqueada al reabrir la cotización',async()=>{
  const f=fixture({fail:'timeout'});
  await f.call('quote',{draft});
  assert.equal((await f.call('buy',buy)).shipment.status,'uncertain');
  assert.equal((await f.call('balance',{quoteId:id})).shipment.status,'uncertain');
  assert.equal((await f.call('buy',buy)).shipment.status,'uncertain');
  assert.equal(f.purchases,1);
});

test('La URL y el rastreo provisionales no habilitan el documento y dejan de estar disponibles al cancelar',async()=>{
  const f=fixture();
  const issued={shipmentId:'private-id',tracking:'track',labelUrl:'https://app.skydropx.com/private-pdf'};
  f.sky.buy=async()=>({...issued,status:'pending'});
  await f.call('quote',{draft});
  const pending=(await f.call('buy',buy)).shipment;
  assert.equal(pending.hasLabel,false);
  assert.equal(pending.tracking,'');
  assert.equal(pending.canRefresh,true);
  assert.equal((await f.call('label',{id})).status,409);
  assert.equal((await f.call('refresh',{id})).shipment.hasLabel,true);
  assert.equal((await f.call('label',{id})).status,200);
  f.sky.refresh=async()=>({...issued,status:'failed'});
  const failed=(await f.call('refresh',{id})).shipment;
  assert.equal(failed.hasLabel,false);
  assert.equal(failed.tracking,'');
  assert.equal((await f.call('overview')).shipments[0].tracking,'');
  assert.equal((await f.call('label',{id})).status,409);
});

async function reopenLabel({changes={},offline=false,invalidPdf=false}={}) {
  const f=fixture();
  await f.call('quote',{draft});
  await f.call('buy',buy);
  assert.equal((await f.call('refresh',{id})).shipment.hasLabel,true);
  const oldUrl='https://app.skydropx.com/private-pdf';
  const newUrl='https://app.skydropx.com/private-renewed';
  const requests=[];
  f.calls.length=0;
  f.sky.refresh=async shipmentId=>{
    requests.push(['refresh',shipmentId]);
    if(offline) throw new Error('No se pudo consultar el envío.');
    return {shipmentId,status:'ready',tracking:'track',labelUrl:newUrl,...changes};
  };
  f.sky.download=async url=>{
    requests.push(['download',url]);
    if(url===oldUrl || invalidPdf) throw new Error('No se pudo obtener un PDF válido de Skydropx.');
    return new TextEncoder().encode('%PDF-1.7 renewed %%EOF');
  };
  const input={id,shipmentId:'foreign',tracking:'foreign',url:'https://example.org/foreign'};
  assert.equal((await f.call('label',input,'ads','b')).status,404);
  assert.deepEqual(requests,[]);
  const response=await f.call('label',input);
  assert.equal(f.purchases,1);
  assert.deepEqual(f.calls.map(c=>c.params.p_action).filter(Boolean),changes.status==='failed' ? ['get','get','refresh'] : ['get','get']);
  const expected=[['refresh','private-id']];
  if(!offline && !Object.keys(changes).length) expected.push(['download',newUrl]);
  assert.deepEqual(requests,expected);
  return response;
}

test('Al caducar el PDF se recupera el mismo envío con una sola consulta y sin cobrar otra guía',async()=>{
  assert.deepEqual(await reopenLabel(),{status:200,pdf:'%PDF-1.7 renewed %%EOF'});
});

test('La renovación no descarga un PDF con otro envío, otro rastreo o una guía sin emitir',async()=>{
  for(const changes of [{shipmentId:'foreign'},{tracking:'foreign'},{tracking:''},{status:'pending'},{status:'failed'},{labelUrl:''}]) {
    const response=await reopenLabel({changes});
    assert.equal(response.status,409);
    assert.equal(response.pdf,undefined);
  }
});

test('Una consulta fallida o un PDF inválido detienen la renovación sin nuevos intentos',async()=>{
  for(const options of [{offline:true},{invalidPdf:true}]) {
    const response=await reopenLabel(options);
    assert.equal(response.status,502);
    assert.equal(response.pdf,undefined);
  }
});

test('El rastreo también se verifica contra Skydropx sin descargar ni compartir una guía reembolsada',async()=>{
  const f=fixture();
  await f.call('quote',{draft});
  await f.call('buy',buy);
  await f.call('refresh',{id});
  f.sky.download=async()=>assert.fail('Sólo se solicitó el rastreo');
  const input={id,trackingOnly:true};
  assert.equal((await f.call('label',input)).tracking,'track');
  f.sky.refresh=async shipmentId=>({shipmentId,status:'failed',message:'Guía reembolsada.'});
  for(const request of [input,{id}]) {
    const result=await f.call('label',request);
    assert.equal(result.status,409);
    assert.equal(result.unavailable,true);
    assert.match(result.error,/reembolsada/);
    assert.equal(result.tracking,undefined);
  }
  assert.equal((await f.call('overview')).shipments[0].hasLabel,false);
  assert.equal(f.purchases,1);
});
