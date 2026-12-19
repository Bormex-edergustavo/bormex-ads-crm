import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../panel-motion.js", import.meta.url), "utf8");

function setup() {
  const media = new EventTarget();
  media.matches = true;
  const elements = new Map();
  function get(id) {
    if (!elements.has(id)) elements.set(id, {
      open: true, children: [], classList: new Set(), dataset: {},
      querySelector: get, matches: group => group.includes(id),
      addEventListener(type, fn) { this[type] = fn; }
    });
    return elements.get(id);
  }
  const document = { getElementById: get };
  vm.runInNewContext(source, {
    document, matchMedia: () => media,
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe(node) { node.change = this.fn; }
    }
  });
  return { get, media, document };
}

test("Guías animates the selection across mobile rows, not the initial page or refresh", () => {
  const { get, media, document } = setup();
  function render(selected) {
    const nav = get(".ship-nav");
    nav.children = [0,1,2,3].map(i => ({
      classList: new Set(), getAttribute: () => String(i === selected),
      offsetLeft: i % 2 ? 180 : 4, offsetTop: i < 2 ? 4 : 38, offsetWidth: 176, offsetHeight: 34,
      style: { setProperty(key, value) { this[key] = value; } }
    }));
    get("#shippingPane").change();
    return nav.children[selected].style["--panel-from"];
  }
  assert.equal(render(1), undefined);
  assert.equal(render(2), "translate(176px,-34px) scale(1,1)");
  assert.equal(render(2), undefined);
  media.matches = false;
  assert.equal(render(0), undefined);
  media.matches = true;
  document.hidden = true;
  assert.equal(render(3), undefined);
  document.hidden = false;
  assert.equal(render(3), undefined);
  get("shippingDialog").open = false;
  get("shippingDialog").change();
  get("shippingDialog").open = true;
  assert.equal(render(2), undefined);
});

test("Previas and Compras only animate new notes at the bottom and actual status changes", () => {
  const { get, media } = setup();
  const history = get(".team-history");
  const badge = get(".team-details .team-badge");
  function render(count, status, scrollTop = 300) {
    const classes = new Set();
    badge.dataset.state = status;
    badge.classList = classes;
    Object.assign(history, { childElementCount: count, scrollHeight: 520, clientHeight: 220, scrollTop,
      lastElementChild: { classList: classes } });
    get("teamDialog").change([{ type: "childList", target: history }]);
    return [...classes];
  }
  assert.deepEqual(render(5, "open"), []);
  assert.deepEqual(render(6, "open"), ["panel-arrival"]);
  assert.deepEqual(render(6, "open"), []);
  assert.deepEqual(render(7, "open", 0), []);
  assert.deepEqual(render(8, "working"), ["panel-arrival", "panel-confirm"]);
  assert.deepEqual(render(0), []);
  assert.deepEqual(render(10, "paid"), []);
  media.matches = false;
  assert.deepEqual(render(11, "closed"), []);
});
