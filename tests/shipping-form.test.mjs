import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {shippingRoute} from "../supabase/functions/bormex-crm/shipping.mjs";

const chat = "whatsapp_qa_form_a", other = "whatsapp_qa_form_b";
const token = "ab".repeat(32);
const digest = value => createHash("sha256").update(value).digest("hex");
const id = "11111111-2222-4333-8444-555555555555";
const expiresAt = "2030-05-01T12:00:00Z";
const recipient = {
  name:"María Reyes",phone:"5500000000",email:"prueba@example.org",street:"Calle de Prueba 8",
  postalCode:"06000",colony:"Centro (Área 1)",city:"Cuauhtémoc",state:"Ciudad de México",
  reference:"Junto al portal"
};
const formPath = "/rest/v1/rpc/bormex_shipping_form";

// Stub only the service contract. The Postgres fixture checks actual row
// locking, single-use tokens, expiry and per-conversation isolation.
function fixture(replies=[],settings={}) {
  const env={PANEL_PASSWORD:"test-panel",SUPABASE_SERVICE_ROLE_KEY:"test-service",...settings};
  const calls=[], chats=[];
  const db=async (path,options)=>{
    const params=JSON.parse(options.body);
    calls.push({path,params,method:options.method});
    const next=replies.shift();
    if(next===undefined) throw Error("unexpected database access");
    const value=typeof next==="function" ? next(params) : next;
    return value instanceof Response ? value : Response.json(value);
  };
  async function request(role,body,expected=200,options={}) {
    const path=role==="recipient" ? "/api/shipping/form" : "/api/shipping";
    const req=new Request("https://example.org"+path,{
      method:"POST",headers:{"content-type":"application/json; charset=utf-8"},
      body:JSON.stringify(body),...options
    });
    let invoked=false;
    const response=await shippingRoute(req,role,{
      db,env:k=>env[k],
      findChat:async id=>{chats.push(id);return id==="missing" ? null : {id};},
      provider:()=>{invoked=true;throw Error("unexpected Skydropx access");}
    });
    assert.equal(invoked,false);
    assert.match(response.headers.get("cache-control"),/no-store/);
    assert.equal(response.headers.get("x-content-type-options"),"nosniff");
    const data=await response.json();
    assert.equal(response.status,expected,JSON.stringify(data));
    assert.doesNotMatch(JSON.stringify(data),/test-service|test-panel|private-error|token_hash|private-chat/);
    if(expected!==200) {
      assert.deepEqual(Object.keys(data),["error"]);
      assert.ok(data.error);
    }
    return data;
  }
  const staff=(action,fields={},expected=200,role="ads")=>request(role,{conversationId:chat,action,...fields},expected);
  const customer=(action,fields={},expected=200,options={})=>request("recipient",{token,action,...fields},expected,options);
  return {staff,customer,calls,chats,env};
}

test("El mismo chat recupera su enlace pendiente y no envía el token al almacenamiento",async()=>{
  let saved;
  const f=fixture([
    ({p_id,p_hash})=>saved={id:p_id,hash:p_hash,expiresAt,private:"private-chat"},
    ()=>saved,
    ({p_id,p_hash})=>({id:p_id,hash:p_hash,expiresAt}),
    ()=>saved,
  ],{SALES_PANEL_PASSWORD:"test-sales"});
  const first=await f.staff("form-link",{id,token});
  assert.match(first.token,/^[0-9a-f]{64}$/);
  assert.notEqual(first.token,token);
  assert.notEqual(first.pending.id,id);
  assert.deepEqual(first,{token:first.token,pending:{id:saved.id,expiresAt}});
  assert.deepEqual(f.calls[0],{path:formPath,method:"POST",params:{
    p_action:"link",p_chat:chat,p_id:saved.id,p_hash:digest(first.token)
  }});
  assert.deepEqual(await f.staff("form-link",{},200,"sales"),first);
  const another=await f.staff("form-link",{conversationId:other});
  assert.equal(f.calls[2].params.p_chat,other);
  assert.notEqual(another.token,first.token);
  assert.ok(!JSON.stringify(f.calls).includes(first.token));
  f.env.SUPABASE_SERVICE_ROLE_KEY="test-service-rotated";
  const conflict=await f.staff("form-link",{},409);
  assert.ok(!conflict.error.includes(first.token));
  f.env.SUPABASE_SERVICE_ROLE_KEY="";
  await f.staff("form-link",{},503);
  assert.equal(f.calls.length,4);
});

