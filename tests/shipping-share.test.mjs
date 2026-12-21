import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const app = readFileSync(new URL("../app.js",import.meta.url),"utf8");
const section = app.slice(app.indexOf("let shippingPanel"),app.indexOf("function reviewFromConversation("))
  .replace('import("./vendor/pdfjs-6.5.438/pdf.min.mjs")', "Promise.resolve(pdfjs)");
const row = (id, fields = {}) => ({
  id, conversationId:"chat", channel:"whatsapp", type:"text", direction:"inbound", text:"Texto " + id,
  at:"2026-12-18T18:00:00.000Z", ...fields,
});
const pdf = "%PDF-1.4\n% Prueba\n%%EOF";
const pdfResponse = () => new Response(pdf,{headers:{"content-type":"application/pdf"}});
const label = {labelId:"guia-1",tracking:"001234"};
const valid = () => true;

const shipping = readFileSync(new URL("../shipping.js",import.meta.url),"utf8");
const proposal = runInNewContext(shipping.replace("return {create};",
  "return {offerText,offerParts,proposalIds,proposalPreview,renewedOptions,oldProposal,rates,premium,insuranceSummary};") + "\nwindow.BormexShipping",{window:{},TextEncoder});
const sampleRates = n => Array.from({length:n},(_,i)=>({
  id:"r"+i,carrier:"Paquetería "+i,service:"Envío exprés nacional",amount:150+i,days:i,insured:true
}));

test("La propuesta guarda más de tres opciones en el orden elegido y permite marcar o quitar todas",()=>{
  const q={quoteId:"cotización",rates:sampleRates(8),options:[]};
  const apply = index => {
    const ids=Array.from(proposal.proposalIds(q,index));
    q.options=ids.map(id=>q.rates.find(r=>r.id===id));
    return ids;
  };
  for(const i of [3,0,5,1])apply(i);
  const html=proposal.rates({quote:q,draft:{from:{},to:{},parcel:{}},overview:{canBuy:true}});
  assert.equal((html.match(/data-ship="option" aria-pressed="true"/g)||[]).length,4);
  assert.doesNotMatch(html,/disabled|hasta tres/);
  assert.match(html,/Proponer todas/);
  assert.deepEqual(apply(6),["r3","r0","r5","r1","r6"]);
  assert.deepEqual(apply(0),["r3","r5","r1","r6"]);
  assert.deepEqual(apply(),["r3","r5","r1","r6","r0","r2","r4","r7"]);
  assert.deepEqual(Array.from(proposal.renewedOptions({...q,rates:q.rates.map(r=>({...r,id:"new-"+r.id,amount:r.amount+5}))})),
    q.options.map(r=>"new-"+r.id));
  assert.deepEqual(apply(),[]);
});

test("Actualizar tarifas no asigna una opción a un servicio o protección distintos aunque se repita el ID",()=>{
  const options=sampleRates(8);
  for(const change of [{carrier:"Otra empresa"},{service:"Otro servicio"},{insured:false},{declaredValue:900}]) {
    const rates=options.map((r,i)=>i===6 ? {...r,...change} : r);
    assert.equal(proposal.oldProposal({rates,options}),true);
    assert.equal(proposal.renewedOptions({rates,options}),null);
  }
});

test("Separa envío y seguro sin sumar dos veces y conserva cada importe en propuestas de varias partes",()=>{
  const rates=sampleRates(30).map((r,i)=>({...r,amount:172.20,protectionAmount:i%2 ? 25 : 17.34}));
  assert.match(proposal.premium(rates[0]),/Envío \$154\.86 MXN.*Seguro \$17\.34 MXN/);
  assert.match(proposal.insuranceSummary(rates),/cambia según el servicio/);
  assert.match(proposal.insuranceSummary([rates[1]]),/Seguro incluido.*\$25\.00 MXN/);
  assert.doesNotMatch(proposal.premium({...rates[0],protectionAmount:null}),/NaN|\$0\.00/);
  assert.equal(proposal.premium({...rates[0],insured:false}),"");
  const lines=proposal.offerParts(rates,"instagram").join("\n").split("\n").filter(line=>/^\d+\./.test(line));
  assert.equal(lines.length,rates.length);
  lines.forEach((line,i)=>assert.ok(line.includes("$172.20 MXN (incluye seguro de $"+(i%2?"25.00":"17.34")+" MXN)")));
  const revised=rates.map(r=>({...r,protectionAmount:15}));
  assert(proposal.oldProposal({rates:revised,options:rates}));
});

