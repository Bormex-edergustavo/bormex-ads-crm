import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../stages.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const search = app.slice(app.indexOf("function normalizeInboxSearch"), app.indexOf("function getConversationLead("));
const makeBoard = () => ({
  revision: 4,
  stages: [{ id: "new", name: "Nuevos", color: "#035fd9" }, { id: "order", name: "Pedidos", color: "#22995c" }],
  defaultStageId: "new",
  assignments: { old: "order" },
  counts: { new: 2, order: 1 },
  unanswered: { new: 2, order: 0 },
  unansweredByChannel: { whatsapp: { new: 1 }, messenger: { new: 1 } },
  countsByChannel: { whatsapp: { new: 1, order: 1 }, messenger: { new: 1 } },
});

function harness() {
  const elements = new Map();
  function get(name) {
    if (!elements.has(name)) elements.set(name, {
      value: "", dataset: {}, children: [], handlers: {}, style: {}, scrollTop: 0, clientHeight: 408,
      setAttribute(k,v) { this[k] = v; }, removeAttribute(k) {delete this[k];}, contains() {return false;},
      getBoundingClientRect() {return {left: 10,bottom: 38};}, focus() { document.activeElement = this; },
      append(el) { this.children.push(el); }, remove() {},
      querySelector: get, querySelectorAll: () => [], addEventListener(type, fn) { this.handlers[type] = fn; },
      closest() { return this; }, hasAttribute() { return false; }, scrollIntoView() {},
      replaceChildren() { this.children = []; this.innerHTML = ""; }, showModal() { this.open = true; }, close() { this.open = false; },
      classList: { add() {}, remove() {}, toggle() {} },
    });
    return elements.get(name);
  }
  const document = get("document");
  document.getElementById = get;
  document.createElement = () => get(Symbol());
  get("stageFilters").children = ["new", "order"].map(id => ({...get("button"), dataset: {stageFilter:id}}));
  const board = makeBoard();
  const calls = [];
  const timers = new Set();
  const context = vm.createContext({
    window: { innerWidth: 1280 }, document, URLSearchParams, AbortController, ResizeObserver: class { observe() {} },
    getActiveView: () => "crm", accessRole: "sales", crmMobileThreadOpen: false, crmContactInfoOpen: false,
    messageTools: { lastText: c => c.lastMessage },
    renderConversationAvatar: () => "<crm-avatar></crm-avatar>", chatPreviewText: s => s, formatChatListTime: () => "12:00",
    openInboxConversation: id => { context.opened = id; },
    getConversationDisplayName: row => row.name, getConversationAttribution: () => null,
    escapeHtml: s => String(s).replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    toast() {}, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    state: { conversations: [{ id: "recent", name: "Árbol", channel: "whatsapp" }, { id: "legacy", channel: "messenger" }] },
    renderCrm() { context.window.crmStages.render(); },
    mergeRemoteState({ conversations }) { context.state.conversations.push(...conversations); },
    api: async (url, options) => {
      calls.push({ url, body: options?.body && JSON.parse(options.body) });
      if (url.startsWith("/api/stages/chats?")) return { conversations: [{ id: "old", whatsappContactName: "Peña", channel: "whatsapp", lastDirection: "out", lastMessage: "Tu pedido" }], hasMore: false, total:1 };
      return structuredClone(board);
    }
  });
  vm.runInContext(search + "\n" + source, context);
  const filter = id => get("stageBar").handlers.click({ target: { ...get("button"), dataset: {stageFilter: id} } });
  const flush = async () => { for (const fn of timers) { timers.delete(fn); await fn(); } await new Promise(resolve => setImmediate(resolve)); };
  return { board, calls, context, filter, flush, get, ui: context.window.crmStages };
}

