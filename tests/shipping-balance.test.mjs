import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Start at a selected quote, leaving the production renderer, events, session
// guards and purchase logic in place. No network or real purchase is involved.
const source=readFileSync(new URL("../shipping.js",import.meta.url),"utf8")
  .replace("return {open,close,sync,clear()", `return {
    show(s,view){session=s;render(s,view)},
    startDraft(s,key){session=s;draftKeys.set(s.role,key);return restoreDraft(s,s.overview)},
    saved(s){return saving.get(s.key)},
    open,close,sync,clear()`);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const wallet=(balance=100)=>({balance,currency:"MXN",checkedAt:new Date().toISOString()});
const failure=(status,beforePurchase)=>Object.assign(new Error("No disponible "+status),{status,beforePurchase});

function fixture() {
  const calls=[], confirmations=[], timers=new Map();
  const buy={}, refresh={}, box={}, note={removeAttribute(){},classList:{toggle(){}}};
  const ui={
    "[data-ship=buy]":buy,"[data-ship=balance]":refresh,"[data-ship-balance]":box,
    "[role=status]":note,"[data-ship=chat]":{setAttribute(){}}
  };
  const element=()=>({
    classList:{toggle(){},contains(){return false}},dataset:{},
    addEventListener(key,listener){this[key]=listener},
    setAttribute(){},removeAttribute(){},append(){},closest(){return this},
    querySelector:key=>ui[key],
    querySelectorAll:key=>key.includes(":enabled")?[buy,refresh].filter(x=>!x.disabled):[],
  });
  const pane=element();
  const env={
    window:{addEventListener(){},confirm:message=>{confirmations.push(message);return env.accept},
      BormexShippingCatalog:{keys:{consignment:"consignmentNote",package:"packageType"}}},
    document:{getElementById:element,createElement:tag=>tag==="div"?pane:element()},
    structuredClone,
    setTimeout(fn,ms){timers.set(fn,ms);return fn},
    clearTimeout(fn){timers.delete(fn)}
  };
  runInNewContext(source,env);
  const panel=env.window.BormexShipping.create({});
  const s={
    key:"chat",role:"sales",contact:{name:"Ejemplo"},
    overview:{canBuy:true,shipments:[],quotes:[]},
    quote:{quoteId:"cotización",revision:3,expiresAt:new Date(Date.now()+600000).toISOString()},
    rate:{id:"r1",amount:99.99},draft:{from:{},to:{},parcel:{insured:true,declaredValue:900}},
    api(action,data){calls.push({action,...data});return env.handle(action,data)}
  };
  const show=(chat=s,view="review")=>panel.show(chat,view);
  const click=(ship,device)=>pane.click({detail:1,target:{closest:()=>({dataset:{ship,device}})}});
  return {panel,show,click,s,env,pane,buy,box,refresh,note,calls,confirmations,timers,ui};
}

