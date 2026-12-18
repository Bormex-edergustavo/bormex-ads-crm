import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../message-tools.js", import.meta.url), "utf8");

function mount() {
  const store = new Map(), paths = [], cleared = [];
  const node = {addEventListener(){}, setAttribute(){}};
  const ctx = {
    document:{ createElement:()=>node, getElementById:()=>node, body:{append(){}} },
    window: node, localStorage:{ getItem:k=>store.get(k), setItem:(k,v)=>store.set(k,v) },
    accessRole:"sales", escapeHtml: String, state:{messages:[]},
    chatComposer:{clearRemovedReply(id){cleared.push(id);}}, renderCrm(){},
    async apiBlob(path) { paths.push(path); return new Blob(["test"], {type:"image/png"}); },
    getAttachmentType:a=>a.type, mediaUrlFilename:()=> "foto.jpg", File,
  };
  const actions = runInNewContext(source.replace("return { isRemoved,","return { save, bodyText, copyFile, isRemoved,") + "\nmessageTools", ctx);
  return { actions,ctx,store,paths,cleared };
}
const message = {id:"msg", conversationId:"c", channel:"whatsapp", direction:"inbound", text:"Contenido privado", at:"2026-12-18T12:00:00Z"};

test("Local removal is reversible, masks previews, and never stores text or changes the conversation", () => {
  const {actions,ctx,store,cleared} = mount();
  const chat = {id:"c", lastAt:message.at, lastMessage:message.text, unread:3};
  actions.save(message,true);
  assert.equal(actions.canForward(message),false);
  assert.equal(actions.lastText(chat),"Mensaje eliminado");
  assert.equal(actions.lastText({...chat,lastAt:"2026-12-19T12:00:00Z",lastMessage:"New"}),"New");
  assert.ok(!actions.placeholder(message).includes(message.text));
  assert.ok(![...store.values()].join("").includes(message.text));
  assert.deepEqual(cleared,["msg"]);
  ctx.accessRole = "ads";
  assert.equal(actions.isRemoved("msg"),false);
  ctx.accessRole = "sales";
  assert.equal(actions.isRemoved("msg"),true);
  actions.save(message,false);
  assert.equal(actions.lastText(chat),message.text);
  assert.equal(chat.unread,3);
  assert.equal(actions.canForward(message),true);
});

test("Forward keeps real captions but never copies the original template or a media placeholder", () => {
  const {actions} = mount();
  assert.equal(actions.bodyText(message),message.text);
  const item = {...message,attachments:[{type:"image",caption:"Modelo 1"}]};
  assert.equal(actions.bodyText({...item,text:"[image]"}),"Modelo 1");
  assert.equal(actions.bodyText({...item,mediaTemplate:{name:"test"}}),"");
  assert.equal(actions.canForward({...message,status:"deleted"}),false);
  assert.equal(actions.canForward({...message,type:"reaction"}),false);
  assert.equal(actions.canForward({...item,status:"failed"}),true);
});

test("Recovering a forward requests authenticated CRM media paths, ignoring remote URLs and tickets", async () => {
  const {actions,paths} = mount();
  const a = {type:"image",id:"a/b",url:"https://external.invalid/image",ticket:"private"};
  const m = {...message,id:"msg/1",attachments:[a]};
  const f = await actions.copyFile(m,0);
  assert.equal(f.name,"image.png");
  assert.equal(await f.text(),"test");
  await actions.copyFile({...m,channel:"messenger"},0);
  await actions.copyFile({...m,attachments:[{...a,storagePath:"private"}]},0);
  assert.deepEqual(paths,["/api/media/whatsapp/a%2Fb/foto.jpg","/api/media/message/msg%2F1/0/foto.jpg","/api/media/message/msg%2F1/0/foto.jpg"]);
});