test("El destinatario consulta y envía una dirección sin recibir el chat ni respuestas anteriores",async()=>{
  const privateFields={id,chat:"private-chat",address:recipient,token_hash:digest(token)};
  const f=fixture([{status:"pending",expiresAt,...privateFields},
    {status:"submitted",...privateFields},{status:"submitted",...privateFields},{used:true,...privateFields}]);
  const extras={conversationId:other,id,p_chat:other,role:"ads",draft:{insured:true}};
  assert.deepEqual(await f.customer("status",{...extras,address:recipient}),{status:"pending",expiresAt});
  const address={...recipient,name:"  María Reyes  ",company:" Ejemplo ",interior:" 3B ",...extras};
  assert.deepEqual(await f.customer("submit",{address,...extras}),{status:"submitted"});
  assert.deepEqual(await f.customer("status"),{status:"submitted"});
  await f.customer("submit",{address:recipient},409);
  const p_hash=digest(token);
  assert.deepEqual(f.calls.map(item=>item.params),[
    {p_action:"status",p_hash},
    {p_action:"submit",p_hash,p_address:{...recipient,company:"Ejemplo",interior:"3B"}},
    {p_action:"status",p_hash},
    {p_action:"submit",p_hash,p_address:{...recipient,company:""}},
  ]);
  assert.ok(f.calls.every(c=>c.method==="POST" && c.path===formPath));
  assert.ok(!JSON.stringify(f.calls).includes(token));
  assert.deepEqual(f.chats,[]);
});

test("El servidor bloquea datos incompletos o inválidos antes de consumir el enlace",async()=>{
  const f=fixture([{status:"submitted"}]);
  await f.customer("submit",{},400);
  for(const field of Object.keys(recipient)) {
    for(const value of [undefined,"  ",null,10]) {
      await f.customer("submit",{address:{...recipient,[field]:value}},400);
    }
  }
  for(const invalid of [
    {email:"correo@"},{phone:"+525500000000"},{phone:"12345abcde"},{postalCode:"6000"},
    {postalCode:"0600A"},{name:"123"},{street:"-- 9"},{reference:"texto\najeno"},
    {name:"N".repeat(31)},{company:"A".repeat(61)},{interior:"B".repeat(21)},
    {reference:"R".repeat(41)},{colony:"C".repeat(81)},{street:"Z".repeat(38),interior:"34"}
  ]) await f.customer("submit",{address:{...recipient,...invalid}},400);
  assert.equal(f.calls.length,0);
  assert.deepEqual(await f.customer("submit",{address:recipient}),{status:"submitted"});
  assert.deepEqual(f.calls[0].params.p_address,{...recipient,company:""});
});

test("El permiso de formulario nunca concede lectura, compra o gestión del CRM",async()=>{
  const f=fixture();
  for(const action of ["overview","connect","origins","catalog","quote","proposal","choose","requote",
    "buy","refresh","label","devices","approve-device","revoke-device","form-link","form-info",
    "form-cancel","form-seen","link","read","seen","cancel"]) {
    await f.customer(action,{id,conversationId:chat,confirm:true,role:"ads"},410);
  }
  for (const bad of [undefined,[],null,"",token.slice(1),token+"a",token.toUpperCase(),"x".repeat(64)]) {
    await f.customer("status",{token:bad},410);
    await f.customer("submit",{token:bad,address:recipient},410);
  }
  await f.customer("status",{},405,{method:"GET",body:undefined});
  await f.customer("status",{},415,{headers:{"content-type":"text/plain"}});
  await f.customer("status",{},400,{body:"{"});
  await f.customer("status",{padded:"x".repeat(32768)},413);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.chats,[]);
});

