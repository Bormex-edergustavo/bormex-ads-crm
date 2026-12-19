import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../crm-motion.js", import.meta.url), "utf8");

function harness() {
  const motions = [], elements = new Map(), frames = [];
  function get(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, children: [], isConnected: true, classList: { contains: c => c === "active", remove() {} },
      handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; },
      getAttribute(key) { return this[key]; }, querySelector: get, querySelectorAll() { return this.children; },
      animate(frames, options) {
        const motion = { id, frames, options, effect:{target:this}, cancel() { this.canceled = true; } };
        motions.push(motion);
        return motion;
      }
    });
    return elements.get(id);
  }
  const reduced = new EventTarget();
  const window = { matchMedia: q => q.includes("reduced-motion") ? reduced : { matches: false } };
  const document = { getElementById: get, addEventListener() {} };
  vm.runInNewContext(source, {
    window, document, requestAnimationFrame(fn) { frames.push(fn); },
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe(node, opts) { node[opts.childList && node === get("messageThread") ? "badges" : "changed"] = this.fn; }
      disconnect() {}
    },
    ResizeObserver: class { observe() {} }
  });
  function render(items, following = true, chat = "chat") {
    const messages = items.map(item => typeof item === "string" ? {id:item} : item);
    const thread = get("messageThread");
    thread.dataset.conversationId = chat;
    thread.lastElementChild = messages.reduce((previous, msg) => {
      const bubble = get("bubble-" + msg.id);
      bubble.dataset.threadKey = "msg:" + msg.id;
      bubble.previousElementSibling = previous;
      return bubble;
    }, null);
    window.crmMotion.thread(thread, chat, messages, following);
  }
  return { get, motions, document, render, reduced, flush: () => frames.splice(0).forEach(fn => fn()) };
}

test("animate only one new message while following the conversation", () => {
  const { render, motions } = harness();
  render([]);
  render(["a"]);
  render(["earlier", "a"]);
  render(["earlier", "a", "b"], false);
  assert.equal(motions.length, 0);
  render(["earlier", "a", "b", "c"]);
  render(["earlier", "a", "b", "c"]);
  assert.deepEqual(motions.map(m => m.id), ["bubble-c"]);
});

test("arrivals follow the speaker, stagger a short burst and leave the old history still", () => {
  const { render, motions } = harness();
  render(["a"]);
  const messages = ["a", "b", "c", { id: "d", direction: "outbound" },
    { id: "e", attachments: [{type:"image"}] }, {id: "f", deleted: true}];
  render(messages);
  render(messages);
  render(["earlier", ...messages]);
  assert.deepEqual(motions.map(m => [m.id, m.options.delay]), [["bubble-e",68], ["bubble-d",34], ["bubble-c",0]]);
  assert.ok(motions.every(m => m.options.duration <= 300));
  assert.match(motions[0].frames[0].transform, /scale\(\.974\)/);
  assert.match(motions[1].frames[0].transform, /translate\(6px/);
  assert.match(motions[2].frames[0].transform, /translate\(-5px/);
});

test("sending the first message in an empty thread has a launch", () => {
  const {get, render, motions} = harness();
  render([]);
  get("replyForm").classList.contains = c => c === "is-sending";
  render([{id:"first", direction:"outbound"}]);
  assert.deepEqual(motions.map(m => m.id), ["bubble-first"]);
});

test("rapid selections release only the active avatar, without replay on refresh", () => {
  const { get, render, motions, flush } = harness();
  const list = get("conversationList"), selected = get(".conversation-item.active");
  get("threadHeader").querySelector = () => get("headerAvatar");
  for (const chat of ["abc", "xyz"]) {
    selected.dataset.conversationId = chat;
    list.handlers.click({target: {closest: () => selected}});
  }
  render(["a", "b", "c", "d"], false, "xyz");
  flush();
  render(["a", "b", "c", "d"], true, "xyz");
  assert.deepEqual(motions.map(m => m.id), ["bubble-d", "bubble-c", "bubble-b",
    ".conversation-avatar", ".conversation-content", "headerAvatar"]);
  assert.ok(motions.every(m => m.options.duration <= 300));
  const photo = motions[3];
  photo.effect.target.isConnected = false;
  selected.querySelector = () => get("replacement");
  get("chatRows").changed();
  assert.equal(photo.effect.target, get("replacement"));
  assert.equal(motions.length, 6);
});

test("pop only changed reactions and delivery checks on existing messages", () => {
  const {get, motions} = harness();
  function node(id, css, label) {
    const item = get(id);
    item.classList.contains = c => css === c;
    item["aria-label"] = item.textContent = label;
    return item;
  }
  const thread = get("messageThread");
  const target = node("bubble", "message-bubble"), meta = node("meta", "message-meta");
  meta.parentElement = target;
  const react = node("reaction", "message-reactions", "⭐");
  const sent = node("sent", "message-receipt", "Enviado"), read = node("read", "message-receipt", "Leído");
  const addition = {target, addedNodes: [react], removedNodes: []};
  thread.badges([{target:thread, addedNodes:[target]}, addition]);
  thread.badges([{...addition, removedNodes:[node("old", "message-reactions", "⭐")]}]);
  assert.equal(motions.length, 0);
  thread.badges([addition, {target:meta, addedNodes:[read], removedNodes:[sent]}]);
  assert.deepEqual(motions.map(m => m.id), ["reaction","read"]);
  assert.ok(motions.every(m => m.options.duration <= 300));
});

test("search results animate once, with a bounded stagger and no scroll changes", () => {
  const { get, motions } = harness();
  const results = get("messageSearchResults");
  results.children = Array.from({length: 12}, (_, i) => {
    const hit = get("hit-" + i);
    hit.dataset.messageId = String(i);
    return hit;
  });
  results.changed();
  results.changed();
  results.children.push(get("more"));
  results.changed();
  assert.deepEqual(motions.map(m => m.options.delay), [0, 16, 32, 48, 64]);
});

test("changing motion preferences cancels current transitions and skips new ones", () => {
  const { get, motions, reduced, document } = harness();
  const thread = get("messageThread");
  function select(id) { thread.dataset.conversationId = id; thread.changed(); }
  select("a");
  select("b");
  assert.equal(motions.length, 2);
  reduced.matches = true;
  reduced.dispatchEvent(new Event("change"));
  assert.ok(motions.every(m => m.canceled));
  select("c");
  reduced.matches = false;
  document.hidden = true;
  select("d");
  assert.equal(motions.length, 2);
});
