import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const code=readFileSync(new URL("../sales-waiting.js",import.meta.url),"utf8");
const base=Date.parse("2026-12-21T20:00:00Z");
function makeRow(id, minutes, reason="consulta", inbound=1) {
  const since=new Date(base-minutes*60000).toISOString();
  return {stageId:"interested",chat:{id,channel:"whatsapp",customName:"Tienda "+id,lastMessage:"¿Cuánto?"},since,latestAt:since,inbound,reason};
}
function make(rows=[makeRow("primero",8)]) {
  let now=base, pending, opened;
  const elements=new Map();
  function get(key) {
    if (!elements.has(key)) elements.set(key,{
      dataset:{},handlers:{},textContent:"",innerHTML:"",open:false,
      addEventListener(k,f){this.handlers[k]=f;},
      querySelector(s){return get(key+s);},focus(){},
      replaceChildren(){this.innerHTML="";},showModal(){this.open=true;},close(){this.open=false;},
    });
    return elements.get(key);
  }
  const history=[];
  const document=get("document");
  document.getElementById=get;
  const board={stages:[{id:"interested",name:"Posibles Ventas"},{id:"new",name:"Prospectos"}],assignments:{},salesWaiting:rows,defaultStageId:"new"};
  for (const row of rows) board.assignments[row.chat.id]=row.stageId;
  const ctx=vm.createContext({
    window:{crmStages:{stageIdFor:id=>board.assignments[id],reveal(){},closePreview(){}}},
    accessRole:"sales",document,activeConversationId:"",crmContactInfoOpen:true,
    getActiveView:()=>"crm",getChannelLabel:()=>"WhatsApp",getConversationDisplayName:c=>c.customName,
    Date:class extends Date {static now(){return now;}},
    normalizeInboxSearch:t=>t.normalize("NFD").replace(/[\u0300-\u036F]/g,"").toLowerCase(),
    escapeHtml:t=>String(t).replaceAll("<","&lt;").replaceAll('"',"&quot;"),
    setTimeout(fn){pending=fn;return 1;},clearTimeout(){pending=undefined;},
    messageTools:{history:()=>history,lastText:c=>c.lastMessage,isHidden:m=>m.deleted},
    state:{conversations:[]},mergeRemoteState:d=>ctx.state.conversations.push(...d.conversations),
    openInboxConversation:id=>{opened=id;},
  });
  vm.runInContext(code,ctx);
  const ui=ctx.window.crmSalesWaiting;
  ui.update(board,false);
  const dialog=get("salesWaitingDialog");
  const content=dialog.querySelector("[data-wait-content]");
  return {ui,board,history,dialog,content,get,ctx,
    tick(minutes){now+=minutes*60000;pending();},
    open(id){dialog.handlers.click({target:{closest:s=>s==="[data-wait-id]"?{dataset:{waitId:id}}:null}});return opened;},
    detail(){
      ui.select(rows[0].chat.id);
      get("salesAdvice").handlers.click();
      return content.innerHTML;
    }};
}

test("Wait age, urgency, repeated messages and human requests determine the ordering",()=>{
  const h=make([makeRow("A",4),makeRow("B",7),makeRow("C",17),makeRow("D",16,"consulta",3),makeRow("E",15,"humano")]);
  const button=h.get("salesWaiting");
  assert.equal(button.dataset.urgency,"2");
  button.handlers.click();
  assert.deepEqual([...h.content.innerHTML.matchAll(/data-wait-id="(.)"/g)].map(x=>x[1]),["E","D","C","B","A"]);
  h.ui.select("A");
  assert.equal(h.get("salesAdvice").dataset.urgency,"0");
  h.tick(1);
  assert.equal(h.get("salesAdvice").dataset.urgency,"1");
  h.tick(10);
  assert.equal(h.get("salesAdvice").dataset.urgency,"2");
  assert.equal(h.open("A"),"A");
  assert.equal(h.ctx.state.conversations[0].id,"A");
});

test("Never open stale or guest chats and remove transferred details on reset",()=>{
  const h=make();
  h.get("salesWaiting").handlers.click();
  h.ctx.accessRole="guest";
  assert.equal(h.open("primero"),undefined);
  h.ctx.accessRole="sales";
  h.board.assignments.primero="shipping";
  assert.equal(h.open("primero"),undefined);
  h.ui.update({...h.board,salesWaiting:[...h.board.salesWaiting]},false);
  assert.equal(h.get("salesWaiting").hidden,true);
  assert.equal(h.dialog.open,false);
  h.ui.update(null,false);
  assert.equal(h.content.innerHTML,"");
  assert.equal(h.get("salesAdvice").hidden,true);
});

