import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import test from "node:test";

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const block = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const code = [
  block("function normalizePhone(", "function parseMoney("),
  block("function getConversationDisplayName(", "function avatarAction("),
  block("function escapeHtml(", "function toCsv("),
  block("const privateAvatars =", "const visibleAvatars ="),
  block("function mergeRemoteRow(", "function persistAndRender("),
].join("\n");

const chat = { id: "whatsapp_000", phone: "520000000000", channel: "whatsapp", name: "Tienda México" };
const avatar = "/api/media/avatar/12345678-1234-1234-1234-1234567890ab";
const official = "https://example.test/photo.jpeg";

function setup(fetch) {
  const context = {
    URL, AbortController, fetch, API_BASE: "https://example.test", panelCode: "synthetic", btoa,
    document: { getElementById() {} },
  };
  runInNewContext(code, context);
  return context;
}

test("Contact photo takes precedence and the profile reappears after removal", () => {
  const h = setup();
  const contact = { ...chat, crmAvatarUrl: avatar, profile: { picture: { data: { url: official } } } };
  assert.deepEqual([...h.conversationAvatarSources(contact)], [avatar]);
  const after = h.mergeRemoteRow(contact, { id: chat.id, crmAvatarUrl: "" });
  assert.deepEqual([...h.conversationAvatarSources(after)], [official]);
  assert.equal(h.mergeRemoteRow(contact, { id: chat.id, lastMessage: "updated" }).crmAvatarUrl, avatar);
});

test("Only matching profiles are used, never ad links, chat attachments, placeholders or credentials", () => {
  const h = setup();
  const invalid = {
    ...chat, sourceUrl: official, image: official, attachments: [{ url: official }],
    profile_pic: "javascript:alert(1)", avatarUrl: official + "?access_token=private",
    profile: { picture: { data: { url: official, is_silhouette: true } } },
    contact: { wa_id: "5215555555555", profile: { avatar: official } },
  };
  assert.equal(h.conversationAvatarSources(invalid).length, 0);
  const matching = { ...invalid, contact: { wa_id: "5210000000000", profile: { profile_pic_url: official } } };
  assert.deepEqual([...h.conversationAvatarSources(matching)], [official]);
});

test("Fallback profile fetch is only enabled for Messenger or Instagram", () => {
  const h = setup();
  assert.equal(h.conversationAvatarSources(chat).length, 0);
  for (const channel of ["instagram", "messenger"]) {
    const profile = { channel, id: "chat X", profile_pic: official, profile: { picture: { url: official } } };
    assert.deepEqual([...h.conversationAvatarSources(profile)], [official, "/api/media/profile/chat%20X"]);
  }
});

test("Fallback initials are stable, Unicode-aware and distinguish nameless numbers", () => {
  const h = setup();
  assert.equal(h.getConversationInitial(chat), "TM");
  assert.equal(h.getConversationInitial({ ...chat, customName: "Ángeles Ñuñez" }), "ÁÑ");
  assert.equal(h.getConversationInitial({ ...chat, name: "+52 000 000 0024" }), "24");
  assert.equal(h.renderConversationAvatar(chat), h.renderConversationAvatar({ ...chat, unread: 8 }));
  assert.doesNotMatch(h.renderConversationAvatar({ ...chat, name: "<img onerror='x'>" }), /<img/);
});

test("Private image requests are shared by header and list, use an auth header, and are cleared on logout", async () => {
  const calls = [];
  const h = setup((url, options) => {
    calls.push({ url, options });
    return Promise.resolve(new Response("photo", { headers: { "content-type": "image/jpeg" } }));
  });
  const urls = await Promise.all([h.privateAvatarUrl(avatar), h.privateAvatarUrl(avatar)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, h.API_BASE + avatar);
  assert.match(calls[0].options.headers.Authorization, /^Basic /);
  assert.equal(urls[0], urls[1]);
  assert.match(urls[0], /^blob:/);
  h.resetConversationAvatars();
  assert.equal(calls[0].options.signal.aborted, true);
  const after = await h.privateAvatarUrl(avatar);
  assert.notEqual(after, urls[0]);
  h.resetConversationAvatars();
});

test("An embedded profile must match the complete WhatsApp number, including the country", () => {
  const h = setup();
  const customer = { ...chat, contactId:"14155552671", phone:"14155552671" };
  const sources = contact => [...h.conversationAvatarSources({ ...customer, contact:{...contact,profile:{picture:official}} })];
  assert.deepEqual(sources({phone_number:"+1 415 555 2671"}),[official]);
  assert.deepEqual(sources({phone_number:"524155552671"}),[]);
  assert.deepEqual(sources({contact_phone_number:"5214155552671"}),[]);
  assert.deepEqual(sources({}),[]);
  assert.deepEqual(sources({id:"US.14155552671"}),[]);
});
