const base = "https://tnajelbyzkrifukfgnxv.supabase.co";
const crm = "https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm/api/config";
const origin = "https://bormex-edergustavo.github.io";
const url = "https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-seguimientos";
const token = "Basic " + btoa("panel:testing-only");
const key = "mock-key-only";
const config = {panelAuthConfigured:true, teamEnabled:true,role:"sales"};
const example = {id:"f85af751-90de-4d35-8b16-543240e5f641", version:17, field:"sent", value:true};
let edge;
Deno.serve = fn=>{edge=fn;};
let env = {};
Deno.env.get = name=>env[name];
await import("../supabase/functions/bormex-seguimientos/index.ts");
function eq(a,b,why="diferencia"){
 if(JSON.stringify(a)!==JSON.stringify(b)) throw Error(why+" "+JSON.stringify(a)+" vs "+JSON.stringify(b));
}
function run(name,want,options={}){
 Deno.test(name, async()=>{
  const calls=[];
  env={SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:key,...options.env};
  globalThis.fetch=async (path,params)=>{
   calls.push({path,params});
   if(options.offline===calls.length)throw Error("sensitive");
   if(path===crm)return Response.json(options.config??config,{status:options.auth??200});
   return Response.json(options.reply??{ok:true},{status:options.status??200});
  };
  const headers={origin,authorization:token,"content-type":"application/json",...options.headers};
  if(options.remove)delete headers[options.remove];
  const method=options.method??(options.body?"POST":"GET");
  const req = new Request(url+(options.path??""),{method,headers,body: typeof options.body==="string"?options.body:JSON.stringify(options.body)});
  const response=await edge(req);
  eq(response.status,want,"status");
  eq(response.headers.get("access-control-allow-origin"),origin);
  eq(response.headers.get("cache-control"),"private, no-store");
  const content=await response.text();
  eq([key,token,"sensitive"].some(v=>content.includes(v)),false,"contenido privado");
  if(options.error)eq(JSON.parse(content),{error:options.error});
  if(want===200)eq(JSON.parse(content),options.reply??{ok:true});
  eq(calls.length, options.calls??(want===200?2:0),"número llamadas");
  if(calls.length){
   eq(calls[0].path,crm);
   eq(calls[0].params.headers,{authorization:token});
   eq(calls[0].params.redirect,"error");
  }
  if(calls.length>1){
   const {path,params}=calls[1];
   eq(params.redirect,"error");
   eq(params.headers.authorization,"Bearer "+key);
   eq(params.headers.apikey,key);
   eq(path,base+"/rest/v1/rpc/bormex_seguimientos_"+(method==="GET"?"listar":"marcar"));
   eq(JSON.parse(params.body),method==="GET"?{p_count:options.path==="?count=1"}:
     {p_id:options.body.id,p_version:options.body.version,p_field:options.body.field,p_value:options.body.value});
  }
 });
}
run("preflight",204,{method:"OPTIONS",remove:"authorization"});
run("sesión comercial",200,{reply:{items:[],count:0}});
run("contador",200,{path:"?count=1",reply:{count:29}});
run("administración",200,{config:{...config,role:"ads"},remove:"origin"});
run("marca enviado",200,{body:example,reply:{...example,version:18}});
run("reabrir atendido",200,{body:{...example,version:0,field:"done",value:false}});
run("revertir mensaje",200,{body:{...example,value:false}});
run("origen incorrecto",403,{headers:{origin:"https://ejemplo.invalid"}});
run("origen null",403,{headers:{origin:"null"}});
run("método",405,{method:"DELETE"});
run("ruta",404,{path:"/mas"});
run("query no válida",400,{path:"?foo=1"});
run("sin sesión",401,{remove:"authorization"});
run("sesión incompleta",401,{headers:{authorization:"Basic "+btoa("sin-separador")}});
run("rol rechazado",403,{config:{...config,role:"other"},calls:1});
run("panel desactivado",403,{config:{...config,panelAuthConfigured:false},calls:1});
run("equipo desactivado",403,{config:{...config,teamEnabled:false},calls:1});
run("CRM denegado",401,{auth:403,calls:1});
run("CRM fuera de servicio",503,{auth:502,calls:1});
run("CRM sin respuesta",503,{offline:1,calls:1});
run("RPC sin respuesta",503,{offline:2,calls:2});
run("RPC no operativo",503,{status:403,calls:2,reply:{error:"sensitive"}});
run("destino de datos inválido",503,{env:{SUPABASE_URL:"https://otro.invalid"},calls:1});
run("sin credencial de servicio",503,{env:{SUPABASE_SERVICE_ROLE_KEY:""},calls:1});
run("conflicto",409,{body:example,calls:2,reply:{error:"conflict"},error:"conflict"});
run("no existe",404,{body:example,calls:2,reply:{error:"missing"},error:"missing"});
run("error no especificado",400,{body:example,calls:2,reply:{error:"sensitive"},error:"invalid"});
run("mal tipo de contenido",415,{body:example,calls:1,headers:{"content-type":"text/plain"}});
run("exceso de bytes",413,{body:"b".repeat(2050),calls:1});
run("JSON roto",400,{body:"{]",calls:1});
for(const [i,patch] of [{id:"abc"},{version:-1},{version:"1"},{version:1.3},{version:2147483648},{field:"otros"},{value:1},{value:null},{enviar:true}].entries()){
 run("cambio inválido "+i,400,{body:{...example,...patch},calls:1});
}
