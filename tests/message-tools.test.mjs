import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../message-tools.js", import.meta.url), "utf8");
const controls = readFileSync(new URL("../message-actions.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");

function mount() {
  const store = new Map(), paths = [], cleared = [];
  const node = {children:[], addEventListener(){}, setAttribute(){}};
  const ctx = {
    document:{ addEventListener(){}, createElement:()=>node, getElementById:()=>node, body:{append(){}} },
    window: node, localStorage:{ getItem:k=>store.get(k), setItem:(k,v)=>store.set(k,v) },
    accessRole:"sales", escapeHtml: String, state:{messages:[]},
    getConversationDisplayName: c => c.name, clearTimeout,
    chatComposer:{clearRemovedReply(id){cleared.push(id);}}, renderCrm(){},
    async apiBlob(path) { paths.push(path); return new Blob(["test"], {type:"image/png"}); },
    getAttachmentType:a=>a.type, mediaUrlFilename:()=> "foto.jpg", File,
  };
  const actions = runInNewContext(source.replace("return { isRemoved,","return { save, bodyText, copyFile, isRemoved,") + "\nmessageTools", ctx);
  const ui = runInNewContext(controls.replace("return { sync,","return { quote, sync,") + "\nmessageActions", ctx);
  return { actions,ui,ctx,store,paths,cleared };
}
const message = {id:"msg", conversationId:"c", channel:"whatsapp", direction:"inbound", text:"Contenido privado", at:"2026-12-18T12:00:00Z"};

test("WhatsApp revoke events stay out of the thread, replies, actions and both list previews", () => {
  const {actions,ui,ctx,cleared} = mount();
  const event = {...message, id:"event", at:"2026-12-19T12:00:00Z", type:"revoke", status:"received", text:""};
  const legacy = {...message, id:"echo", at:"2026-12-20T12:00:00Z", direction:"outbound", status:"sent", text:"[revoke]", sourceField:"smb_message_echoes"};
  const chat = {id:"c", channel:"whatsapp", lastMessage:"[revoke]", lastAt:legacy.at, unread:2};
  ctx.state.messages = [event, legacy, message];
  assert.equal(actions.lastText(chat), message.text);
  const history = actions.history(chat.id);
  assert.deepEqual(Array.from(actions.threadRows(history), m=>m.id), [message.id]);
  assert.deepEqual(cleared, [event.id, legacy.id]);
  ui.sync(chat, history);
  for (const row of [legacy, event, {...legacy, sourceField:"messages"}]) {
    assert.equal(actions.canRemove(row), false);
    assert.equal(actions.canForward(row), false);
    assert.equal(ui.preview(row), "");
    assert.equal(ui.quote({...message, replyToId:row.id}), "");
  }
  assert.equal(chat.unread, 2);
  ctx.state.messages = [event, legacy];
  assert.equal(actions.lastText(chat), "");
});

test("A literal [revoke] survives as typed text, a caption or a reply, including in other channels", () => {
  const {actions,ui,ctx} = mount();
  const plain = {...message, sourceField:"messages", text:"[revoke]"};
  for (const row of [{...plain,type:"text"}, {...plain,attachments:[{type:"image"}]},
    {...plain,replyToId:"original"}, {...plain,channel:"messenger",type:"revoke"},
    {...plain,channel:"instagram"}, {...plain,sourceField:""}, {...plain,text:"[revoke] texto"}]) {
    ctx.state.messages = [row];
    assert.equal(actions.threadRows(actions.history("c")).length, 1);
    assert.equal(actions.canForward(row), true);
    assert.equal(actions.lastText({id:"c",lastAt:row.at,lastMessage:row.text}),row.text);
    assert.match(ui.preview(row), /\[revoke\]/);
  }
  const reply = {...message, replyToId:"missing",replyTo:{id:"missing",direction:"inbound",text:"[revoke]",type:""}};
  ui.sync({id:"c",name:"Cliente"}, []);
  assert.equal(ui.quote(reply), "");
  assert.match(ui.quote({...reply, channel:"messenger"}), /\[revoke\]/);
  assert.match(ui.quote({...reply, replyTo:{...reply.replyTo,type:"text"}}), /\[revoke\]/);
  ui.sync({id:"c",name:"Cliente"}, [{...plain,id:"missing",type:"text"}]);
  assert.match(ui.quote(reply), /\[revoke\]/);
});

test("A provider deletion permanently masks media, stale receipt deltas, quotes and local undo", () => {
  const {actions,ui,ctx,cleared} = mount();
  const merge = runInNewContext(app.slice(app.indexOf("function mergeRemoteRows("),app.indexOf("function persistAndRender(")) + "\nmergeRemoteRows", ctx);
  const original = {...message, direction:"outbound", status:"read", reactions:{inbound:"👍"}, attachments:[{type:"image",filename:"Private.jpg"}]};
  const deletion = {id:original.id,deleted:true,status:"deleted"};
  const chat = {id:"c",name:"Cliente",lastMessage:message.text,lastAt:message.at};
  const reply = {...message, id:"response",replyToId:message.id,replyTo:original};
  let rows = merge([original], [deletion], ["at"]);
  rows = merge(rows, [original], ["at"]);
  ctx.state.messages = rows;
  const [deleted] = actions.threadRows(actions.history("c"));
  assert.equal(deleted.status, "deleted");
  assert.equal(deleted.at, original.at);
  assert.equal(deleted.text, "");
  assert.equal(deleted.attachments.length, 0);
  assert.equal(deleted.reactions, undefined);
  assert.deepEqual(cleared, [original.id]);
  assert.equal(actions.lastText(chat), "Mensaje eliminado");
  assert.equal(actions.canForward(deleted), false);
  assert.equal(actions.canRemove(deleted), false);
  assert.match(actions.placeholder(deleted), /Mensaje eliminado/);
  assert.doesNotMatch(actions.placeholder(deleted), /Deshacer|data-message-undo|Private|Contenido/);
  ui.sync(chat,rows);
  assert.match(ui.quote(reply), /Mensaje eliminado/);
  assert.doesNotMatch(ui.quote(reply), /Contenido|Private/);
  ui.sync(chat,[]);
  const [hydrated] = merge([{...reply,replyTo:deleted}], [reply], ["at"]);
  assert.match(ui.quote(hydrated), /Mensaje eliminado/);
  assert.doesNotMatch(ui.quote(hydrated), /Contenido|Private/);
});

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
