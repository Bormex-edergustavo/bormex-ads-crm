import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import vm from "node:vm";

const source = readFileSync(new URL("../supabase/functions/bormex-confirmaciones/index.ts", import.meta.url), "utf8");
const files = new Map(), records = new Map(), extraProofs = new Map();
beforeEach(()=>{ files.clear(); records.clear(); extraProofs.clear(); });
const privateKeys = {reviewer:"A".repeat(43), uploader:"B".repeat(43), shortUploader:"test01"};
const digest = value => createHash("sha256").update(value).digest("hex");
let handle;
async function backend(input, options = {}) {
  const { pathname, searchParams } = new URL(input);
  const method = options.method || "GET";
  if (pathname.endsWith("/crm_review_access")) {
    const role = Object.keys(privateKeys).find(role => searchParams.get("digest") === "eq."+digest(privateKeys[role]));
    return Response.json(role ? [{access_role:role==="shortUploader"?"uploader":role}] : []);
  }
  if (pathname.startsWith("/storage/v1/object/")) {
    if (method === "DELETE") {
      JSON.parse(options.body).prefixes.forEach(path=>files.delete(path));
      return Response.json([]);
    }
    const path = pathname.replace("/authenticated/","/").split("/").slice(-2).join("/");
    if (method === "POST") files.set(path,options.body);
    return new Response(method === "POST" ? null : files.get(path));
  }
  if (pathname.endsWith("/crm_review_extra_proofs")) {
    if (method === "POST") {
      const entry = JSON.parse(options.body);
      const key = entry.batch_id+"/"+entry.position;
      if (extraProofs.has(key)) return Response.json({}, {status:409});
      extraProofs.set(key,entry);
      return new Response(null,{status:201});
    }
    if (searchParams.has("created_at")) return Response.json([]);
    return Response.json([...extraProofs.values()].filter(item=>[...searchParams].every(([key,value])=>
      key==="select" || "eq."+item[key]===value)));
  }
  if (pathname.endsWith("/rpc/finish_crm_review_proofs")) {
    const {p_id,p_batch,p_count,p_new} = JSON.parse(options.body);
    if (p_new && records.has(p_id)) return Response.json(false);
    const items = Array.from({length:p_count},(_,i)=>extraProofs.get(p_batch+"/"+(i+1)));
    if (!items.every(item=>item?.target_id===p_id)) return Response.json({code:"22023"},{status:400});
    if (p_new) await backend("https://test.local/rest/v1/crm_payment_reviews",{method:"POST",body:JSON.stringify(p_new)});
    if (!records.has(p_id)) return Response.json({code:"P0002"},{status:404});
    items.forEach(item=>{item.review_id=p_id;});
    records.get(p_id).extra_proofs=[...extraProofs.values()].filter(item=>item.review_id===p_id);
    return Response.json(true);
  }
  assert.equal(pathname,"/rest/v1/crm_payment_reviews","Only the review ledger may be changed");
  const id = searchParams.get("id")?.slice(3);
  const record = records.get(id);
  // Apply the server's select projection, including extra_proofs as a nested field.
  const fields = searchParams.get("select")?.replace(/:\w+\([^)]*\)/g,"").split(",");
  const project = row => !fields || fields.includes("*") ? row :
    Object.fromEntries(fields.map(k=>[k,row[k]]));
  if (method === "POST") {
    const item = JSON.parse(options.body);
    item.confirmed_at = null;
    Object.defineProperty(item,"is_archived",{enumerable:true,get() {
      return Boolean(item.confirmed_at && item.excel_recorded_at && (item.kind === "supplement" || item.system_recorded_at));
    }});
    records.set(item.id,item);
    return Response.json([project(item)],{status:201});
  }
  if (method === "PATCH") {
    const update = JSON.parse(options.body);
    const [column] = Object.keys(update);
    const predicate = searchParams.get(column);
    if (update[column] === null) assert(predicate.startsWith("eq."));
    else assert.equal(predicate,"is.null");
    if (column === "system_recorded_at") assert.equal(searchParams.get("kind"),"eq.sale");
    if (record && (predicate === "is.null" ? !record[column] : record[column] === predicate.slice(3)) && (!searchParams.has("kind") || "eq."+record.kind === searchParams.get("kind"))) Object.assign(record,update);
    return new Response(null,{status:204});
  }
  if (id) return Response.json(record?[project(record)]:[]);
  return Response.json([...records.values()].filter(row =>
    "eq."+row.kind === searchParams.get("kind") &&
    searchParams.get("is_archived") === "eq."+row.is_archived &&
    ["confirmed_at","excel_recorded_at","system_recorded_at"].every(col => !searchParams.has(col) ||
      (row[col] ? "not.is.null" : "is.null") === searchParams.get(col))).map(project));
}
vm.runInNewContext(stripTypeScriptTypes(source,{mode:"transform"}), {
  Deno:{env:{get:k=>k==="SUPABASE_URL"?"https://test.local":"local-service"},serve:fn=>{handle=fn;}},
  fetch:backend, crypto, Request, Response, File, URL, URLSearchParams, TextEncoder, console
});
function call(path,role="reviewer",options={}) {
  return handle(new Request("https://test.local/bormex-confirmaciones"+path,{
    ...options,headers:{"x-review-key":privateKeys[role] || "invalid"}
  }));
}
function form(kind) {
  const f = new FormData();
  f.set("id",randomUUID()); f.set("kind",kind);
  f.set("note",new Blob([Buffer.from("89504e470d0a1a0a","hex")]),"nota.png");
  f.set("proof",new Blob(["%PDF-1.7 test"]),"pago.pdf");
  return f;
}
test("Un documento antiguo del sitio se actualiza conservando el enlace privado del equipo", () => {
  const frontend=readFileSync(new URL("../payment-reviews.js",import.meta.url),"utf8");
  const start=new URL("https://crm.test/panel/?v=anterior#equipo="+"x".repeat(43));
  let next;
  const status={textContent:""};
  const document={getElementById:id=>id==="reviewMessage"?status:null};
  const run=href=>vm.runInNewContext(frontend,{document,URL,location:{href,replace:url=>{next=new URL(url);}}});
  run(start.href);
  assert.equal(next.hash,start.hash); assert.equal(next.pathname,start.pathname);
  assert.equal(next.searchParams.get("v"),"anterior");
  const updated=next.href; next=null; run(updated);
  assert.equal(next,null); assert.match(status.textContent,/Actualiza/);
});
test("Actualizar una marca conserva las páginas abiertas, con filtros y cursores vigentes", async () => {
  const frontend = readFileSync(new URL("../payment-reviews.js", import.meta.url), "utf8");
  const pages = [{items:[4,3],next:3}, {items:[2,1],next:1}];
  const urls = [];
  const scope = {version:1,request:async path => {
    urls.push(path);
    return Response.json(pages.shift());
  }};
  const source = frontend.slice(frontend.indexOf("async function readPages("), frontend.indexOf("async function list("));
  const readPages = vm.runInNewContext(source+";readPages",scope);
  const filters = () => new URLSearchParams({kind:"sale",scope:"active",status:"confirmed"});
  const refreshed = await readPages(filters(),2,1);
  assert.deepEqual(Array.from(refreshed.items),[4,3,2,1]);
  assert.equal(refreshed.next,1);
  assert.equal(refreshed.pages,2);
  assert.deepEqual(urls,["/records?"+filters(),"/records?"+filters()+"&before=3"]);
  pages.push({items:[4],next:null});
  assert.equal((await readPages(filters(),2,1)).pages,1);
  pages.push({items:[5,4],next:4});
  scope.version++;
  assert.equal(await readPages(filters(),2,1),undefined);
  assert.equal(urls.length,4);
});
test("Ventas y complementos admiten una nota PDF con comprobante de imagen sin perder permisos ni duplicar", async () => {
  for (const kind of ["sale","supplement"]) {
    const body=form(kind), id=body.get("id"), prefix="/records/"+id;
    const note="%PDF-1.7 nota "+kind, proof=Buffer.from("89504e470d0a1a0a","hex");
    body.set("note",new Blob([note],{type:"application/octet-stream"}),"nota.pdf");
    body.set("proof",new Blob([proof]),"pago.png");
    const submit=()=>call("/records","shortUploader",{method:"POST",body});
    assert.equal((await submit()).status,201);
    assert.equal((await submit()).status,200);
    const row=await (await call(prefix)).json();
    assert.equal(row.kind,kind);
    assert.equal(row.note_type,"application/pdf");
    assert.equal(row.proof_type,"image/png");
    assert.equal(row.confirmed_at,null);
    assert.equal((await call(prefix+"/note","shortUploader")).status,403);
    const saved=await call(prefix+"/note");
    assert.equal(saved.headers.get("content-type"),"application/pdf");
    assert.equal(await saved.text(),note);
    assert.deepEqual(Buffer.from(await (await call(prefix+"/proof")).arrayBuffer()),proof);
  }
  assert.equal(records.size,2);
  assert.equal(files.size,4);
});
test("Los archivos de tipo desconocido solo se descargan y la nota sigue siendo obligatoria", async () => {
  const body=form("sale"), id=body.get("id"), submit=()=>call("/records","reviewer",{method:"POST",body});
  body.delete("note");
  assert.equal((await submit()).status,400);
  body.set("note",new Blob([]),"vacío.pdf");
  assert.equal((await submit()).status,400);
  assert.equal(files.size,0);
  const contents="<p>Documento de prueba</p>";
  body.set("note",new Blob([contents],{type:"image/png"}),"nota.png");
  assert.equal((await submit()).status,201);
  const result=await call("/records/"+id+"/note");
  assert.equal(result.headers.get("content-type"),"application/octet-stream");
  assert.equal(result.headers.get("content-disposition"),"attachment");
  assert.equal(result.headers.get("x-content-type-options"),"nosniff");
  assert.equal(await result.text(),contents);
});
test("El origen del chat se conserva en privado y los complementos no heredan anuncios", async () => {
  for (const kind of ["sale","supplement"]) {
    const body=form(kind), id=body.get("id");
    const chat="test-chat:"+kind, ad="120000000000000001";
    body.set("sourceConversationId",chat);
    if (kind==="sale") body.set("adId",ad);
    const submit=()=>call("/records","reviewer",{method:"POST",body});
    const result=await submit();
    assert.equal(result.status,201);
    assert.equal(records.get(id).source_conversation_id,chat);
    assert.equal(records.get(id).source_ad_id,kind==="sale"?ad:null);
    for (const response of [result,await submit(),await call("/records/"+id),
        await call("/records?kind="+kind+"&status=all")]) {
      assert.doesNotMatch(await response.text(),/source_(?:conversation|ad)_id|test-chat|120000000000000001/);
    }
  }
});
test("Un origen ambiguo o un anuncio inválido no sube ni registra documentos", async () => {
  for (const [kind,chat,ad] of [
    ["sale",null,"12345678"],["sale","a b",null],["sale","x".repeat(513),null],
    ["sale","chat","invalid"],["supplement","chat","12345678"],["sale",["a","b"],null],
  ]) {
    const body=form(kind);
    if (chat) for (const value of [chat].flat()) body.append("sourceConversationId",value);
    if (ad) body.set("adId",ad);
    assert.equal((await call("/records","shortUploader",{method:"POST",body})).status,400);
  }
  assert.equal(records.size,0);
  assert.equal(files.size,0);
});
test("Varios comprobantes se vinculan al mismo folio de forma íntegra, privada e idempotente", async () => {
  for (const kind of ["sale","supplement"]) {
    const upload=form(kind), id=upload.get("id"), batch=randomUUID();
    const stage=async (position,body,selected=batch)=>{
      const part=new FormData();
      part.set("id",id); part.set("batch",selected); part.set("position",String(position));
      part.set("proof",new Blob(["%PDF-"+body]),"pago.pdf");
      return call("/proof-uploads","shortUploader",{method:"POST",body:part});
    };
    upload.set("batch",batch); upload.set("count","3");
    upload.set("sourceConversationId","chat-con-varios-comprobantes");
    if (kind==="sale") upload.set("adId","120000000000000001");
    const submit=()=>call("/records","reviewer",{method:"POST",body:upload});
    assert.equal((await stage(1,"dos")).status,201);
    assert.equal((await stage(1,"dos")).status,200);
    assert.equal((await stage(1,"distinto")).status,409);
    assert.equal((await submit()).status,409);
    assert(!records.has(id));
    assert.equal((await stage(2,"tres")).status,201);
    assert.equal((await stage(3,"cuatro")).status,201);
    assert.equal((await submit()).status,201);
    assert.equal((await submit()).status,200);
    const row=await (await call("/records/"+id)).json();
    assert.equal(row.extra_proofs.length,3);
    assert.equal(records.get(id).source_conversation_id,"chat-con-varios-comprobantes");
    assert.equal(records.get(id).source_ad_id,kind==="sale"?"120000000000000001":null);
    assert.equal(row.source_conversation_id,undefined);
    assert.equal(row.source_ad_id,undefined);
    for (const [i,item] of row.extra_proofs.entries()) {
      const url="/records/"+id+"/proofs/"+item.id;
      assert.equal(await (await call(url)).text(),"%PDF-"+["dos","tres","cuatro"][i]);
      assert.equal((await call(url,"shortUploader")).status,403);
      assert.equal((await call("/records/"+randomUUID()+"/proofs/"+item.id)).status,404);
    }
    const marked=await (await call("/records/"+id+"/confirm","reviewer",{method:"POST"})).json();
    const later=randomUUID(), options={method:"POST",body:JSON.stringify({batch:later,count:1})};
    await stage(1,"posterior",later);
    assert.equal((await call("/records/"+id+"/proofs","shortUploader",options)).status,403);
    for (let retry=0; retry<2; retry++) assert.equal((await call("/records/"+id+"/proofs","reviewer",options)).status,200);
    const after=await (await call("/records/"+id)).json();
    assert.equal(after.extra_proofs.length,4);
    assert.equal(after.confirmed_at,marked.confirmed_at);
    assert.equal(await (await call("/records/"+id+"/proof")).text(),"%PDF-1.7 test");
  }
});
test("Las dos colas conservan sus documentos, estados y permisos al reintentar", async () => {
  assert.equal((await call("/session","unknown")).status,401);
  assert.equal((await (await call("/session","shortUploader")).json()).role,"upload_only");
  assert.equal((await call("/records?kind=sale&status=pending","shortUploader")).status,403);
  const missing=form("sale"); missing.delete("proof");
  assert.equal((await call("/records","uploader",{method:"POST",body:missing})).status,400);
  for (const kind of ["sale","supplement"]) {
    const f=form(kind), id=f.get("id"), prefix="/records/"+id;
    const submit=()=>call("/records","shortUploader",{method:"POST",body:f});
    assert.equal((await submit()).status,201);
    assert.equal((await submit()).status,200);
    const list=async (kind,status)=>(await (await call("/records?kind="+kind+"&status="+status)).json()).items;
    assert.equal((await list(kind,"pending"))[0].id,id);
    assert(!(await list(kind==="sale"?"supplement":"sale","pending")).some(r=>r.id===id));
    assert.equal((await call(prefix+"/proof","shortUploader")).status,403);
    assert.equal((await call(prefix+"/confirm","shortUploader",{method:"POST"})).status,403);
    assert.equal((await call(prefix+"/proof","uploader")).status,403);
    assert.equal(await (await call(prefix+"/proof")).text(),"%PDF-1.7 test");
    assert.equal((await call(prefix+"/note")).headers.get("content-type"),"image/png");
    assert.equal((await call(prefix+"/confirm","uploader",{method:"POST"})).status,403);
    const confirm=async ()=>(await (await call(prefix+"/confirm","reviewer",{method:"POST"})).json()).confirmed_at;
    assert.equal((await call(prefix,"shortUploader")).status,403);
    assert.equal((await call(prefix,"uploader")).status,403);
    const selected = await (await call(prefix)).json();
    assert.equal(selected.id,id); assert.equal(selected.kind,kind);
    const first=await confirm();
    assert(first); assert.equal(await confirm(),first);
    assert.equal((await list(kind,"pending")).length,0);
    assert.equal((await list(kind,"confirmed"))[0].id,id);
  }
  assert.equal(files.size,4);assert.equal(records.size,2);
});

