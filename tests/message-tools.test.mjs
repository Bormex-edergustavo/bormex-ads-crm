import { test } from "node:test";
import { resolveObjectURL } from "node:buffer";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../message-tools.js", import.meta.url), "utf8");
const controls = readFileSync(new URL("../message-actions.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");

function mount() {
  const store = new Map(), paths = [], cleared = [];
  const node = {children:[], addEventListener(){}, setAttribute(){}, replaceChildren(){}, querySelectorAll:()=>[],
    classList:{remove(){}}, querySelector:()=>node };
  const ctx = {
    document:{ addEventListener(){}, createElement:()=>node, getElementById:()=>node, body:{append(){}} },
    window: node, localStorage:{ getItem:k=>store.get(k), setItem:(k,v)=>store.set(k,v) },
    accessRole:"sales", escapeHtml: String, state:{messages:[],conversations:[]},
    activeConversationId:"c", getActiveView:()=>"crm", AbortController, URL,
    normalizeInboxSearch:s => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim(),
    Image:class { naturalWidth=12; async decode(){} },
    getConversationDisplayName: c => c.name, clearTimeout,
    chatComposer:{clearRemovedReply(id){cleared.push(id);}}, renderCrm(){},
    async apiBlob(path) { paths.push(path); return new Blob(["test"], {type:"image/png"}); },
    getAttachmentType:a=>a.type, mediaUrlFilename:()=> "foto.jpg", File,
  };
  const actions = runInNewContext(source.replace("return { isRemoved,",
    "return { save, bodyText, chatPhotos, photoAsset, prepare, toggleParts, current, orderContacts, contactMatches, set(s){session=s;}, isRemoved,") + "\nmessageTools", ctx);
  const ui = runInNewContext(controls.replace("return { sync,","return { quote, reactTo, sync,") + "\nmessageActions", ctx);
  return { actions,ui,ctx,store,paths,cleared };
}
const message = {id:"msg", conversationId:"c", channel:"whatsapp", direction:"inbound", text:"Contenido privado", at:"2026-12-18T12:00:00Z"};

test("Un botón de formulario personal no se reenvía como si fuera texto",()=>{
  const {actions}=mount();
  assert.equal(actions.canForward({...message,direction:"outbound",shippingFlow:true,type:"interactive"}),false);
  assert.equal(actions.canForward({...message,direction:"outbound",type:"text"}),true);
});

function reactionHarness() {
  const { ctx, ui } = mount();
  const target = { ...message, id:"wamid.reaction", at:new Date().toISOString() };
  const chat = { id:"c", channel:"whatsapp", lastAt:target.at, unread:2, unansweredCount:2 };
  const calls = [], notices = [];
  let respond;
  const reaction = new Promise(resolve => { respond = resolve; });
  Object.assign(ctx, {
    state:{ conversations:[chat], messages:[{ ...target, id:"wamid.album" }, target] },
    remoteConfig:{ whatsappSendApiConfigured:true }, remoteSession:1, remoteRequestVersion:0,
    markingRead:new Set(), getConversationMessageState:()=>({loaded:true}),
    getActiveConversation:()=>ctx.state.conversations.find(c=>c.id===ctx.activeConversationId),
    saveState(){}, toast:text=>notices.push(text), inboxSync:{wake(){}}, scheduleFreshSync(){}, loadConversationMessages(){},
    async api(path, options) {
      calls.push({path, body:JSON.parse(options.body)});
      if (path === "/api/messages/reaction") return reaction;
      if (path === "/api/inbox/mark-read") {
        if (ctx.conflict) throw { status:409 };
        return {markedRead:true, conversations:[{ ...chat, unread:0, unansweredCount:0 }]};
      }
      throw new Error(path);
    },
  });
  runInNewContext(app.slice(app.indexOf("function chatReadSnapshot("),app.indexOf("function openInboxConversation(")) +
    app.slice(app.indexOf("function applyRemoteState("),app.indexOf("function persistAndRender(")), ctx);
  ui.sync(chat, ctx.state.messages);
  const confirm = (changes = {}) => respond({partial:true, messages:[{ ...target, reactionVersion:2, reactions:{outbound:"❤"}, ...changes }]});
  return {ctx, ui, chat, target, calls, notices, confirm, respond};
}

test("Adding or changing a confirmed reaction acknowledges the original chat, even after navigation", async () => {
  for (const previous of ["","👍"]) {
    const {ctx, ui, chat, target, calls, notices, confirm} = reactionHarness();
    if (previous) { target.reactions={outbound:previous}; chat.unread=0; } // Stage-only pending.
    const pending = ui.reactTo(target, "❤️");
    await ui.reactTo(target, "❤️");
    assert.equal(calls.length,1);
    assert.equal(calls[0].body.previousEmoji,previous);
    assert.equal(chat.unansweredCount,2);
    ctx.activeConversationId="other";
    ctx.state.conversations.push({...chat,id:"other"});
    ui.leave();
    confirm();
    await pending;
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1], {path:"/api/inbox/mark-read", body:{
      conversationId:"c", lastAt:target.at, unread:chat.unread, messageIds:[target.id,"wamid.album"],
    }});
    assert.equal(ctx.state.conversations[0].unread,0);
    assert.equal(ctx.state.conversations[0].unansweredCount,0);
    assert.equal(ctx.getActiveConversation().unansweredCount,2);
    assert.deepEqual(notices,[]);
  }
});

