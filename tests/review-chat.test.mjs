import {test} from "node:test";
import {strict as assert} from "node:assert";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const app = read("app.js");
const selector = read("review-chat-picker.js");
const section = (src, start, stop) => src.slice(src.indexOf(start), src.indexOf(stop,src.indexOf(start)));

test("The ticket opens reviews with a fixed chat and uses only its read-only ad lookup", async () => {
  const chat = {id:"chat/1", name:"Uno", channel:"whatsapp", phone:"520000000000"};
  const ctx = {
    accessRole:"sales", remoteSession:1, serverAvailable:true, state:{conversations:[chat]},
    getActiveConversation:()=>chat, getActiveView:()=>"crm", getConversationDisplayName:c=>c.name,
    getConversationAttribution:()=>({adId:"111111111111111"}),
    setView:(view,origin)=>{ assert.equal(view,"reviews"); ctx.origin = origin; },
    api:async (url,opts)=>{
      assert.equal(url,"/api/sales/attribution?conversationId=chat%2F1");
      assert.equal(opts,undefined);
      return {attribution:ctx.result};
    },
  };
  const open = runInNewContext([
    section(app,"function normalizePhone(","function parseMoney("),
    section(app,"function normalizeAdId(","function getSaleProducts("),
    section(app,"function reviewFromConversation(","async function saveConversationAd("),
    "reviewFromConversation",
  ].join("\n"),ctx);
  open();
  const source = ctx.origin;
  assert.equal(source.chatId,chat.id);
  assert.equal(source.name,chat.name);
  ctx.result = {adId:"123456789123456"};
  assert.equal(await source.attribution(),ctx.result.adId);
  ctx.result = null;
  assert.equal(await source.attribution(),"");
  ctx.result = {adId:chat.phone};
  assert.equal(await source.attribution(),"");
  ctx.state.conversations = [{...chat,phone:"521111111111"}];
  assert.equal(source.valid(),false);
  ctx.state.conversations = [chat];
  ctx.remoteSession++;
  assert.equal(source.valid(),false);
  ctx.accessRole = "guest";
  ctx.origin = null;
  open();
  assert.equal(ctx.origin,null);
});

test("Review attachments include incoming and outgoing documents and photos of only the chosen chat", () => {
  const {mediaKind,available} = runInNewContext([
    section(app,"function getAttachmentLabel(","function getMediaFileType("),
    section(selector,"function mediaKind(","function tileFor("),
    "({mediaKind,available})",
  ].join("\n"),{MEDIA_TYPES:new Set(["image","document","audio","video"]),messageTools:{isHidden:m=>m.hidden}});
  const session = {chatId:"chosen"};
  const row = {id:"m",conversationId:"chosen",attachments:[{type:"image"}],direction:"inbound"};
  assert.ok(available(session,row));
  assert.ok(available(session,{...row,direction:"outbound"}));
  for (const patch of [{type:"sticker"},{direction:"system"},{hidden:true},{conversationId:"other"}]) {
    assert.ok(!available(session,{...row,...patch}));
  }
  assert.equal(mediaKind({type:"document",filename:"nota.png"}),"image");
  assert.equal(mediaKind({type:"file",mimeType:"image/jpeg"}),"image");
  assert.equal(mediaKind({type:"document",filename:"nota.pdf"}),"document");
  assert.equal(mediaKind({type:"file",filename:"pago.xml"}),"document");
  for (const type of ["sticker","video","audio"]) assert.equal(mediaKind({type}),undefined);
});

function catalog(api, live = []) {
  const s = {chatId:"chat/1", controller:new AbortController(),
    catalog:{rows:new Map(),withdrawn:new Set(),visited:new Set()}};
  const ctx = {URLSearchParams, api, active:()=>!s.controller.signal.aborted,
    messageTools:{isDeleted:m=>m.deleted, isRevoke:m=>m.type==="revoke",
      isHidden:m=>m.deleted || m.hidden || m.type==="revoke",history:()=>live},
    setTimeout:fn=>fn(), sync(){},paint(){}};
  const helpers = runInNewContext([
    section(selector,"function available(","function tileFor("),
    section(selector,"function remember(","async function thumbnail("),
    "({scan,catalogMessages,readWithRetry,remember})",
  ].join("\n"),ctx);
  return {s,...helpers};
}

const stamp = "2026-12-18T10:30:00.000Z";
const photo = id => ({id,conversationId:"chat/1",direction:"inbound",at:stamp,attachments:[{type:"image"}]});

