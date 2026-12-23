import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../inbox-search.js",import.meta.url),"utf8");
const match={
  id:"m1",at:"2026-12-18T01:01:01Z",direction:"outbound",text:"😊 Cotizacio\u0301n <img> 32",
  conversationId:"c",conversation:{id:"c",name:"Cuenta de prueba",channel:"whatsapp"},
};
const cursor={id:"m2",at:"2026-12-18T01:02:01Z"};

function setup(responses) {
  const calls=[],timers=[],elements={};
  function getElementById(id) {
    return elements[id]??={
      value:"",innerHTML:"",classList:{remove(){},toggle(){}},contains:()=>false,
      addEventListener(event,cb){this["on"+event]=cb;},replaceChildren(){this.innerHTML="";}
    };
  }
  const scope={
    document:{getElementById},window:{},accessRole:"sales",AbortController,
    state:{conversations:[],messages:[]},messageTools:{isRemoved:()=>false,isHidden:m=>m.deleted,
      isProtocolEvent:(m,channel)=>channel==="whatsapp" && m.type==="system"},
    escapeHtml:s=>String(s).replaceAll("<","&lt;").replaceAll(">","&gt;"),
    getConversationDisplayName:c=>c.name,getChannelLabel:s=>s,
    setTimeout(cb){return timers.push(cb);},clearTimeout(){},
    async api(path,{body,signal}) {
      calls.push({path,body:JSON.parse(body),signal});
      return responses.shift();
    },
  };
  vm.runInNewContext(source+";this.ui=inboxSearch",scope);
  function search(q) {
    elements.crmSearch.value=q;
    scope.ui.sync(0);
    return timers.shift()?.();
  }
  return {scope,calls,search,results:elements.messageSearchResults};
}

test("An old receipt inside the search context is not a continuous page, even at the cursor timestamp",async()=>{
  const hit={...match,at:cursor.at};
  const context={conversationId:hit.conversationId,messages:[hit],hasNewer:true};
  const {scope,search}=setup([{matches:[hit],hasMore:false},context]);
  const {ui,document}=scope;
  scope.state.conversations=[hit.conversation];
  scope.messageTools.threadRows=rows=>rows;
  scope.getActiveView=()=>"crm";
  scope.mergeRemoteRows=(rows,live)=>[...new Map([...rows,...live].map(m=>[m.id,m])).values()];
  scope.openInboxConversation=chat=>{scope.opened=chat;};
  await search("cotizacion");
  document.getElementById("conversationList").onclick({target:{closest:()=>({dataset:{messageId:hit.id}})}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(scope.opened,hit.conversationId);
  const meta={loaded:true,hasMore:true,nextBefore:cursor.at,nextBeforeId:cursor.id};
  const live=[{...hit,status:"read"},{...cursor,conversationId:hit.conversationId}];
  const combined=ui.history("c",live,meta);
  assert.match(ui.gap(cursor.id),/Cargar mensajes intermedios/);
  assert.equal(combined.length,2);
  assert.equal(combined[0].status,"read");
  assert.equal(ui.withContext("elsewhere",live),live);
  scope.messageTools.threadRows=rows=>rows.filter(m=>m.type!=="system");
  ui.history("c",[{...live[1],type:"system"}],meta);
  assert.equal(ui.gap(cursor.id),"");
  assert.match(ui.gap(null),/Cargar mensajes intermedios/);
  assert.equal(ui.history("c",live,{...meta,nextBeforeId:hit.id}),live);
  assert.equal(ui.gap(null),"");
  assert.equal(ui.gap(cursor.id),"");
  ui.leave();
  assert.equal(ui.contextRows("c").length,0);
});

test("Search follows a scan cursor even on an empty filtered block and escapes the marked snippet",async()=>{
  const h=setup([{matches:[],hasMore:true,nextCursor:cursor},{matches:[match],hasMore:false}]);
  await h.search("COTIZACION");
  assert.equal(h.calls.length,2);
  assert.equal(h.calls[1].body.beforeId,cursor.id);
  assert.equal(h.calls[1].body.before,cursor.at);
  assert.equal(h.calls[1].path,"/api/inbox/search");
  assert(!("stageId" in h.calls[1].body));
  assert.match(h.results.innerHTML,/😊 <mark>Cotizacio\u0301n<\/mark> &lt;img&gt;/);
  h.scope.state.messages=[{...match,deleted:true}];
  h.scope.ui.sync(0);
  assert(!h.results.innerHTML.includes("m1"));
});

test("La búsqueda continúa tras un evento técnico y conserva el texto literal",async()=>{
  const event={...match,id:"metadata",type:"system",direction:"inbound",text:"[system]"};
  const h=setup([{matches:[event],hasMore:true},{matches:[
    {...event,id:"literal",type:"text"},{...event,id:"legacy",type:undefined}
  ],hasMore:false}]);
  await h.search("system");
  assert.equal(h.calls[1].body.beforeId,event.id);
  assert.doesNotMatch(h.results.innerHTML,/data-message-id="metadata"/);
  assert.match(h.results.innerHTML,/data-message-id="literal"/);
  assert.match(h.results.innerHTML,/data-message-id="legacy"/);
});

test("Empty scans are bounded and can be continued without declaring no matches",async()=>{
  const h=setup([1,2,3,4].map(i=>({matches:[],hasMore:true,nextCursor:{...cursor,id:"id"+i}})));
  await h.search("CP");
  assert.equal(h.calls.length,3);
  assert.match(h.results.innerHTML,/Buscar en mensajes anteriores/);
  const repeated=setup([{matches:[],hasMore:true,nextCursor:cursor},{matches:[],hasMore:true,nextCursor:cursor}]);
  await repeated.search("CP");
  assert.equal(repeated.calls.length,2);
  assert.match(repeated.results.innerHTML,/Reintentar/);
});

test("A late response never restores the old result after a new search or logout",async()=>{
  let resolve;
  const h=setup([new Promise(r=>{resolve=r;}),{matches:[],hasMore:false}]);
  const old=h.search("cotización");
  await h.search("factura");
  assert(h.calls[0].signal.aborted);
  resolve({matches:[match],hasMore:false});
  await old;
  assert(!h.results.innerHTML.includes("m1"));
  h.scope.accessRole="guest";
  await h.search("cotización");
  assert.equal(h.calls.length,2);
  assert(h.results.hidden);
});