test("Excel se filtra en ventas y complementos y conserva su fecha al reintentar", async () => {
  async function create(kind) {
    const f = form(kind);
    assert.equal((await call("/records","shortUploader",{method:"POST",body:f})).status,201);
    return f.get("id");
  }
  const mark = (id,action,role="reviewer") => call("/records/"+id+"/"+action,role,{method:"POST"});
  const sale = await create("sale");
  const salesIn = async filter => (await (await call("/records?kind=sale&status=pending&system=pending&excel="+filter)).json()).items;
  assert((await salesIn("pending")).some(row=>row.id===sale));
  assert.equal((await mark(sale,"record-excel","uploader")).status,403);
  assert.equal((await mark(sale,"record-excel")).status,200);
  assert((await salesIn("recorded")).some(row=>row.id===sale));
  assert(!(await salesIn("pending")).some(row=>row.id===sale));
  for (const first of ["confirm","record-excel"]) {
    const id = await create("supplement");
    for (const role of ["shortUploader","uploader"]) assert.equal((await mark(id,"record-excel",role)).status,403);
    const firstResult = await (await mark(id,first)).json();
    assert.equal(Boolean(firstResult.confirmed_at),first==="confirm");
    assert.equal(Boolean(firstResult.excel_recorded_at),first==="record-excel");
    const filters = first==="confirm" ? "status=confirmed&excel=pending" : "status=pending&excel=recorded";
    const {items} = await (await call("/records?kind=supplement&"+filters)).json();
    assert(items.some(row=>row.id===id));
    const both = await (await mark(id,first==="confirm"?"record-excel":"confirm")).json();
    assert(both.confirmed_at && both.excel_recorded_at);
    const retry = await (await mark(id,"record-excel")).json();
    assert.equal(retry.excel_recorded_at,both.excel_recorded_at);
    assert.equal(retry.confirmed_at,both.confirmed_at);
  }
});