test("Una propuesta que cabe conserva su texto y la protección sin dividir el borrador",()=>{
  const rates=sampleRates(8);
  for(const channel of ["whatsapp","messenger","instagram"]) {
    assert.deepEqual(Array.from(proposal.offerParts(rates,channel)),[proposal.offerText(rates)]);
  }
});

test("Los borradores largos respetan el canal sin perder ninguna tarifa ni reiniciar la numeración",()=>{
  const rates=sampleRates(103);
  for(const [channel,limit] of Object.entries({whatsapp:4096,messenger:2000,instagram:1000})) {
    const parts=proposal.offerParts(rates,channel);
    assert.ok(parts.length>1);
    parts.forEach((part,i)=>{
      assert.ok((channel==="instagram" ? Buffer.byteLength(part) : Array.from(part).length)<=limit);
      assert.ok(part.includes("Parte "+(i+1)+" de "+parts.length));
      assert.match(part,/con protección incluida/);
      assert.match(part,/confirma al comprar/);
    });
    const lines=parts.join("\n").split("\n").filter(line=>/^\d+\./.test(line));
    assert.equal(lines.length,rates.length);
    rates.forEach((rate,i)=>{
      assert.ok(lines[i].startsWith((i+1)+". "+rate.carrier+" · "+rate.service+" · $"+rate.amount+".00 MXN"));
    });
    assert.equal((proposal.proposalPreview(parts).match(/data-ship="share-part"/g)||[]).length,parts.length);
  }
  assert.doesNotMatch(proposal.proposalPreview(["<img src=x onerror=alert(1)>"]),/<img/);
  assert.equal(proposal.offerParts([{...rates[0],service:"ó".repeat(600)}],"instagram").length,0);
});

const formInfo = runInNewContext(shipping.slice(shipping.indexOf("  function formInfo("),shipping.indexOf("  function newGuide("))+
  "\nformInfo",{esc:String,date:String,join:items=>items.join(", ")});

function stageFixture(s,sent) {
  return runInNewContext(shipping.slice(shipping.indexOf("    function stageForm("),shipping.indexOf("    function markSeen("))+
    "\nstageForm",{session:s,showForm:(chat,info)=>chat.overview.form=info,run:(_s,_notice,fn)=>fn(),
      share:(_chat,fields)=>sent.push(fields),date:String});
}

test("Guías en WhatsApp solo ofrece el formulario nativo y permite volver a consultar si Meta falla",()=>{
  for(const channel of ["whatsapp","messenger","instagram"]) {
    for(const nativeAvailable of [true,false,undefined]) for(const nativeLimited of [true,false]){
      const form={nativeAvailable,nativeLimited};
      const render=()=>formInfo({channel,overview:{form}});
      const html=render();
      assert.match(html,/Pedir datos por chat/);
      const whatsapp=channel==="whatsapp", native=whatsapp && nativeAvailable===true;
      assert.equal(html.includes('data-native="true"'),native);
      assert.equal(/data-ship="form-link"[^>]*disabled/.test(html),whatsapp && !native);
      assert.match(html,/data-ship="form-info">Actualizar/);
      assert.equal(html.includes("Pulsa Actualizar"),whatsapp && !native);
      assert.equal(html.includes("Meta limita los envíos"),native && nativeLimited);
      form.pending={id:"request",expiresAt:"2030-05-01"};
      const active=render();
      assert.match(active,/Cancelar solicitud/);
      assert.match(active,whatsapp ? /Volver a preparar formulario/ : /Volver a pasar el enlace/);
      form.latest={id:"previous",submittedAt:"2026-12-19",address:{name:"Ejemplo",postalCode:"06000",city:"Centro"}};
      form.pending=null;
      const answered=render();
      assert.match(answered,/Usar datos/);
      assert.match(answered,/Pedir nuevos datos/);
      if(whatsapp) assert.doesNotMatch(html+active+answered,/enlace|form-web|envio\.html/i);
    }
  }
  const missing=formInfo({channel:"whatsapp",overview:{form:null}});
  assert.match(missing,/data-ship="form-link" disabled/);
  assert.match(missing,/Pulsa Actualizar/);
  assert.doesNotMatch(missing,/enlace|form-web|envio\.html/i);
});