test("Removing a reaction, failed or stale responses, logout and older targets leave pending counts alone", async () => {
  for (const mode of ["remove","error","missing","superseded","mismatch","inbound","logout","older"]) {
    const {ctx, ui, target, calls, confirm, respond} = reactionHarness();
    if (mode==="remove") target.reactions={outbound:"❤️"};
    if (mode==="older") ctx.state.messages.push({...target,id:"wamid.more"});
    const pending = ui.reactTo(target, mode==="remove" ? "" : "❤️");
    if (mode==="logout") ui.reset();
    if (mode==="superseded") ctx.applyRemoteState({partial:true,messages:[{...target,reactionVersion:3,reactionError:"Error"}]});
    if (mode==="missing") respond({partial:true,historyError:"Sin confirmar",messages:[]});
    else if (mode==="error") confirm({reactionError:"No entregada"});
    else if (mode==="mismatch") confirm({reactions:{outbound:"👍"}});
    else if (mode==="inbound") confirm({reactions:{inbound:"❤️"}});
    else if (mode==="remove") confirm({reactions:{}});
    else confirm();
    await pending;
    assert.deepEqual(calls.map(c=>c.path),["/api/messages/reaction"],mode);
    assert.equal(ctx.getActiveConversation().unread,2,mode);
    assert.equal(ctx.getActiveConversation().unansweredCount,2,mode);
  }
});

test("New arrivals in the same second cannot enter a reaction's read request or be marked on conflict", async () => {
  const {ctx, ui, chat, target, calls, confirm} = reactionHarness();
  const pending = ui.reactTo(target,"❤️");
  ctx.conflict = true;
  chat.unread = chat.unansweredCount = 3;
  ctx.state.messages = [...ctx.state.messages,{...target,id:"wamid.later"}];
  confirm();
  await pending;
  assert.equal(calls.length,2);
  assert.equal(calls[1].body.unread,2);
  assert(!calls[1].body.messageIds.includes("wamid.later"));
  assert.equal(ctx.getActiveConversation().unread,3);
  assert.equal(ctx.getActiveConversation().unansweredCount,3);
});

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