test("Las ventas se archivan con tres marcas y los complementos con dos, en cualquier orden", async () => {
  const orders = [
    ["confirm","record-system","record-excel"], ["confirm","record-excel","record-system"],
    ["record-system","confirm","record-excel"], ["record-system","record-excel","confirm"],
    ["record-excel","record-system","confirm"], ["record-excel","confirm","record-system"],
    ["confirm","record-excel"], ["record-excel","confirm"]
  ];
  for (const order of orders) {
    const kind = order.length === 3 ? "sale" : "supplement";
    const f = form(kind), id = f.get("id");
    assert.equal((await call("/records","shortUploader",{method:"POST",body:f})).status,201);
    const mark = (action,role="reviewer") => call("/records/"+id+"/"+action,role,{method:"POST"});
    const inScope = async scope => {
      const response = await call("/records?kind="+kind+"&status=all&scope="+scope);
      assert.equal(response.status,200);
      return (await response.json()).items.some(item=>item.id===id);
    };
    if (kind === "supplement") assert.equal((await mark("record-system")).status,400);
    for (const [index, action] of order.entries()) {
      assert.equal((await mark(action,"shortUploader")).status,403);
      const row = await (await mark(action)).json();
      const closed = index === order.length - 1;
      assert.equal(row.is_archived,closed);
      assert.equal(await inScope("active"),!closed);
      assert.equal(await inScope("archived"),closed);
      assert.deepEqual(await (await mark(action)).json(),row);
    }
    assert.equal(await (await call("/records/"+id+"/proof")).text(),"%PDF-1.7 test");
  }
});