test("Editar seguro invalida el saldo y sólo permite pagar la nueva tarifa al volver a confirmarla",async()=>{
  const {show,click,s,env,pane,buy,box,calls,ui}=fixture();
  const toggle={checked:false,matches:()=>true};
  Object.assign(ui,{"[data-ship-insured]":toggle,"[data-ship-value]":{},"#reviewDeclaredValue":{},
    "[data-ship-coverage-label]":{},"[data-ship-coverage-actions]":{}});
  Object.assign(s.rate,{currency:"MXN",insured:true,protectionAmount:9,declaredValue:900,carrier:"QA",service:"Día siguiente"});
  const choice={id:"r2",amount:90.99,currency:"MXN",carrier:"QA",service:"Día siguiente"};
  const quote={...s.quote,revision:4,choice,rates:[choice],options:[],draft:{from:{},to:{},parcel:{}}};
  const checked=wallet(150);
  env.handle=()=>wallet();
  show();
  await tick();
  assert.equal(buy.disabled,false);
  pane.input({target:toggle});
  assert.equal(buy.disabled,true);
  await click("buy");
  await click("balance");
  assert.equal(calls.length,1);
  env.handle=()=>{throw failure(409)};
  await click("apply-insurance");
  await click("buy");
  assert.equal(buy.disabled,true);
  assert.equal(s.quote.revision,3);
  assert.equal(calls.length,2);
  let resume;
  env.handle=action=>action==="coverage" ? quote : new Promise(resolve=>resume=resolve);
  await click("apply-insurance");
  await click("buy");
  assert.equal(buy.disabled,true);
  assert.deepEqual(calls.slice(2),[{action:"coverage",quoteId:"cotización",revision:3,insured:false},
    {action:"balance",quoteId:"cotización",revision:4}]);
  resume(checked);
  await tick();
  assert.equal(buy.disabled,false);
  assert.match(box.innerHTML,/Saldo estimado.*59\.01/);
  assert.equal(calls.length,4);
  env.handle=()=>({shipment:{id:"cotización",status:"pending",amount:90.99}});
  await click("buy");
  assert.deepEqual(calls.at(-1),{action:"buy",quoteId:"cotización",revision:4,
    rateId:"r2",amount:90.99,confirm:true,balanceCheckedAt:checked.checkedAt});
});

test("Solo los equipos autorizados pueden recibir un permiso de compra separado y confirmado",async()=>{
  const {show,click,s,env,pane,calls,confirmations}=fixture();
  s.overview.canManageDevices=true;
  s.devices=[
    {id:"pendiente",approved:false,code:"12345678",canBuy:false},
    {id:"equipo",approved:true,code:"87654321",canBuy:false}
  ];
  env.handle=action=>({devices:[s.devices[0],{...s.devices[1],canBuy:action==="grant-buy"}]});
  show(s,"devices");
  assert.match(pane.innerHTML,/data-ship="approve-device"\s+data-device="pendiente"/);
  assert.doesNotMatch(pane.innerHTML,/data-ship="(?:grant|revoke)-buy" data-device="pendiente"/);
  assert.match(pane.innerHTML,/data-ship="grant-buy" data-device="equipo"/);
  await click("grant-buy","pendiente");
  await click("revoke-buy","equipo");
  assert.equal(confirmations.length,0);
  for(const action of ["grant-buy","revoke-buy"]){
    const count=calls.length;
    env.accept=false;
    await click(action,"equipo");
    assert.equal(calls.length,count);
    assert.match(confirmations.at(-1),/8765 4321.*saldo de Skydropx/);
    env.accept=true;
    await click(action,"equipo");
    assert.deepEqual(calls.at(-1),{action,deviceId:"equipo"});
    assert.equal(s.devices[1].canBuy,action==="grant-buy");
    assert.match(pane.innerHTML,/data-ship="revoke-device"/);
  }
  s.overview.canManageDevices=false;
  await click("grant-buy","equipo");
  assert.equal(calls.length,2);
});

test("Sin permiso no se pide el saldo y una consulta tardía no se aplica a otro chat",async()=>{
  const {show,click,s,env,pane,calls,box,buy}=fixture();
  let resolve;
  env.handle=()=>new Promise(done=>resolve=done);
  show();
  assert.equal(buy.disabled,true);
  await click("buy");
  show({...s,key:"otro",busy:false,overview:{canBuy:false,shipments:[]}});
  assert.doesNotMatch(pane.innerHTML,/data-ship="(?:balance|buy)"/);
  resolve(wallet());
  await tick();
  await click("balance");
  await click("buy");
  assert.deepEqual(calls,[{action:"balance",quoteId:"cotización",revision:3}]);
  assert.equal(box.innerHTML,undefined);
});