test("Tras un fallo de Meta se conserva la solicitud para reintentar solo como formulario de WhatsApp",async()=>{
  const token="a".repeat(64);
  const pending={id:"request",expiresAt:new Date(Date.now()+10000).toISOString()};
  const sent=[];
  const s={channel:"whatsapp",conversationId:"chat",overview:{form:{nativeAvailable:true}},
    api:async()=>({token,pending,nativeAvailable:false})};
  const stage=stageFixture(s,sent);
  await assert.rejects(stage(s), /ya no está disponible.*Actualizar/);
  s.api=async()=>({token,pending});
  await assert.rejects(stage(s), /ya no está disponible.*Actualizar/);
  assert.deepEqual(sent,[]);
  assert.equal(s.overview.form.pending.id,pending.id);
  s.api=async()=>({token,pending,nativeAvailable:true,nativeLimited:true});
  await stage(s);
  assert.equal(sent.length,1);
  assert.equal(sent[0].shippingFlow.token,token);
  assert.equal(sent[0].shippingFlow.id,pending.id);
  assert.equal(sent[0].text,undefined);
  assert.equal(s.overview.form.nativeLimited,true);
});

test("La solicitud web sigue disponible para Messenger e Instagram y nunca para un canal desconocido",async()=>{
  const token="a".repeat(64),pending={id:"request",expiresAt:new Date(Date.now()+10000).toISOString()};
  for(const channel of ["messenger","instagram",undefined]){
    const sent=[];
    const s={channel,conversationId:"chat",overview:{form:{}},api:async()=>({token,pending,nativeAvailable:true})};
    const stage=stageFixture(s,sent);
    if (!channel) {
      await assert.rejects(stage(s),/canal/);
      assert.equal(sent.length,0);
    } else {
      await stage(s);
      assert.equal(sent.length,1);
      assert.ok(sent[0].text.endsWith("envio.html#"+token));
      assert.equal(sent[0].shippingFlow,undefined);
    }
  }
});

function fixture(channel = "whatsapp") {
  const frames = [], received = [], requests = [], messages = [], notices = [], downloads = [];
  const chat = {id:"chat",name:"Ejemplo",phone:"5500000000",contactId:"contact",businessAccountId:"cuenta",channel};
  let callbacks, context, visible = false, busy = false, focused = false, printed = 0, cleaned = false;
  let printPages = [], renderCalls = [], forwarding = false, otherModal = false;
  const dialog = { addEventListener() {}, removeEventListener() {} };
  const ctx = {
    API_BASE:"https://crm.test", accessRole:"ads", panelCode:"panel-simulado", serverAvailable:true, remoteSession:1,
    window:{BormexShipping:{create: options => {
      callbacks = options;
      return {open: value => { context = value; visible = true; }};
    }}},
    document:{
      baseURI:"https://crm.test/",
      body:{append(){}},
      querySelector(selector) {
        if (selector === "#messageThread.is-forwarding") return forwarding ? {} : null;
        if (selector === "dialog[open]:not(#shippingDialog)") return otherModal ? dialog : null;
        return visible && selector === "#shippingDialog[open]" ? dialog : null;
      },
      querySelectorAll: () => [],
      getElementById: id => {
        assert.equal(id,"replyForm");
        return {elements:{text:{focus(){focused = true;}}}};
      },
      createElement(type) {
        if (type === "a") return {click(){downloads.push(this.download);}, remove(){}};
        assert.equal(type,"iframe");
        return {setAttribute(){},style:{},remove(){cleaned = true;},
          contentWindow:{print(){ printed++; }, addEventListener(){}},
          contentDocument:{
            createElement: () => ({style:{}}), head:{append(){}},body:{append(canvas){ printPages.push(canvas); }},
          },
        };
      },
    },
    pdfjs:{GlobalWorkerOptions:{},getDocument:() => ({
      promise:Promise.resolve({numPages:2,getPage:async number => ({
        getViewport:({scale}) => ({width:288*scale,height:432*scale}),cleanup(){},
        render({intent,canvas}) {renderCalls.push([number,intent,canvas.width]);return {promise:Promise.resolve()};},
      })}),
      async destroy(){},
    })},
    URL, URLSearchParams, File, Blob, btoa, setTimeout:()=>1, clearTimeout(){},
    requestAnimationFrame:fn=>frames.push(fn),
    getActiveView:()=>"crm", getActiveConversation:()=>chat, getConversationDisplayName:c=>c.name,
    chatComposer:{
      canForwardTo:id=>!busy && id===chat.id,
      prepareForward(id,data){received.push({id,...data});busy=true;return true;},
    },
    validateMediaUpload:()=>"", toast:message=>notices.push(message), conversationMessageState:new Map(),
    messageTools:{history:()=>messages, isHidden:m=>m.deleted || m.type==="revoke" || m.removed},
    inboxSearch:{contextRows:()=>[]},
    fetch:async (url,options)=>{requests.push({url,options});return pdfResponse();},
    api:async () => assert.fail("Solicitud inesperada al CRM"),
  };
  runInNewContext(section,ctx);
  ctx.openShipping();
  return {ctx,callbacks,chat,received,requests,messages,notices,downloads,printPages,renderCalls,
    startForwarding(){forwarding=true;}, showOtherDialog(){otherModal=true;},
    get context(){return context;}, get focused(){return focused;}, get printed(){return printed;},
    get cleaned(){return cleaned;}, busy(){busy=true;}, close(){visible=false;}, nextFrame(){frames.splice(0).forEach(fn=>fn());}};
}