test("Deshacer respeta el rol, la marca visible y la otra fecha, incluso después de archivar", async () => {
  for (const kind of ["sale","supplement"]) {
    const entry = kind === "sale" ? "record-system" : "record-excel";
    const columns = {confirm:"confirmed_at","record-system":"system_recorded_at","record-excel":"excel_recorded_at"};
    const actions = kind === "sale" ? ["confirm",entry,"record-excel"] : ["confirm",entry];
    for (const target of actions) {
      const f = form(kind), id = f.get("id");
      await call("/records","shortUploader",{method:"POST",body:f});
      const send = (action,role="reviewer",stamp) => call("/records/"+id+"/"+action,role,{
        method:"POST",body:stamp ? JSON.stringify({marked_at:stamp}) : undefined
      });
      for (const action of actions) await send(action);
      const complete = await (await call("/records/"+id)).json();
      const col = columns[target];
      const undo = "undo-"+target, original = complete[col];
      assert(complete.is_archived);assert(original);
      assert.equal((await send(undo,"shortUploader",original)).status,403);
      assert.equal((await send(undo,"reviewer")).status,400);
      assert.equal((await send(undo,"reviewer","2000-01-01T00:00:00.000Z")).status,409);
      assert.equal(records.get(id)[col],original);
      for (let retry=0; retry<2; retry++) {
        const res=await send(undo,"reviewer",original);assert.equal(res.status,200);
        const reopened=await res.json();
        assert.equal(reopened[col],null);
        for (const action of actions.filter(action=>action!==target)) assert.equal(reopened[columns[action]],complete[columns[action]]);
        assert.equal(reopened.is_archived,false);
      }
      assert.equal((await (await send(target)).json()).is_archived,true);
    }
  }
});