test("Review gallery auto-loads every page, preserving albums, cursor IDs, live rows and the ticket scope", async () => {
  const requests = [];
  const album = {...photo("album"),direction:"outbound",attachments:[{type:"image"},{type:"image"},{type:"document"}]};
  const live = [album,photo("withdrawn"),photo("new"),{...photo("hidden"),hidden:true}];
  const {s,scan,catalogMessages} = catalog(async (path,opts)=>{
    const u = new URL(path,"https://crm.test");
    assert.equal(u.pathname,"/api/conversations/chat%2F1/messages");
    assert.equal(u.searchParams.get("attachmentsOnly"),"1");
    assert.equal(u.searchParams.get("limit"),"200");
    assert.equal(opts.signal,s.controller.signal);
    assert.equal(opts.cache,"no-store");
    requests.push([u.searchParams.get("before"),u.searchParams.get("beforeId")]);
    if (requests.length === 2) throw Object.assign(new Error(),{status:503});
    if (requests.length === 4) return {messages:[album,photo("hidden"),{...photo("withdrawn"),deleted:true},
      {...photo("alien"),conversationId:"other"},photo("oldest")],hasMore:false};
    const from = requests.length === 1 ? 0 : 200;
    return {messages:Array.from({length:200},(_,i)=>photo("p"+(from+i))),
      hasMore:true,nextBefore:stamp,nextBeforeId:from?"album+1":"album/2"};
  },live);
  await scan(s);
  assert.deepEqual(requests,[[null,null],[stamp,"album/2"],[stamp,"album/2"],[stamp,"album+1"]]);
  assert.equal(s.catalog.complete,true);
  const rows = catalogMessages(s);
  assert.equal(rows.length,403);
  assert.equal(rows.find(m=>m.id==="album").attachments.length,3);
  assert.ok(rows.some(m=>m.id==="oldest"));
  assert.ok(!rows.some(m=>["withdrawn","hidden","alien"].includes(m.id)));
  await scan(s);
  assert.equal(requests.length,4);
});

test("Stalled cursor stops automatic requests, then retries at the same position without losing the first page", async () => {
  let n = 0;
  const {s,scan,catalogMessages} = catalog(async ()=>{
    n++;
    if (n === 3) return {messages:[photo("last")],hasMore:false};
    return {messages:[photo("first")],hasMore:true,nextBefore:stamp};
  });
  await scan(s);
  assert.ok(s.interrupted);
  assert.equal(n,2);
  assert.equal(catalogMessages(s).length,1);
  await scan(s);
  assert.ok(!s.interrupted && s.catalog.complete);
  assert.equal(catalogMessages(s).length,2);
});

test("Closed or mismatched review requests cannot populate the attachment catalog", async () => {
  const {s,scan} = catalog(async ()=>{
    s.controller.abort();
    return {messages:[photo("stale")]};
  });
  await scan(s);
  assert.equal(s.catalog.rows.size,0);
  const other = catalog(async ()=>({conversationId:"other",messages:[photo("wrong")]}));
  await other.scan(other.s);
  assert.ok(other.s.interrupted);
  assert.equal(other.s.catalog.rows.size,0);
});

test("Transient photo reads retry once, access and rate failures do not, and the session cache stays bounded", async () => {
  const {s,readWithRetry,remember} = catalog();
  for (const status of [403,404,429,503]) {
    let reads = 0;
    await assert.rejects(readWithRetry(s.controller.signal,async ()=>{
      reads++;
      throw Object.assign(new Error(),{status});
    }));
    assert.equal(reads,status===503?2:1);
  }
  const files = new Map();
  for (let i=0;i<100;i++) remember(files,{key:i},{size:1});
  assert.equal(files.size,48);
  for (let i=100;i<104;i++) remember(files,{key:i},{size:12*1024*1024});
  assert.deepEqual([...files.keys()],[102,103]);
});

test("PDF previews share the selected chat file and cannot read a replaced or closed conversation",async()=>{
  const session={items:new Map(),files:new Map(),loading:0,queue:[]};
  const reads=[],jobs=[],frame={};
  const file=new File(["%PDF-1.7"],"ticket.pdf",{type:"application/pdf"});
  const item={pdf:true,key:"p",type:"document",source:"message-id",message:photo("m"),index:2,tile:{querySelector:()=>frame}};
  session.items.set(item.key,item);
  const ctx={
    AbortController,limit:16*1024*1024,sourceKeys:new WeakMap(),
    active:s=>s===session&&!s.closed, available:()=>true,readWithRetry:(_,fn)=>fn(),
    pdfPreviews:{thumbnail:(_,read)=>{jobs.push(read);return ()=>{};}},
    messageTools:{copyFile:async(m,index,signal)=>{signal.throwIfAborted();reads.push([m.id,index]);return file;}},
  };
  const {preview,assetFor}=runInNewContext(section(selector,"function remember(","async function choose(")+
    ";({preview,assetFor})",ctx);
  await preview(session,item);
  await preview(session,item);
  assert.equal(jobs.length,1);
  assert.equal(reads.length,0);
  const signal=new AbortController().signal;
  session.items.clear();
  await assert.rejects(jobs[0](signal));
  session.items.set(item.key,item);
  session.closed=true;
  await assert.rejects(jobs[0](signal));
  session.closed=false;
  assert.equal(reads.length,0);
  assert.equal(await jobs[0](signal),file);
  assert.equal(await assetFor(session,item).ready,file);
  assert.deepEqual(reads,[["m",2]]);
});