test("Al retomar, primero se verifica el saldo y luego se consultan las descripciones de una en una",async()=>{
  const {show,click,s,env,pane,calls,buy}=fixture();
  const labels=["consignment","package"].map(description=>({dataset:{description},isConnected:true}));
  const original=pane.querySelectorAll;
  pane.querySelectorAll=key=>key==="[data-description]" ? labels : original(key);
  const requests=[];
  s.search={description:kind=>new Promise(resolve=>requests.push({kind,resolve}))};
  let resolve;
  env.handle=()=>new Promise(done=>resolve=done);
  delete s.quote.revision;
  show();
  assert.deepEqual(calls,[{action:"balance",quoteId:"cotización",revision:0}]);
  assert.equal(requests.length,0);
  resolve(wallet());
  await tick();
  assert.equal(buy.disabled,false);
  assert.equal(s.busy,false);
  assert.deepEqual(requests.map(r=>r.kind),["consignment"]);
  requests[0].resolve("Recuerdos");
  await tick();
  assert.equal(labels[0].textContent,"Recuerdos · ");
  assert.deepEqual(requests.map(r=>r.kind),["consignment","package"]);
  env.handle=()=>({shipment:{id:s.quote?.quoteId || "cotización",status:"ready",amount:99.99}});
  await click("buy");
  await tick();
  requests[1].resolve("Caja");
  await tick();
  assert.equal(s.view,"history");
  assert.equal(labels[1].textContent,undefined);
});

test("Revisar una guía ya comprada muestra el PDF en Historial sin pagar ni enviar otra vez",async()=>{
  const {show,click,s,env,pane,calls,note,buy}=fixture();
  const shipment={id:s.quote.quoteId,status:"ready",amount:99.99,hasLabel:true,tracking:"1234"};
  s.overview.quotes=[s.quote,{quoteId:"otra"}];
  s.overview.shipments=[{id:"anterior"},{id:shipment.id,status:"pending"}];
  env.handle=()=>({shipment});
  show();
  await tick();
  assert.equal(s.view,"history");
  assert.deepEqual(Array.from(s.overview.quotes,q=>q.quoteId),["otra"]);
  assert.deepEqual(Array.from(s.overview.shipments,row=>row.id),["cotización","anterior"]);
  assert.match(pane.innerHTML,/data-ship="send-label" data-i="0"/);
  assert.doesNotMatch(pane.innerHTML,/data-ship="buy"/);
  assert.match(note.textContent,/ya está comprada/);
  assert.equal(s.quote,null);
  assert.equal(s.balance,null);
  assert.equal(buy.disabled,true);
  await click("buy");
  await click("balance");
  assert.deepEqual(calls,[{action:"balance",quoteId:"cotización",revision:3}]);
});

test("El saldo no habilita pago ni muestra un PDF si la guía devuelta no corresponde",async()=>{
  const {show,click,s,env,pane,calls,buy,box}=fixture();
  env.handle=()=>({...wallet(),shipment:{id:"otra",status:"ready",hasLabel:true}});
  show();
  await tick();
  assert.equal(s.view,"review");
  assert.equal(buy.disabled,true);
  assert.match(box.innerHTML,/Historial/);
  assert.doesNotMatch(pane.innerHTML,/data-ship="send-label"/);
  await click("buy");
  assert.equal(calls.length,1);
});

test("Una consulta fallida orienta al historial y el reintento recupera una compra en proceso",async()=>{
  const {show,click,s,env,pane,calls,box,buy}=fixture();
  env.handle=()=>{throw new Error("No se pudo consultar el saldo de Skydropx. Actualiza el saldo antes de pagar.")};
  show();
  await tick();
  assert.equal(buy.disabled,true);
  assert.match(box.innerHTML,/Si ya pagaste.*Historial/);
  assert.doesNotMatch(box.innerHTML,/Vuelve a consultar el saldo/);
  env.handle=()=>({shipment:{id:s.quote.quoteId,status:"pending",amount:99.99,canRefresh:true}});
  await click("balance");
  assert.equal(s.view,"history");
  assert.match(pane.innerHTML,/data-ship="refresh"/);
  assert.doesNotMatch(pane.innerHTML,/data-ship="(?:buy|send-label)"/);
  assert.deepEqual(calls.map(c=>c.action),["balance","balance"]);
});

