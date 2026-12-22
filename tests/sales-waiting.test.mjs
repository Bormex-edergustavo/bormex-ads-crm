import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = relative => readFileSync(new URL("../" + relative, import.meta.url), "utf8");

for (const folder of ["", "docs/"]) {
  const ui = read(folder + "index.html");
  test(`${folder || "root"} shows the inbox and full conversation without sales timers or advice`, () => {
    assert.doesNotMatch(ui, /salesWaiting|salesAdvice|sales-notice|sales-waiting|data-wait-|Ver resumen y ayuda para responder/i);
    assert.match(ui, /id="chatRows"/);
    assert.match(ui, /id="threadSearch"/);
    assert.match(ui, /id="messageThread"/);
    assert.match(ui, /id="replyForm"/);
  });

  test(`${folder || "root"} keeps the stage filters, read filters and team requests`, () => {
    assert.match(ui, /id="stageFilters"/);
    for (const key of ["all", "read", "unread"]) assert.ok(ui.includes('data-read-filter="' + key + '"'));
    for (const key of ["preview", "purchase"]) assert.ok(ui.includes('data-team-open="' + key + '"'));
    assert.match(ui, /src="team\.js\?/);
    assert.match(ui, /src="stages\.js\?/);
  });

  test(`${folder || "root"} does not activate the removed advisor from an old stage board response`, () => {
    for (const file of ["app.js", "stages.js"]) assert.doesNotMatch(read(folder + file), /salesWaiting|salesAdvice/i);
  });
}

test("The static build excludes the sales notice scripts and styles", () => {
  assert.doesNotMatch(read("scripts/build-static.mjs"), /sales-waiting/);
});
