// The panel only changes shared flags. Opening a chat never sends a message.
window.crmSeguimiento = (() => {
  "use strict";
  const byId = id => document.getElementById(id);
  const bell = byId("seguimientoOpen"), count = byId("seguimientoCount");
  const dialog = byId("seguimientoDialog"), list = byId("sgList"), status = byId("sgStatus");
  const tabs = [...dialog.querySelectorAll("[data-sg-tab]")];
  const money = new Intl.NumberFormat("es-MX", { style:"currency",currency:"MXN",maximumFractionDigits:2,minimumFractionDigits:0 });
  const calendar = new Intl.DateTimeFormat("es-MX",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
  const clock = new Intl.DateTimeFormat("en-GB",{timeZone:"America/Mexico_City",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const groups = [
    ["quote10","Cotizaciones con más de 10 días","Último seguimiento"],
    ["quote3","Cotizaciones que cumplen 3 días",""],
    ["months3","Hace exactamente 3 meses","Sin otro pedido"],
    ["year1","Hace exactamente 1 año","Sin otro pedido"],
  ];
  let api, resolveChat, openChat, esc, page, active = false, done = false;
  let serial = 0, timer, current, writing = false, previousScroll = 0;
  const date = s => /^\d{4}-\d\d-\d\d$/.test(s || "") ? calendar.format(new Date(s + "T12:00Z")) : "";
  function notice(text="", error=false) {
    status.classList.toggle("sg-error",error);
    status.textContent = text;
  }
  function badge(total) {
    if (!Number.isInteger(total) || total<0) throw new Error();
    count.textContent = total>99 ? "99+" : String(total);
    count.hidden = !total;
    const label = "Seguimiento · "+total+" pendientes";
    bell.title = label;
    bell.setAttribute("aria-label",label);
  }
  function schedule() {
    clearTimeout(timer);
    if (!active || document.hidden) return;
    const [h,m,s] = clock.format(new Date()).split(":").map(Number);
    const untilNine = (9-h)*3600-m*60-s;
    timer = setTimeout(()=>read(dialog.open,true), untilNine>0 && untilNine<90 ? (untilNine+1)*1000 : 90000);
  }
  function card(row) {
    const quote = row.kind.startsWith("quote");
    const info = [row.folio, (quote?"Cotizada ":"Envío ")+date(row.noteDate)];
    if (quote && row.days!=null) info.push(row.days+" días");
    if (row.due && row.due!==page.today) info.push("Aviso del "+date(row.due));
    const reply = row.reply ? '<div class="sg-reply"><b>Última respuesta '+esc(date(row.replyDate))+'</b> '+esc(row.reply)+'</div>' : "";
    return `<article data-sg-id="${esc(row.id)}">
      <div class="sg-identity"><strong dir="auto">${esc(row.name || "Sin nombre")}</strong><span>${esc(row.phone || "Sin teléfono")}</span></div>
      <div class="sg-facts"><span>${esc(info.filter(Boolean).join(" · "))}</span>${quote && row.amount!=null ? "<strong>"+money.format(row.amount)+"</strong>" : ""}</div>
      ${row.products ? "<p>"+esc(row.products)+"</p>" : ""}
      ${row.guideDate ? '<p class="sg-guide">Guía del '+esc(date(row.guideDate))+"</p>" : ""}
      ${reply}
      <div class="sg-actions">
        ${row.chatId ? '<button type="button" data-sg-chat>Abrir chat</button>' : '<small>Sin chat vinculado</small>'}
        <button type="button" data-sg-field="sent" role="checkbox" aria-checked="${row.sent}"><span aria-hidden="true">${row.sent?"✓":""}</span>Mensaje enviado</button>
        <button type="button" data-sg-field="done">${row.done?"Reabrir":"Atendido"}</button>
      </div>
    </article>`;
  }
  function pendientes66(){
    if(done)return "";
    if(!Array.isArray(page.consultas))return '<p role="status">No se pudieron consultar los pendientes del bot. Actualiza Seguimiento.</p>';
    return [["prometida","El equipo debe confirmar"],["sin_respuesta","Sin respuesta"],["pase","En Posibles Ventas"],["respondida","Ya respondió el bot"]].map(([clase,label])=>{
      const filas=page.consultas.filter(x=>x.clase===clase);
      if(!filas.length)return "";
      const html=filas.map(row=>`<article data-sg-id="${esc(row.id)}"><div class="sg-identity"><strong dir="auto">${esc(row.nombre||"Sin nombre")}</strong><span>${esc(row.chatId.split("_")[0])}</span></div>
          <div class="sg-actions"><button type="button" data-sg-chat>Abrir chat</button></div></article>`).join("");
      return `<details class="sg-group" data-clase="${clase}"><summary style="cursor:pointer;font-weight:650">${label} · ${filas.length}</summary>${html}</details>`;
    }).join("");
  }
  function render() {
    if (!page || !dialog.open) return;
    for (const button of tabs) {
      const isDone = button.dataset.sgTab==="done";
      button.setAttribute("aria-pressed",String(isDone===done));
      button.querySelector("span").textContent = page.items.filter(row=>row.done===isDone).length;
    }
    const dateLabel = page.lastRun ? "Corte del "+date(page.lastRun) : "Lunes a sábado";
    byId("sgWhen").textContent = dateLabel+" · 9:00 a. m. CDMX";
    const visible = page.items.filter(row=>row.done===done);
    const html = groups.map(([kind,label,sub])=>{
      const items = visible.filter(row=>row.kind===kind);
      const early = kind==="year1" && page.historyFrom && page.lastRun && page.historyFrom > String(Number(page.lastRun.slice(0,4))-1)+page.lastRun.slice(4);
      const total = kind.startsWith("quote") && items.length && items.every(x=>x.amount!=null) ?
        money.format(items.reduce((sum,x)=>sum+Number(x.amount),0)) : "";
      return `<section class="sg-group" data-sg-kind="${kind}">
        <div class="sg-heading"><h3>${label} <span>${items.length}</span></h3><b>${total}</b></div>
        ${items.length ? (sub ? '<small>'+sub+'</small>' : "")+items.map(card).join("") : '<small>'+(early ? "Historial disponible desde el "+date(page.historyFrom) : done ? "Sin avisos atendidos" : "Sin pendientes")+'</small>'}
      </section>`;
    }).join("");
    const oldScroll = list.scrollTop;
    const focused = document.activeElement;
    const key = focused?.closest("[data-sg-id]")?.dataset.sgId, field = focused?.dataset.sgField;
    const expandidos=[...list.querySelectorAll("details[open][data-clase]")].map(x=>x.dataset.clase);
    list.innerHTML = pendientes66()+html;
    for(const d of list.querySelectorAll("details[data-clase]"))if(expandidos.includes(d.dataset.clase))d.open=true;
    list.scrollTop = oldScroll;
    if (key && field) {
      const item = [...list.children].flatMap(group=>[...group.querySelectorAll("[data-sg-id]")]).find(el=>el.dataset.sgId===key);
      (item?.querySelector('[data-sg-field="'+field+'"]') || tabs[+done]).focus({preventScroll:true});
    }
  }
  function busy(value) {
    dialog.setAttribute("aria-busy",String(value));
    for (const b of dialog.querySelectorAll("[data-sg-field],[data-sg-chat],[data-sg-refresh]")) b.disabled=value;
  }
  async function read(full=false, quiet=false) {
    if (!active || writing) return;
    current?.abort();
    const id=++serial, request=current=new AbortController();
    const timeout=setTimeout(()=>request.abort(),25000);
    if (full && !quiet) notice("Actualizando…");
    try {
      const [next,extra]=await Promise.all([api(full?"":"?count=1",null,request.signal),
        full?api("?atencion=66",null,request.signal).catch(()=>null):null]);
      if(full&&Array.isArray(extra?.consultas))next.consultas=extra.consultas
        .filter(x=>/^(whatsapp|messenger|instagram)_\d{5,30}$/.test(x?.chatId))
        .map(x=>({...x,id:"consulta-"+x.chatId,consulta66:true}));
      if (id!==serial) return;
      if (full && (!Array.isArray(next.items) || next.items.some(row=>!groups.some(([kind])=>kind===row.kind)))) throw new Error();
      badge(next.pending);
      if (full && dialog.open) {
        const changed = JSON.stringify(page)!==JSON.stringify(next);
        page=next;
        if (changed || !quiet) render();
        notice();
      }
    } catch {
      if (id!==serial) return;
      if (full) notice("No se pudo actualizar el seguimiento. Vuelve a intentarlo.",true);
      else {
        count.textContent="!"; count.hidden=false;
        bell.title="Seguimiento sin actualizar"; bell.setAttribute("aria-label",bell.title);
      }
    } finally {
      clearTimeout(timeout);
      if (id===serial) schedule();
    }
  }
  function show() {
    if (!active || dialog.open) return;
    window.crmStages?.closePreview();
    dialog.showModal();
    if (page) { render(); list.scrollTop=previousScroll; }
    read(true);
  }
  async function act(button) {
    const key=button.closest("[data-sg-id]")?.dataset.sgId;
    const row=page?.items.find(r=>r.id===key)||page?.consultas?.find(r=>r.id===key);
    if(row?.consulta66&&!button.hasAttribute("data-sg-chat"))return;
    if (!row || writing || !active) return;
    current?.abort();
    const id=++serial, request=current=new AbortController();
    const timeout=setTimeout(()=>request.abort(),25000);
    writing=true; busy(true); notice();
    let refresh=false, obsolete=false;
    const field=button.dataset.sgField;
    try {
      if (button.hasAttribute("data-sg-chat")) {
        const chat=await resolveChat(row);
        if (id!==serial || !dialog.open) return;
        if (!chat || chat.id!==row.chatId) throw new Error();
        previousScroll=list.scrollTop;
        dialog.close();
        openChat(chat);
        return;
      }
      if (!["sent","done"].includes(field)) return;
      const result=await api("",{id:row.id,version:row.version,field,value:!row[field]},request.signal);
      if (id!==serial) return;
      if (field==="done" && row.done && result.id===row.id && result.obsolete===true) {
        refresh=obsolete=true;
        return;
      }
      if (result.id!==row.id || result[field]!==!row[field] || !Number.isInteger(result.version)) throw new Error();
      Object.assign(row,{version:result.version,sent:result.sent,done:result.done});
      page.pending=result.pending; badge(result.pending); render();
      notice(field==="done" ? row.done?"Aviso atendido. Puedes reabrirlo en Atendidos.":"Aviso devuelto a Pendientes." :
        row.sent?"Marcado como mensaje enviado.":"Marca de envío retirada.");
    } catch(error) {
      if (id!==serial) return;
      if (!field) notice("No se pudo verificar el chat de este cliente.",true);
      else if (error.status===409) refresh=true;
      else notice("No se confirmó el cambio. Actualiza para comprobar su estado.",true);
    } finally {
      clearTimeout(timeout);
      if (id===serial) {
        writing=false; busy(false); schedule();
        if (refresh) {
          await read(true);
          if (serial===id+1 && !status.classList.contains("sg-error")) notice(obsolete ? "Este aviso ya no aplica. Se conserva en Atendidos." : "El aviso cambió en otro dispositivo. Revisa su estado actualizado.");
        }
      }
    }
  }
  bell.addEventListener("click",show);
  dialog.addEventListener("keydown",event=>event.stopPropagation());
  dialog.addEventListener("close",()=>{
    previousScroll=list.scrollTop;
    if (location.hash==="#seguimiento") history.replaceState(history.state,"",location.pathname+location.search);
  });
  dialog.addEventListener("click",event=>{
    const button=event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-sg-close")) return dialog.close();
    if (button.hasAttribute("data-sg-refresh")) return read(true);
    if (writing) return;
    if (button.hasAttribute("data-sg-tab")) {
      done=button.dataset.sgTab==="done"; render(); list.scrollTop=0; return;
    }
    act(button);
  });
  const wake=()=>{ if (!document.hidden && active && !writing) read(dialog.open,true); };
  window.addEventListener("hashchange",()=>{ if (location.hash==="#seguimiento") show(); });
  document.addEventListener("visibilitychange",wake);
  window.addEventListener("online",wake);
  return {
    start(fetchData,findChat,goToChat,escape) {
      if (active) return;
      active=true; api=fetchData; resolveChat=findChat; openChat=goToChat; esc=escape;
      bell.hidden=false;
      if (location.hash==="#seguimiento") show();
      else read(false);
    },
    reset() {
      active=false; serial++; clearTimeout(timer); current?.abort();
      if (dialog.open) dialog.close();
      page=null; done=writing=false; previousScroll=0; busy(false); notice();
      list.replaceChildren(); bell.hidden=count.hidden=true; count.textContent="";
      bell.title="Seguimiento"; bell.setAttribute("aria-label",bell.title);
      for (const tab of tabs) {
        tab.setAttribute("aria-pressed",String(tab.dataset.sgTab==="pending"));
        tab.querySelector("span").textContent="";
      }
      byId("sgWhen").textContent="Lunes a sábado · 9:00 a. m. CDMX";
    },
  };
})();

// La ficha sólo vive en este diálogo privado del equipo. No participa en el
// buscador, el editor de mensajes, el historial ni los borradores del chat.
window.crmFicha59 = (() => {
  "use strict";
  const dialog = document.getElementById("datosNota59");
  if (!dialog) return;
  const body = dialog.querySelector("[data-ficha-contenido]");
  const refresh = dialog.querySelector("[data-ficha-refresh]");
  const date = new Intl.DateTimeFormat("es-MX",{
    day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit",timeZone:"America/Mexico_City"
  });
  const money = new Intl.NumberFormat("es-MX",{style:"currency",currency:"MXN"});
  const canales = {whatsapp:"WhatsApp",instagram:"Instagram",messenger:"Messenger"};
  const producto = {llavero:"Llaveros 3D",iman:"Imanes bordados",pin:"Pines de resina"};
  let api, selected, ticket, pending, next, expiry, version = 0;

  function element(tag,value) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    return node;
  }
  function entry(target,name,value) {
    const row=element("div");
    row.className="ficha-par";
    row.append(element("dt",name),element("dd",value));
    target.append(row);
  }
  function show(x) {
    const fragment=document.createDocumentFragment();
    const main=element("section"), contact=element("dl");
    main.append(element("small",canales[x.canal]+" · "+date.format(new Date(x.fecha))+" CDMX"));
    if(x.posteriores===true){
      const aviso=element("p","Hay mensajes posteriores al pedido. Confirma los últimos cambios en el chat antes de hacer la nota.");
      aviso.setAttribute("role","status");aviso.style.fontWeight="600";main.append(aviso);
    }
    entry(contact,"A nombre de",x.titular);
    entry(contact,"Teléfono",x.contacto);
    main.append(contact);fragment.append(main);
    x.lineas.forEach((l,i)=>{
      const section=element("section"),details=element("dl");
      section.append(element("h3",(x.lineas.length>1?(i+1)+". ":"")+producto[l.p]));
      entry(details,"Piezas",l.n+" × "+money.format(l.unitario)+" = "+money.format(l.importe));
      l.disenos.forEach((d,j)=>{
        const referencia=[d.referencia,d.foto?"Foto en el chat":""].filter(Boolean).join(" · ");
        entry(details,l.disenos.length===1?"Diseño":"Diseño "+(j+1),d.cantidad+" pzas. · "+referencia);
      });
      if(l.placa){
        const p=l.placa;
        if(p.aplica){
          entry(details,"Texto de plaquita",p.texto);
          if(p.texto2)entry(details,"Segundo texto",p.texto2);
          entry(details,"Color de plaquita",p.color);
          entry(details,"Color de texto",p.colorTexto);
        }else entry(details,"Plaquita","Sin plaquita");
      }
      entry(details,"Empaque",l.empaque);
      if(l.exhibidor){
        const {plano,mesa}=l.exhibidor;
        entry(details,"Exhibidores",plano||mesa?["Plano · "+plano,"De mesa · "+mesa].join(" / "):"Sin exhibidor");
      }
      if(l.observaciones.length)entry(details,"Indicaciones",l.observaciones.join("\n"));
      section.append(details);fragment.append(section);
    });
    const totals=element("section"), summary=element("dl");
    if(x.iva!=null){
      entry(summary,"Subtotal",money.format(x.subtotal));
      entry(summary,"IVA",money.format(x.iva));
    }
    entry(summary,x.iva==null?"Antes de IVA":"Total con IVA",money.format(x.total)+" MXN");
    totals.className="ficha-total";
    totals.append(summary,element("small","Envío aparte. Verifica los datos antes de emitir la nota."));
    fragment.append(totals);
    body.replaceChildren(fragment);
  }
  function clear() {
    version++;
    clearTimeout(next);clearTimeout(expiry);
    pending?.abort();pending=null;ticket=null;
    body.replaceChildren();refresh.disabled=false;
  }
  function reset() { clear(); if(dialog.open)dialog.close(); }
  function same(now) {
    return now&&ticket&&now.chatId===ticket.chatId&&now.canal===ticket.canal&&
      now.lastAt===ticket.lastAt&&now.session===ticket.session;
  }
  function sync(){
    const now=selected?.();
    if(ticket&&!same(now)){
      if(dialog.open&&now&&now.chatId===ticket.chatId&&now.canal===ticket.canal&&now.session===ticket.session){
        ticket.lastAt=now.lastAt;ticket.fecha=null;load();
      }else reset();
    }
    document.querySelectorAll("[data-ver-nota59]").forEach(button=>{button.hidden=!now;});
  }
  async function load(quiet=false){
    if(!dialog.open||!same(selected()))return reset();
    const stamp=++version, control=new AbortController();
    pending?.abort();pending=control;
    clearTimeout(next);refresh.disabled=true;
    if(!quiet)body.textContent="Consultando el pedido…";
    const limit=setTimeout(()=>control.abort(),12000);
    try{
      const {chatId,canal}=ticket;
      const result=await api("?ficha=59",{chatId,canal},control.signal);
      if(stamp!==version||!dialog.open)return;
      if(!same(selected()))return reset();
      const ficha=result?.ficha;
      if(ficha?.version!==59||ficha.canal!==canal||!ficha.lineas?.length)throw Error("ficha");
      if(!quiet||ticket.fecha!==ficha.fecha||ticket.posteriores!==ficha.posteriores)show(ficha);
      ticket.posteriores=ficha.posteriores;
      ticket.fecha=ficha.fecha;
      next=setTimeout(()=>load(true),30000);
    }catch(err){
      if(stamp!==version||!dialog.open)return;
      if(!same(selected())||[401,403].includes(err.status))return reset();
      body.textContent=err.status===404?
        "No hay una ficha vigente. Revisa la conversación por si llegó un cambio o el equipo tomó el pedido directamente.":
        "No pudimos comprobar el pedido. Actualiza para volver a intentarlo.";
    }finally{
      clearTimeout(limit);
      if(stamp===version){refresh.disabled=false;pending=null;}
    }
  }
  document.addEventListener("click",event=>{
    const button=event.target.closest?.("[data-ver-nota59]");
    if(!button||button.hidden||dialog.open)return;
    const now=selected?.();if(!now)return;
    const menu=button.closest("details");if(menu)menu.open=false;
    clear();ticket=now;
    dialog.showModal();
    expiry=setTimeout(reset,5*60*1000);
    load();
  });
  refresh.addEventListener("click",()=>load());
  dialog.querySelector("[data-ficha-close]").addEventListener("click",reset);
  dialog.addEventListener("close",()=>{if(!dialog.open)clear()});
  window.addEventListener("pagehide",reset);
  return {start(fn,fnChat){api=fn;selected=fnChat;},sync,reset};
})();