test("Calcula centavos, permite actualizar y exige confirmar incluso con saldo exacto",async()=>{
  const {show,click,s,env,buy,box,calls}=fixture();
  const checked=wallet(99.99);
  env.handle=()=>wallet(100);
  show();
  await tick();
  assert.match(box.innerHTML,/Saldo disponible.*100\.00[\s\S]*Importe de la guía.*99\.99[\s\S]*Saldo estimado.*0\.01/);
  assert.equal(buy.disabled,false);
  env.handle=()=>wallet(99.98);
  await click("balance");
  assert.match(box.innerHTML,/Faltan.*0\.01/);
  assert.equal(buy.disabled,true);
  await click("buy");
  assert.equal(calls.length,2);
  env.handle=()=>checked;
  await click("balance");
  assert.equal(buy.disabled,false);
  assert.match(box.innerHTML,/Saldo estimado.*0\.00/);
  assert.equal(calls.length,3);
  env.handle=()=>({shipment:{id:"guía",status:"ready",amount:99.99}});
  click("buy");
  click("buy");
  await tick();
  assert.equal(calls.length,4);
  assert.deepEqual(calls.at(-1),{action:"buy",quoteId:"cotización",revision:3,rateId:"r1",
    amount:99.99,confirm:true,balanceCheckedAt:checked.checkedAt,insured:true,declaredValue:900});
  assert.equal(s.view,"history");
});

test("Perder el permiso, cambiar tarifa, perder conexión o vencer la consulta bloquea el cargo",async()=>{
  const {show,click,s,env,buy,box,calls,timers}=fixture();
  env.handle=()=>wallet();
  show();
  await tick();
  s.overview.canBuy=false;
  await click("buy");
  s.overview.canBuy=true;
  s.rate.amount=88;
  await click("buy");
  const [[expire,ms]]=timers;
  assert.ok(ms>290000&&ms<=300000);
  expire();
  assert.equal(buy.disabled,true);
  assert.match(box.innerHTML,/Actualiza el saldo/);
  for(const data of [null,wallet("100"),wallet(NaN),wallet(100.001),{...wallet(),currency:"USD"},{...wallet(),checkedAt:"sin fecha"},
      failure(403),failure(503)]){
    env.handle=()=>{if(data instanceof Error)throw data;return data};
    await click("balance");
    assert.equal(buy.disabled,true);
    assert.equal(s.balance,null);
    await click("buy");
  }
  assert.ok(calls.every(c=>c.action==="balance"));
});

test("Solo los rechazos expresos previos al cargo permiten consultar otra vez sin repetir la compra",async()=>{
  for(const status of [402,403,412,503]){
    const {show,click,s,env,box,buy,calls}=fixture();
    env.handle=()=>wallet();
    show();
    await tick();
    env.handle=()=>{throw failure(status,true)};
    click("buy");
    await tick();
    assert.equal(s.view,"review");
    assert.match(box.innerHTML,new RegExp("No disponible "+status));
    assert.equal(buy.disabled,true);
    await click("buy");
    assert.deepEqual(calls.map(c=>c.action),["balance","buy"]);
    env.handle=()=>wallet();
    await click("balance");
    assert.equal(buy.disabled,false);
    assert.deepEqual(calls.map(c=>c.action),["balance","buy","balance"]);
  }
});

test("Sin certeza de rechazo se mantiene la revisión del historial",async()=>{
  const {show,click,s,env,note,calls}=fixture();
  env.handle=()=>wallet();
  show();
  await tick();
  env.handle=()=>{throw failure(503)};
  await click("buy");
  await tick();
  assert.equal(s.view,"history");
  assert.equal(s.unverified,true);
  assert.match(note.textContent,/verifica el envío en Skydropx/);
  await click("balance");
  await click("buy");
  assert.deepEqual(calls.map(c=>c.action),["balance","buy"]);
});