test("Stage totals stay global while the channel filter narrows just the inbox", async () => {
  const h = harness();
  await h.ui.refresh();
  await h.flush();
  const bar = h.get("stageFilters").innerHTML;
  assert.equal(h.calls.length, 1);
  assert.match(bar, /Nuevos · 2 contactos · 2 contactos por atender/);
  assert.match(bar, /Pedidos · 1 contacto · 0 contactos por atender/);
  assert.doesNotMatch(bar, /data-stage-filter="(?:all|)"/);
  assert.equal(h.context.getConversationRows().length, 2);
  h.get("crmChannelFilter").value = "whatsapp";
  h.ui.render();
  assert.equal(h.get("stageFilters").innerHTML, bar);
  assert.equal(h.context.getConversationRows().length, 1);
  h.ui.reset();
  await h.flush();
  assert.equal(h.calls.length, 1);
});

test("Absent totals aren't zeros, and a single refresh handles a burst of messages", async () => {
  const h = harness();
  delete h.board.unanswered;
  await h.ui.refresh();
  assert.match(h.get("stageFilters").innerHTML, /Nuevos · 2 contactos · Total de contactos por atender no disponible/);
  h.board.counts.order = 16094;
  h.board.unanswered = {new:1,order:11234};
  for(let i=0;i<6;i++) h.ui.requestTotals();
  await h.flush();
  assert.equal(h.calls.length,2);
  assert.match(h.get("stageFilters").innerHTML, /Pedidos · 16,094 contactos · 11,234 contactos por atender/);
  assert.match(h.get("stageFilters").innerHTML, /Nuevos · 2 contactos · 1 contacto por atender/);
  h.ui.requestTotals();
  h.ui.reset();
  await h.flush();
  assert.equal(h.calls.length,2);
});

test("A message arriving during a pending board fetch schedules a fresh count", async () => {
  const h = harness();
  await h.ui.refresh();
  const api = h.context.api;
  let resolve;
  h.context.api = () => new Promise(done=>{resolve=done;});
  const reading=h.ui.refresh();
  h.ui.requestTotals();
  h.context.api=api;
  resolve(structuredClone(h.board));
  h.board.unanswered.new=0;
  await reading;
  await h.flush();
  assert.equal(h.calls.length,2);
  assert.match(h.get("stageFilters").innerHTML, /Nuevos · 2 contactos · 0 contactos por atender/);
});

test("The stage counts a contact once while the preview keeps their exact pending messages", async () => {
  const h = harness();
  h.board.unanswered.order=1;
  let messages=7;
  await h.ui.refresh();
  const api = h.context.api;
  h.context.api = async (...args) => {
    const page = await api(...args);
    if (page.conversations) Object.assign(page.conversations[0], {unread:0, unansweredCount:messages});
    return page;
  };
  const filters=h.get("stageFilters");
  filters.handlers.pointerover({target:filters.children[1],pointerType:"mouse"});
  await h.flush();
  assert.match(h.get("stagePreviewPages").children[0].innerHTML,/7 mensajes sin contestar/);
  const summary=h.get("stageFilters").innerHTML;
  assert.match(summary,/Pedidos · 1 contacto · 1 contacto por atender/);
  assert.match(h.get("stagePreviewCount").innerHTML,/1 contacto por atender/);
  messages++;
  h.ui.requestTotals();
  await h.flush();
  assert.match(h.get("stageFilters").innerHTML,/Pedidos · 1 contacto · 1 contacto por atender/);
  assert.match(h.get("stagePreviewPages").children[0].innerHTML,/8 mensajes sin contestar/);
  assert.match(h.get("stagePreviewCount").innerHTML,/1 contacto por atender/);
  messages=0;
  h.board.unanswered.order=0;
  h.ui.requestTotals();
  await h.flush();
  assert.doesNotMatch(h.get("stagePreviewPages").children[0].innerHTML,/stage-preview-unanswered/);
  assert.match(h.get("stagePreviewCount").innerHTML,/0 contactos por atender/);
});

test("Main search finds older chats outside a fully loaded stage and handles accents", async () => {
  const h = harness();
  await h.ui.refresh();
  h.filter("new");
  assert.equal(h.context.getConversationRows()[0].id, "recent");
  h.get("crmSearch").value = "PENA";
  h.ui.render();
  await h.flush();
  assert.equal(h.calls.length, 2);
  assert.match(h.calls[1].url, /q=PENA/);
  assert.doesNotMatch(h.calls[1].url, /stageId=/);
  assert.equal(h.context.getConversationRows()[0].id, "old");
  assert.equal(h.ui.stageNameFor("old"), "Pedidos");
  h.get("crmSearch").value = "   ";
  h.ui.render();
  assert.deepEqual(Array.from(h.context.getConversationRows(), c=>c.id), ["recent","legacy"]);
  assert.equal(h.ui.stageIdFor("old"), "order");
});

