import assert from "node:assert/strict";
import { webcrypto, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import worker from "../gallery/worker.js";

const base = "https://bormex-galeria-crm.bormex-lab-b647d41a.workers.dev";
const auth = "Basic " + btoa("panel:ejemplo");
const root = "c".repeat(64);
const key = createHmac("sha256",root).update("bormex-galeria-crm:v1").digest("hex");
const file = "a".repeat(64)+".jpg";
const code = stripTypeScriptTypes(readFileSync(new URL("../supabase/functions/bormex-galeria/index.ts",import.meta.url),"utf8"));
let reads;
async function authorize(role="sales", header=auth, config={}) {
  let handler;
  runInNewContext(code, {
    Response, crypto:webcrypto, TextEncoder, AbortSignal,
    Deno:{env:{get:name=>name==="BORMEX_MEDIOS20" ? root : null},serve:f=>handler=f},
    fetch:async (url,opts)=>{
      assert.equal(url,"https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm/api/config");
      assert.equal(opts.headers.authorization,auth);
      assert.equal(opts.redirect,"error");
      return Response.json({role,panelAuthConfigured:true,teamEnabled:true,...config},{status:role==="bad"?401:200});
    }
  });
  return handler(new Request("https://local.test",{headers:{authorization:header}}));
}
function get(token, name=file, route="/read", secret=key, method="GET") {
  return worker.fetch(new Request(base+route,{method,headers:{authorization:"Bearer "+token,"x-gallery-file":name}}),{
    GALLERY_KEY:secret,
    ASSETS:{fetch(req){
      reads++;
      assert.equal(req.url,base+"/"+name);
      assert.deepEqual([...req.headers],[]);
      return new Response("file");
    }}
  });
}

test("Only CRM team roles can get a gallery ticket, and only approved file formats are read",async()=>{
  reads=0;
  for (const role of ["sales","ads"]) {
    const r=await authorize(role);
    const {token}=await r.json();
    assert.match(token,/^\d{10}\.[a-f0-9]{64}$/);
    for (const name of [file,file.replace("jpg","mp4"),"t-"+file.replace("jpg","webp"),"catalog.json"]) {
      const a=await get(token,name);
      assert.equal(a.status,200);
      assert.match(a.headers.get("cache-control"),/no-store/);
      assert.equal(await a.text(),"file");
    }
  }
  assert.equal(reads,8);
});
test("Reject unauthenticated and expired requests, wrong routes, direct URLs and traversal",async()=>{
  reads=0;
  for (const args of [["guest"],["bad"],["ads",""],["ads",auth,{teamEnabled:false}],["sales",auth,{panelAuthConfigured:false}]])
    assert.ok([401,403].includes((await authorize(...args)).status));
  const {token}=await (await authorize()).json();
  const expired=Math.floor(Date.now()/1000)-1;
  const old=expired+"."+createHmac("sha256",key).update("gallery:"+expired).digest("hex");
  for(const args of [[""],[old],[token,file,"/read",""],[token,file,"/read",root],[token,file,"/"+file],
    [token,file,"/read?token=x"],[token,"../"+file],[token,"other.json"],[token,file,"/read",key,"POST"]])
    assert.ok((await get(...args)).status>=400);
  assert.equal(reads,0);
});
