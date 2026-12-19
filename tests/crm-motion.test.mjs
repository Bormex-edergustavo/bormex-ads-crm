import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../crm-motion.js", import.meta.url), "utf8");

function harness() {
  const motions = [], elements = new Map();
  function get(id) {
    if (!elements.has(id)) elements.set(id, {
      dataset: {}, children: [], classList: { contains: () => true, remove() {} },
      addEventListener() {}, getAttribute() { return null; }, querySelector: get, querySelectorAll() { return this.children; },
      animate(frames, options) {
        const motion = { id, options, cancel() { this.canceled = true; } };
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
    window, document,
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe(node) { node.changed = this.fn; }
    },
    ResizeObserver: class { observe() {} }
  });
  function render(ids, following = true) {
    const bubble = get("bubble");
    bubble.dataset.threadKey = "msg:" + ids.at(-1);
    window.crmMotion.thread({ lastElementChild: bubble }, "chat", ids.map(id => ({ id })), following);
  }
  return { get, motions, document, render, reduced };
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
  assert.deepEqual(motions.map(m => m.id), ["bubble"]);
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