test("Searching from a nondefault stage keeps the channel, read status and original stage", async () => {
  const h = harness();
  await h.ui.refresh();
  h.filter("order");
  await h.flush();
  assert.match(h.calls.at(-1).url, /stageId=order/);
  const [recent,legacy] = h.context.state.conversations;
  recent.unread = 3;
  legacy.customName = "Árbol";
  const ids = () => Array.from(h.context.getConversationRows(), c=>c.id);
  h.get("crmSearch").value = "arbol";
  assert.deepEqual(ids(), ["recent","legacy"]);
  h.get("crmChannelFilter").value = "whatsapp";
  h.get("crmUnreadFilter").value = "unread";
  assert.deepEqual(ids(), ["recent"]);
  h.get("crmUnreadFilter").value = "read";
  assert.deepEqual(ids(), []);
  h.get("crmSearch").value = "";
  assert.deepEqual(ids(), ["old"]);
  assert.equal(h.ui.filtered,true);
});

test("A new query cancels the previous request and all result pages stay global", async () => {
  const h = harness();
  await h.ui.refresh();
  const calls = [];
  let stale, signal;
  h.context.api = async (url,options) => {
    const params = new URL(url,"https://crm.test").searchParams;
    calls.push(params);
    if (params.get("q")==="p") {
      signal=options.signal;
      return new Promise(resolve => { stale=resolve; });
    }
    const id = params.get("offset")==="0" ? "first" : "second";
    return { conversations:[{ id,name:"Peña",channel:"whatsapp" }], total:2, hasMore:id==="first" };
  };
  h.get("crmChannelFilter").value = "whatsapp";
  h.get("crmSearch").value = "p";
  h.ui.render();
  const pending = h.flush();
  h.get("crmSearch").value = "peña";
  h.ui.render();
  assert.equal(signal.aborted,true);
  stale({conversations:[{id:"stale"}]});
  await pending;
  await h.flush();
  assert.match(h.ui.render(),/data-stage-more/);
  h.get("crmView").handlers.click({target:{ closest: selector => selector==="[data-stage-more]" }});
  await h.flush();
  assert.deepEqual(calls.map(p=>p.get("offset")),["0","0","1"]);
  assert(calls.every(p=>!p.has("stageId") && p.get("channel")==="whatsapp"));
  assert.deepEqual(Array.from(h.context.getConversationRows(), c=>c.id), ["first","second"]);
  assert(!h.context.state.conversations.some(c=>c.id==="stale"));
  assert.doesNotMatch(h.ui.render(), /data-stage-more/);
});

test("Removing the default moves implicit chats to the new default without losing them", async () => {
  const h = harness();
  await h.ui.refresh();
  h.filter("new");
  h.board.stages.shift();
  h.board.defaultStageId = "order";
  h.board.revision++;
  h.board.counts = { order: 3 };
  await h.ui.refresh();
  assert.equal(h.ui.filtered, false);
  assert.equal(h.context.state.conversations.length, 2);
  assert.match(h.get("stageFilters").innerHTML, /data-stage-filter="order" aria-pressed="true"/);
  assert.equal(h.context.getConversationRows().length, 2);
});

test("A drag uses the original conversation, stage and revision, ignores external drops", async () => {
  const h = harness();
  await h.ui.refresh();
  const drop = () => h.get("stageBar").handlers.drop({ target: { ...h.get("button"), dataset: { stageFilter: "order" } }, preventDefault() {} });
  drop();
  assert.equal(h.calls.length, 1);
  h.get("conversationList").handlers.dragstart({ target: { ...h.get("button"), dataset: { conversationId: "recent" } }, dataTransfer: { setData() {} } });
  drop();
  assert.deepEqual(h.calls[1].body, { conversationId: "recent", previousStageId: "new", revision: 4, stageId: "order" });
  assert.equal(h.calls[1].url, "/api/stages");
});