test("Eliminar requiere el permiso del equipo y la confirmación explícita del folio", async () => {
  const f = form("sale"), id = f.get("id");
  await call("/records","shortUploader",{method:"POST",body:f});
  const detail = "/records/"+id;
  const confirmation = {confirmed:true, kind:"sale", folio:1, proofs:1, marks:[null,null,null]};
  const remove = (body, role="reviewer") => call(detail,role,{method:"DELETE",body:JSON.stringify(body)});
  for (const role of ["shortUploader","uploader"]) assert.equal((await remove(confirmation,role)).status,403);
  for (const change of [{confirmed:false},{folio:0},{proofs:0},{marks:[]},{kind:"otro"}]) {
    assert.equal((await remove({...confirmation,...change})).status,400);
  }
  assert.equal((await call(detail,"reviewer",{method:"DELETE"})).status,400);
  assert.equal((await call(detail)).status,200);
  assert.equal(files.size,2);
});

const reviewSource = readFileSync(new URL("../payment-reviews.js", import.meta.url), "utf8");
const reviewPart = (from,to) => reviewSource.slice(reviewSource.indexOf(from),reviewSource.indexOf(to,reviewSource.indexOf(from)));

test("Una marca tardía no ofrece deshacer ventas en Complementos ni cambia los filtros de otra lista",async()=>{
  const sale = {id:"s1",sequence_no:1,kind:"sale",confirmed_at:null,is_archived:false};
  const updated={...sale,is_archived:true,confirmed_at:"2026-01-01"};
  for(const change of ["kind","scope","epoch","duringList","normal"]){
    const events=[],storage=new Map([["bormex-review-receipt-sale",JSON.stringify({id:"s1"})]]);
    const ctx={epoch:1,scope:"active",kind:"sale",
      sessionStorage:{getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)},
      request:async()=>Response.json(updated),
      list:async()=>{events.push("list");if(change==="duringList")ctx.kind="supplement";},
      $:id=>id==="reviewMessage"?{append:()=>events.push("undo")}:null,
      message:()=>events.push("message"),button:()=>({})};
    const changeMark = vm.runInNewContext(reviewPart("const receiptKey =", "function focusSteps(")+
      reviewPart("async function changeMark(","function renderStep(")+";changeMark",ctx);
    const pending=changeMark(sale,"confirm","confirmed_at");
    if(change==="kind")ctx.kind="supplement";
    if(change==="scope")ctx.scope="archived";
    if(change==="epoch")ctx.epoch++;
    await pending;
    assert.deepEqual(events,change==="normal"?["list","message","undo"]:change==="duringList"?["list"]:[],change);
    assert.equal(storage.size,change==="epoch"?1:0);
  }
});