test("La propuesta queda enfocada en el chat de Guías, sin cerrar la guía ni enviar",async()=>{
  const s = fixture();
  await s.callbacks.share("chat",{text:"Propuesta de prueba"},valid);
  assert.equal(s.received.length,1);
  assert.equal(s.received[0].id,"chat");
  assert.equal(s.received[0].text,"Propuesta de prueba");
  assert.equal(s.received[0].files.length,0);
  assert.equal(s.requests.length,0);
  assert.equal(s.focused,false);
  s.nextFrame();
  assert.equal(s.focused,true);
  s.close();
  await assert.rejects(s.callbacks.share("chat",{text:"Otro"},valid),/sesión/);
});

test("Una solicitud nativa nunca pasa al editor de texto cuando falta soporte, cambia de cliente o usa otro canal",async()=>{
  const fields={shippingFlow:{id:"pending",token:"b".repeat(64),expiresAt:"2035-05-05T00:00Z"}};
  for(const channel of ["whatsapp","messenger","instagram"]){
    const s=fixture(channel);
    await assert.rejects(s.callbacks.share("chat",fields,valid),/formulario/);
    const native=[];
    s.ctx.chatComposer.prepareShippingFlow=(id,flow)=>{native.push({id,flow});return true;};
    if(channel==="whatsapp"){
      await s.callbacks.share("chat",fields,valid);
      assert.deepEqual(native,[{id:"chat",flow:fields.shippingFlow}]);
      s.nextFrame();
      assert.equal(s.focused,true);
      assert.deepEqual(s.notices,[]);
    } else {
      await assert.rejects(s.callbacks.share("chat",fields,valid),/formulario/);
      assert.deepEqual(native,[]);
    }
    s.chat.contactId="otro";
    await assert.rejects(s.callbacks.share("chat",fields,valid),/sesión/);
    assert.deepEqual(s.received,[]);
    assert.deepEqual(s.requests,[]);
  }
});

test("No mueve el foco si se abre un visor encima de Guías",async()=>{
  const s = fixture();
  await s.callbacks.share("chat",{text:"Cotización"},valid);
  s.showOtherDialog();
  s.nextFrame();
  assert.equal(s.focused,false);
  assert.equal(s.received.length,1);
});

test("El reenvío bloquea la preparación de propuestas y PDF, incluso si empieza durante la descarga",async()=>{
  const s = fixture();
  s.ctx.fetch=async()=>{s.startForwarding();return pdfResponse();};
  await assert.rejects(s.callbacks.share("chat",label,valid),/selección/);
  await assert.rejects(s.callbacks.share("chat",{text:"Propuesta"},valid),/selección/);
  assert.equal(s.received.length,0);
});

for (const channel of ["whatsapp","messenger"]) {
  test("La guía conserva el archivo y el rastreo en " + channel,async()=>{
    const s = fixture(channel);
    await s.callbacks.share("chat",label,valid);
    assert.equal(s.requests.length,1);
    const [{url,options}] = s.requests;
    assert.equal(url,"https://crm.test/api/shipping");
    assert.equal(options.method,"POST");
    assert.equal(options.cache,"no-store");
    assert.equal(options.redirect,"error");
    assert.ok(options.headers.authorization.startsWith("Basic "));
    assert.deepEqual(JSON.parse(options.body),{action:"label",conversationId:"chat",id:"guia-1"});
    const [{files,text}] = s.received;
    assert.equal(files.length,1);
    assert.equal(files[0].type,"application/pdf");
    assert.equal(files[0].name,"Guia-001234.pdf");
    assert.equal(await files[0].text(),pdf);
    assert.match(text,/001234/);
    await assert.rejects(s.callbacks.share("chat",label,valid),/borrador/);
    assert.equal(s.requests.length,1);
  });
}

