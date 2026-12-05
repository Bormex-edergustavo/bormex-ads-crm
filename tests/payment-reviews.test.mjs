import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import vm from "node:vm";

const source = readFileSync(new URL("../supabase/functions/bormex-confirmaciones/index.ts", import.meta.url), "utf8");
const files = new Map(), records = new Map();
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
    const path = pathname.replace("/authenticated/","/").split("/").slice(-2).join("/");
    if (method === "POST") files.set(path,options.body);
    return new Response(method === "POST" ? null : files.get(path));
  }
  assert.equal(pathname,"/rest/v1/crm_payment_reviews","Only the review ledger may be changed");
  const id = searchParams.get("id")?.slice(3);
  const record = records.get(id);
  if (method === "POST") {
    const item = JSON.parse(options.body);
    item.confirmed_at = null;
    Object.defineProperty(item,"is_archived",{enumerable:true,get() {
      return Boolean(item.confirmed_at && (item.kind === "sale" ? item.system_recorded_at : item.excel_recorded_at));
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
    if (column === "excel_recorded_at") assert.equal(searchParams.get("kind"),"eq.supplement");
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

test("Pago y Excel se marcan en cualquier orden sólo en complementos y conservan sus fechas al reintentar", async () => {
  async function create(kind) {
    const f = form(kind);
    assert.equal((await call("/records","shortUploader",{method:"POST",body:f})).status,201);
    return f.get("id");
  }
  const mark = (id,action,role="reviewer") => call("/records/"+id+"/"+action,role,{method:"POST"});
  const sale = await create("sale");
  assert.equal((await mark(sale,"record-excel")).status,400);
  assert(!records.get(sale).excel_recorded_at);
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

test("Archivo automático por tipo al completar ambas marcas en cualquier orden", async () => {
  for (const kind of ["sale","supplement"]) {
    const entry = kind === "sale" ? "record-system" : "record-excel";
    for (const first of ["confirm",entry]) {
      const f = form(kind), id = f.get("id");
      assert.equal((await call("/records","shortUploader",{method:"POST",body:f})).status,201);
      const mark = (action,role="reviewer") => call("/records/"+id+"/"+action,role,{method:"POST"});
      const inScope = async scope => {
        const response = await call("/records?kind="+kind+"&status=all&scope="+scope);
        assert.equal(response.status,200);
        return (await response.json()).items.some(item=>item.id===id);
      };
      assert.equal((await mark(entry,"shortUploader")).status,403);
      assert.equal((await mark(entry==="record-system"?"record-excel":"record-system")).status,400);
      assert(await inScope("active"));
      const firstMark = await (await mark(first)).json();
      assert.equal(firstMark.is_archived,false);
      assert(await inScope("active")); assert(!(await inScope("archived")));
      const second = first === "confirm" ? entry : "confirm";
      const archived = await (await mark(second)).json();
      assert.equal(archived.is_archived,true);
      assert(!(await inScope("active"))); assert(await inScope("archived"));
      const retry = await (await mark(second)).json();
      assert.deepEqual(retry,archived);
      assert.equal(await (await call("/records/"+id+"/proof")).text(),"%PDF-1.7 test");
    }
  }
});

test("Deshacer respeta el rol, la marca visible y la otra fecha, incluso después de archivar", async () => {
  for (const kind of ["sale","supplement"]) {
    const entry = kind === "sale" ? "record-system" : "record-excel";
    const entryColumn = kind === "sale" ? "system_recorded_at" : "excel_recorded_at";
    for (const target of ["confirm",entry]) {
      const f = form(kind), id = f.get("id");
      await call("/records","shortUploader",{method:"POST",body:f});
      const send = (action,role="reviewer",stamp) => call("/records/"+id+"/"+action,role,{
        method:"POST",body:stamp ? JSON.stringify({marked_at:stamp}) : undefined
      });
      await send("confirm");
      const complete = await (await send(entry)).json();
      const col = target === "confirm" ? "confirmed_at" : entryColumn;
      const other = target === "confirm" ? entryColumn : "confirmed_at";
      const undo = "undo-"+target, original = complete[col];
      assert(complete.is_archived);assert(original);
      assert.equal((await send(undo,"shortUploader",original)).status,403);
      assert.equal((await send(undo,"reviewer")).status,400);
      assert.equal((await send(undo,"reviewer","2000-01-01T00:00:00.000Z")).status,409);
      assert.equal(records.get(id)[col],original);
      for (let retry=0; retry<2; retry++) {
        const res=await send(undo,"reviewer",original);assert.equal(res.status,200);
        const reopened=await res.json();
        assert.equal(reopened[col],null);assert.equal(reopened[other],complete[other]);
        assert.equal(reopened.is_archived,false);
      }
      assert.equal((await (await send(target)).json()).is_archived,true);
    }
  }
});