test("Revalidar el chat tras preparar comprobantes evita guardar un folio con contacto cambiado",async()=>{
  const posts=[],feedback=[],first=form("sale");
  let valid=true;
  const ctx={form:{elements:[],reset(){}},choice:{open:false},$:()=>null,workspace:{hidden:false},role:"reviewer",
    selectedNote:first.get("note"),proofs:{files:()=>[first.get("proof"),new File(["otro"],"abono.pdf")]},
    kind:"sale",fileLimit:16*1024*1024,origin:{chatId:"chat-a",valid:()=>valid},adLookup:Promise.resolve("1122334455"),
    epoch:1,uploading:false,requestId:"",uploadBatch:"",FormData,crypto,TextEncoder,uploadStatus:text=>feedback.push(text),
    request:async(path,{body})=>{
      posts.push({path,body});
      if(path==="/proof-uploads" && posts.length===1)valid=false;
      return Response.json({id:body.get("id"),sequence_no:4});
    },
    sessionStorage:{setItem(){}},receiptKey:()=>"sale",resetFilters(){},list(){},message(){},focusSteps(){}};
  vm.runInNewContext(reviewPart("async function stageFiles(","function closeAddProofs("),ctx);
  await ctx.form.onsubmit({preventDefault(){}});
  assert.deepEqual(posts.map(p=>p.path),["/proof-uploads"]);
  assert.match(feedback.at(-1),/contacto cambió/);
  assert.equal(ctx.uploading,false);
  valid=true;
  await ctx.form.onsubmit({preventDefault(){}});
  assert.deepEqual(posts.map(p=>p.path),["/proof-uploads","/proof-uploads","/records"]);
  assert.equal(posts[2].body.get("batch"),posts[0].body.get("batch"));
  assert.equal(posts[2].body.get("id"),posts[0].body.get("id"));
  assert.equal(posts[2].body.get("sourceConversationId"),"chat-a");
  assert.equal(posts[2].body.get("adId"),"1122334455");
});

