import {test} from "node:test";
import {strict as assert} from "node:assert";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const app = read("app.js");
const selector = read("review-chat-picker.js");
const section = (src, start, stop) => src.slice(src.indexOf(start), src.indexOf(stop,src.indexOf(start)));

test("The ticket opens reviews with a fixed chat and uses only its read-only ad lookup", async () => {
  const chat = {id:"chat/1", name:"Uno", channel:"whatsapp", phone:"520000000000"};
  const ctx = {
    accessRole:"sales", remoteSession:1, serverAvailable:true, state:{conversations:[chat]},
    getActiveConversation:()=>chat, getActiveView:()=>"crm", getConversationDisplayName:c=>c.name,
    getConversationAttribution:()=>({adId:"111111111111111"}),
    setView:(view,origin)=>{ assert.equal(view,"reviews"); ctx.origin = origin; },
    api:async (url,opts)=>{
      assert.equal(url,"/api/sales/attribution?conversationId=chat%2F1");
      assert.equal(opts,undefined);
      return {attribution:ctx.result};
    },
  };
  const open = runInNewContext([
    section(app,"function normalizePhone(","function parseMoney("),
    section(app,"function normalizeAdId(","function getSaleProducts("),
    section(app,"function reviewFromConversation(","async function saveConversationAd("),
    "reviewFromConversation",
  ].join("\n"),ctx);
  open();
  const source = ctx.origin;
  assert.equal(source.chatId,chat.id);
  assert.equal(source.name,chat.name);
  ctx.result = {adId:"123456789123456"};
  assert.equal(await source.attribution(),ctx.result.adId);
  ctx.result = null;
  assert.equal(await source.attribution(),"");
  ctx.result = {adId:chat.phone};
  assert.equal(await source.attribution(),"");
  ctx.state.conversations = [{...chat,phone:"521111111111"}];
  assert.equal(source.valid(),false);
  ctx.state.conversations = [chat];
  ctx.remoteSession++;
  assert.equal(source.valid(),false);
  ctx.accessRole = "guest";
  ctx.origin = null;
  open();
  assert.equal(ctx.origin,null);
});

test("Review attachments include incoming and outgoing documents and photos of only the chosen chat", () => {
  const {mediaKind,available} = runInNewContext([
    section(app,"function getAttachmentLabel(","function getMediaFileType("),
    section(selector,"function mediaKind(","function tileFor("),
    "({mediaKind,available})",
  ].join("\n"),{MEDIA_TYPES:new Set(["image","document","audio","video"]),messageTools:{isHidden:m=>m.hidden}});
  const session = {chatId:"chosen"};
  const row = {id:"m",conversationId:"chosen",attachments:[{type:"image"}],direction:"inbound"};
  assert.ok(available(session,row));
  assert.ok(available(session,{...row,direction:"outbound"}));
  for (const patch of [{type:"sticker"},{direction:"system"},{hidden:true},{conversationId:"other"}]) {
    assert.ok(!available(session,{...row,...patch}));
  }
  assert.equal(mediaKind({type:"document",filename:"nota.png"}),"image");
  assert.equal(mediaKind({type:"file",mimeType:"image/jpeg"}),"image");
  assert.equal(mediaKind({type:"document",filename:"nota.pdf"}),"document");
  assert.equal(mediaKind({type:"file",filename:"pago.xml"}),"document");
  for (const type of ["sticker","video","audio"]) assert.equal(mediaKind({type}),undefined);
});
