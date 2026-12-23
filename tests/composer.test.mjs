import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";

const source = await readFile(new URL("../composer.js", import.meta.url), "utf8");
const sendReplyBatch = runInNewContext(source + "\nsendReplyBatch");
const bindReplyKeyboard = runInNewContext(source + "\nbindReplyKeyboard");

function keyboard(onSubmit = () => {}) {
  const input = new EventTarget();
  const submit = { disabled: false, hidden: false };
  input.setAttribute = submit.setAttribute = function (key, value) { this[key] = value; };
  const state = { input, submit, locked: false, submissions: [] };
  input.form = {
    requestSubmit(button) {
      assert.equal(button, submit);
      state.submissions.push(onSubmit());
    },
  };
  bindReplyKeyboard(input, submit, () => !state.locked);
  state.fire = (type, props = {}) => {
    const event = new Event(type, { cancelable: props.cancelable !== false });
    for (const [name, value] of Object.entries(props)) {
      if (name === "defaultPrevented") event.preventDefault();
      else if (name !== "cancelable") event[name] = value;
    }
    input.dispatchEvent(event);
    return event.defaultPrevented;
  };
  state.enter = (props = {}) => state.fire("keydown", { key: "Enter", ...props });
  state.release = () => state.fire("keyup", { key: "Enter" });
  state.line = (props = {}) => state.fire("beforeinput", { inputType: "insertLineBreak", ...props });
  return state;
}

test("Enter submits once, including when the keyboard also reports beforeinput or repeats", () => {
  const k = keyboard();
  assert.equal(k.input.enterkeyhint, "send");
  assert.equal(k.submit["aria-keyshortcuts"], "Enter");
  assert(k.enter());
  assert(k.line());
  assert(k.enter({ repeat: true }));
  assert(k.enter());
  assert.equal(k.submissions.length, 1);
  k.release();
  assert(k.enter({ code: "NumpadEnter" }));
  assert.equal(k.submissions.length, 2);
});

test("Shift + Enter keeps the native newline, including its follow-up beforeinput", () => {
  const k = keyboard();
  for (const key of ["shiftKey", "metaKey", "ctrlKey", "altKey"]) {
    assert.equal(k.enter({ [key]: true }), false);
    assert.equal(k.line(), false);
    k.release();
  }
  assert.equal(k.fire("keydown", { key: "a" }), false);
  assert.equal(k.line({ inputType: "insertFromPaste" }), false);
  assert.equal(k.submissions.length, 0);
});

test("IME confirmation, keyCode 229 and already-handled keys never submit", () => {
  const k = keyboard();
  k.fire("compositionstart");
  assert.equal(k.enter(), false);
  assert.equal(k.line(), false);
  k.fire("compositionend");
  k.release();
  for (const event of [{ keyCode: 229 }, { isComposing: true }, { defaultPrevented: true }]) {
    k.enter(event);
    assert.equal(k.line(), false);
    k.release();
  }
  assert.equal(k.submissions.length, 0);
  k.enter();
  assert.equal(k.submissions.length, 1);
});

test("Virtual keyboards can submit without keydown but never through a locked or hidden button", () => {
  const k = keyboard();
  assert.equal(k.line({ cancelable: false }), false);
  assert.equal(k.line({ isComposing: true }), false);
  k.line({ defaultPrevented: true });
  for (const [object, flag] of [[k.submit, "disabled"], [k.submit, "hidden"], [k, "locked"]]) {
    object[flag] = true;
    k.enter();
    k.release();
    k.line();
    object[flag] = false;
  }
  assert.equal(k.submissions.length, 0);
  assert(k.line());
  assert(k.line({ inputType: "insertParagraph" }));
  assert.equal(k.submissions.length, 2);
});

function fixture(types = ["image", "video", "document"]) {
  const uploads = [], messages = [], receipts = [];
  const draft = {
    conversation: { id: "chat1", channel: "whatsapp", phone: "one" }, text: "",
    items: types.map((type, i) => ({ prepared: { name: "file" + i }, type, text: "caption" + i })),
  };
  const handlers = {
    progress() {},
    async upload(item) {
      uploads.push(item.prepared.name);
      return { mediaId: item.prepared.name, type: item.type };
    },
    async send(payload) {
      messages.push(payload);
      return { messages: [{ conversationId: payload.conversationId, id: "receipt-" + messages.length }] };
    },
    accepted(delta) { receipts.push(delta.messages[0].id); },
  };
  return { draft, uploads, messages, receipts, handlers, submit: () => sendReplyBatch(draft, handlers) };
}

function quote(draft, channel = "whatsapp") {
  draft.conversation.channel = channel;
  draft.conversation.contactId = "one";
  draft.reply = {
    id: channel === "whatsapp" ? "wamid.original" : "mid.original",
    channel, conversationId: draft.conversation.id, preview: "No enviar este texto local",
  };
  return draft.reply;
}

test("Keyboard and button share the same send lock and require text or a ready attachment", async () => {
  const { draft, messages, submit } = fixture([]);
  const original = quote(draft);
  const k = keyboard(submit);
  draft.text = "  \n ";
  k.enter();
  k.release();
  assert.equal(messages.length, 0);
  assert.equal(draft.reply, original);
  draft.text = "Línea uno\nLínea dos";
  k.enter();
  k.release();
  k.enter();
  await Promise.all([...k.submissions, submit()]);
  assert.deepEqual(messages.map(m => m.text), ["Línea uno\nLínea dos"]);
  assert.equal(messages[0].replyToId, original.id);
  k.release();
  draft.items.push({ type: "image", text: "" });
  k.enter();
  k.release();
  assert.equal(messages.length, 1);
  draft.items[0].prepared = { name: "foto" };
  k.line();
  await Promise.all(k.submissions);
  assert.equal(messages[1].mediaId, "foto");
  assert.equal(messages.length, 2);
});

test("A text reply sends only the original ID and keeps its draft on explicit rejection", async () => {
  for (const channel of ["whatsapp", "messenger", "instagram"]) {
    const { draft, handlers, submit, messages } = fixture([]);
    const original = quote(draft, channel);
    await submit();
    assert.equal(messages.length, 0);
    draft.text = "Respuesta";
    const send = handlers.send;
    handlers.send = payload => {
      assert.equal(payload.replyToId, original.id);
      throw Object.assign(new Error("rechazado"), { status: 400 });
    };
    await assert.rejects(submit, /rechazado/);
    assert.equal(draft.reply, original);
    assert.equal(draft.text, "Respuesta");
    handlers.send = send;
    await Promise.all([submit(), submit()]);
    assert.equal(draft.reply, null);
    draft.text = "Siguiente";
    await submit();
    assert.deepEqual(messages.map(m => m.replyToId), [original.id, undefined]);
    assert.equal(messages[0].text, "Respuesta");
    assert(!JSON.stringify(messages).includes(original.preview));
    assert(!Object.hasOwn(messages[1], "replyToId"));
  }
});

test("Quotes cannot cross conversations or channels, even before a media upload", async () => {
  for (const mismatch of [{ id: "chat2" }, { channel: "messenger" }]) {
    const { draft, submit, messages, uploads } = fixture(["image"]);
    const original = quote(draft);
    Object.assign(draft.conversation, mismatch);
    await assert.rejects(submit, /cita/);
    assert.equal(draft.reply, original);
    assert.deepEqual([uploads.length, messages.length], [0, 0]);
  }
});

