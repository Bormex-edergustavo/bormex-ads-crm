import test from 'node:test';
import assert from 'node:assert/strict';
import {shippingRoute} from '../supabase/functions/bormex-crm/shipping.mjs';

const id = 'd334b755-4a6c-4abe-8dd2-c685713e1683';
const from = {name:'Origen',company:'Bormex',phone:'2200000000',email:'office@example.org',street:'Calle 1',postalCode:'72000',state:'Puebla',city:'Puebla',colony:'Centro',reference:'Portón gris'};
const to = {...from,name:'Destino',company:'',postalCode:'06000',reference:''};
const parcel = {length:30,width:20,height:15,weight:1.5,consignmentNote:'53102400',packageType:'4G'};
const draft = {from,to,parcel,folio:'BM-test'};
const rate = {id:'rate1',amount:219.84,currency:'MXN',carrier:'Test',service:'Estándar'};
const buy = {quoteId:id,rateId:rate.id,amount:rate.amount,confirm:true};
const credentials = {clientId:'test-id',clientSecret:'fake-credential'};
function fixture({linked=true,fail,denied,env={PANEL_PASSWORD:'test',SALES_PANEL_PASSWORD:'test-sales'}}={}) {
  let account=linked?credentials:null, row, purchases=0, verified=0;
  const db=async (url,opts) => {
    const {p_mode,p_credentials,p_action,p_chat,p_data:p}=JSON.parse(opts.body);
    const ok = v => Response.json(v);
    if(p_mode) {
      if(p_mode==='link') account=p_credentials;
      return ok(p_mode==='read'?account:{configured:!!account});
    }
    if(p_action==='history')return ok({items:row?.ordered_at&&row.chat===p_chat?[row]:[]});
    if(p_action==='quote') {
      row={id,chat:p_chat,draft:p.draft,status:'quoted',rates:p.rates};
      return ok({id});
    }
    if(row?.chat!==p_chat||row.id!==p.id)return ok({missing:true});
    if (p_action==='reserve') {
      if(row.status!=='quoted')return ok({existing:true,item:row});
      if(p.rateId!==rate.id||p.amount!==rate.amount)return ok({invalid:true});
      Object.assign(row,{status:'buying',chosen:rate,ordered_at:new Date().toISOString()});
    }
    if(['refresh','finish'].includes(p_action)) {
      if(fail==='finish') throw new Error('private-internal');
      Object.assign(row,{status:p.status,shipment:p.shipmentId,label_url:p.labelUrl,tracking:p.tracking,message:p.message});
    }
    return ok({item:row});
  };
  const sky = {
    async verify(){ verified++; if(denied)throw new Error("Credenciales rechazadas."); },
    async quote(){return {rates:[rate],quotationId:'external-quote'};},
    async buy(original,r) {
      purchases++;
      assert.equal(original.to.name,to.name);
      assert.equal(original.to.company,to.name);
      assert.equal(original.extra,undefined);
      assert.equal(r,rate.id);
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
  return {call,get purchases(){return purchases;}, get verified(){return verified;}};
}
test('Only an authenticated administrator can link or buy. No fallback password.',async()=>{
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