test("Only the current incoming request can inform the advisor, with no draft or outgoing message",()=>{
  const h=make();
  const entry={direction:"inbound",at:h.board.salesWaiting[0].since,conversationId:"primero",text:"¿Cuánto salen 100 llaveros?"};
  h.history.push(entry,{...entry,conversationId:"otro",text:"pago"},{...entry,direction:"outbound",text:"nota"},
    {...entry,deleted:true,text:"clabe"},{...entry,at:"2021-04-01",text:"depósito"});
  const body=h.detail();
  assert.match(body,/llaveros · 100 piezas/);
  assert.match(body,/cotización de llaveros/);
  assert.doesNotMatch(body,/Cuántas piezas/);
  assert.equal(h.ctx.state.conversations.length,0);
  h.ui.select("otro");
  assert.equal(h.dialog.open,false);
  assert.equal(h.content.innerHTML,"");
});

test("No suggestion on payment, uncertain delivery, opt out, or when missing recent history",()=>{
  for(const [reason,text] of [["pago","¿Cómo?"],["acuse_pendiente","video"],["consulta","Ya deposité"],["consulta","No me escriban más"],["consulta",null]]) {
    const h=make([makeRow("cliente",22,reason)]);
    if (text) h.history.push({direction:"inbound",at:h.board.salesWaiting[0].since,conversationId:"cliente",text});
    assert.doesNotMatch(h.detail(),/blockquote/);
  }
});

test("Unavailable board, filtered stage and untrusted names are handled without executing HTML",()=>{
  const h=make([makeRow("<svg>",2)]);
  h.ui.update(h.board,true);
  h.get("salesWaiting").handlers.click();
  assert.doesNotMatch(h.content.innerHTML,/<svg>/);
  assert.match(h.content.innerHTML,/Sin actualizar|No se pudo actualizar/);
  h.ui.update({...h.board,salesWaiting:null},false);
  assert.equal(h.get("salesWaiting").hidden,true);
});

test("A failed late WhatsApp delivery belongs to Prospectos, never to Posibles Ventas",()=>{
  const row={...makeRow("A",40,"no_entregado"),stageId:"new"};
  const wrong={...makeRow("B",50,"nota"),stageId:"new"};
  const h=make([row,wrong,makeRow("C",16)]);
  const button=h.get("salesWaiting");
  button.handlers.click();
  assert.match(h.content.innerHTML,/Prospectos/);
  assert.match(h.content.innerHTML,/Revisar entrega/);
  assert.match(h.content.innerHTML,/Posibles Ventas/);
  assert.doesNotMatch(h.content.innerHTML,/Tienda B/);
  assert.equal(h.open("A"),"A");
  const help=h.detail();
  assert.match(help,/Evite duplicar mensajes/);
  assert.doesNotMatch(help,/blockquote/);
  h.ui.update({...h.board,salesWaiting:[row]},false);
  assert.match(button.querySelector("strong").textContent,/Prospectos/);
  h.ui.update({...h.board,assignments:{A:"interested"},salesWaiting:[row]},false);
  assert.equal(button.hidden,true);
});

test("Reopening the same chat resumes the local clock even if the board is unchanged",()=>{
  const h=make([makeRow("A",3)]);
  h.ui.select("A");
  h.ctx.document.hidden=true;
  h.tick(1);
  h.ctx.document.hidden=false;
  h.ui.select("A");
  h.tick(1);
  assert.equal(h.get("salesAdvice").dataset.urgency,"1");
});

test("Incomplete or newer history prevents a stale suggestion",()=>{
  const h=make([makeRow("A",8,"consulta",2)]);
  const entry={direction:"inbound",at:h.board.salesWaiting[0].since,conversationId:"A",text:"¿Cuánto cuesta?"};
  h.history.push(entry);
  assert.doesNotMatch(h.detail(),/blockquote/);
  h.history.push({...entry,at:new Date(base).toISOString()});
  assert.doesNotMatch(h.detail(),/blockquote/);
});