test("Instagram prepara únicamente rastreo, avisa y no descarga el PDF",async()=>{
  const s = fixture("instagram");
  await assert.rejects(s.callbacks.share("chat",{labelId:"guia-1"},valid),/rastreo/);
  let checked = false;
  s.ctx.fetch=async(url,options)=>{
    const body=JSON.parse(options.body);
    assert.equal(body.trackingOnly,true);
    assert.equal(body.id,label.labelId);
    checked=true;
    return Response.json({tracking:label.tracking});
  };
  await s.callbacks.share("chat",{...label,text:"Adjunto PDF"},valid);
  assert.equal(checked,true);
  s.nextFrame();
  assert.match(s.received[0].text,/001234/);
  assert.doesNotMatch(s.received[0].text,/PDF/);
  assert.equal(s.received[0].files.length,0);
  assert.match(s.notices[0],/Instagram no admite PDF/);
  assert.equal(s.requests.length,0);
});

test("El bloqueo del compositor impide sustituir texto, adjuntos o citas incluso durante la descarga",async()=>{
  const s = fixture();
  s.ctx.fetch=async()=>{s.busy();return pdfResponse();};
  await assert.rejects(s.callbacks.share("chat",label,valid),/borrador/);
  await assert.rejects(s.callbacks.share("chat",{text:"Más"},valid),/borrador/);
  assert.equal(s.received.length,0);
});

for (const [name,change] of [
  ["cambio de chat",s=>s.chat.id="otro"], ["cambio de identidad",s=>s.chat.contactId="otro"],
  ["cambio de canal",s=>s.chat.channel="messenger"], ["cambio de cuenta",s=>s.chat.businessAccountId="otra"],
  ["cambio de rol",s=>s.ctx.accessRole="sales"], ["fin de sesión",s=>s.ctx.remoteSession++],
  ["cierre del diálogo",s=>s.close()], ["reapertura en el mismo chat",s=>s.ctx.openShipping()],
  ["operación invalidada",s=>s.cancel=true],
]) {
  test("Descarta el PDF al detectar " + name,async()=>{
    const s = fixture();
    s.ctx.fetch=async()=>{change(s);return pdfResponse();};
    await assert.rejects(s.callbacks.share("chat",label,()=>!s.cancel),/sesión/);
    assert.equal(s.received.length,0);
    assert.equal(s.downloads.length,0);
  });
}

test("Rechaza una guía ajena antes de solicitarla y descarta respuestas HTML",async()=>{
  const s = fixture();
  await assert.rejects(s.callbacks.share("otro",label,valid),/sesión/);
  assert.equal(s.requests.length,0);
  s.ctx.fetch=async()=>new Response("<html>enlace privado</html>",{headers:{"content-type":"application/pdf"}});
  await assert.rejects(s.callbacks.share("chat",label,valid),/no es válido/);
  assert.equal(s.received.length,0);
});

test("La descarga privada y la impresión comprueban el diálogo después de la descarga",async()=>{
  const s = fixture();
  await s.callbacks.download("chat",label.labelId,valid);
  assert.deepEqual(s.downloads,["Guia-guia-1.pdf"]);
  s.ctx.fetch=async()=>{s.close();return pdfResponse();};
  await assert.rejects(s.callbacks.print("chat",label.labelId,valid),/sesión/);
  assert.equal(s.printed,0);
});

test("Imprime todas las páginas en un documento aparte con las medidas originales",async()=>{
  const s = fixture();
  s.ctx.requestAnimationFrame=callback=>callback();
  await s.callbacks.print("chat",label.labelId,valid);
  assert.equal(s.printed,1);
  assert.equal(s.printPages.length,2);
  assert.deepEqual(s.renderCalls,[[1,"print",1152],[2,"print",1152]]);
  assert.deepEqual(s.printPages[0].style,{width:"288pt",height:"432pt"});
  assert.equal(s.received.length,0);
  assert.equal(s.requests.length,1);
});