test("Historial bloquea impresión, PDF y rastreo de guías aún en proceso o fallidas",()=>{
  const {show,s,pane}=fixture();
  for (const channel of ["instagram","whatsapp","messenger"]) {
    s.channel=channel;
    for (const status of ["pending","buying","failed","uncertain","ready"]) {
      s.overview.shipments=[{status,id:"guía",tracking:"tracking-123",hasLabel:true,canRefresh:true,amount:90}];
      show(s,"history");
      assert.match(pane.innerHTML,/data-ship="refresh"/);
      if (status==="ready") {
        assert.match(pane.innerHTML,/data-ship="send-label"/);
        assert.match(pane.innerHTML,channel==="instagram" ? /Enviar rastreo/ : /Enviar guía/);
        assert.match(pane.innerHTML,/data-ship="print"/);
        assert.match(pane.innerHTML,/data-ship="pdf"/);
      } else {
        assert.doesNotMatch(pane.innerHTML,/data-ship="(?:send-label|print|pdf)"|tracking-123/,channel+" "+status);
      }
    }
  }
});


// Each fixture starts a fresh panel. Only the simulated browser's device key
// and storage survive. Exercise the real input, close, save and restore paths.
test("Salir justo al escribir conserva el borrador del chat sin compartirlo con otro",async()=>{
  const key=await webcrypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const records=new Map();
  const localStorage={getItem:k=>records.get(k)??null,setItem:(k,v)=>records.set(k,v),removeItem:k=>records.delete(k)};
  async function enter(chat,activation=null) {
    const {panel,env,pane,ui}=fixture();
    Object.assign(env,{crypto:webcrypto,localStorage,TextEncoder,TextDecoder,atob,btoa,queueMicrotask});
    const s={key:chat,role:"sales",view:"new",fields:{},overview:{configured:true,shipments:[],activation}};
    await panel.startDraft(s,key);
    const elements=new Proxy({},{get:(fields,name)=>fields[name]??={value:""}});
    ui["#shippingDraft"]={elements};
    pane.replaceChildren=()=>{};
    return {s,async edit(street,folio){
      elements["to.street"].value=street;
      elements["to.postalCode"].value="06000";
      elements["parcel.weight"].value="2.5";
      elements.folio.value=folio;
      pane.input({target:{name:"folio",matches:()=>true,closest:()=>true,setCustomValidity(){}}});
      panel.close();
      await panel.saved(s);
      assert.equal(s.draftStatus,"saved");
    }};
  }
  const first=await enter("chat-A");
  await first.edit("Calle Norte 12","A-01");
  const second=await enter("chat-B");
  assert.equal(second.s.draft,undefined);
  await second.edit("Calle Sur 54","B-02");
  assert.equal(records.size,2);
  assert.equal((await enter("chat-A",{code:"00000000"})).s.draft,undefined);
  const {s:{draft}}=await enter("chat-A");
  assert.equal(draft.to.street,"Calle Norte 12");
  assert.equal(draft.to.postalCode,"06000");
  assert.equal(draft.parcel.weight,"2.5");
  assert.equal(draft.folio,"A-01");
  assert.equal((await enter("chat-B")).s.draft.folio,"B-02");
});

test("Una cotización anterior ya comprada no elimina la captura de un pedido diferente",async()=>{
  const {show,s,env,calls}=fixture();
  const current={from:{},to:{street:"Calle Nueva 16"},parcel:{weight:"3"},folio:"NUEVO-03"};
  s.beforeResume={draft:current,restored:true,draftQuoteId:null};
  let removed=false;
  s.store={remove(){removed=true;return true}};
  env.handle=()=>({shipment:{id:s.quote.quoteId,status:"ready",amount:99.99}});
  show();
  await tick();
  assert.equal(s.view,"history");
  assert.equal(removed,false);
  assert.deepEqual(s.draft,current);
  assert.deepEqual(calls.map(c=>c.action),["balance"]);
});
