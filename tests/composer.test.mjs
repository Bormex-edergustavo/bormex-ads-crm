import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";

const source = await readFile(new URL("../composer.js", import.meta.url), "utf8");
const sendReplyBatch = runInNewContext(source + "\nsendReplyBatch");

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