test("Ante un PDF ilegible ofrece descargarlo y evita abrir una impresión en blanco",async()=>{
  const s = fixture();
  s.ctx.pdfjs.getDocument=()=>{throw Error("error del visor");};
  await assert.rejects(s.callbacks.print("chat",label.labelId,valid),/Descargar PDF/);
  assert.equal(s.printed,0);
  assert.equal(s.cleaned,true);
});

test("Historial de sólo lectura por fecha e ID, sin mezclar chats, ocultos o mensajes salientes",async()=>{
  const s = fixture();
  s.messages.push(row("m2"),row("m3",{deleted:true}),row("m4",{removed:true}),
    row("m5",{direction:"outbound"}),row("m6",{channel:"instagram"}),row("m7",{type:"revoke"}));
  s.ctx.openShipping();
  const {context} = s;
  assert.equal(context.channel,"whatsapp");
  assert.deepEqual(Array.from(context.messages,m=>[m.id,m.type]),[["m2","text"]]);
  const before = "2026-12-18T18:00:00.000Z";
  const meta = {loaded:true,hasMore:true,nextBefore:before,nextBeforeId:"m2"};
  s.ctx.conversationMessageState.set("chat",meta);
  const calls = [];
  s.ctx.api=async (path,options)=>{
    const url = new URL(path,s.ctx.API_BASE);
    assert.equal(url.pathname,"/api/conversations/chat/messages");
    assert.equal(options.cache,"no-store");
    assert.equal(options.redirect,"error");
    calls.push([url.searchParams.get("before"),url.searchParams.get("beforeId")]);
    return calls.length === 1 ?
      {conversationId:"chat",messages:[row("m1"),row("m2"),row("m3"),row("otro",{conversationId:"otro"})],
        hasMore:true,nextBefore:before,nextBeforeId:"m1"} :
      {conversationId:"chat",messages:[row("m0")],hasMore:false};
  };
  const history = await context.history(valid);
  assert.deepEqual(Array.from(history,m=>m.id),["m0","m1","m2"]);
  assert.deepEqual(calls,[[before,"m2"],[before,"m1"]]);
  assert.equal(meta.nextBeforeId,"m2");
  assert.equal(s.messages.length,6);
  await context.history(valid);
  assert.equal(calls.length,2);
});

test("El historial descarta páginas de otro chat o una respuesta posterior al cierre",async()=>{
  const s = fixture();
  s.ctx.api=async()=>({conversationId:"otro",messages:[row("m1")]});
  await assert.rejects(s.context.history(valid),/historial/);
  s.ctx.api=async()=>{s.close();return {conversationId:"chat",messages:[row("m1")]};};
  await assert.rejects(s.context.history(valid),/sesión/);
});

test("Las direcciones de la búsqueda antigua se pueden elegir sin rellenar ni duplicar el historial",()=>{
  const s = fixture();
  s.ctx.inboxSearch.contextRows = id => {
    assert.equal(id,"chat");
    return [row("m1"),row("m2"),row("m3"),row("m4",{conversationId:"otro"}),
      row("m5",{channel:"instagram"}),row("m6",{direction:"outbound"}),row("m7",{removed:true})];
  };
  s.messages.push(row("m2",{text:"Versión reciente"}),row("m3",{deleted:true}));
  s.ctx.openShipping();
  assert.deepEqual(Array.from(s.context.messages,m=>[m.id,m.text,m.manualOnly]),
    [["m1","Texto m1",true],["m2","Versión reciente",false]]);
  assert.equal(s.messages.length,2);
});

test("Bloquea la impresión, la descarga, el PDF y el rastreo ante un reembolso con la ventana abierta",async()=>{
  for (const channel of ["whatsapp","instagram","messenger"]) {
    const s=fixture(channel);
    s.ctx.fetch=async()=>Response.json({error:"Guía reembolsada.",unavailable:true},{status:409});
    for (const operation of ["share","download","print"]) {
      await assert.rejects(s.callbacks[operation]("chat",operation==="share"?label:label.labelId,valid),
        error=>error.unavailableLabel===label.labelId && /reembolsada/.test(error.message));
    }
    assert.equal(s.received.length+s.downloads.length+s.printPages.length,0);
  }
});

test("No prepara un rastreo distinto al que confirma Skydropx",async()=>{
  const s=fixture("instagram");
  s.ctx.fetch=async()=>Response.json({tracking:"otro"});
  await assert.rejects(s.callbacks.share("chat",label,valid),/Cambió el número/);
  assert.equal(s.received.length,0);
});