test("A quoted media batch uses its first message only, even after a partial retry and a chat switch", async () => {
  const { draft, uploads, messages, handlers, submit } = fixture();
  const original = quote(draft);
  const { upload, send } = handlers;
  handlers.upload = item => {
    draft.conversation = { id: "chat2", phone: "two", channel: "whatsapp" };
    return upload(item);
  };
  handlers.send = payload => {
    if (payload.mediaId === "file1") throw Object.assign(new Error("rechazado"), { uncertain: false });
    return send(payload);
  };
  await assert.rejects(submit, /rechazado/);
  assert.equal(draft.reply, null);
  draft.conversation = { id: "chat1", phone: "one", channel: "whatsapp" };
  Object.assign(handlers, { upload, send });
  await submit();
  assert.equal(uploads.length, 3);
  assert.deepEqual(messages.map(m => m.replyToId), [original.id, undefined, undefined]);
  assert.ok(messages.every(m => m.conversationId === "chat1" && m.to === "one"));
});

test("A voice reply quotes the audio, or its separate preceding comment if present", async () => {
  for (const caption of ["", "Comentario"]) {
    const { draft, messages, submit } = fixture(["audio"]);
    const original = quote(draft);
    Object.assign(draft.items[0], { voice: true, text: caption });
    await submit();
    assert.equal(messages.length, caption ? 2 : 1);
    assert.equal(messages[0].replyToId, original.id);
    assert.equal(messages.at(-1).voice, true);
    if (caption) assert(!Object.hasOwn(messages[1], "replyToId"));
    assert.equal(draft.reply, null);
  }
});

test("An upload failure keeps the quote and an uncertain send freezes it without automatic retries", async () => {
  const { draft, handlers, submit, uploads } = fixture(["image"]);
  const original = quote(draft);
  const upload = handlers.upload;
  handlers.upload = () => { throw new Error("sin red"); };
  await assert.rejects(submit, /sin red/);
  assert.equal(draft.reply, original);
  handlers.upload = upload;
  let attempts = 0;
  handlers.send = async payload => {
    attempts++;
    assert.equal(payload.replyToId, original.id);
    return { messages: [{ id: "wrong", conversationId: "chat2" }] };
  };
  await assert.rejects(submit, /confirmación/);
  assert.equal(draft.reply, original);
  assert.equal(draft.uncertain.item, draft.items[0]);
  await submit();
  assert.deepEqual([attempts, uploads.length], [1, 1]);
});

test("A confirmed reply is retired before rendering, even if the history or UI fails", async () => {
  const { draft, handlers, submit, messages } = fixture(["document"]);
  const original = quote(draft);
  draft.items[0].shareLink = true;
  const send = handlers.send;
  handlers.send = async payload => ({ ...await send(payload), historyError: "Sin guardar" });
  handlers.accepted = () => {
    assert.equal(draft.reply, null);
    throw new Error("render");
  };
  await assert.rejects(submit, /render/);
  await submit();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].replyToId, original.id);
  assert.equal(messages[0].shareLink, true);
});

test("Each click uses one frozen recipient, including after switching chats", async () => {
  const { draft, uploads, messages, receipts, handlers, submit } = fixture();
  const upload = handlers.upload;
  handlers.upload = async item => {
    draft.conversation = { id: "chat2", phone: "two", channel: "whatsapp" };
    return upload(item);
  };
  await Promise.all([submit(), submit()]);
  assert.deepEqual(uploads, ["file0", "file1", "file2"]);
  assert.deepEqual(messages.map(m => m.mediaId), uploads);
  assert.deepEqual(messages.map(m => m.text), ["caption0", "caption1", "caption2"]);
  assert.ok(messages.every(m => m.conversationId === "chat1" && m.to === "one"));
  assert.equal(receipts.length, 3);
  assert.equal(draft.items.length, 0);
});

test("Explicit rejection keeps only unsent attachments and reuses their upload on the next click", async () => {
  const { draft, uploads, messages, handlers, submit } = fixture();
  const send = handlers.send;
  handlers.send = payload => {
    if (payload.mediaId === "file1") throw Object.assign(new Error("rechazado"), { status: 502, uncertain: false });
    return send(payload);
  };
  await assert.rejects(submit, /rechazado/);
  assert.equal(draft.items[0].text, "caption1");
  assert.equal(draft.items.length, 2);
  handlers.send = send;
  await submit();
  assert.deepEqual(messages.map(m => m.mediaId), ["file0", "file1", "file2"]);
  assert.deepEqual(uploads, ["file0", "file1", "file2"]);
});

test("Uploading never counts as sending. An incomplete upload retains all pending files", async () => {
  const { draft, handlers, submit, messages } = fixture();
  handlers.upload = async () => ({});
  await assert.rejects(submit, /incompleta/);
  assert.equal(messages.length, 0);
  assert.equal(draft.items.length, 3);
  assert.equal(draft.uncertain, undefined);
});

test("No retry after transport error, unknown status, unexpected response or wrong chat", async () => {
  for (const failure of [
    new Error("timeout"), Object.assign(new Error("gateway"), { status: 502 }),
    Object.assign(new Error("ambiguous"), { status: 400, uncertain: true }), {},
    { messages: [{ id: "xx", conversationId: "other" }] },
  ]) {
    const { draft, handlers, submit } = fixture();
    let attempts = 0;
    handlers.send = async () => {
      attempts++;
      if (failure instanceof Error) throw failure;
      return failure;
    };
    await assert.rejects(submit);
    assert.equal(draft.uncertain.item, draft.items[0]);
    await submit();
    assert.equal(attempts, 1);
  }
});

test("Voice notes and social channel files retain separate comments without duplicating them after failure", async () => {
  for (const channel of ["whatsapp", "messenger", "instagram"]) {
    const { draft, uploads, messages, handlers, submit } = fixture([channel === "whatsapp" ? "audio" : "image"]);
    draft.conversation.channel = channel;
    draft.conversation.contactId = "one";
    draft.items[0].voice = channel === "whatsapp";
    const send = handlers.send;
    handlers.send = payload => {
      if (payload.mediaId) throw Object.assign(new Error("invalid"), { status: 400 });
      return send(payload);
    };
    await assert.rejects(submit, /invalid/);
    assert.equal(draft.items[0].text, "");
    handlers.send = send;
    await submit();
    assert.deepEqual(uploads, ["file0"]);
    assert.deepEqual(messages.map(m => m.text), ["caption0", ""]);
    assert.equal(messages[0].voice, undefined);
    assert.equal(messages[1].voice, channel === "whatsapp" ? true : undefined);
  }
});

test("Only a file explicitly marked for sharing uses a temporary link", async () => {
  const { draft, messages, submit } = fixture(["document", "document"]);
  draft.items[1].shareLink = true;
  await submit();
  assert.equal(messages[0].shareLink, undefined);
  assert.equal(messages[1].shareLink, true);
  assert.equal(messages[1].text, "caption1");
});

test("No send while any file is preparing, after logout during upload or after a rendering failure", async () => {
  const { draft, handlers, submit, messages, uploads } = fixture();
  draft.items[2].error = "preparation";
  await submit();
  assert.equal(uploads.length, 0);
  draft.items[2].error = "";
  handlers.accepted = () => { throw new Error("render"); };
  await assert.rejects(submit, /render/);
  assert.equal(draft.items[0].prepared.name, "file1");
  handlers.upload = () => { draft.disposed = true; return { mediaId: "file1" }; };
  await submit();
  assert.deepEqual(messages.map(m => m.mediaId), ["file0"]);
});

test("A plain text draft is only cleared when accepted", async () => {
  const { draft, handlers, submit, messages } = fixture([]);
  draft.text = "Hola";
  const send = handlers.send;
  handlers.send = () => { throw Object.assign(new Error("rechazado"), { status: 403 }); };
  await assert.rejects(submit, /rechazado/);
  assert.equal(draft.text, "Hola");
  handlers.send = send;
  await submit();
  assert.equal(draft.text, "");
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "Hola");
});

