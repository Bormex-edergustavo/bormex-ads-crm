import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../stages.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const search = app.slice(app.indexOf("function normalizeInboxSearch"), app.indexOf("function renderCrmTagFilter"));
const makeBoard = () => ({
  revision: 4,
  stages: [{ id: "new", name: "Nuevos", color: "#035fd9" }, { id: "order", name: "Pedidos", color: "#22995c" }],
  assignments: { recent: "new", old: "order" },
  counts: { new: 1, order: 1, "": 1 },
  countsByChannel: { whatsapp: { new: 1, order: 1 }, messenger: { "": 1 } },
});

function harness() {
  const elements = new Map();
  function get(name) {
    if (!elements.has(name)) elements.set(name, {
      value: "", dataset: {}, children: [], handlers: {},
      querySelector: get, querySelectorAll: () => [], addEventListener(type, fn) { this.handlers[type] = fn; },
      closest() { return this; }, hasAttribute() { return false; }, scrollIntoView() {},
      replaceChildren() { this.innerHTML = ""; }, showModal() { this.open = true; }, close() { this.open = false; },
      classList: { add() {}, remove() {}, toggle() {} },
    });
    return elements.get(name);
  }
  const document = get("document");
  document.getElementById = get;
  const board = makeBoard();
  const calls = [];
  const timers = new Set();
  const context = vm.createContext({
    window: {}, document, URLSearchParams, ResizeObserver: class { observe() {} },
    getActiveView: () => "crm", accessRole: "sales", crmMobileThreadOpen: false,
    getConversationDisplayName: row => row.name, getConversationAttribution: () => null, conversationTags: () => [],
    escapeHtml: s => String(s).replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    toast() {}, setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    state: { conversations: [{ id: "recent", name: "Árbol", channel: "whatsapp" }, { id: "legacy", channel: "messenger" }] },
    renderCrm() { context.window.crmStages.render(); },
    mergeRemoteState({ conversations }) { context.state.conversations.push(...conversations); },
    api: async (url, options) => {
      calls.push({ url, body: options?.body && JSON.parse(options.body) });
      if (url.startsWith("/api/stages/chats?")) return { conversations: [{ id: "old", whatsappContactName: "Peña", channel: "whatsapp" }], hasMore: false };
      return structuredClone(board);
    }
  });
  vm.runInContext(search + "\n" + source, context);
  const filter = id => get("stageBar").handlers.click({ target: { ...get("button"), dataset: {stageFilter: id} } });
  const flush = async () => { for (const fn of timers) { timers.delete(fn); await fn(); } };
  return { board, calls, context, filter, flush, get, ui: context.window.crmStages };
}

test("Counts cover the full inbox and the selected channel without downloading all conversations", async () => {
  const h = harness();
  await h.ui.refresh();
  await h.flush();
  assert.equal(h.calls.length, 1);
  assert.match(h.get("stageFilters").innerHTML, /Todos<\/span><small>3/);
  h.get("crmChannelFilter").value = "whatsapp";
  h.ui.render();
  assert.match(h.get("stageFilters").innerHTML, /Todos<\/span><small>2/);
  assert.match(h.get("stageFilters").innerHTML, /Sin asignar<\/span><small>0/);
  h.ui.reset();
  await h.flush();
  assert.equal(h.calls.length, 1);
});

test("Filtering includes older chats and handles accents in WhatsApp contact names", async () => {
  const h = harness();
  await h.ui.refresh();
  h.filter("new");
  assert.equal(h.context.getConversationRows()[0].id, "recent");
  h.filter("order");
  h.get("crmSearch").value = "PENA";
  h.ui.render();
  await h.flush();
  assert.equal(h.calls.length, 2);
  assert.match(h.calls[1].url, /stageId=order&q=PENA/);
  assert.equal(h.context.getConversationRows()[0].id, "old");
  h.get("crmSearch").value = "";
  h.filter("");
  assert.equal(h.context.getConversationRows()[0].id, "legacy");
});

test("A removed stage returns the filter to Todos, preserving all chats", async () => {
  const h = harness();
  await h.ui.refresh();
  h.filter("new");
  h.board.stages.shift();
  delete h.board.assignments.recent;
  h.board.revision++;
  h.board.counts = { order: 1, "": 2 };
  await h.ui.refresh();
  assert.equal(h.ui.filtered, false);
  assert.equal(h.context.state.conversations.length, 2);
  h.filter("");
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