test("Actualizar las miniaturas de la lista respeta el PDF abierto y cancela las lecturas de miniaturas anteriores",()=>{
  const dialog={open:true},thumbnailLoads=new AbortController();
  const ctx={previewVersion:2,thumbnailObserver:null,thumbnailLoads,AbortController,inFlight:new Map(),originals:new Map(),$:()=>dialog};
  const reset=vm.runInNewContext(reviewPart("function resetThumbnails(","async function loadThumbnail(")+";resetThumbnails",ctx);
  reset(true);
  assert.equal(thumbnailLoads.signal.aborted,true);
  assert.equal(ctx.previewVersion,2);
  dialog.open=false;
  reset();
  assert.equal(ctx.previewVersion,3);
});

test("Una miniatura PDF y su visor comparten el original privado de cada folio y se descartan al renovar el acceso",async()=>{
  const reads=[],jobs=[];
  const ctx={
    AbortController,queueMicrotask,$:()=>({open:false}),previewVersion:0,
    request:async(path,{signal})=>{
      signal.throwIfAborted();
      reads.push(path);
      const type=path.endsWith("/note")?"application/octet-stream":"application/pdf";
      return new Response("%PDF-1.7 "+path,{headers:{"Content-Type":type}});
    },
    document:{createElement:()=>({dataset:{},isConnected:true,setAttribute(){},append(node){this.child=node;}})},
    button:(name,open)=>({open,setAttribute(){},replaceChildren(frame){this.frame=frame;}}),
    pdfPreviews:{isPdf:(name,type)=>type==="application/pdf",thumbnail:(frame,read)=>jobs.push({frame,read})},
  };
  const {attachmentTile,resetThumbnails}=vm.runInNewContext(
    reviewPart("let thumbnailLoads =","const zoomLevels =")+
    ";const preview=path=>readFile(path); ({attachmentTile,resetThumbnails})",ctx);
  const tile=(id,slot,thumbnails=new Map())=>attachmentTile({id},slot,"doc.pdf","application/pdf","Nota",thumbnails);
  const note=tile("a","note"), proof=tile("a","proofs/3");
  const previous={};
  assert.equal(tile("b","note",new Map([["/records/b/note",previous]])).frame.child,previous);
  tile("c","note").frame.isConnected=false;
  await Promise.resolve();
  assert.equal(jobs.length,2);
  assert.deepEqual(reads,[]);
  const [file,opened]=await Promise.all([jobs[0].read(),note.open()]);
  assert.equal(file.type,"application/pdf");
  assert.equal(await opened.text(),"%PDF-1.7 /records/a/note");
  assert.equal(file,opened);
  assert.equal(await note.open(),file);
  assert.equal(await jobs[1].read(),await proof.open());
  assert.deepEqual(reads,["/records/a/note","/records/a/proofs/3"]);
  tile("z","proof");
  resetThumbnails();
  const next=tile("a","note");
  await Promise.resolve();
  assert.equal(jobs.length,3);
  assert.notEqual(await next.open(),file);
  assert.equal(reads.length,3);
});