test("Información, lectura y cancelación pertenecen al chat del operador y al ID seleccionado",async()=>{
  const pending={id,expiresAt};
  const latest={id,submittedAt:"2030-05-01T10:00:00Z",address:recipient};
  const f=fixture([{pending,latest:null},{changed:true},{pending:null,latest:null},{gone:true},
    {gone:true},{pending:null,latest}]);
  assert.deepEqual(await f.staff("form-info",{id,token}),{pending,latest:null});
  await f.staff("form-cancel",{id,conversationId:other},409);
  assert.deepEqual(await f.staff("form-cancel",{id}),{pending:null,latest:null});
  await f.customer("status",{},410);
  await f.customer("submit",{address:recipient},410);
  assert.deepEqual(await f.staff("form-seen",{id,token}),{pending:null,latest});
  for(const action of ["form-cancel","form-seen"])await f.staff(action,{id:"missing"},400);
  assert.deepEqual(f.calls.map(c=>c.params),[
    {p_action:"read",p_chat:chat},
    {p_action:"cancel",p_chat:other,p_id:id},
    {p_action:"cancel",p_chat:chat,p_id:id},
    {p_action:"status",p_hash:digest(token)},
    {p_action:"submit",p_hash:digest(token),p_address:{...recipient,company:""}},
    {p_action:"seen",p_chat:chat,p_id:id}
  ]);
});

test("Ventas requiere un dispositivo autorizado para cada operación con domicilios",async()=>{
  const deviceToken="55".repeat(32);
  const f=fixture([{approved:false},{approved:true},{pending:null,latest:null}]);
  for(const action of ["form-link","form-info","form-seen","form-cancel","flow-status"]) {
    await f.staff(action,{id},403,"guest");
    await f.staff(action,{id},403,"sales");
    await f.staff(action,{id,conversationId:"missing"},404);
  }
  assert.deepEqual(f.calls,[]);
  await f.staff("form-link",{deviceToken},403,"sales");
  assert.deepEqual(await f.staff("form-info",{deviceToken},200,"sales"),{pending:null,latest:null});
  const permission={method:"POST",path:"/rest/v1/rpc/bormex_shipping_device",
    params:{p_action:"check",p_hash:digest(deviceToken),p_id:null}};
  assert.deepEqual(f.calls,[permission,permission,{method:"POST",path:formPath,params:{p_action:"read",p_chat:chat}}]);
});

test("Una interrupción o respuesta inesperada no confirma un domicilio ni expone información interna",async()=>{
  const f=fixture([{invalid:true},{status:"pending",expiresAt},new Response("private-error",{status:503}),
    ()=>{throw Error("private-error")},{status:"unknown",details:"private-error"}]);
  await f.customer("submit",{address:recipient},400);
  await f.customer("submit",{address:recipient},503);
  for(let i=0;i<3;i++)await f.customer("status",{},503);
  assert.equal(f.calls.length,5);
});

