import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const stamp = seconds => new Date(Date.UTC(2026, 11, 18, 12, 0, seconds)).toISOString();
const settle = () => new Promise(resolve => setImmediate(resolve));

// Run the actual classic-script functions without booting the panel or contacting its API.
function load(names, context = {}) {
  const functions = names.map(name => {
    const match = source.match(new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^\\}`, "m"));
    assert.ok(match, `Missing app.js function ${name}`);
    return match[0];
  });
  runInNewContext(functions.join("\n"), context);
  return context;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// An outstanding fetch must not block the clock. Resolve requests in any order,
// including after an abort, to exercise stale responses queued by the browser.
function clock() {
  let now = Date.parse(stamp(0)), sequence = 0;
  const tasks = new Map();
  const timers = {
    setTimeout(callback, delay = 0) {
      tasks.set(++sequence, { at: now + delay, callback });
      return sequence;
    },
    clearTimeout(id) { tasks.delete(id); },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    },
  };
  async function advance(ms = 0) {
    const end = now + ms;
    await settle();
    for (let i = 0; i < 100; i++) {
      const next = [...tasks].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) { now = end; return; }
      const [id, { at, callback }] = next;
      tasks.delete(id);
      now = at;
      callback();
      await settle();
    }
    assert.fail("Polling loop did not yield");
  }
  return { advance, timers };
}

const message = (id, conversationId = "a") => ({
  id, conversationId, channel: "whatsapp", direction: "inbound", text: "Hola", at: stamp(0),
});
const conversation = { id: "a", lastAt: stamp(0), lastMessage: "Hola" };

async function inbox(t) {
  const { timers, advance } = clock();
  const { createInboxSync } = load(["createInboxSync"], { ...timers, window: timers, AbortController });
  const h = { chat: "a", visible: true, calls: [], applied: [], recoveries: 0, advance };
  h.sync = createInboxSync({
    active: () => h.chat,
    visible: () => h.visible,
    fetchChanges({ since, conversationId }, signal) {
      const fetch = deferred();
      h.calls.push({
        since, conversationId, signal, reject: fetch.reject,
        finish(seconds, { messages = [], conversations = [], version = seconds, ...extra } = {}) {
          const versions = rows => Object.fromEntries(rows.map(row => [row.id, stamp(version)]));
          fetch.resolve({
            serverTime: stamp(seconds), conversationId, messages, conversations, reactionsByMessage: {},
            versions: { messages: versions(messages), conversations: versions(conversations) }, ...extra,
          });
        },
      });
      return fetch.promise;
    },
    apply: delta => { h.applied.push(delta); },
    recover: () => { h.recoveries++; },
  });
  t.after(() => h.sync.reset());
  h.sync.start(stamp(0));
  await advance();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].conversationId, "a");
  return h;
}

test("The preview can arrive before the message without losing that message on the next poll", async t => {
  const h = await inbox(t);
  h.calls[0].finish(1, { conversations: [conversation] });
  await h.advance(1999);
  assert.equal(h.calls.length, 1);
  assert.equal(h.applied[0].conversations[0].lastMessage, "Hola");
  await h.advance(1);
  assert.equal(h.calls[1].since, stamp(1));
  h.calls[1].finish(3, { messages: [message("one")] });
  await h.advance();
  assert.equal(h.applied.at(-1).messages[0].id, "one");
});

test("Repeated starts and wake-ups during a fetch queue at most one immediate refresh", async t => {
  const h = await inbox(t);
  h.sync.start(stamp(20));
  h.sync.wake();
  h.sync.wake();
  await h.advance(100);
  assert.equal(h.calls.length, 1);
  h.calls[0].finish(1);
  await h.advance(100);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].since, stamp(1));
  h.calls[1].finish(2);
  await h.advance(100);
  assert.equal(h.calls.length, 2);
  assert.equal(h.applied.length, 0);
});

test("An overlapping delta does not redraw duplicate versions but a newer receipt still applies", async t => {
  const h = await inbox(t);
  const sent = { ...message("one"), direction: "outbound", status: "sent" };
  const rows = { messages: [sent], conversations: [conversation], version: 1 };
  h.calls[0].finish(1, rows);
  await h.advance(2000);
  h.calls[1].finish(3, rows);
  await h.advance(2000);
  assert.equal(h.applied.length, 1);
  h.calls[2].finish(5, { messages: [{ ...sent, status: "read" }] });
  await h.advance();
  assert.equal(h.applied.length, 2);
  assert.equal(h.applied[1].messages[0].status, "read");
});

test("Switching chats during a fetch retries from the same cursor and discards the stale result", async t => {
  const h = await inbox(t);
  h.chat = "b";
  h.sync.wake();
  h.calls[0].finish(1, { messages: [message("old")] });
  await h.advance(100);
  assert.equal(h.applied.length, 0);
  assert.equal(h.calls[1].conversationId, "b");
  assert.equal(h.calls[1].since, h.calls[0].since);
  h.calls[1].finish(2, { messages: [message("new", "b")] });
  await h.advance();
  assert.equal(h.applied[0].messages[0].id, "new");
});

test("Only the active chat's messages appear and a reaction can change without a new message", async t => {
  const h = await inbox(t);
  const reactionsByMessage = { one: { reactionVersion: 1, reactions: { inbound: "👍" } } };
  h.calls[0].finish(1, { messages: [message("one"), message("two", "b")], reactionsByMessage });
  await h.advance(2000);
  assert.deepEqual(Array.from(h.applied[0].messages, row => row.id), ["one"]);
  assert.equal(h.applied[0].reactionsByMessage.one.reactions.inbound, "👍");
  h.calls[1].finish(3, { reactionsByMessage });
  await h.advance(2000);
  assert.equal(h.applied.length, 1);
  h.calls[2].finish(5, { reactionsByMessage: { one: { reactionVersion: 2, reactions: {} } } });
  await h.advance();
  assert.equal(h.applied[1].messages.length, 0);
  assert.equal(h.applied[1].reactionsByMessage.one.reactionVersion, 2);
});

test("Returning to the inbox fetches immediately from the last visible cursor", async t => {
  const h = await inbox(t);
  h.calls[0].finish(1);
  await h.advance();
  h.visible = false;
  await h.advance(8000);
  assert.equal(h.calls.length, 1);
  h.visible = true;
  h.sync.wake();
  await h.advance(100);
  assert.equal(h.calls[1].since, stamp(1));
  h.calls[1].finish(9, { messages: [message("while-away")] });
  await h.advance();
  assert.equal(h.applied[0].messages[0].id, "while-away");
});

test("A response received after leaving the CRM is still fetched when returning", async t => {
  const h = await inbox(t);
  h.visible = false;
  h.calls[0].finish(1, { messages: [message("delayed")] });
  await h.advance(3000);
  assert.equal(h.applied.length, 0);
  assert.equal(h.calls.length, 1);
  h.visible = true;
  h.sync.wake();
  await h.advance();
  assert.equal(h.calls[1].since, h.calls[0].since);
  h.calls[1].finish(4, { messages: [message("delayed")], version: 1 });
  await h.advance();
  assert.equal(h.applied[0].messages[0].id, "delayed");
});

test("A failed request retries from the last successful cursor", async t => {
  const h = await inbox(t);
  h.calls[0].finish(1);
  await h.advance(2000);
  h.calls[1].reject(new Error("offline"));
  await h.advance(10000);
  assert.equal(h.recoveries, 1);
  assert.equal(h.calls[2].since, stamp(1));
  h.calls[2].finish(13, { messages: [message("recovered")] });
  await h.advance();
  assert.equal(h.applied.at(-1).messages[0].id, "recovered");
});

test("An invalid cursor or mismatched response cannot consume the next delta", async t => {
  const h = await inbox(t);
  h.calls[0].finish(1, { serverTime: "invalid", messages: [message("bad-time")] });
  await h.advance(2000);
  h.calls[1].finish(3, { conversationId: "b", messages: [message("bad-chat")] });
  await h.advance(4000);
  assert.equal(h.applied.length, 0);
  assert.equal(h.calls[2].since, h.calls[0].since);
  h.calls[2].finish(7, { messages: [message("valid")] });
  await h.advance();
  assert.equal(h.applied[0].messages[0].id, "valid");
});

test("An overflow triggers inbox recovery", async t => {
  const h = await inbox(t);
  h.calls[0].finish(1, { overflow: true });
  await h.advance();
  assert.equal(h.recoveries, 1);
});

test("A session reset invalidates in-flight results, timers and the version cache", async t => {
  const h = await inbox(t);
  const rows = { messages: [message("same")], version: 1 };
  h.calls[0].finish(1, rows);
  await h.advance(2000);
  h.sync.reset();
  assert.equal(h.calls[1].signal.aborted, true);
  h.sync.start(stamp(5));
  await h.advance();
  h.calls[1].finish(9, { messages: [message("wrong-session")] });
  await h.advance();
  assert.equal(h.calls[2].since, stamp(5));
  assert.equal(h.applied.length, 1);
  h.calls[2].finish(6, rows);
  await h.advance();
  assert.equal(h.applied.length, 2);
  assert.equal(h.applied[1].messages[0].id, "same");
  h.sync.reset();
  await h.advance(10000);
  assert.equal(h.calls.length, 3);
});

const mergeNames = ["mergeRemoteRows", "mergeRemoteRow", "newestRecordTime"];

test("A delegated name submission updates only its original chat, even after switching chats", async () => {
  const pending = deferred(), requests = [];
  const input = { value: "  Mía & Andrés  " }, button = {};
  const form = {
    dataset: { chatId: "a" }, elements: { namedItem: key => key === "name" && input },
    querySelector: () => button, isConnected: true,
  };
  // The listener belongs to document, not to the form that submitted.
  const event = { target: form, currentTarget: {}, preventDefault() {} };
  let chats = [{ ...conversation, customName: "Anterior" }, { id: "b", customName: "Otro" }];
  let active = 0;
  const h = load([...mergeNames, "saveContactName"], {
    savingNames: new Set(), nameDrafts: new Map(), remoteSession: 1,
    getActiveConversation: () => chats[active], getActiveView: () => "crm", renderCrm() {}, toast() {},
    api(path, { method, body }) {
      requests.push({ path, method, body: JSON.parse(body) });
      return pending.promise;
    },
    applyRemoteState(delta) { chats = h.mergeRemoteRows(chats, delta.conversations); },
  });
  const saves = [h.saveContactName(event), h.saveContactName(event)];
  active = 1;
  form.isConnected = false;
  pending.resolve({ conversations: [{ id: "a", customName: "Mía & Andrés", customNameUpdatedAt: stamp(3) }] });
  await Promise.all(saves);
  assert.deepEqual(requests, [{
    path: "/api/conversations/a", method: "POST", body: { customName: "Mía & Andrés", previousName: "Anterior" },
  }]);
  assert.equal(chats[0].customName, "Mía & Andrés");
  assert.equal(chats[1].customName, "Otro");
  assert.equal(h.nameDrafts.has("a"), false);
});

test("An old alias on a newer message cannot undo a confirmed rename", () => {
  const { mergeRemoteRow, getConversationDisplayName } = load([...mergeNames, "getConversationDisplayName"]);
  const saved = { ...conversation, customName: "Nuevo", customNameUpdatedAt: stamp(3) };
  const arrival = { ...conversation, customName: "Anterior", customNameUpdatedAt: stamp(1), lastAt: stamp(4), lastMessage: "Gracias" };
  for (const row of [mergeRemoteRow(saved, arrival), mergeRemoteRow(arrival, saved)]) {
    assert.equal(getConversationDisplayName(row), "Nuevo");
    assert.equal(row.lastMessage, "Gracias");
  }
});

test("Revisar el formulario quita el aviso aunque después llegue una página vieja", () => {
  const {mergeRemoteRow} = load(mergeNames);
  const arrived = {...conversation, lastAt:stamp(1), updatedAt:stamp(2), shippingFormAt:stamp(2)};
  const seen = {...conversation, lastAt:stamp(1), updatedAt:stamp(3)};
  const fields = ["updatedAt","lastAt"];
  assert.equal(mergeRemoteRow(arrived,seen,fields).shippingFormAt,undefined);
  assert.equal(mergeRemoteRow(seen,arrived,fields).shippingFormAt,undefined);
  assert.equal(mergeRemoteRow(seen,{...arrived,updatedAt:stamp(4),shippingFormAt:stamp(4)},fields).shippingFormAt,stamp(4));
});

test("A slow history response cannot downgrade a read receipt to sent", () => {
  const { mergeRemoteRow } = load(mergeNames);
  const sent = { ...message("one"), direction: "outbound", status: "sent", sentAt: stamp(1) };
  const read = { ...sent, status: "read", readAt: stamp(5) };
  const merged = mergeRemoteRow(read, sent, ["at"]);
  assert.equal(merged.status, "read");
  assert.equal(merged.readAt, stamp(5));
  assert.equal(mergeRemoteRow(sent, read, ["at"]).status, "read");
  const failed = { ...sent, status: "failed", deliveryError: { message: "Error" } };
  assert.equal(mergeRemoteRow(read, failed, ["at"]).deliveryError, undefined);
});

test("A forced refresh while paging older messages is retried once and preserves pagination", async () => {
  const { advance, timers } = clock();
  const calls = [];
  const h = load([...mergeNames, "getConversationMessageState", "loadConversationMessages", "pruneConversationMessageCache"], {
    ...timers, window: timers, URLSearchParams, state: { messages: [] }, conversationMessageState: new Map(),
    activeConversationId: "a", getActiveView: () => "crm", renderCrm() {},
    api(path) {
      const pending = deferred();
      calls.push({ path, ...pending });
      return pending.promise;
    },
  });
  const meta = h.getConversationMessageState("a");
  Object.assign(meta, { loaded: true, hasMore: true, nextBefore: stamp(-1), nextBeforeId: "wamid.abc+/=" });
  const loads = [
    h.loadConversationMessages("a", { older: true }),
    h.loadConversationMessages("a", { force: true, silent: true }),
    h.loadConversationMessages("a", { force: true, silent: true }),
  ];
  assert.equal(calls.length, 1);
  assert.match(calls[0].path, /before=/);
  assert.match(calls[0].path, /beforeId=wamid.abc%2B%2F%3D/);
  calls[0].resolve({ messages: [{ ...message("old"), at: stamp(-2) }], hasMore: true, nextBefore: stamp(-2), nextBeforeId: "wamid.2" });
  await advance(100);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1].path, /before=/);
  calls[1].resolve({ messages: [message("new")], hasMore: true, nextBefore: stamp(0) });
  await advance(100);
  await Promise.all(loads);
  assert.equal(calls.length, 2);
  assert.equal(meta.loading, false);
  assert.equal(meta.nextBefore, stamp(-2));
  assert.equal(meta.nextBeforeId, "wamid.2");
  assert.deepEqual(Array.from(h.state.messages, row => row.id).sort(), ["new", "old"]);
});

function historyHarness(initial) {
  const rows = [], calls = [];
  let offline = false;
  function append(count) {
    for (let i = 0; i < count; i++) {
      const n = rows.length + 1;
      rows.push({ ...message("id-" + String(n).padStart(4, "0")), at: stamp(Math.floor((n - 1) / 2)) });
    }
  }
  append(initial);
  const app = load([...mergeNames, "getConversationMessageState", "loadConversationMessages", "pruneConversationMessageCache"], {
    window: {}, URLSearchParams, state: { messages: [] }, conversationMessageState: new Map(),
    activeConversationId: "a", getActiveView: () => "crm", renderCrm() {},
    async api(path) {
      calls.push(path);
      if (offline) throw new Error("Sin conexión");
      const params = new URL(path, "https://crm.test").searchParams;
      const at = params.get("before"), id = params.get("beforeId");
      const page = rows.filter(m => !at || m.at < at || (m.at === at && m.id < id));
      const messages = page.slice(-Number(params.get("limit")));
      const first = messages[0], prior = page[page.length - messages.length - 1];
      return {
        messages, hasMore: Boolean(prior), nextBefore: first?.at || "",
        nextBeforeId: prior && prior.at === first.at ? first.id : "",
      };
    },
  });
  return {
    rows, calls, append, app, meta: app.getConversationMessageState("a"),
    loadPage: options => app.loadConversationMessages("a", options),
    setOffline(value) { offline = value; },
  };
}

test("Retry repeats the failed request, including recent refreshes on an already loaded chat", async () => {
  for (const [initial, options] of [[3, { force:true }], [231, { force:true }], [231, { older:true }]]) {
    const h = historyHarness(initial);
    await h.loadPage();
    h.setOffline(true);
    await h.loadPage(options);
    assert.equal(h.meta.error, "Sin conexión");
    assert.equal(h.calls.length, 2);
    if (options.older) assert.match(h.calls[1], /beforeId=id-0032/);
    else assert.doesNotMatch(h.calls[1], /before=/);
    h.setOffline(false);
    await h.loadPage({ retry:true });
    assert.equal(h.calls.length, 3);
    assert.equal(h.calls[2], h.calls[1]);
    assert.equal(h.meta.error, "");
  }
});

test("An inactive chat with more than one new page can fetch the entire gap exactly once", async () => {
  for (const initial of [3, 231]) {
    const h = historyHarness(initial);
    await h.loadPage();
    h.append(230);
    await h.loadPage({ force:true });
    assert.equal(h.meta.hasMore, true);
    while (h.meta.hasMore && h.calls.length < 6) await h.loadPage({ older:true });
    assert.equal(h.meta.hasMore, false);
    assert.deepEqual(Array.from(h.app.state.messages, m => m.id).sort(), h.rows.map(m => m.id));
  }
});

function manualReadHarness() {
  const request = deferred(), posts = [], saved = [], notices = [];
  const chat = { ...conversation, unread:2 };
  const app = load(["chatReadSnapshot", "markChatRead"], {
    remoteSession:1, activeConversationId:chat.id, accessRole:"sales", markingRead:new Set(),
    getActiveConversation:() => chat, getConversationMessageState:() => ({ loaded:true }),
    messageTools:{ history:() => [message("one"), message("two")] },
    api(path, options) { posts.push({ path, body:JSON.parse(options.body) }); return request.promise; },
    applyRemoteState:delta => saved.push(delta), window:{ crmStages:{ requestTotals() {} } },
    getActiveView:() => "crm", renderCrm() {}, toast:msg => notices.push(msg),
    inboxSync:{ wake() {} }, scheduleFreshSync() {}, loadConversationMessages() {},
  });
  return { app, posts, saved, notices, request, chat };
}

test("Manual read is explicit, bound to one chat, and single-flight even across navigation", async () => {
  const { app, posts, saved, request, chat } = manualReadHarness();
  await app.markChatRead("wrong");
  assert.equal(posts.length,0);
  const attempt = app.markChatRead(chat.id);
  await app.markChatRead(chat.id);
  assert.deepEqual(posts, [{ path:"/api/inbox/mark-read", body:{
    conversationId:chat.id, lastAt:chat.lastAt, unread:2, messageIds:["two","one"],
  } }]);
  assert.equal(saved.length,0);
  app.activeConversationId = "other";
  request.resolve({ markedRead:true, conversations:[{ ...chat, unread:0, unansweredCount:0 }] });
  await attempt;
  assert.equal(saved[0].conversations[0].id,chat.id);
  assert.equal(app.activeConversationId,"other");
});

test("A stale view, missing confirmation or late result after logout never clears counters locally", async () => {
  for (const mode of ["stale","missing","logout"]) {
    const { app, posts, saved, notices, request, chat } = manualReadHarness();
    const attempt = app.markChatRead(chat.id);
    if (mode === "logout") app.remoteSession++;
    if (mode === "stale") request.reject({ status:409 });
    else request.resolve({ markedRead:mode === "logout", conversations:[{ ...chat, unread:0, unansweredCount:0 }] });
    await attempt;
    assert.equal(saved.length,0);
    assert.equal(notices.length,mode === "logout" ? 0 : 1);
    assert.equal(posts.length,1);
  }
});

test("An initial sync requests the Meta setup only with a confirmed administrator role", async () => {
  for (const role of ["sales", "ads"]) {
    const calls = [];
    const h = load(["syncFromServer"], {
      accessRole:"", panelCode:"test", remoteRequestVersion:0, remoteConfig:{}, remoteCoexistenceSetup:null,
      lastCompactSyncAt:"", syncInFlight:null, syncQueued:false, getActiveView:()=>"crm",
      activeConversationId:"", window:{}, startTeam(){}, mergeRemoteState(){}, saveState(){},
      inboxSync:{start(){}, healthy(){return false;}}, renderConnectionStatus(){},
      async api(path) {
        calls.push(path);
        return path==="/api/config" ? {role} : {};
      },
    });
    assert.equal(await h.syncFromServer(), true);
    await settle();
    assert.equal(h.accessRole,role);
    assert.equal(calls.includes("/api/meta/coexistence"),role==="ads");
    assert(calls.includes("/api/state?compact=1"));
    assert.equal(await h.syncFromServer(), true);
    assert.equal(calls.filter(p=>p==="/api/meta/coexistence").length,role==="ads" ? 1 : 0);
  }
});

test("Al salir, una sincronización lenta no bloquea la cuenta nueva ni libera su solicitud", async () => {
  const old=deferred(), current=deferred();
  let n=0;
  const empty=()=>{}, reset={reset:empty};
  const ctx=load(["syncFromServer","resetRemoteSessionState"],{
    accessRole:"ads", panelCode:"test", remoteRequestVersion:0,remoteSession:1,remoteConfig:{role:"ads"},
    remoteCoexistenceSetup:null,serverAvailable:true,lastCompactSyncAt:"",syncInFlight:null,syncQueued:false,
    getActiveView:()=>"crm", activeConversationId:"", window:{},startTeam:empty,mergeRemoteState:empty,saveState:empty,
    inboxSync:{...reset,start:empty,healthy:()=>false},renderConnectionStatus:empty,
    inboxSearch:reset, paymentReviews:{lock:empty},shippingPanel:null,resetConversationAvatars:empty,clearTimeout,
    crmSearchRequestVersion:0,crmSearchTimer:null,threadMedia:{leave:empty},messageTools:{close:empty},
    messageActions:reset,chatComposer:reset,conversationMessageState:new Map(),nameDrafts:new Map(),
    savingNames:new Set(),markingRead:new Set(),state:{messages:[]},document:{getElementById:()=>null},
    api(path) { if(path==="/api/config")return {role:"sales"}; return ++n===1?old.promise:current.promise; },
  });
  const first=ctx.syncFromServer();
  ctx.resetRemoteSessionState();
  assert.equal(ctx.serverAvailable,false);
  const second=ctx.syncFromServer();
  assert.equal(n,2);
  const active=ctx.syncInFlight;
  old.reject(new Error("Sesión caducada"));
  await first;
  assert.equal(ctx.syncInFlight,active);
  current.resolve({serverTime:stamp(2)});
  assert.equal(await second,true);
  assert.equal(ctx.accessRole,"sales");
  assert.equal(ctx.lastCompactSyncAt,stamp(2));
});

test("Un fallo de conexión no confirma ventas o eliminaciones en memoria", async()=>{
  const alerts=[], sale={id:"test",amount:200,phone:"525500000000"};
  const ctx=load(["saveSale","deleteRecord","formatActionError","isMetaQuotaError"],{
    state:{sales:[],leads:[{id:"a"}]}, remoteSession:1,serverAvailable:false, saveState(){},render(){},
    toast:t=>alerts.push(t),api:async()=>{throw new Error("Sin conexión");},
  });
  assert.equal(await ctx.saveSale(sale,"Venta registrada"),false);
  await ctx.deleteRecord("leads","a");
  assert.equal(ctx.state.sales.length,0);
  assert.equal(ctx.state.leads.length,1);
  assert.ok(!alerts.some(x=>["Venta registrada","Registro eliminado"].includes(x)));
});

test("La venta necesita confirmación de su propio ID y un fallo de cuota no repite el POST",async()=>{
  for(const mode of ["otro","cuota","confirmado","cerrar"]){
    let posts=0;
    const sale={id:"sale1",phone:"525500000000",amount:25};
    const ctx=load(["saveSale","formatActionError","isMetaQuotaError","confirmRemoteSaleSaved","recoverSaleSaveAfterMetaQuota"],{
      remoteSession:2, serverAvailable:true,state:{sales:[]},lastCompactSyncAt:"",
      render(){},toast(){},applyRemoteState(){},saveState(){},mergeRemoteState(){},wait:async()=>{},
      saleExistsInState:()=>false,
      api:async(path,options)=>{
        if(options?.method==="POST"){
          posts++;
          if(mode==="cerrar")ctx.remoteSession++;
          if(mode!=="otro")throw new Error("Cuota agotada");
          return {sales:[{...sale,id:"distinto"}]};
        }
        assert.notEqual(mode,"cerrar");
        return {sales:mode==="confirmado"?[sale]:[]};
      }
    });
    assert.equal(await ctx.saveSale(sale,"Venta registrada"),mode==="confirmado");
    assert.equal(posts,1);
  }
});

test("Importar CSV conserva el archivo si falla el servidor y cancela la lectura al cambiar de sesión",async()=>{
  for(const same of [true,false]){
    let reader,posts=0;
    const input={value:"lote.csv",files:[{}]};
    const ctx=load(["importCsv"],{
      serverAvailable:false,remoteSession:4,state:{leads:[]},saveState(){},toast(){},render(){},
      FileReader:class { readAsText(){reader=this;} },document:{getElementById:key=>key==="csvInput"?input:{value:"leads"}},
      parseCsv:()=>[{}],normalizeImportedRow:()=>({id:"prueba"}),api:async()=>{posts++;throw Error("Sin conexión");}
    });
    ctx.importCsv();
    if(!same)ctx.remoteSession++;
    await reader.onload();
    assert.equal(ctx.state.leads.length,0);
    assert.equal(input.value,"lote.csv");
    assert.equal(posts,same?1:0);
  }
});

test("Dos clics sobre el mismo CSV producen una sola importación y se conserva ante rechazo",async()=>{
  const button={disabled:false}, input={value:"carga.csv",files:[{}]}, readers=[],confirm=deferred();
  let posts=0;
  const ctx=load(["importCsv"],{
    remoteSession:7,document:{getElementById:k=>k==="csvInput"?input:k==="importCsv"?button:{value:'sales'}},
    FileReader:class {readAsText(){readers.push(this);}},parseCsv:()=>[{}],normalizeImportedRow:()=>({id:'1',phone:'525500000000',amount:25}),
    toast(){},api:async()=>{posts++;await confirm.promise;throw Error("Sin red");}
  });
  ctx.importCsv();
  ctx.importCsv();
  const active=readers[0].onload();
  ctx.importCsv();
  confirm.resolve();await active;
  assert.equal(readers.length,1);
  assert.equal(posts,1);
  assert.equal(input.value,"carga.csv");
  assert.equal(button.disabled,false);
});

test("Un CSV con comillas sin cierre o columnas desplazadas no mezcla importes y teléfonos",()=>{
  const ctx=load(["parseCsv"]);
  for (const text of ['phone,amount\n555,"100','phone,amount\n555,1,250','phone,amount\n555']){
    assert.throws(()=>ctx.parseCsv(text));
  }
  assert.equal(ctx.parseCsv('phone,amount\r\n555,"1,250"\r\n')[0].amount,'1,250');
});

function mediaScopeForTest() {
  const media = readFileSync(new URL("../thread-media.js",import.meta.url),"utf8");
  const ctx={URL, API_BASE:"https://mock.test/crm", document:{baseURI:"https://site.test/"}, renewals:[],
    download:{}, async api(path) {ctx.renewals.push(path);return {ticket:"newTicket"};} };
  const body=media.slice(media.indexOf("  async function refreshUrl"),media.indexOf('  thread.addEventListener("error"'));
  runInNewContext(body,ctx);
  return ctx;
}

test("Un reintento manual renueva el acceso aunque el reloj del equipo esté atrasado",async()=>{
  const h=mediaScopeForTest();
  const url=h.API_BASE+"/api/media/whatsapp/101/foto.jpg?ticket=9999999999.old&photo=1";
  const fresh=new URL(await h.refreshUrl(url,true));
  assert.equal(fresh.searchParams.get("ticket"),"newTicket");
  assert.equal(fresh.searchParams.get("photo"),"1");
  await h.refreshUrl("https://example.org/api/media/whatsapp/101/foto.jpg?ticket=1.t",true);
  await h.refreshUrl(h.API_BASE+"/api/media/profile/user",true);
  assert.deepEqual(h.renewals,["/api/media/whatsapp/101/foto.jpg?renew=1"]);
});

test("Una foto, nota o video que venció en la conversación recupera su vista previa y su descarga",async()=>{
  const h=mediaScopeForTest();
  for (const tagName of ["IMG","AUDIO","VIDEO"]) {
    const file={},card={isConnected:true,matches:()=>false,querySelector:()=>file};
    const media={tagName,src:h.API_BASE+"/api/media/message/msg/0/file?ticket=1.old",dataset:{},hasAttribute:()=>false};
    await h.failed(media,card);
    assert.equal(new URL(media.src).searchParams.get("ticket"),"newTicket");
    assert.equal(file.href,media.src);
    assert.equal(media.dataset.retried,"true");
  }
  assert.equal(h.renewals.length,3);
});

test("Fotos de WhatsApp recibidas y enviadas consultan su copia privada por ID, incluso con URL caducada", async () => {
  const h=load(["renderMessageAttachments","getAttachmentLabel","getAttachmentType","hydrateMediaAttachments",
    "authenticatedMediaUrl","mediaUrlFilename","mediaTicketQuery","authenticatedMessageMediaUrl"], {
    API_BASE:"https://mock.test/crm",escapeHtml:String,renderMediaPreview:url=>url
  });
  const photo={id:"501",type:"image",url:"https://example.invalid/old",ticket:"abc",caption:"“Diseño” 🌴"};
  for(const direction of ["inbound","outbound"]){
    const m={id:"m",channel:"whatsapp",direction,at:stamp(0)};
    const render=a=>h.renderMessageAttachments([a],m);
    const html=render(photo);
    assert(!html.includes(photo.url) && !html.includes(photo.caption));
    assert.match(html,/data-whatsapp-media-id="501"/);
    const frame={dataset:{whatsappMediaId:"501",mediaType:"image",ticket:"abc",mediaLabel:"Foto",
      whatsappPhoto:html.match(/data-whatsapp-photo="([^"]*)"/)?.[1]},classList:{contains:()=>false,add(){},remove(){}}};
    await h.hydrateMediaAttachments({querySelectorAll:()=>[frame]});
    const url=new URL(frame.innerHTML);
    assert.equal(url.pathname,"/crm/api/media/whatsapp/501/Foto.jpg");
    assert.equal(url.searchParams.get("photo"),"1");
    assert.equal(url.searchParams.get("ticket"),"abc");
    assert.match(render({...photo,storagePath:"private"}),/\/api\/media\/message\/m\/0\/Foto.jpg\?ticket=abc/);
    for(const type of ["video","sticker","audio","document"]){
      assert.match(render({id:"502",type}),/data-whatsapp-photo=""/);
    }
  }
});

test("Si faltó el permiso temporal, el CRM lo pide una vez y conserva la foto privada",async()=>{
  const h=mediaScopeForTest();
  const card={isConnected:true,matches:()=>true};
  const media={tagName:"IMG",src:h.API_BASE+"/api/media/whatsapp/101/foto.jpg?photo=1",dataset:{},hasAttribute:()=>true};
  await h.failed(media,card);
  assert.equal(new URL(media.src).searchParams.get("ticket"),"newTicket");
  assert.equal(new URL(media.src).searchParams.get("photo"),"1");
  assert.equal(card.href,media.src);
  assert.equal(h.renewals.length,1);
});