test("An old search hit is available for local removal, forwarding and photos without changing the read or paging history", () => {
  const { actions, ctx, paths } = mount();
  const hit = { ...message, id:"old", at:"2026-11-01T12:00:00Z", attachments:[{type:"image", id:"photo"}] };
  ctx.state.messages = [message];
  let searching = true;
  ctx.inboxSearch = {
    withContext(id, live) {
      return searching && id === hit.conversationId ? [hit, ...live] : live;
    },
  };
  const s = { chat:"c", id:hit.id, role:ctx.accessRole };
  actions.set(s);
  assert.equal(actions.current(s), hit);
  assert.deepEqual(Array.from(actions.chatPhotos("c"), p=>p.id), [hit.id]);
  assert.equal(actions.chatPhotos("other").length, 0);
  assert.deepEqual(Array.from(actions.history("c"), m=>m.id), [message.id]);
  s.inline = new Map();
  actions.toggleParts(s,hit);
  assert.equal(s.inline.size, 1);
  assert.equal(actions.current(s), s);
  searching = false;
  assert.equal(actions.current(s), undefined);
  assert.equal(actions.chatPhotos("c").length, 0);
  assert.deepEqual(ctx.state.messages, [message]);
  assert.deepEqual(paths, []);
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

function gallery() {
  const fixture = mount();
  const {actions,ctx} = fixture;
  const photo = {type:"image",filename:"private.png",id:"123",caption:"No copiar"};
  const album = {...message, replyToId:"private",attachments:[photo,{type:"video"},{...photo,id:"456",storagePath:"saved"}]};
  const target = {id:"other",channel:"whatsapp",phone:"520000000000",name:"Destino"};
  const drafts = [];
  ctx.state.messages = [album, {...album,id:"hidden"}, {...album,id:"elsewhere",conversationId:"other"},
    {...album,id:"deleted",deleted:true}, {...album,id:"sticker",type:"sticker"}];
  actions.save(ctx.state.messages[1], true);
  const s = {id:album.id, chat:"c",role:ctx.accessRole, assets:new Map(), picked:new Set([1,0]),
    photos:actions.chatPhotos("c"),fetching:0,queue:[]};
  actions.set(s);
  ctx.chatComposer.canForwardTo = id => id === target.id;
  ctx.chatComposer.prepareForward = (id,content) => drafts.push({id,content});
  ctx.openTeamConversation = c => { ctx.activeConversationId = c.id; };
  ctx.getActiveConversation = () => target;
  return {...fixture,s,target,drafts};
}

test("Picking photos reads just the selected album files, in order, without copying reply or sender data", async () => {
  const {actions,s,target,drafts,paths} = gallery();
  assert.deepEqual(Array.from(s.photos,p=>p.index),[0,2]);
  const first = actions.photoAsset(s,1);
  await first.ready;
  await actions.prepare(s,target);
  assert.deepEqual(paths,["/api/media/message/msg/2/foto.jpg","/api/media/whatsapp/123/foto.jpg?photo=1"]);
  assert.equal(drafts.length,1);
  assert.equal(drafts[0].id,target.id);
  const {content} = drafts[0];
  assert.deepEqual(Object.keys(content), ["text","files"]);
  assert.equal(content.text,"");
  assert.deepEqual(Array.from(content.files,f=>f.name),["foto-1.png","foto-2.png"]);
  assert.equal(s.assets.size,0);
  assert.equal(first.controller.signal.aborted,true);
  assert.equal(resolveObjectURL(first.url), undefined);
  assert.equal(await content.files[0].text(),"test");
});

test("A damaged or withdrawn photo cannot create a partial draft or change the destination", async () => {
  const {actions,ctx,s,target,drafts} = gallery();
  let count = 0;
  ctx.Image = class { naturalWidth=12; async decode(){ if (++count===2) throw new Error("corrupt"); } };
  await actions.prepare(s,target);
  assert.equal(s.assets.size,1);
  assert.equal(ctx.activeConversationId,"c");
  ctx.state.messages = ctx.state.messages.map(m=>({...m,deleted:true}));
  await actions.prepare(s,target);
  assert.equal(drafts.length,0);
  assert.equal(s.assets.size,0);
});

test("Internal photos are read privately and stripped of request metadata before opening a chat", async () => {
  const {actions,s,target,drafts,paths} = gallery();
  let finished = false;
  s.team = {valid:()=>true,finish:()=>finished=true};
  s.photos = ["first","second"].map(id=>({id, file:{type:"image/png",size:4,name:"internal.png"}}));
  await actions.prepare(s,target);
  assert.equal(finished,true);
  assert.deepEqual(paths,["/api/team/files/second","/api/team/files/first"]);
  assert.equal(drafts[0].content.text,"");
  assert.equal(drafts[0].content.files[0].name,"foto-1.png");
  assert.equal(drafts[0].content.files.length,2);
});

test("Thread selection allows individual album photos, whole albums and edits in click order", async () => {
  const {actions,ctx,s,target,paths,drafts} = gallery();
  const [album] = ctx.state.messages;
  const other = {...message, id:"text",direction:"outbound",text:"Segundo mensaje",replyToId:"not-shared"};
  ctx.state.messages = [album,other];
  s.inline = new Map();
  actions.toggleParts(s,album);
  assert.equal(s.inline.size,3);
  actions.toggleParts(s,album);
  assert.equal(s.inline.size,0);
  actions.toggleParts(s,album,2);
  actions.toggleParts(s,other);
  actions.toggleParts(s,album,0);
  s.photos = [...s.inline.values()];
  s.picked = null;
  // A fresh page of history and read receipts must not alter the selection.
  ctx.state.messages = [{...message,id:"older"},other,{...album,status:"read"}];
  assert.equal(actions.current(s),s);
  assert.equal(paths.length,0);
  await actions.prepare(s,target);
  assert.deepEqual(paths,["/api/media/message/msg/2/foto.jpg","/api/media/whatsapp/123/foto.jpg?photo=1"]);
  const {entries} = drafts[0].content;
  assert.deepEqual(Array.from(entries,e=>e.file?.name || e.text),["foto-1.png",other.text,"foto-3.png"]);
  assert.deepEqual(entries.map(e=>Object.keys(e)).flat().join(","),"file,text,file");
});

test("Only selected content invalidates the selection when a message changes or disappears", () => {
  const {actions,ctx,s} = gallery();
  const [album] = ctx.state.messages;
  const text = {...message,id:"second"};
  ctx.state.messages = [album,text];
  s.inline = new Map();
  actions.toggleParts(s,album,0);
  actions.toggleParts(s,text);
  actions.toggleParts(s,album,0);
  ctx.state.messages = [text];
  assert.equal(actions.current(s),s);
  for (const change of [{text:"otro"}, {deleted:true}, {channel:"messenger"}, {conversationId:"unrelated"}]) {
    ctx.state.messages = [{...text,...change}];
    assert.equal(actions.current(s),undefined);
  }
  ctx.state.messages = [text];
  ctx.activeConversationId = "different";
  assert.equal(actions.current(s),undefined);
});

test("The first ten recipients are recent conversations across channels, without a pinned source or address book entries", () => {
  const {actions} = mount();
  const contacts = new Map();
  for (let i=0;i<14;i++) {
    const id = i ? String(i) : "c";
    contacts.set(id,{id,channel:i%2?"whatsapp":"messenger", lastAt:new Date(1700000000000+i*1000).toISOString(),lastMessage:"Hola"});
  }
  const saved = {id:"saved",channel:"whatsapp",name:"José Luis",phone:"+52 22-33",lastAt:"2026-01-01",lastMessage:""};
  contacts.set(saved.id,saved);
  assert.deepEqual(Array.from(actions.orderContacts(contacts,true),c=>c.id),["13","12","11","10","9","8","7","6","5","4"]);
  assert.equal(actions.orderContacts(contacts,false).length,15);
  assert.equal(actions.contactMatches(saved,"jose"),true);
  assert.equal(actions.contactMatches(saved,"522233"),true);
  assert.equal(actions.contactMatches(saved,"nadie"),false);
});

const oldNotice = "Mensaje no disponible en el CRM. Pide al cliente que lo reenvíe como texto o archivo.";
const unavailable = {...message, id:"wamid.test", type:"unsupported", text:oldNotice, attachments:[], unsupportedInfo:{code:131060}};

const systemEvent = {...message, id:"wamid.system", type:"system", status:"received", text:"[system]",
  sourceField:"messages", windowEligible:false, attachments:[]};

test("Los eventos de sistema de WhatsApp no son mensajes, citas ni eliminaciones", () => {
  const {actions,ui,ctx,cleared}=mount();
  for (const event of [systemEvent,{...systemEvent,direction:"system",text:""},{...systemEvent,type:"status",text:"[status]"}]) {
    const chat={id:"c",channel:"whatsapp",lastMessage:event.text,lastAt:event.at};
    ctx.state.messages=[event];
    const live=actions.history(chat.id);
    assert.equal(live.length,1);
    assert.equal(actions.threadRows(live).length,0);
    assert.equal(cleared.at(-1),event.id);
    assert.equal(actions.lastText(chat),"");
    assert.equal(actions.lastText({...chat,lastMessageId:event.id}),"");
    assert.equal(actions.isHidden(event),true);
    assert.equal(actions.canRemove(event),false);
    assert.equal(actions.canForward(event),false);
    assert.equal(ui.preview(event),"");
    ui.sync(chat,live);
    assert.equal(ui.quote({...message,replyToId:event.id}),"");
    ui.sync(chat,[]);
    const {id,type,direction,text}=event;
    assert.equal(ui.quote({...message,replyTo:{id,type,direction,text}}),"");
    for (const rows of [[event,message],[message,event]]) {
      ctx.state.messages=rows;
      assert.deepEqual(Array.from(actions.threadRows(rows),m=>m.id),[message.id]);
      assert.equal(actions.lastText({...chat,lastMessageId:event.id}),message.text);
      if (text) assert.equal(actions.lastText(chat),message.text);
    }
  }
});

test("Purgar el historial no revive un resumen técnico confirmado ni oculta el mismo texto en otro envío", () => {
  const {actions,ctx}=mount();
  const chat={id:"c",channel:"whatsapp",lastMessageId:systemEvent.id,lastMessage:systemEvent.text,lastAt:systemEvent.at};
  ctx.state.messages=[systemEvent];
  assert.equal(actions.lastText(chat),"");
  ctx.state.messages=[];
  assert.equal(actions.lastText(chat),"");
  assert.equal(actions.lastText({...chat}),"");
  assert.equal(actions.lastText({...chat,lastMessageId:"wamid.other"}),systemEvent.text);
  assert.equal(actions.lastText({...chat,id:"other"}),systemEvent.text);
  const previous=ctx.state;
  ctx.state={messages:[]};
  assert.equal(actions.lastText(chat),systemEvent.text);
  ctx.state=previous;
  ctx.state.messages=[{...systemEvent,type:"text"}];
  assert.equal(actions.lastText(chat),systemEvent.text);
  ctx.state.messages=[];
  assert.equal(actions.lastText(chat),systemEvent.text);
});

test("Los literales, adjuntos, otros canales y eventos con contenido se conservan", () => {
  const {actions,ui,ctx}=mount();
  for (const change of [{type:"text"},{type:undefined},{channel:"messenger"},{channel:"instagram"},
      {attachments:[{type:"image"}]},{text:"Cambio de teléfono"},{direction:"outbound"}]) {
    const row={...systemEvent,...change,id:"wamid.literal"};
    assert.equal(actions.isHidden(row),false);
    assert.equal(actions.threadRows([row]).length,1);
    assert.ok(ui.preview(row).includes(row.text));
    const chat={id:"c",channel:row.channel,lastMessage:row.text,lastAt:row.at,lastMessageId:row.id};
    ctx.state.messages=[row,systemEvent];
    assert.equal(actions.lastText(chat),row.text);
    ui.sync(chat,[row]);
    assert.ok(ui.quote({...message,replyToId:row.id}).includes(row.text));
  }
});

test("Una reacción reconoce la última entrada real y conserva los ID técnicos para comprobar la lectura", () => {
  const {ctx,target}=reactionHarness();
  const at=new Date(Date.parse(target.at)+1000).toISOString();
  const status={...systemEvent,id:"wamid.status",type:"status",text:"[status]",at};
  ctx.state.messages=[...ctx.state.messages,{...systemEvent,at},status];
  assert.equal(ctx.chatReadSnapshot("c",status.id),undefined);
  const snapshot=ctx.chatReadSnapshot("c",target.id);
  assert.deepEqual(Array.from(snapshot.messageIds),[systemEvent.id,status.id,target.id,"wamid.album"]);
  ctx.state.messages=[...ctx.state.messages,{...systemEvent,id:"wamid.literal",type:"text",at}];
  assert.equal(ctx.chatReadSnapshot("c",target.id),undefined);
});

test("El encabezado técnico de un álbum saliente no es una burbuja, una cita ni un archivo", () => {
  const {actions,ui,ctx,cleared}=mount();
  const album={...unavailable, direction:"outbound", status:"sent", sourceField:"smb_message_echoes",
    unsupportedInfo:{code:131051,subtype:"album"}};
  const images=["1","2"].map(id=>({...message, id:"wamid.img"+id, direction:"outbound", status:"sent",
    type:"image",text:"[image]",attachments:[{type:"image",id}]}));
  const chat={id:"c",channel:"whatsapp",lastMessage:oldNotice,lastAt:album.at,unread:0};
  for (const rows of [[album,...images],[...images,album],[images[0],album,images[1]]]) {
    ctx.state.messages=rows;
    const live=actions.history(chat.id);
    assert.deepEqual(Array.from(actions.threadRows(live), row=>row.id),images.map(m=>m.id));
    assert.equal(live.length,3);
    assert.equal(actions.lastText(chat),"Álbum de WhatsApp");
    assert.equal(actions.lastText({...chat,lastMessageId:album.id}),"Álbum de WhatsApp");
    assert.equal(actions.lastText({...chat,lastMessage:images[0].text}),images[0].text);
    ui.sync(chat,live);
    assert.equal(ui.quote({...message,replyToId:album.id}),"");
    assert.equal(ui.preview(album),"");
    assert.equal(actions.canRemove(album),false);
    assert.equal(actions.canForward(album),false);
    assert.ok(images.every(actions.canForward));
  }
  assert.deepEqual(cleared,[album.id,album.id,album.id]);
  assert.equal(actions.threadRows([album]).length,0);
  assert.equal(actions.threadRows(images).length,2);
  for (const change of [{type:"text"},{type:undefined},{direction:"inbound"},{channel:"instagram"},
      {sourceField:"messages"},{text:"Descripción"},{attachments:images[1].attachments},
      {unsupportedInfo:{code:131060,subtype:"album"}},{unsupportedInfo:{code:131051}}]) {
    const row={...album,...change};
    assert.equal(actions.isAlbumNotice(row),false);
    assert.equal(actions.threadRows([row]).length,1);
  }
  ctx.state.messages=[{...message,type:"text",text:oldNotice},album];
  assert.equal(actions.lastText(chat),oldNotice);
  assert.equal(chat.unread,0);
});

test("Pasar a WhatsApp sólo está disponible para envíos propios recientes y del chat exacto",()=>{
  const {actions}=mount();
  const phone="525500000000";
  const chat={id:"whatsapp_"+phone,phone,contactId:phone,channel:"whatsapp"};
  const now=Date.now();
  const row={...message,id:"wamid.example",direction:"outbound",status:"sent",type:"text",
    at:new Date(now-1000).toISOString(),to:phone,conversationId:chat.id};
  for (const status of ["sent","delivered","read"]) {
    assert.equal(actions.withdrawalPhone({...row,status},chat),phone);
    assert.equal(actions.withdrawalPhone({...row,status,sourceField:"smb_message_echoes",to:"+5215500000000"},chat),phone);
  }
  for (const change of [{id:"local"},{direction:"inbound"},{channel:"messenger"},{channel:"instagram"},
      {conversationId:"other"},{to:""},{to:phone+"?text=x"},{to:"525500000001"},{at:"?"},
      {at:new Date(now-48*3600000).toISOString()},{at:new Date(now+30000).toISOString()},
      {status:"failed"},{status:"pending"},{revoked:true},{deleted:true},{type:"reaction"},
      {type:"unsupported"},{type:"revoke"},{type:"system"}]) {
    assert.equal(actions.withdrawalPhone({...row,...change},chat),"");
  }
  for (const change of [{contactId:"525500000001"},{phone:"525500000001"},{id:"wrong"},{channel:"messenger"}]) {
    assert.equal(actions.withdrawalPhone(row,{...chat,...change}),"");
  }
  actions.save(row,true);
  assert.equal(actions.withdrawalPhone(row,chat),"");
  actions.save(row,false);
  assert.equal(actions.withdrawalPhone(row,chat),phone);
});

function withdrawalHarness(phone="525500000000") {
  const {actions,ctx,store,paths}=mount();
  const chat={id:"whatsapp_"+phone,phone,channel:"whatsapp",name:"Prueba"};
  const row={...message,id:"wamid.example",direction:"outbound",status:"sent",type:"text",
    at:new Date(Date.now()-5000).toISOString(),to:phone,conversationId:chat.id};
  const calls=[], nodes={},copied=[],notices=[];
  Object.assign(ctx.window,{showModal(){},open:(...args)=>calls.push(args),close(){},
    querySelector:key=>nodes[key]??={}});
  ctx.getActiveConversation=()=>chat;
  ctx.activeConversationId=chat.id;
  ctx.state.messages=[row];
  ctx.navigator={clipboard:{writeText:async value=>copied.push(value)}};
  ctx.URLSearchParams=URLSearchParams;
  ctx.toast=msg=>notices.push(msg);
  ctx.mergeRemoteRows=runInNewContext(app.slice(app.indexOf("function mergeRemoteRows("),
    app.indexOf("function persistAndRender("))+"\nmergeRemoteRows",ctx);
  actions.removeEveryone(row);
  return {ctx,actions,store,paths,nodes,chat,row,calls,copied,notices};
}

test("El retiro permite sólo la app nativa, nunca una página web ni texto precargado",async()=>{
  for (const mode of ["mx","us","closed","changed","deleted","account","attachment","chat","out","edited"]) {
    const phone=mode==="us"?"12025550123":"525500000000";
    const {actions,ctx,store,paths,nodes,chat,row,calls,copied}=withdrawalHarness(phone);
    const url=ctx.window.innerHTML.match(/href="([^"]+)"/)?.[1];
    assert.equal(url,"whatsapp://send?phone="+(mode==="us"?phone:"5215500000000"));
    assert.doesNotMatch(ctx.window.innerHTML,/https?:|wa\.me|web\.whatsapp|target=_blank/);
    if (mode==="closed") actions.close();
    if (mode==="changed") chat.phone="525500000001";
    if (mode==="deleted") ctx.state.messages=[{...row,deleted:true}];
    if (mode==="account") ctx.state.messages=[{...row,from:"otra"}];
    if (mode==="edited") ctx.state.messages=[{...row,text:"Otra vista"}];
    if (mode==="attachment") ctx.state.messages=[{...row,attachments:[{id:"otro"}]}];
    if (mode==="chat") ctx.activeConversationId="otro";
    if (mode==="out") ctx.accessRole="guest";
    if (mode==="mx") ctx.state.messages=[{...row,status:"read"}];
    let blocked=false;
    nodes["[data-native-whatsapp]"].onclick({preventDefault(){blocked=true;}});
    await nodes["[data-copy-phone]"].onclick();
    assert.equal(blocked,!["mx","us"].includes(mode));
    assert.deepEqual(copied,blocked?[]:["+"+phone]);
    assert.deepEqual(calls,[]);
    assert.equal(store.size,0);
    assert.equal(paths.length,0);
    assert.equal(row.text,message.text);
  }
});

test("Comprobar borrado exige el retiro confirmado del mensaje exacto, incluso entre páginas",async()=>{
  for (const mode of ["revoked","earlier","foreign","duplicate","missing","time","other","inbound","offline","pending","partial","changed"]) {
    const {ctx,store,nodes,chat,row,notices,calls}=withdrawalHarness();
    const deleted={...row,deleted:true,type:"deleted",status:"deleted",text:""};
    const reads=[];
    ctx.api=async (url,options)=>{
      assert.equal(options.method??"GET","GET");
      assert.equal(options.cache,"no-store");
      assert.ok(url.startsWith("/api/conversations/"+chat.id+"/messages?"));
      reads.push(new URL(url,"https://crm.invalid").searchParams);
      if(mode==="offline") throw Error();
      if(mode==="changed") ctx.activeConversationId="otro";
      if(mode==="duplicate" || (mode==="earlier" && reads.length===1)) {
        return {conversationId:chat.id,messages:[],hasMore:true,nextBefore:row.at,nextBeforeId:"wamid.zzz"};
      }
      const changes={foreign:{conversationId:"whatsapp_00000000000"},time:{at:"different"},
        other:{id:"wamid.other"},inbound:{direction:"inbound"},partial:{deleted:undefined},pending:row};
      return {conversationId:chat.id,messages:mode==="missing"?[]:[{...deleted,...changes[mode]}]};
    };
    const verify=nodes["[data-check-withdrawal]"];
    await Promise.all([verify.onclick(),verify.onclick()]);
    const ok=mode==="revoked"||mode==="earlier";
    assert.equal(reads.length,mode==="earlier"||mode==="duplicate"?2:1,mode);
    assert.equal(Date.parse(reads[0].get("before")),Date.parse(row.at)+1);
    if (reads.length>1) assert.equal(reads[1].get("beforeId"),"wamid.zzz");
    assert.equal(ctx.state.messages[0].text,ok?"":row.text,mode);
    assert.equal(notices.length,ok?1:0);
    assert.equal(store.size,0);
    assert.deepEqual(calls,[]);
    assert.equal(verify.disabled,false);
  }
});

test("Los avisos de WhatsApp se identifican en el hilo, citas y resúmenes sin reenviarlos ni usarlos en Guías", () => {
  const {actions,ui,ctx} = mount();
  ctx.inboxSearch = {contextRows:()=>[]};
  const shipping = runInNewContext(app.slice(app.indexOf("function shippingMessages("),app.indexOf("function shippingHistory(")) + "\nshippingMessages", ctx);
  const chat = {id:"c",name:"Cliente",channel:"whatsapp",lastAt:message.at,unread:1,lastMessage:"[unsupported]"};
  for (const [code,text,expected] of [
    [131060,oldNotice,/WhatsApp aún no entregó/],
    ["131051","[unsupported]",/no es compatible/],
    [null,"",/no está disponible/],
  ]) {
    const row = {...unavailable,text,unsupportedInfo:{code}};
    ctx.state.messages = [row];
    assert.equal(actions.threadRows(actions.history("c")).length,1);
    assert.equal(actions.canForward(row),false);
    assert.equal(actions.canRemove(row),true);
    assert.equal(shipping("c","whatsapp").length,0);
    assert.match(actions.lastText(chat),expected);
    assert.match(ui.preview(row),expected);
    ui.sync(chat,[row]);
    assert.match(ui.quote({...message,replyToId:row.id}),expected);
    ui.sync(chat,[]);
    assert.doesNotMatch(ui.quote({...message,replyTo:{...row,channel:undefined,unsupportedInfo:undefined}}),/Pide al cliente|\[unsupported\]/);
    actions.save(row,true);
    assert.equal(actions.lastText(chat),"Mensaje eliminado");
    actions.save(row,false);
    assert.match(actions.lastText(chat),expected);
    assert.equal(chat.unread,1);
  }
});

test("Los textos auténticos, las leyendas y los mensajes simultáneos se conservan", () => {
  const {actions,ui,ctx}=mount();
  for (const row of [
    {...message,type:"text",text:oldNotice}, {...message,type:"text",text:"[unsupported]"},
    {...unavailable,text:"Consulta real"}, {...unavailable,channel:"messenger"},
    {...unavailable,type:"image",attachments:[{type:"image"}]},
  ]) {
    assert.equal(actions.whatsAppNotice(row),"");
    assert.equal(actions.bodyText(row),row.text);
    assert.equal(actions.canForward(row),true);
  }
  const file = {...unavailable,attachments:[{type:"image",caption:"Medidas"}]};
  assert.equal(actions.canForward(file),true);
  assert.equal(actions.bodyText(file),"Medidas");
  assert.equal(ui.preview(file),"📷 Foto · Medidas");
  ctx.state.messages = [unavailable,{...message,type:"text",text:"[unsupported]"}];
  const chat = {id:"c",channel:"whatsapp",lastAt:message.at,lastMessage:"[unsupported]"};
  assert.equal(actions.lastText(chat),"[unsupported]");
  assert.match(actions.lastText({...chat,lastMessageId:unavailable.id}),/WhatsApp aún no entregó/);
});

test("El resumen de WhatsApp sustituye el aviso 131060 solo para su ID y hora", () => {
  const {actions,ctx}=mount();
  const chat={id:"c",channel:"whatsapp",lastAt:message.at,lastMessageId:unavailable.id,
    lastMessage:"WhatsApp aún no entregó el contenido."};
  const copy={...unavailable,waLeadCopy:"Consulta del anuncio"};
  ctx.state.messages=[copy,message];
  assert.equal(actions.lastText(chat),"Copia del anuncio · "+copy.waLeadCopy);
  assert.equal(actions.canForward(copy),false);
  ctx.state.messages=[{...message,id:copy.id,type:"text",text:"Texto original"},message];
  assert.equal(actions.lastText(chat),"Texto original");
  assert.equal(actions.lastText({...chat,lastMessageId:undefined}),chat.lastMessage);
  assert.equal(actions.lastText({...chat,lastAt:"2026-12-18T12:00:01Z"}),chat.lastMessage);
  assert.equal(actions.lastText({...chat,lastMessage:"Consulta posterior"}),"Consulta posterior");
});

test("La consulta puntual separa la copia del anuncio del original y rechaza coincidencias ambiguas", () => {
  const {ctx}=mount();
  const check=runInNewContext(app.slice(app.indexOf("function waitingWhatsApp("),app.indexOf("function recheckWhatsApp("))+"\ncheckedWhatsAppCopy",ctx);
  const row={...unavailable,from:"12025550123",to:"12025550124",conversationId:"whatsapp_12025550123",
    sourceField:"messages",status:"received"};
  const copy={id:row.id,text:"Copia de prueba"};
  const page={conversationId:row.conversationId,messages:[row],whatsappLeadCopy:copy};
  assert.equal(check(row,page).lead,copy.text);
  assert.equal(check(row,{...page,whatsappLeadCopy:{...copy,id:"wamid.other"}}),undefined);
  const original={...row,type:"text",text:"Texto recibido",unsupportedInfo:undefined};
  assert.equal(check(row,{...page,messages:[original]}).message,original);
  for (const messages of [[row,original],[{...original,from:row.to}],[{...original,deleted:true}]]) {
    assert.equal(check(row,{...page,messages}),undefined);
  }
});

test("Una entrega tardía reemplaza el aviso una sola vez y una respuesta vieja no oculta el contenido", () => {
  const {actions,ui,ctx}=mount();
  const merge = runInNewContext(app.slice(app.indexOf("function mergeRemoteRows("),app.indexOf("function persistAndRender(")) + "\nmergeRemoteRows",ctx);
  const chat = {id:"c",name:"Cliente",channel:"whatsapp",lastAt:message.at,lastMessage:oldNotice,lastMessageId:unavailable.id};
  const pending = {...unavailable,reactionVersion:3,reactions:{outbound:"👍"}};
  for (const row of [
    {...message,id:unavailable.id,type:"text",text:"Cotización para 50",attachments:[]},
    {...message,id:unavailable.id,type:"image",text:"[image]",attachments:[{type:"image",id:"10"}]},
  ]) {
    let rows=merge([pending],[row],["at"]);
    for (let i=0;i<2;i++) {
      assert.equal(rows.length,1);
      const [got] = rows;
      assert.equal(got.type,row.type);
      assert.equal(got.text,row.text);
      assert.equal(got.attachments,row.attachments);
      assert.equal(got.unsupportedInfo,undefined);
      assert.equal(got.reactions.outbound,"👍");
      assert.equal(actions.canForward(got),true);
      ctx.state.messages=rows;
      assert.equal(actions.lastText(chat),row.text);
      ui.sync(chat,rows);
      assert.doesNotMatch(ui.quote({...message,replyTo:pending}),/Pide al cliente|aún no entregó/);
      rows=merge(rows,[pending],["at"]);
    }
    const deleted = merge(rows,[{id:row.id,deleted:true}],["at"]);
    assert.equal(merge(deleted,[row],["at"])[0].text,"");
  }
});

test("Una foto enviada desde la línea comercial se abre y copia desde el archivo privado", async ()=>{
  const {actions,paths}=mount();
  const m={...message,direction:"outbound",attachments:[{type:"image",id:"123"},{type:"video",id:"124"},
    {type:"image",id:"125",storagePath:"subida"}]};
  for(const i of [0,1,2])await actions.copyFile(m,i);
  assert.deepEqual(paths,["/api/media/whatsapp/123/foto.jpg?photo=1","/api/media/whatsapp/124/foto.jpg","/api/media/message/msg/2/foto.jpg"]);
});