test("Logging out invalidates a pending board response, guests never fetch stages", async () => {
  const h = harness();
  const request = h.ui.refresh();
  h.ui.reset();
  await request;
  assert.equal(h.ui.ready, false);
  assert.equal(h.get("stageBar").hidden, true);
  h.context.accessRole = "guest";
  await h.ui.refresh();
  assert.equal(h.calls.length, 1);
});

test("Stage and client names are escaped, invalid colors cannot inject styles", async () => {
  const h = harness();
  h.board.stages[0].name = '<img src=x onerror="alert(0)">';
  h.board.stages[0].color = "red;background:url(unknown)";
  await h.ui.refresh();
  const html = h.ui.button({ id: "recent", name: '"<img>' }, true) + h.get("stageFilters").innerHTML;
  assert.doesNotMatch(html, /<img|url\(unknown\)/);
  assert.match(html, /&lt;img/);
});

test("Hovering a stage lists its contacts across channels without changing the inbox or its recipient", async () => {
  const h = harness();
  await h.ui.refresh();
  h.get("crmChannelFilter").value = "messenger";
  const filters = h.get("stageFilters");
  filters.handlers.pointerover({target: filters.children[1], pointerType:"mouse"});
  await h.flush();
  assert.equal(h.get("stagePreview").hidden, false);
  assert.match(h.calls.at(-1).url, /stageId=order&channel=all/);
  const html = h.get("stagePreviewPages").children[0].innerHTML;
  assert.match(html, /Tú: <\/b>Tu pedido/);
  assert.match(html, /crm-avatar/);
  assert.equal(h.context.opened, undefined);
  assert.equal(h.context.state.conversations.length, 2);
  const target = { closest: () => ({ dataset: { previewIndex:"0" } }) };
  h.get("stagePreview").handlers.click({target});
  assert.equal(h.context.opened, "old");
  assert.equal(h.get("stagePreview").hidden, true);
  assert.equal(h.context.state.conversations.length, 3);
  assert.equal(h.get("crmChannelFilter").value, "messenger");
});

test("Keyboard opens preview without changing chats and stale results cannot reopen it", async () => {
  const h = harness();
  await h.ui.refresh();
  const filters = h.get("stageFilters");
  filters.handlers.keydown({target: filters.children[1], key:"ArrowDown", preventDefault() {}});
  assert.equal(h.context.document.activeElement, h.get("stagePreviewList"));
  h.ui.closePreview(true);
  await h.flush();
  assert.equal(h.get("stagePreview").hidden, true);
  assert.equal(h.get("stagePreviewPages").children.length, 0);
  assert.equal(h.context.document.activeElement, filters.children[1]);
  assert.equal(h.context.opened, undefined);
});

test("La vista previa abierta actualiza el último mensaje aunque los totales sean iguales", async () => {
  const h = harness();
  await h.ui.refresh();
  let latest = "En preparación";
  const api = h.context.api;
  h.context.api = async (...args) => {
    const page = await api(...args);
    if (page.conversations) page.conversations[0].lastMessage = latest;
    return page;
  };
  const filters = h.get("stageFilters");
  filters.handlers.pointerover({target:filters.children[1],pointerType:"mouse"});
  await h.flush();
  const rows = h.get("stagePreviewPages");
  assert.match(rows.children[0].innerHTML,/En preparación/);
  const count = () => h.calls.filter(c=>c.url.startsWith("/api/stages/chats?")).length;
  await h.ui.refresh();
  assert.equal(count(),1);
  latest = "Ya salió";
  h.ui.requestTotals();
  h.ui.requestTotals();
  await h.flush();
  assert.match(rows.children[0].innerHTML,/Ya salió/);
  assert.equal(count(),2);
  assert.equal(h.context.opened, undefined);
  assert.equal(h.context.state.conversations.length,2);
  h.ui.closePreview();
  h.ui.requestTotals();
  await h.flush();
  assert.equal(count(),2);
});
