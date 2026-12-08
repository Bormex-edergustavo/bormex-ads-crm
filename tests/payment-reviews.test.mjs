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
  if (method === "POST") {
    const item = JSON.parse(options.body);
    item.confirmed_at = null;
    Object.defineProperty(item,"is_archived",{enumerable:true,get() {
      return Boolean(item.confirmed_at && item.excel_recorded_at && (item.kind === "supplement" || item.system_recorded_at));
    }});
    records.set(item.id,item);
    return Response.json([item],{status:201});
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
  if (id) return Response.json(record?[record]:[]);
  return Response.json([...records.values()].filter(row =>
    "eq."+row.kind === searchParams.get("kind") &&
    searchParams.get("is_archived") === "eq."+row.is_archived &&
    ["confirmed_at","excel_recorded_at","system_recorded_at"].every(col => !searchParams.has(col) ||
      (row[col] ? "not.is.null" : "is.null") === searchParams.get(col))));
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