function windowFixture(api, env = {}) {
  const node = () => ({dataset:{}, addEventListener() {}, removeAttribute(key) { delete this[key]; }});
  const controls = new Map();
  const notice = { ...node(), querySelector(selector) {
    if (!controls.has(selector)) controls.set(selector,node());
    return controls.get(selector);
  }};
  const document = { ...node(), querySelector:()=>notice, getElementById:node };
  const create = runInNewContext(source + "\ncreateReplyWindow", {
    document, AbortController, setTimeout, clearTimeout, navigator:{}, ...env,
  });
  let chat;
  const windowGuard = create({
    api, getActiveConversation:()=>chat, normalizePhone:phone=>phone, refreshButtons:()=>{},
  });
  return {notice, windowGuard, select(id,channel="whatsapp") {
    chat = {id,channel,phone:"520000000000"};
    windowGuard.select(chat);
  }};
}

test("A late 24-hour check cannot disable a different chat or expose an old phone number",async()=>{
  let release;
  const first = new Promise(resolve=>{ release=resolve; });
  const {notice,windowGuard,select} = windowFixture(path => path.includes("/first/") ? first : Promise.resolve({open:null}));
  select("first");
  const previous = windowGuard.pending;
  select("second");
  await windowGuard.pending;
  release({open:false});
  await previous;
  assert.equal(windowGuard.closed,false);
  assert.equal(notice.hidden,true);
  windowGuard.reject("first");
  assert.equal(windowGuard.closed,false);
  select("social","instagram");
  assert.equal(notice.querySelector("[data-wa-native]").href,undefined);
});

test("A failed photo stays recoverable but a new reply never sends it automatically",async()=>{
  let open=false;
  const paths=[];
  const {notice,windowGuard,select} = windowFixture(async path => {
    paths.push(path);
    return {open};
  });
  select("one");
  const photo={id:"failed",channel:"whatsapp",direction:"outbound",status:"failed",
    deliveryError:{code:"131047"},attachments:[{type:"image",storagePath:"private-path"}]};
  windowGuard.observe([photo]);
  await windowGuard.pending;
  assert.equal(windowGuard.closed,true);
  assert.equal(notice.hidden,false);
  const actions=windowGuard.actions(photo);
  assert.match(actions,/data-wa-restore/);
  assert.match(actions,/data-wa-save/);
  assert(!actions.includes("private-path"));
  assert.equal(windowGuard.actions({...photo,status:"sent"}),"");
  assert.equal(windowGuard.actions({...photo,channel:"instagram"}),"");
  open=true;
  windowGuard.observe([photo,{id:"new",direction:"inbound"}]);
  await windowGuard.pending;
  assert.equal(notice.hidden,true);
  assert.equal(windowGuard.closed,false);
  assert.deepEqual(paths,["/api/conversations/one/window","/api/conversations/one/window"]);
  select(null,"");
});

test("WhatsApp payment failures allow private media recovery without closing an open reply window", async () => {
  const paths = [];
  const { windowGuard, select } = windowFixture(async path => {
    paths.push(path);
    return { open: true };
  });
  select("one");
  await windowGuard.pending;
  for (const code of [131042, "141006"]) {
    for (const type of ["image", "video"]) {
      const message = {
        id: code + type, conversationId: "one", direction: "outbound", status: "failed",
        channel: "whatsapp", mediaTemplate: { name: "test" }, deliveryError: { code },
        attachments: [{ type, storagePath: "private-path" }],
      };
      windowGuard.observe([message]);
      assert.equal(windowGuard.closed, false);
      const controls = windowGuard.actions(message);
      assert.match(controls, /data-wa-restore/);
      assert.match(controls, /data-wa-save/);
      assert.doesNotMatch(controls, /private-path|data-wa-share-recovery/);
      assert.equal(windowGuard.actions({ ...message, status: "delivered" }), "");
      assert.equal(windowGuard.actions({ ...message, channel: "messenger" }), "");
      assert.equal(windowGuard.actions({ ...message, direction: "inbound" }), "");
    }
  }
  assert.deepEqual(paths, ["/api/conversations/one/window"]);
  select(null, "");
});