const {prepareShippingFlow,receiveShippingFlow} = await import("../supabase/functions/bormex-crm/shipping.mjs");
let testAccount=6500000;
function nativeFixture({status="PUBLISHED",quality="AVAILABLE",errorCode=141010,throws=false}={}) {
  const account=String(++testAccount);
  const env={PANEL_PASSWORD:"pw",SUPABASE_SERVICE_ROLE_KEY:"service",WHATSAPP_PHONE_NUMBER_ID:"77",WHATSAPP_BUSINESS_ACCOUNT_ID:account};
  const records=new Map(),writes=[];
  const services={
    env:k=>env[k],
    findChat:async id=>({id,channel:"whatsapp",phone:id.slice(9)}),
    db:async(path,{body})=>{
      assert.equal(path,formPath);
      const {p_chat,p_action,p_hash,p_address,p_id}=JSON.parse(body);
      if(p_action==="link") {
        if(!records.has(p_chat))records.set(p_chat,{pending:{id:p_id,expiresAt},hash:p_hash});
        const r=records.get(p_chat);
        return Response.json({...r.pending,hash:r.hash});
      }
      if(p_action==="read")return Response.json(records.get(p_chat)||{});
      assert.equal(p_action,"submit");
      const r=Array.from(records.values()).find(x=>x.hash===p_hash);
      if(!r?.pending)return Response.json({gone:true});
      writes.push(p_address);
      r.latest={id:r.pending.id,address:p_address};r.pending=null;
      return Response.json({status:"submitted"});
    },
    flowAuth:async()=>({token:"wa",proof:"proof",version:"v26.0"}),
    flowFetch:async url=>{
      if(throws)throw Error("offline");
      assert.equal(url.pathname,"/v26.0/"+account+"/flows");
      const health_status={can_send_message:quality,entities:[{entity_type:"BUSINESS",can_send_message:quality,errors:[{error_code:errorCode}]}]};
      return Response.json({data:[{id:"123",name:"Bormex - Datos de envio CRM v1",status,health_status}]});
    }
  };
  const make=async(conversationId,action="form-link",id)=>(await shippingRoute(new Request("https://test/api/shipping",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({conversationId,action,id})}),"ads",services)).json();
  return {services,writes,records,make};
}
test("Guías conserva la solicitud sin permitir envío si Meta bloquea el formulario o sigue en borrador",async()=>{
  for(const config of [{status:"DRAFT"},{quality:"BLOCKED"},{quality:"LIMITED",errorCode:141006},{throws:true}]){
    const {make,services}=nativeFixture(config),to="525500000001",conversationId="whatsapp_"+to;
    const form=await make(conversationId);
    assert.equal(form.nativeAvailable,false);
    assert.match(form.token,/^[0-9a-f]{64}$/);
    assert.deepEqual(await make(conversationId,"flow-status",form.pending.id),{utilityStatus:"unavailable"});
    await assert.rejects(prepareShippingFlow({token:form.token,to,conversationId,role:"sales"},services),{status:503});
  }
});
test("El estado de plantilla corresponde sólo a la solicitud vigente y no expone datos ni permisos",async()=>{
  const {services,make,records}=nativeFixture({quality:"LIMITED"});
  const conversationId="whatsapp_525500000001";
  const {pending}=await make(conversationId);
  const status=id=>make(conversationId,"flow-status",id);
  let count=0;
  services.flowPreview=reference=>"Entrega de "+reference;
  for(const value of ["pending","approved","billing","unavailable",{token:"unexpected"}]) {
    services.flowOptions=async flowId=>{count++;assert.equal(flowId,"123");return {utilityStatus:value};};
    const expected={utilityStatus:typeof value==="string"?value:"unavailable"};
    if(value==="approved")expected.utilityText="Entrega de BMX-"+pending.id.slice(0,8).toUpperCase();
    assert.deepEqual(await status(pending.id),expected);
  }
  assert.deepEqual(await status(id),{utilityStatus:"expired"});
  records.clear();
  assert.deepEqual(await status(pending.id),{utilityStatus:"expired"});
  assert.equal(count,5);
});
test("Solo se ofrece la plantilla alternativa aprobada cuando falta la de servicio y la cuenta admite el envío",async()=>{
  const {services,make}=nativeFixture({quality:"LIMITED"});
  const chat="whatsapp_525500000001";
  const {pending}=await make(chat);
  services.flowPreview=()=>"Solicitud con folio";
  for (const [utilityStatus,marketingStatus,result] of [
    ["pending","approved",{utilityStatus:"pending",marketingStatus:"approved"}],
    ["unavailable","approved",{utilityStatus:"unavailable",marketingStatus:"approved"}],
    ["billing","approved",{utilityStatus:"billing"}],
    ["pending","billing",{utilityStatus:"billing"}],
    ["approved","approved",{utilityStatus:"approved",utilityText:"Solicitud con folio"}],
    ["pending","pending",{utilityStatus:"pending"}],
    [null,"approved",{utilityStatus:"unavailable"}]
  ]) {
    services.flowOptions=async()=>({utilityStatus,marketingStatus});
    assert.deepEqual(await make(chat,"flow-status",pending.id),result);
  }
});
test("La plantilla de Ventas revalida el dispositivo en el envío, incluso si antes estaba autorizado",async()=>{
  const {services,make}=nativeFixture();
  const to="525500000001",conversationId="whatsapp_"+to,deviceToken="55".repeat(32);
  const {token}=await make(conversationId);
  const db=services.db;
  let approved=true,checks=0;
  services.db=async(path,params)=>{
    if(path===formPath)return db(path,params);
    checks++;
    assert.equal(path,"/rest/v1/rpc/bormex_shipping_device");
    assert.deepEqual(JSON.parse(params.body),{p_action:"check",p_hash:digest(deviceToken),p_id:null});
    return Response.json({approved});
  };
  const choice={token,role:"sales",to,conversationId,confirmUtility:true};
  await assert.rejects(prepareShippingFlow(choice,services),{status:403});
  const valid=await prepareShippingFlow({...choice,deviceToken},services);
  assert.equal(valid.flowId,"123");
  assert.match(valid.reference,/^BMX-[A-F0-9]{8}$/);
  const marketing={token,role:"sales",to,conversationId,confirmMarketing:true};
  await assert.rejects(prepareShippingFlow(marketing,services),{status:403});
  await assert.rejects(prepareShippingFlow({...choice,deviceToken,confirmMarketing:true},services),{status:400});
  const alternative=await prepareShippingFlow({...marketing,deviceToken},services);
  assert.deepEqual(alternative,{flowId:valid.flowId,flowToken:valid.flowToken});
  approved=false;
  await assert.rejects(prepareShippingFlow({...choice,deviceToken},services),{status:403});
  await assert.rejects(prepareShippingFlow({...marketing,deviceToken},services),{status:403});
  assert.deepEqual(await prepareShippingFlow({...choice,role:"ads"},services),valid);
  assert.equal(checks,4);
});
test("WhatsApp limitado por verificación permite opción manual con advertencia, sin mezclar solicitudes, tokens ni teléfonos",async()=>{
  const {make,writes,records,services}=nativeFixture({quality:"LIMITED"});
  const to="525500000001",conversationId="whatsapp_"+to,otherId="whatsapp_525500000002";
  const form=await make(conversationId),another=await make(otherId);
  assert.equal(form.nativeAvailable,true);assert.equal(form.nativeLimited,true);
  const input={token:form.token,role:"sales",to,conversationId};
  for (const invalid of [{role:"recipient"},{to:"525500000002"},{conversationId:otherId}])
    await assert.rejects(prepareShippingFlow({...input,...invalid},services),{status:403});
  await assert.rejects(prepareShippingFlow({...input,token:another.token},services),{status:409});
  const flow=await prepareShippingFlow(input,services);
  const reply={token:flow.flowToken,from:"5215500000001",conversationId,address:recipient};
  for(const invalid of [{from:"525500000002"},{token:form.token},{token:"bmx1."+form.token},
      {from:"525500000002",conversationId:otherId},{address:{...recipient,reference:" "}}]){
    assert.equal((await receiveShippingFlow({...reply,...invalid},services)).accepted,false);
  }
  assert.equal(writes.length,0);
  assert.deepEqual(await receiveShippingFlow(reply,services),{accepted:true});
  assert.deepEqual(await receiveShippingFlow(reply,services),{accepted:true,duplicate:true});
  assert.equal(writes.length,1);assert.equal(writes[0].postalCode,"06000");
  assert.equal(records.get(otherId).pending.id,another.pending.id);
  await assert.rejects(prepareShippingFlow(input,services),{status:409});
});