test("Un error tardío al leer el cuerpo de la respuesta no cierra un nuevo acceso",async()=>{
  const started=Promise.withResolvers(),body=Promise.withResolvers();
  const ctx={epoch:1,endpoint:"https://local.test",key:"old",publicKey:"test",locks:0,
    lock(){ctx.locks++;},
    fetch:async()=>({ok:false,status:401,json:()=>{started.resolve();return body.promise;}})};
  const request=vm.runInNewContext(reviewPart("async function request(","function closePreview(")+";request",ctx);
  const loading=request("/records");
  await started.promise;
  ctx.epoch++;ctx.key="new";
  body.resolve({error:"Rechazo de la sesión anterior"});
  await assert.rejects(loading,/acceso ha cambiado/);
  assert.equal(ctx.locks,0);
  await assert.rejects(request("/records"),/Rechazo de la sesión anterior/);
  assert.equal(ctx.locks,1);
});

test("El mismo ID con otro teléfono no hereda el borrador de la persona anterior",()=>{
  const ctx={kind:"sale",origin:{chatId:"chat-a",name:"Anterior",valid:()=>false},
    pendingChat:{chatId:"chat-a",name:"Actual",valid:()=>true},uploading:false,hasDraft:()=>true,
    labels:{sale:["venta"]},$:id=>elements[id],form:{reset(){ctx.discarded=true;}},choice:{close(){}},
    selectKind(){ctx.started=true;},message(){},open(){},key:"ok"};
  const elements={reviewConflict:{hidden:true},reviewConflictText:{},reviewReplace:{},reviewKeep:{focus(){}},reviewsView:{scrollIntoView(){}}};
  const begin=vm.runInNewContext(reviewPart("function beginReview(",'$("reviewKeep").onclick')+";beginReview",ctx);
  begin("sale");
  assert.equal(elements.reviewConflict.hidden,false);
  assert.equal(ctx.origin.name,"Anterior");
  assert.equal(ctx.started,undefined);
  assert.equal(ctx.discarded,undefined);
  elements.reviewReplace.onclick();
  assert.equal(ctx.discarded,true);
  assert.equal(ctx.origin.name,"Actual");
});