function forwardFixture(overrides = {}, createProductGallery) {
  const node = () => {
    const children = new Map();
    return Object.assign(new EventTarget(), {
      dataset: {}, style: {}, children: [], value: "", focusCount: 0,
      classList: { toggle() {}, remove() {} },
      querySelector(key) {
        if (!children.has(key)) children.set(key, node());
        return children.get(key);
      },
      querySelectorAll: () => [], closest(key) { return this.querySelector(key); },
      focus() { this.focusCount++; },
      removeAttribute(key) { delete this[key]; },
      setAttribute(key, value) { this[key] = value; },
      before() {}, append() {}, replaceChildren() {}, pause() {}, reset() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
  };
  const document = Object.assign(node(), { createElement: node, body: node() });
  const byId = document.getElementById = id => document.querySelector("#" + id);
  const input = node(), requests = [];
  byId("replyForm").elements = { text: input };
  const create = runInNewContext(source.replace("return { select, leave,", "return { submitDraft, select, leave,") + "\ncreateChatComposer", {
    document, navigator: {}, window: node(), createProductGallery, URL, File, FormData, AbortController, setTimeout, clearTimeout,
  });
  let chat;
  const composer = create({
    getActiveConversation: () => chat, getConversationDisplayName: c => c.id,
    getMediaFileType: () => "image", validateMediaUpload: () => "",
    previewMessage: m => m.text, escapeHtml: String, formatBytes: String, normalizePhone: String,
    api: async path => { requests.push(path); return { open: true }; },
    apiForm: async path => { requests.push(path); }, ...overrides,
  });
  function select(id, channel = "instagram", recipient = {}) {
    chat = { id, channel, ...recipient };
    composer.select(chat, true);
  }
  function type(value) {
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }
  function click(dataset) {
    const form = byId("replyForm");
    form.querySelector("button").dataset = dataset;
    form.dispatchEvent(new Event("click"));
  }
  return { composer, byId, input, type, select, click, requests };
}

const flow = { token:"ab".repeat(32), id:"8d723a65-2222-4333-8444-555555555555", expiresAt:new Date(Date.now()+72*36e5).toISOString() };
const utilityPreview="Para generar la guía de tu solicitud de envío BMX-8D723A65 de Bormex, completa la dirección de entrega y los datos de quien recibe el paquete.";
const afterFlowCheck=()=>new Promise(resolve=>setImmediate(resolve));
function flowFixture({open=true,send,status="pending",marketingStatus,getShippingDevice,utilityText=utilityPreview}={}) {
  const posts=[],checks=[];
  const ui=forwardFixture({
    getShippingDevice,
    async api(path, options) {
      if (path.endsWith("/window")) return {open:typeof open==="function"?open():open};
      if (path==="/api/shipping") {
        checks.push(JSON.parse(options.body));
        return {utilityStatus:typeof status==="function"?await status():status,utilityText,marketingStatus};
      }
      assert.equal(path,"/api/messages");
      const data=JSON.parse(options.body);
      posts.push(data);
      if (send) return send();
      return {messages:[{conversationId:data.conversationId,id:"sent",shippingFlow:true}]};
    },
    onAccepted(){},onFinished(){},
  });
  ui.select("target","whatsapp");
  return {...ui,posts,checks};
}

test("Un formulario de Guías espera Enviar, sobrevive al cambio de chat y se consume una sola vez",async()=>{
  const {composer,select,input,byId,posts,type}=flowFixture();
  assert.equal(composer.prepareShippingFlow("otro",flow),false);
  assert.ok(composer.prepareShippingFlow("target",flow));
  const body="Para preparar tu guía de envío, completa los datos de quien recibe el paquete.";
  assert.equal(input.value,body);
  assert.equal(input.readOnly,true);
  assert.equal(composer.canForwardTo("target"),false);
  assert.equal(composer.replyTo({id:"cita",conversationId:"target"}),false);
  assert.equal(composer.prepareForward("target",{text:"otro"}),false);
  type("modificado");
  assert.equal(input.value,body);
  select("otro","whatsapp");
  assert.equal(input.value,"");
  assert.equal(input.readOnly,false);
  select("target","whatsapp");
  assert.equal(input.value,body);
  assert.equal(byId("openWhatsAppDraft").hidden,true);
  assert.deepEqual(posts,[]);
  await Promise.all([composer.submitDraft(),composer.submitDraft()]);
  await composer.submitDraft();
  assert.equal(posts.length,1);
  assert.equal(posts[0].text,body);
  assert.deepEqual(posts[0].shippingFlow,{token:flow.token});
  assert.equal(posts[0].conversationId,"target");
  assert.equal(input.value,"");
  assert.equal(input.readOnly,false);
  type("Un mensaje normal");
  await composer.submitDraft();
  assert.equal(posts.length,2);
  assert(!Object.hasOwn(posts[1],"shippingFlow"));
  composer.reset();
});

test("El formulario requiere solicitud vigente, destinatario original y canal WhatsApp",async()=>{
  const {composer,select,posts,input,byId,click}=flowFixture();
  for (const changes of [{id:""},{token:"ABC"},{expiresAt:"2020-01-01"},{expiresAt:""}]) {
    assert.equal(composer.prepareShippingFlow("target",{...flow,...changes}),false);
  }
  select("otro","messenger");
  assert.equal(composer.prepareShippingFlow("otro",flow),false);
  const original={phone:"1234",businessAccountId:"B",contactId:"C"};
  for(const change of [{phone:"456"},{businessAccountId:"distinta"},{contactId:"otro"}]){
    select("target","whatsapp",original);
    assert.ok(composer.prepareShippingFlow("target",flow));
    select("target","whatsapp",{...original,...change});
    await composer.submitDraft();
    assert.equal(byId("sendApiButton").disabled,true);
    click({removeShippingFlow:""});
    assert.equal(input.value,"");
  }
  assert.deepEqual(posts,[]);
  composer.reset();
});

test("Una solicitud cancelada o completada retira solo su propio borrador incluso durante la consulta del plazo",async()=>{
  const {composer,posts,input}=flowFixture();
  assert.ok(composer.prepareShippingFlow("target",flow));
  const pending=composer.submitDraft();
  composer.syncShippingFlow("otro");
  composer.syncShippingFlow("target",flow.id);
  assert.equal(input.readOnly,true);
  composer.syncShippingFlow("target");
  await pending;
  assert.deepEqual(posts,[]);
  assert.equal(input.value,"");
  assert.equal(input.readOnly,false);
  composer.reset();
});

test("Al vencer la ventana de WhatsApp no se convierte el formulario en texto ni se invoca wa.me",async()=>{
  for(const open of [false,true]){
    const {composer,posts,byId,input,click}=flowFixture({open,send(){throw Object.assign(Error("Vencido"),{code:131047,status:400});}});
    assert.ok(composer.prepareShippingFlow("target",flow));
    await composer.submitDraft();
    await composer.submitDraft();
    assert.equal(posts.length,open?1:0);
    assert.equal(byId("sendApiButton").disabled,true);
    await afterFlowCheck();
    assert.match(byId("shippingFlowHint").textContent,/Meta está revisando/);
    assert.doesNotMatch(byId("shippingFlowHint").textContent,/enlace|https?:/i);
    assert.equal(byId("shippingFlowWindow").hidden,false);
    assert.equal(byId("refreshShippingWindow").disabled,false);
    assert.equal(byId("sendShippingUtility").hidden,true);
    assert.equal(input.readOnly,true);
    click({removeShippingFlow:""});
    assert.equal(input.value,"");
    assert.equal(input.readOnly,false);
    composer.reset();
  }
});

test("El envío fuera de plazo requiere aprobación y una confirmación por chat, sin reintento con Enter",async()=>{
  const deviceToken="38".repeat(32);
  const {composer,select,posts,checks,byId,click,input}=flowFixture({
    open:false,status:"approved",getShippingDevice:()=>({deviceToken})
  });
  const consent=byId("confirmShippingUtility");
  const agree=()=>{consent.checked=true;consent.dispatchEvent(new Event("change"));};
  assert.ok(composer.prepareShippingFlow("target",flow));
  await afterFlowCheck();
  assert.deepEqual(checks,[{action:"flow-status",id:flow.id,conversationId:"target",deviceToken}]);
  assert.equal(input.value,utilityPreview);
  const button=byId("sendShippingUtility");
  assert.equal(button.disabled,true);
  click({sendShippingUtility:""});
  agree();
  assert.equal(button.disabled,false);
  await composer.submitDraft();
  select("other","whatsapp");
  select("target","whatsapp");
  await afterFlowCheck();
  assert.equal(consent.checked,false);
  assert.equal(button.disabled,true);
  agree();
  click({refreshShippingWindow:""});
  await afterFlowCheck();
  assert.equal(consent.checked,false);
  assert.deepEqual(posts,[]);
  agree();
  click({sendShippingUtility:""});
  click({sendShippingUtility:""});
  await afterFlowCheck();
  assert.equal(posts.length,1);
  assert.equal(posts[0].conversationId,"target");
  assert.deepEqual(posts[0].shippingFlow,{token:flow.token,confirmUtility:true,deviceToken});
  assert.doesNotMatch(posts[0].text,/enlace|https?:/i);
  assert.equal(input.value,"");
  assert.equal(byId("shippingFlowWindow").hidden,true);
  composer.reset();
});

test("La plantilla de marketing solo sale con permiso del cliente y aceptación del cargo para el mismo chat",async()=>{
  const deviceToken="49".repeat(32);
  const {composer,select,posts,byId,click,input}=flowFixture({
    open:false,marketingStatus:"approved",getShippingDevice:()=>({deviceToken})
  });
  const optIn=byId("confirmShippingMarketingOptIn"),charge=byId("confirmShippingUtility");
  const check=(el,value=true)=>{el.checked=value;el.dispatchEvent(new Event("change"));};
  const submit=()=>click({sendShippingUtility:""});
  assert.ok(composer.prepareShippingFlow("target",flow));
  await afterFlowCheck();
  assert.equal(byId("shippingMarketingConsent").hidden,false);
  assert.match(byId("shippingChargeLabel").textContent,/marketing/);
  assert.match(input.value,/Para preparar tu guía/);
  check(charge);
  submit();
  check(charge,false);
  check(optIn);
  submit();
  check(charge);
  await composer.submitDraft();
  select("other","whatsapp");
  select("target","whatsapp");
  await afterFlowCheck();
  assert.equal(charge.checked,false);
  assert.equal(optIn.checked,false);
  assert.deepEqual(posts,[]);
  check(charge);check(optIn);
  submit();submit();
  await afterFlowCheck();
  assert.equal(posts.length,1);
  assert.deepEqual(posts[0].shippingFlow,{token:flow.token,confirmMarketing:true,recipientOptIn:true,deviceToken});
  assert.doesNotMatch(posts[0].text,/enlace|https?:/i);
  assert.equal(input.value,"");
  composer.reset();
});

test("La aprobación de servicio o la reapertura descartan ambos consentimientos de marketing sin enviar",async()=>{
  for(const reopen of [false,true]){
    let open=false,status="pending";
    const {composer,posts,byId,click,input}=flowFixture({open:()=>open,status:()=>status,marketingStatus:"approved"});
    assert.ok(composer.prepareShippingFlow("target",flow));
    await afterFlowCheck();
    const confirm=byId("confirmShippingUtility"),optIn=byId("confirmShippingMarketingOptIn");
    optIn.checked=confirm.checked=true;
    confirm.dispatchEvent(new Event("change"));
    assert.equal(byId("sendShippingUtility").disabled,false);
    open=reopen;
    status="approved";
    click({refreshShippingWindow:""});
    await afterFlowCheck();
    assert.equal(confirm.checked,false);
    assert.equal(optIn.checked,false);
    assert.equal(byId("shippingMarketingConsent").hidden,true);
    assert.equal(byId("sendShippingUtility").disabled,true);
    assert.equal(byId("sendApiButton").disabled,!reopen);
    if (!reopen)assert.equal(input.value,utilityPreview);
    click({sendShippingUtility:""});
    assert.deepEqual(posts,[]);
    composer.reset();
  }
});

test("Un texto sin el folio correcto o con una URL no habilita la plantilla",async()=>{
  for(const utilityText of [null,utilityPreview.replace("8D723A65","ABCDEF12"),utilityPreview+" https://example.test/"]) {
    const {composer,byId,click,posts,input}=flowFixture({open:false,status:"approved",utilityText});
    assert.ok(composer.prepareShippingFlow("target",flow));
    await afterFlowCheck();
    assert.equal(byId("sendShippingUtility").hidden,true);
    assert.doesNotMatch(input.value,/https?:|ABCDEF12/);
    click({sendShippingUtility:""});
    assert.deepEqual(posts,[]);
    composer.reset();
  }
});

test("Actualizar tras una respuesta vuelve al formulario directo y descarta una aprobación tardía",async()=>{
  let open=false,done;
  const {composer,posts,byId,input}=flowFixture({open:()=>open,status:()=>new Promise(resolve=>done=resolve)});
  assert.ok(composer.prepareShippingFlow("target",flow));
  await afterFlowCheck();
  const draft=input.value;
  open=true;
  composer.observeWindow([{direction:"inbound",id:"new",at:new Date().toISOString()}]);
  await afterFlowCheck();
  done("approved");
  await afterFlowCheck();
  assert.equal(input.value,draft);
  assert.equal(byId("sendShippingUtility").hidden,true);
  assert.equal(byId("sendApiButton").disabled,false);
  assert.deepEqual(posts,[]);
  await composer.submitDraft();
  assert.deepEqual(posts[0].shippingFlow,{token:flow.token});
  composer.reset();
});

test("Un plazo desconocido y una plantilla no disponible nunca sustituyen el formulario por texto",async()=>{
  for (const status of ["billing","unavailable","expired","pending",null]) {
    let open=null;
    const {composer,checks,click,byId,posts}=flowFixture({open:()=>open,status});
    assert.ok(composer.prepareShippingFlow("target",flow));
    await afterFlowCheck();
    assert.deepEqual(checks,[]);
    assert.equal(byId("sendApiButton").disabled,true);
    assert.equal(byId("refreshShippingWindow").disabled,false);
    open=false;
    click({refreshShippingWindow:""});
    await afterFlowCheck();
    assert.equal(checks.length,1);
    assert.equal(byId("sendShippingUtility").hidden,true);
    assert.doesNotMatch(byId("shippingFlowHint").textContent,/enlace|https?:/i);
    await composer.submitDraft();
    click({sendShippingUtility:""});
    assert.deepEqual(posts,[]);
    composer.reset();
  }
});

test("Un envío incierto de formulario no se reintenta y retirarlo no adjunta el token al siguiente mensaje",async()=>{
  const {composer,posts,byId,click,type}=flowFixture({send(){throw Error("Sin respuesta");}});
  assert.ok(composer.prepareShippingFlow("target",flow));
  await composer.submitDraft();
  await composer.submitDraft();
  assert.equal(posts.length,1);
  const notice=byId("replyFeedback").textContent;
  assert.match(notice,/no se reenviará/);
  assert(!notice.includes(flow.token));
  click({skipUncertain:""});
  type("siguiente");
  await composer.submitDraft();
  assert.equal(posts.length,2);
  assert(!Object.hasOwn(posts[1],"shippingFlow"));
  composer.reset();
});

test("Forwarding checks the active destination twice and preserves drafts, quotes and unsynced input", () => {
  const { composer, input, select, type, requests } = forwardFixture();
  select("origin");
  input.value = "Mi borrador";
  assert.equal(composer.canForwardTo("origin"), false);
  assert.equal(composer.canForwardTo("target"), true);
  assert.equal(composer.prepareForward("target", { text: "Texto" }), false);
  select("target");
  assert.equal(composer.canForwardTo("origin"), false);
  input.value = "aún sin evento";
  assert.equal(composer.prepareForward("target", { text: "Texto" }), false);
  assert.equal(input.value, "aún sin evento");
  type("");
  composer.replyTo({ id: "m1", conversationId: "target", text: "Cita" });
  select("origin");
  assert.equal(input.value, "Mi borrador");
  assert.equal(composer.canForwardTo("target"), false);
  composer.clearRemovedReply("m1");
  assert.equal(composer.canForwardTo("target"), true);
  select("target");
  assert.equal(composer.prepareForward("target", { text: "  " }), false);
  assert.equal(composer.prepareForward("target", {
    text: "Línea 1\nLínea 2", reply: { id: "foreign" }, mediaTemplate: { name: "original" },
  }), true);
  assert.equal(input.value, "Línea 1\nLínea 2");
  assert.equal(input["aria-describedby"], undefined);
  assert.equal(composer.prepareForward("target", { text: "Otro" }), false);
  type("Editado");
  select("origin");
  select("target");
  assert.equal(input.value, "Editado");
  assert.deepEqual(requests, []);
});

test("A photo selection only uploads on submission and sends as new media without forwarding metadata", async () => {
  const uploads = [], messages = [];
  const {composer,select} = forwardFixture({
    async apiForm(path,data) {
      assert.equal(path,"/api/media/upload");
      assert.equal(data.get("conversationId"),"target");
      uploads.push(await data.get("file").text());
      return {mediaId:"new-" + uploads.length, type:"image"};
    },
    async api(path,options) {
      if (path !== "/api/messages") return {open:true};
      messages.push(JSON.parse(options.body));
      return {messages:[{conversationId:"target",id:"sent-" + messages.length}]};
    },
    onAccepted(){}, onFinished(){},
  });
  select("target","instagram");
  const files = ["B","A"].map(name=>new File([name], name+".png", {type:"image/png"}));
  assert.ok(composer.prepareForward("target",{files, forwarded:true, reply:{id:"original"}, mediaTemplate:{}}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(uploads,[]);
  assert.deepEqual(messages,[]);
  await composer.submitDraft();
  composer.reset();
  assert.deepEqual(uploads,["B","A"]);
  assert.deepEqual(messages.map(m=>m.mediaId),["new-1","new-2"]);
  for (const m of messages) {
    assert.equal(m.text,"");
    assert.equal(m.conversationId,"target");
    assert.doesNotMatch(JSON.stringify(m),/forward|reenvi|context|replyTo|quoted|mediaTemplate|original/i);
  }
});

test("A mixed forward keeps the selected order, supports editing and removal, and copies no source fields", async () => {
  const messages = [], uploads = [];
  const { composer, input, byId, select, click, type } = forwardFixture({
    async apiForm(path, data) {
      uploads.push(await data.get("file").text());
      return { mediaId: "fresh" + uploads.length, type: "image" };
    },
    async api(path, options) {
      if (path !== "/api/messages") return { open: true };
      messages.push(JSON.parse(options.body));
      return { messages: [{ conversationId: "target", id: "sent" + messages.length }] };
    },
    onAccepted() {}, onFinished() {},
  });
  const photo = key => new File([key], key + ".png", { type: "image/png" });
  select("target");
  assert.ok(composer.prepareForward("target", { entries: [
    { text: "Primero", reply: { id: "foreign" }, uploaded: { mediaId: "original" } },
    { file: photo("B"), text: "", mediaTemplate: { name: "foreign" } },
    { text: "Eliminar" }, { text: "Segundo" },
    { file: photo("A"), uploaded: { mediaId: "original" } },
  ] }));
  assert.equal(byId("replyFilename").textContent, "Mensaje de texto");
  assert.equal(byId("replyDownload").hidden, true);
  assert.equal(input.value, "Primero");
  type("Primero editado");
  click({ thumb: "2" });
  assert.equal(input.value, "Eliminar");
  click({ removeReplyFile: "" });
  assert.equal(input.value, "Segundo");
  type(" \n ");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId("sendApiButton").disabled, true);
  await composer.submitDraft();
  click({ thumb: "1" });
  assert.equal(byId("replyDownload").hidden, false);
  assert.match(byId("replyPreparation").innerHTML, /Completar el mensaje 3/);
  click({ step: "1" });
  type("Segundo editado");
  select("origin");
  assert.equal(input.value, "");
  select("target");
  assert.equal(input.value, "Segundo editado");
  assert.deepEqual([messages, uploads], [[], []]);
  assert.equal(byId("sendApiButton").disabled, false);
  await composer.submitDraft();
  assert.deepEqual(uploads, ["B", "A"]);
  assert.deepEqual(messages.map(m => m.mediaId || m.text), ["Primero editado", "fresh1", "Segundo editado", "fresh2"]);
  assert.ok(messages.every(m => m.conversationId === "target"));
  assert.doesNotMatch(JSON.stringify(messages), /foreign|original|replyTo|mediaTemplate|forward/i);
  assert.equal(composer.canForwardTo("target"), true);
  composer.reset();
});

test("Text entries are validated as one batch and can be discarded without leaving a stale message", () => {
  const { composer, input, select, click, requests } = forwardFixture();
  select("target");
  for (const bad of [[], [null], [{}], [{ text: " " }], [{ text: 3 }], [{ text: "A" }, { file: {} }],
    [{ file: new File([], "empty.png") }]]) {
    assert.equal(composer.prepareForward("target", { entries: bad }), false);
    assert.equal(composer.canForwardTo("target"), true);
  }
  assert.ok(composer.prepareForward("target", { entries: [{ text: "A" }, { text: "B" }] }));
  assert.equal(composer.hasFiles(), false);
  click({ removeReplyFile: "" });
  assert.equal(input.value, "B");
  click({ cancelSelection: "" });
  assert.equal(input.value, "");
  assert.equal(composer.canForwardTo("target"), true);
  assert.deepEqual(requests, []);
});

test("Editing a different selected message during the window check cancels the stale submit", async () => {
  const posted = [];
  let release;
  const { composer, select, click, type, input } = forwardFixture({
    api(path) {
      if (path === "/api/messages") posted.push(path);
      return new Promise(resolve => { release = resolve; });
    },
  });
  select("target", "whatsapp");
  assert.ok(composer.prepareForward("target", { entries: [{ text: "A" }, { text: "B" }] }));
  const pending = composer.submitDraft();
  click({ thumb: "1" });
  type("Editado");
  click({ thumb: "0" });
  assert.equal(input.value, "A");
  release({ open: true });
  await pending;
  assert.deepEqual(posted, []);
  click({ thumb: "1" });
  assert.equal(input.value, "Editado");
  composer.reset();
});

test("An uncertain text in a mixed selection stops before the next upload and is never auto-retried", async () => {
  const { draft, handlers, uploads, messages, submit } = fixture(["image", "audio"]);
  draft.items.splice(1, 0, { type: "text", text: "Entre archivos" });
  const send = handlers.send;
  handlers.send = async payload => {
    if (payload.text === "Entre archivos") throw new Error("Desconexión");
    return send(payload);
  };
  await assert.rejects(submit(), /Desconexión/);
  assert.equal(draft.uncertain.item, draft.items[0]);
  assert.equal(draft.uncertain.text, "Entre archivos");
  assert.equal(draft.items.length, 2);
  handlers.send = send;
  await submit();
  assert.deepEqual(uploads, ["file0"]);
  assert.equal(messages.length, 1);
});

test("Forwarded media uses the normal editable preview, selection and validation without uploads", async () => {
  const { composer, input, byId, type, select, requests } = forwardFixture({
    validateMediaUpload: file => file.name === "bad.png" ? "Límite excedido" : "",
  });
  const file = new File(["ok"], "ok.png", { type: "image/png" });
  select("target");
  assert.equal(composer.prepareForward("target", { files: [file, {}] }), false);
  assert.equal(composer.prepareForward("target", { files: [new File([], "empty.png")] }), false);
  assert.equal(composer.hasFiles(), false);
  assert.equal(composer.prepareForward("target", { text: "Pie", files: [file] }), true);
  assert.equal(composer.canForwardTo("target"), false);
  assert.equal(input.value, "Pie");
  assert.equal(byId("sendApiButton").disabled, true);
  await Promise.resolve();
  assert.equal(byId("sendApiButton").disabled, false);
  composer.replyTo({ id: "m1", conversationId: "target", text: "Cita" });
  type("Pie editado");
  const focusCount = input.focusCount;
  composer.clearRemovedReply("m2");
  assert.equal(input["aria-describedby"], "composerQuoteText");
  composer.clearRemovedReply("m1");
  assert.equal(input["aria-describedby"], undefined);
  assert.equal(input.focusCount, focusCount);
  assert.equal(composer.hasFiles(), true);
  assert.equal(input.value, "Pie editado");
  select("next");
  assert.equal(composer.canForwardTo("target"), false);
  assert.equal(composer.prepareForward("next", { files: [new File(["x"], "bad.png")] }), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byId("sendApiButton").disabled, true);
  assert.match(byId("replyPreparation").innerHTML, /Límite excedido/);
  assert.deepEqual(requests, []);
  composer.reset();
});

test("Removing a quote during upload prevents a stale reply and keeps the attachment", async () => {
  const { draft, handlers, messages } = fixture(["image"]);
  quote(draft);
  const upload = handlers.upload;
  handlers.upload = async item => {
    draft.reply = null;
    return upload(item);
  };
  await assert.rejects(sendReplyBatch(draft, handlers), /quitó la cita/);
  assert.equal(draft.items[0].text, "caption0");
  assert.equal(draft.sending, false);
  assert.equal(messages.length, 0);
});

test("Sending an album uses ordinary messages with the exact captions and no template lookup",async()=>{
  const {draft, messages, uploads, submit} = fixture(["image","video","image"]);
  draft.items[1].text = "";
  await submit();
  assert.deepEqual(uploads,["file0","file1","file2"]);
  assert.deepEqual(messages.map(m=>m.text),["caption0","","caption2"]);
  assert.equal(messages.some(m=>Object.hasOwn(m,"mediaTemplate")),false);
  // Ordinary sends still bypass the optional paid review.
  assert.deepEqual(messages.map(m=>m.mediaId),uploads);
});

test("With a closed window the system picker keeps files and text in this chat, even on cancellation",async()=>{
  const shares=[], opened=[], paths=[];
  const {notice,windowGuard,select}=windowFixture(async path=>{
    paths.push(path);
    return {open:false};
  },{navigator:{canShare:()=>true,share:async data=>{
    shares.push(data);
    throw Object.assign(new Error(),{name:"AbortError"});
  }},window:{open:url=>opened.push(url)}});
  const draft={conversation:{id:"one",phone:"520000000000"},items:[],index:0};
  select("one");
  await windowGuard.pending;
  windowGuard.updateShare(draft,"");
  assert.equal(notice.hidden,false); // An approved template doesn't require a draft.
  const text="¿Listo? + & 😃";
  windowGuard.updateShare(draft,text);
  windowGuard.continueInWhatsApp();
  assert.equal(opened.length,1);
  assert.equal(new URL(opened[0]).searchParams.get("text"),text);
  assert.equal(new URL(opened[0]).pathname,"/520000000000");
  const prepared={name:"file.png"};
  draft.items.push({prepared,url:"blob:prueba",text});
  windowGuard.updateShare(draft,text);
  const originalShare=notice.querySelector("[data-wa-share]").onclick;
  await windowGuard.continueInWhatsApp();
  assert.equal(shares[0].files[0],prepared);
  assert.equal(shares[0].text,text);
  assert.equal(draft.items[0].text,text);
  assert.equal(notice.querySelector("[data-wa-save]").href,"blob:prueba");
  select("other");
  await windowGuard.pending;
  await originalShare();
  assert.equal(shares.length,1);
  assert.equal(notice.querySelector("[data-wa-save]").href,undefined);
  assert.deepEqual(paths,["/api/conversations/one/window","/api/conversations/other/window"]);
});

test("With a closed window mixed entries hand off only the selected text or file", async () => {
  const shares = [], opened = [];
  const { notice, windowGuard, select } = windowFixture(async () => ({ open: false }), {
    navigator: { canShare: () => true, share: async data => shares.push(data) },
    window: { open: url => opened.push(url) },
  });
  const file = new File(["A"], "A.png", { type: "image/png" });
  const draft = { conversation: { id: "one", phone: "520000000000" }, index: 0, items: [
    { type: "text", text: "Primero" }, { type: "image", prepared: file, url: "blob:A", text: "" },
    { type: "text", text: "Último" },
  ] };
  select("one");
  await windowGuard.pending;
  windowGuard.updateShare(draft, "Primero");
  assert.equal(notice.querySelector("[data-wa-save]").hidden, true);
  await windowGuard.continueInWhatsApp();
  assert.equal(new URL(opened[0]).searchParams.get("text"), "Primero");
  draft.index = 1;
  windowGuard.updateShare(draft, "");
  await windowGuard.continueInWhatsApp();
  assert.equal(shares.length, 1);
  assert.equal(shares[0].files.length, 1);
  assert.equal(shares[0].files[0], file);
  assert.equal(shares[0].text, undefined);
  assert.equal(draft.items.length, 3);
});

test("A revoke or deleted message does not reopen WhatsApp or trigger a fresh authorization",async()=>{
  const paths=[];
  const {windowGuard,select}=windowFixture(async path=>{paths.push(path);return {open:false};});
  select("one");
  await windowGuard.pending;
  windowGuard.observe([{id:"1",direction:"inbound",type:"revoke"},
    {id:"2",direction:"inbound",deleted:true},
    {id:"3",direction:"inbound",sourceField:"messages",text:"[revoke]"}]);
  assert.equal(windowGuard.closed,true);
  assert.equal(paths.length,1);
  windowGuard.observe([{id:"4",direction:"inbound",type:"text",text:"[revoke]"}]);
  await windowGuard.pending;
  assert.equal(paths.length,2);
});

test("A first WhatsApp inbound during a stale window check waits for a fresh server decision", async () => {
  let resolveFirst, resolveNext;
  const first = new Promise(resolve => { resolveFirst = resolve; });
  const next = new Promise(resolve => { resolveNext = resolve; });
  let calls = 0;
  const { windowGuard, select, notice } = windowFixture(() => ++calls === 1 ? first : next);
  const inbound = { id: "new", direction: "inbound", type: "text", at: "2026-12-19T14:00:00Z" };
  select("one");
  const done = windowGuard.pending;
  windowGuard.observe([inbound]);
  resolveFirst({ open: false, lastInboundAt: "2026-12-10T14:00:00Z" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(windowGuard.closed, true);
  assert.equal(windowGuard.open, false);
  assert.ok(windowGuard.pending);
  resolveNext({ open: true, lastInboundAt: inbound.at });
  await done;
  assert.equal(windowGuard.pending, null);
  assert.equal(windowGuard.open, true);
  assert.equal(windowGuard.closed, false);
  assert.equal(notice.hidden, true);
  windowGuard.observe([inbound]);
  assert.equal(calls, 2);
});

test("A first inbound never overrides a WhatsApp rejection or causes repeated window checks", async () => {
  const inbound = { id: "new", direction: "inbound", type: "text", at: "2026-12-19T14:00:00Z" };
  for (const [lastInboundAt, expected] of [[inbound.at, 1], [null, 2]]) {
    let calls = 0;
    const { windowGuard, select } = windowFixture(async () => {
      calls++;
      return { open: false, lastInboundAt };
    });
    select("one");
    windowGuard.observe([inbound]);
    await windowGuard.pending;
    windowGuard.observe([inbound]);
    assert.equal(calls, expected);
    assert.equal(windowGuard.closed, true);
    assert.equal(windowGuard.open, false);
    assert.equal(windowGuard.pending, null);
  }
});

test("WhatsApp refreshes buttons after pending clears and requires an explicit open result", async () => {
  const node = { dataset: {}, querySelector() { return this; }, addEventListener() {}, removeAttribute() {} };
  const create = runInNewContext(source + "\ncreateReplyWindow", {
    document: { ...node, getElementById: () => node }, AbortController, setTimeout, clearTimeout,
  });
  const chat = { id: "one", channel: "whatsapp" };
  const states = [];
  let result = { open: true };
  const guard = create({
    getActiveConversation: () => chat, normalizePhone: String, api: async () => result,
    refreshButtons: () => states.push([guard.open, guard.closed, !!guard.pending]),
  });
  guard.select(chat);
  await guard.pending;
  result = { open: null };
  const checking = guard.verify();
  assert.equal(guard.open, false);
  await checking;
  result = { open: true };
  const stale = guard.verify();
  guard.reject(chat.id);
  await stale;
  assert.deepEqual(states, [[true, false, false], [false, false, false], [false, true, false]]);
  assert.equal(guard.open, false);
});

test("The first inbound after an inconclusive WhatsApp check asks the server again", async () => {
  let calls = 0;
  const { windowGuard, select } = windowFixture(async () => ({ open: ++calls === 1 ? null : true }));
  select("one");
  await windowGuard.pending;
  assert.equal(windowGuard.open, false);
  assert.equal(windowGuard.closed, false);
  windowGuard.observe([{ id: "new", direction: "inbound", type: "text" }]);
  assert.equal(windowGuard.open, false);
  await windowGuard.pending;
  assert.equal(windowGuard.open, true);
  assert.equal(calls, 2);
});

test("Enviar usa el texto visible aunque el último cambio del teclado aún no notificó input", async () => {
  const { composer, input, type, posts } = flowFixture();
  await afterFlowCheck();
  type("Precio anterior");
  input.value = "Precio corregido";
  await composer.submitDraft();
  assert.deepEqual(posts.map(m => m.text), ["Precio corregido"]);
  type("Quitado justo antes de Enviar");
  input.value = "";
  await composer.submitDraft();
  assert.equal(posts.length, 1);
  assert.equal(input.value, "");
  composer.reset();
});

test("Borrar el texto y cambiar rápido de chat no resucita el borrador ni el pie anterior", () => {
  const { composer, input, type, select } = forwardFixture();
  select("a");
  type("Borrador anterior");
  input.value = "";
  select("b");
  type("Otro");
  select("a");
  assert.equal(input.value, "");
  assert.equal(composer.canForwardTo("a"), true);
  assert.ok(composer.prepareForward("a", {entries:[{text:"Uno"},{text:"Dos"}]}));
  input.value = "";
  select("b");
  assert.equal(input.value, "Otro");
  select("a");
  assert.equal(input.value, "");
  composer.reset();
});

test("El destinatario de una respuesta no cambia mientras se comprueba el plazo", async () => {
  let release;
  const posts = [];
  const { composer, input, select, type } = forwardFixture({
    async api(path, request) {
      if (path.endsWith("/window")) return new Promise(resolve => { release=resolve; });
      posts.push(JSON.parse(request.body));
      return {messages:[{id:"respuesta",conversationId:"a"}]};
    },
    onAccepted(){}, onFinished(){},
  });
  select("a","whatsapp",{phone:"520000000001"});
  type("Mensaje privado");
  const pending = composer.submitDraft();
  select("a","whatsapp",{phone:"520000000002"});
  release({open:true});
  await pending;
  assert.equal(posts.length,0);
  assert.equal(input.value,"Mensaje privado");
  composer.reset();
});

const supportTemplate = {name:"bormex_atencion_consulta_v1",type:"text",text:"Texto aprobado",
  language:"es_MX",category:"UTILITY",status:"APPROVED"};
function reviewFixture({open = false, templates = [supportTemplate], billing = {blocked:false}, send, catalog} = {}) {
  const posts = [], requests = [];
  const ui = forwardFixture({
    async api(path,options) {
      requests.push(path);
      if (path.endsWith("/window")) return {open:typeof open === "function" ? open() : open};
      if (path.endsWith("/media-templates")) return catalog ? catalog() : {allowed:true,templates,billing};
      assert.equal(path,"/api/messages");
      const body = JSON.parse(options.body);
      posts.push(body);
      return send ? send(body) : {messages:[{id:"sent",conversationId:body.conversationId,direction:"outbound"}]};
    },
    onAccepted() {}, onFinished() {},
  });
  const control = key => ui.byId("waTemplate"+key);
  const click = key => control(key).dispatchEvent(new Event("click"));
  const check = key => {
    control(key).checked = true;
    control(key).dispatchEvent(new Event("change"));
  };
  ui.select("target","whatsapp",{phone:"521234567890"});
  ui.type("Mi borrador");
  return {...ui,control,click,check,posts,requests};
}

test("Con plazo activo se envía texto normal sin consultar el catálogo", async () => {
  const ui = reviewFixture({open:true});
  await ui.composer.submitDraft();
  assert.deepEqual(ui.requests,["/api/conversations/target/window","/api/messages"]);
  assert.equal(ui.posts[0].text,"Mi borrador");
  assert.equal(ui.control("Dialog").open,undefined);
  assert.equal(ui.input.value,"");
});

test("Con plazo vencido solo se envía la plantilla vista y confirmada, sin repetir ni consumir el borrador", async () => {
  const ui = reviewFixture();
  await ui.composer.submitDraft();
  assert.equal(ui.control("Dialog").open,true);
  assert.equal(ui.control("Preview").textContent,supportTemplate.text);
  ui.click("Send");
  assert.equal(ui.posts.length,0);
  ui.check("Confirm");
  ui.click("Send");
  ui.click("Send");
  await afterFlowCheck();
  assert.equal(ui.posts.length,1);
  assert.equal(ui.posts[0].mediaTemplate.text,supportTemplate.text);
  assert.equal(ui.posts[0].mediaTemplate.confirmed,true);
  assert.equal(ui.posts[0].text,"");
  assert.equal(ui.input.value,"Mi borrador");
  assert.equal(ui.control("Confirm").checked,false);
  assert.equal(ui.control("Dialog").open,false);
});

test("Facturación, aprobación y consentimiento de marketing se comprueban por separado", async () => {
  for (const config of [{templates:[]},{billing:{blocked:true}}, {billing:{}}, {templates:[{...supportTemplate,status:"PENDING"}]}]) {
    const ui = reviewFixture(config);
    await ui.composer.submitDraft();
    assert.equal(ui.control("Options").hidden,true);
    ui.check("Confirm");
    ui.click("Send");
    assert.equal(ui.posts.length,0);
    assert.equal(ui.input.value,"Mi borrador");
  }
  const ui = reviewFixture({templates:[{...supportTemplate,category:"MARKETING"}]});
  await ui.composer.submitDraft();
  ui.check("Confirm");
  ui.click("Send");
  assert.equal(ui.posts.length,0);
  ui.check("OptIn");
  ui.click("Send");
  assert.equal(ui.posts.length,1);
  assert.equal(ui.posts[0].mediaTemplate.recipientOptIn,true);
});

test("No se vuelve a usar la confirmación al cambiar de chat o recibir una respuesta", async () => {
  for (const switchChat of [true,false]) {
    let open=false;
    const ui=reviewFixture({open:()=>open});
    await ui.composer.submitDraft();
    ui.check("Confirm");
    if (switchChat) ui.select("next","whatsapp");
    else {
      open=true;
      ui.composer.observeWindow([{id:"new",direction:"inbound",type:"text"}]);
    }
    await afterFlowCheck();
    assert.equal(ui.control("Dialog").open,false);
    ui.click("Send");
    assert.equal(ui.posts.length,0);
    if (switchChat) ui.select("target","whatsapp",{phone:"521234567890"});
    assert.equal(ui.input.value,"Mi borrador");
  }
});

test("Si una plantilla queda sin acuse se conserva el texto al desbloquear sin reenviar", async () => {
  const ui = reviewFixture({send:()=>({})});
  await ui.composer.submitDraft();
  ui.check("Confirm");
  ui.click("Send");
  await afterFlowCheck();
  await ui.composer.submitDraft();
  assert.equal(ui.posts.length,1);
  assert.match(ui.byId("replyFeedback").textContent,/confirmar/);
  const form = ui.byId("replyForm");
  form.querySelector("button").dataset = {skipUncertain:""};
  form.dispatchEvent(new Event("click"));
  assert.equal(ui.input.value,"Mi borrador");
  assert.equal(ui.posts.length,1);
});

test("La plantilla multimedia envía un único archivo y preserva comentario y cita, incluso si se cancela el lote",async()=>{
  for (const type of ["image","video"]) {
    const {draft,handlers,messages,submit}=fixture([type]);
    const reply=quote(draft);
    handlers.paid={type,choice:{confirmed:true,text:"Texto de Meta"}};
    await submit();
    assert.equal(messages.length,1);
    assert.equal(messages[0].text,"");
    assert.equal(messages[0].mediaId,"file0");
    assert.equal(messages[0].replyToId,undefined);
    assert.equal(draft.items.length,0);
    assert.equal(draft.text,"caption0");
    assert.equal(draft.reply,reply);
    const album=fixture([type,type]);
    album.handlers.paid=handlers.paid;
    await assert.rejects(album.submit,/plantilla/);
    assert.equal(album.uploads.length,0);
    assert.equal(album.messages.length,0);
  }
});

test("Product shortcuts append an editable selection in order without uploading or sending", async () => {
  let selection;
  const gallery = {open(product, name, apply) { selection = {product,name,apply}; }, close(){}, reset(){}};
  const {composer, select, input, byId, click, requests} = forwardFixture({}, () => gallery);
  select("client");
  input.value = "Una muestra";
  click({productShortcut:"llavero"});
  assert.equal(selection.product, "llavero");
  assert.equal(selection.name, "client");
  selection.apply(["one","two"].map(name => new File([name],name+".jpg",{type:"image/jpeg"})));
  await afterFlowCheck();
  assert.equal(composer.hasFiles(),true);
  assert.equal(byId("replyFilename").textContent,"one.jpg");
  assert.equal(input.value,"Una muestra");
  click({thumb:"1"});
  assert.equal(byId("replyFilename").textContent,"two.jpg");
  assert.equal(input.value,"");
  click({cancelSelection:""});
  assert.equal(input.value,"Una muestra");
  assert.deepEqual(requests,[]);
  composer.reset();
});

test("Gallery downloads cannot enter a different conversation, phone, account or session", () => {
  for (const change of ["chat","phone","businessAccountId","leave","reset"]) {
    let apply, closed=false;
    const gallery = {open(_product, _name, fn){apply=fn;},close(){closed=true;},reset(){}};
    const {composer, select, type, input, click, requests} = forwardFixture({toast:()=>{}}, () => gallery);
    select("a");
    type("a");
    click({productGallery:""});
    if (change==="chat") { select("b"); type("b"); }
    else if (change==="phone" || change==="businessAccountId") select("a","instagram",{[change]:"new"});
    else { composer[change](); select("a"); }
    if (change!=="phone" && change!=="businessAccountId") assert.equal(closed,true);
    const before=input.value;
    apply([new File(["test"],"sample.jpg",{type:"image/jpeg"})]);
    assert.equal(composer.hasFiles(),false);
    assert.equal(input.value,before);
    assert.deepEqual(requests,[]);
    composer.reset();
  }
});
