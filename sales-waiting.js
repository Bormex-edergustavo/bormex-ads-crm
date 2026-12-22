window.crmSalesWaiting = (function createSalesWaiting(){
  // One read of the existing board. No requests, stored text, composer operations or writes.
  const button=document.getElementById("salesWaiting");
  const advice=document.getElementById("salesAdvice");
  const dialog=document.getElementById("salesWaitingDialog");
  const title=document.getElementById("salesWaitingTitle");
  const content=dialog.querySelector("[data-wait-content]");
  const shortDate=new Intl.DateTimeFormat("es-MX",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"America/Mexico_City"});
  const queue=new Map();
  let boardRef, heading="", active="", detail="", stale=false, timer, lastBody="";
  const categories={humano:"Pide asesor",nota:"Revisar pedido",pago:"Revisión de pago",comprobante:"Revisar comprobante"};
  const delivery=/^(?:no_entregado|rechazo|acuse_pendiente|registro_tras_envio|antes_de_envio|configuracion_envio|entrega)$/;
  function context(row) {
    const p=row.pedido;
    if(!p||!["Llaveros 3D","Pines de Resina","Imanes Bordados"].includes(p.producto))return "";
    const qty=(n,unit)=>Number.isSafeInteger(n)&&n>0&&n<100000?n+" "+unit:"";
    return [p.producto,qty(p.piezas,"piezas"),qty(p.modelos,p.modelos===1?"diseño":"diseños"),
      row.precioEnviado===true?"Precio enviado":""].filter(Boolean).join(" · ");
  }
  function topic(row) {
    if(row.revision===true&&!delivery.test(row.reason))return "Revisar respuesta";
    if (delivery.test(row.reason)) return "Revisar entrega";
    if (Object.hasOwn(categories,row.reason)) return categories[row.reason];
    const text=normalizeInboxSearch(messageTools.lastText(row.chat));
    if (/\b(pedido|nota|comprar|quiero pedir)\b/.test(text)) return "Pedido";
    if (/\b(cotiza\w*|precios?|costos?|cuanto\w*|paquetes?)\b/.test(text)) return "Cotización";
    if (/\b(previa|disenos?|logo|logotipo)\b/.test(text)) return "Diseño";
    return "Consulta";
  }
  function wait(row, now) {
    const minutes=Math.max(0,Math.floor((now-Date.parse(row.since))/60000));
    const hours=Math.floor(minutes/60);
    const label=hours>=24 ? `${Math.floor(hours/24)} d ${hours%24} h` :
      hours ? `${hours} h ${minutes%60} min` : minutes ? `${minutes} min` : "<1 min";
    const level=minutes>=15 ? 2 : minutes>=5 ? 1 : 0;
    const reason=topic(row);
    // Urgency first. Within each band bring human requests, repeated messages
    // and time-sensitive quotes to the front, then oldest first.
    const priority=Object.hasOwn(categories,row.reason)||delivery.test(row.reason) ? 3 :
      row.inbound>1 ? 2 : ["Cotización","Pedido"].includes(reason) ? 1 : 0;
    return {row,label,level,priority,reason};
  }
  function ranked(now) {
    return [...queue.values()].map(row=>wait(row,now)).sort((a,b)=>
      b.level-a.level || b.priority-a.priority || Date.parse(a.row.since)-Date.parse(b.row.since));
  }
  function preview(row) {
    if(row.revision===true&&!delivery.test(row.reason))return ["Respuesta por verificar","Compruebe las partes que sí se enviaron y la última solicitud antes de responder. No repita los archivos.",""];
    if (delivery.test(row.reason)) return ["Entrega por verificar","Revise los acuses y los adjuntos en el hilo antes de contestar. Evite duplicar mensajes.",""];
    const messages=messageTools.history(row.chat.id)
      .filter(m=>m.conversationId===row.chat.id && m.direction==="inbound" && !m.reaction && m.type!=="reaction"
        && !messageTools.isHidden(m) && Date.parse(m.at)>=Date.parse(row.since))
      .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
    if (messages.length!==row.inbound || Date.parse(messages.at(-1)?.at)!==Date.parse(row.latestAt)) {
      return ["Consulta pendiente","Compruebe los mensajes más recientes del chat antes de responder.",""];
    }
    const text=normalizeInboxSearch(messages.map(m=>m.text||"").join(" "));
    const media=messages.some(m=>m.attachments?.length || ["image","document","video","sticker","audio"].includes(m.type));
    if (/\b(no (me )?(escrib\w+|contact\w+)|no (me )?(envien|manden) (mas|mensajes|nada)|dar de baja|stop)\b/.test(text)) {
      return ["Revisar solicitud de baja","Confirme la preferencia de contacto antes de continuar.",""];
    }
    if (["pago","comprobante"].includes(row.reason) || /\b(pago|pague|comprobante|clabe|banco|cuenta|deposit\w+|anticipo|transfer\w+)\b/.test(text)) {
      return ["Revisión por el equipo","Revise el chat y los comprobantes de forma manual. Este aviso no confirma un pago.",""];
    }
    const products=[];
    if (/\bllaveros?\b/.test(text)) products.push("llaveros");
    if (/\biman(es)?\b/.test(text)) products.push("imanes");
    if (/\bpin(es)?\b/.test(text)) products.push("pines");
    const quantities=[...new Set([...text.matchAll(/\b([1-9]\d{1,3})\s*(?:piezas?|pzas?\.?|llaveros?|iman(?:es)?|pin(?:es)?)\b/g)].map(match=>match[1]))];
    const product=products.join(" · ");
    const amount=quantities.length===1 && products.length<=1 ? `${quantities[0]} piezas` : "";
    const summary=[product,amount,media?"Con adjunto":""].filter(Boolean).join(" · ");
    const line=products.length===1?" de "+product:"";
    const brief=[topic(row),summary].filter(Boolean).join(" · ");
    const check=media?"Revise los archivos adjuntos antes de confirmar características o plazos.":"Compruebe en el hilo los datos que el cliente ya proporcionó.";
    if (row.reason==="humano" || /\b(llamame|asesor|vendedor|persona)\b/.test(text))
      return [brief,"Revise si pidió una llamada o atención por mensaje.","Con mucho gusto. Le atiendo personalmente por aquí."];
    if (row.reason==="nota" || /\b(nota|pedido|ordenar)\b/.test(text))
      return [brief,"Revise los modelos, las cantidades y el paquete. Una persona debe preparar la nota.","Con mucho gusto. Permítame revisar los detalles de su pedido"+line+" para confirmar el total con usted."];
    if (/\b(envios?|paqueteria|entrega|codigo postal)\b/.test(text))
      return [brief,"Revise el destino y la cobertura en Guías antes de confirmar costos o fechas.","Con gusto reviso las opciones de envío para su pedido"+line+"."];
    if (/\b(horario|abierto|cierran|abren)\b/.test(text))
      return [brief,"Verifique el horario antes de coordinar la visita.","Con gusto le confirmo el horario. ¿Para qué día le gustaría visitarnos?"];
    if (/\b(precios?|costos?|cuanto\w*|cotiza\w*|paquetes?)\b/.test(text)) {
      const follow=products.length>1 ? "Permítame desglosar los precios por producto." :
        !products.length || amount || /\d/.test(text) ? "Permítame revisar los paquetes que le convienen." : "¿Cuántas piezas necesita?";
      return [brief,check,"Con mucho gusto le ayudo con la cotización"+line+". "+follow];
    }
    if (/\b(diseno\w*|logo\w*|previa|foto\w*)\b/.test(text) || media)
      return [brief,check,"Con mucho gusto. Permítame revisar los detalles de su solicitud"+line+" para proponerle una opción."];
    return [brief,check,"Con mucho gusto le atiendo. Permítame revisar su consulta"+line+"."];
  }
  function notice(el,level,main,sub) {
    el.hidden=false;
    el.dataset.urgency=String(level);
    const head=el.querySelector("strong"), info=el.querySelector("small");
    if (head.textContent!==main) head.textContent=main;
    if (info.textContent!==sub) info.textContent=sub;
  }
  const duration=["En espera","Aviso","Escalar"];
  function showList(rows) {
    title.textContent=heading;
    const intro=stale?"No se pudo actualizar la lista. Verifique el chat antes de responder.":"Casos del bot de los últimos 7 días. Aviso a los 5 min y prioridad alta a los 15. Leer el chat mantiene el aviso.";
    return `<p>${intro}</p><div class="sales-wait-list">`+rows.map(({row,label,level,reason})=>{
      const chat=row.chat;
      const channel=getChannelLabel(chat.channel);
      const repeat=row.inbound>1?` · ${row.inbound} mensajes`:"";
      return `<button type="button" data-wait-id="${escapeHtml(chat.id)}" data-urgency="${level}">
        <span><strong>${escapeHtml(getConversationDisplayName(chat)||"Contacto")}</strong>
        ${row.stageName!==heading?`<small>${escapeHtml(row.stageName)}</small>`:""}
        ${context(row)?`<small>${escapeHtml(context(row))}</small>`:""}
        <small>${escapeHtml(channel)} · ${escapeHtml(reason)}${repeat}</small></span>
        <span><b>${duration[level]}</b><small>${escapeHtml(label)}</small></span>
      </button>`;
    }).join("")+`</div>`;
  }
  function showAdvice(row) {
    title.textContent=getConversationDisplayName(row.chat)||"Conversación";
    const [summary,check,suggestion]=preview(row);
    const since=shortDate.format(new Date(row.since));
    return `<p>${escapeHtml(getChannelLabel(row.chat.channel))} · En espera desde ${escapeHtml(since)} (CDMX)</p>
      <section class="sales-advice-card"><strong>${escapeHtml(summary)}</strong>
        ${!stale&&context(row)?`<p>Última referencia del bot · ${escapeHtml(context(row))}</p><p>Confirme las cantidades y los cambios en el chat antes de hacer la nota.</p>`:""}
        <p>${escapeHtml(stale?"Compruebe la última actualización del chat.":check)}</p>
        ${suggestion && !stale ? `<h3>Respuesta sugerida</h3><blockquote>${escapeHtml(suggestion)}</blockquote>`:""}
      </section><button type="button" class="sales-return" data-wait-close>Volver al chat</button>`;
  }
  function cleanup() {
    detail="";
    lastBody="";
    content.replaceChildren();
    title.textContent="";
  }
  function leave() {
    if (dialog.open) dialog.close();
    cleanup();
  }
  function paint(now=Date.now()) {
    clearTimeout(timer);
    timer=undefined;
    const rows=ranked(now);
    const current=queue.get(active);
    if (!rows.length) {
      button.hidden=true;
      advice.hidden=true;
      leave();
      return;
    }
    const top=rows[0];
    const urgent=rows.filter(r=>r.level===2).length;
    const status=urgent ? `${urgent} con 15 min o más` : top.level ? "Hay chats con 5 min o más" : "En espera";
    notice(button,top.level,`${heading} · ${rows.length}`,stale?"Sin actualizar":status+" · Ver lista");
    if (current) {
      const item=wait(current,now);
      notice(advice,item.level,`${item.reason} · ${item.label}`,stale?"Sin actualizar":"Ver resumen y ayuda para responder");
    } else advice.hidden=true;
    if (dialog.open) {
      if (detail && detail!==current?.chat.id) leave();
      else {
        const html=detail?showAdvice(current):showList(rows);
        if (html!==lastBody) {
          const focused=document.activeElement?.dataset.waitId;
          const top=content.scrollTop;
          content.innerHTML=html;
          lastBody=html;
          content.scrollTop=top;
          if (focused) ([...content.querySelectorAll("[data-wait-id]")].find(b=>b.dataset.waitId===focused)||
            dialog.querySelector("[data-wait-close]")).focus({preventScroll:true});
        }
      }
    }
    if (!document.hidden && getActiveView()==="crm") timer=setTimeout(()=>paint(),30000);
  }
  function update(board, unavailable) {
    if (!board) {
      boardRef=null; active="";
      queue.clear();
      paint();
      return;
    }
    if (boardRef===board && stale===unavailable) return;
    boardRef=board;
    stale=unavailable;
    const stages=new Map(board.stages.map(s=>[s.id,s.name]));
    queue.clear();
    for (const row of Array.isArray(board.salesWaiting)?board.salesWaiting:[]) {
      const chat=row?.chat;
      if (!chat?.id || !stages.get(row.stageId) || (board.assignments[chat.id]||board.defaultStageId)!==row.stageId
        || !(row.stageId==="interested" || (row.stageId==="new" && (row.revision===true || (row.reason==="no_entregado" && chat.channel==="whatsapp"))))
        || !["whatsapp","messenger","instagram"].includes(chat.channel)
        || !Number.isSafeInteger(row.inbound) || row.inbound<1 || !Number.isFinite(Date.parse(row.since))
        || !Number.isFinite(Date.parse(row.latestAt))) continue;
      queue.set(chat.id,{...row,stageName:stages.get(row.stageId)});
    }
    const names=new Set([...queue.values()].map(r=>r.stageName));
    heading=names.size===1?[...names][0]:"Chats por atender";
    paint();
  }
  function select(id) {
    if (active===id && (!queue.size || timer!==undefined) && (!dialog.open || !detail)) return;
    active=id;
    paint();
  }
  function show(id="") {
    if (dialog.open || !queue.size || accessRole==="guest" || getActiveView()!=="crm") return;
    detail=id;
    window.crmStages?.closePreview();
    dialog.showModal();
    paint();
    content.scrollTop=0;
  }
  button.addEventListener("click",()=>show());
  advice.addEventListener("click",()=>{if (active && queue.has(active)) show(active);});
  dialog.addEventListener("keydown",e=>e.stopPropagation());
  dialog.addEventListener("close",()=>{if(!dialog.open) cleanup();});
  dialog.addEventListener("click",event=>{
    if (event.target===dialog || event.target.closest("[data-wait-close]")) return leave();
    const id=event.target.closest("[data-wait-id]")?.dataset.waitId;
    const row=queue.get(id);
    if (!row || window.crmStages?.stageIdFor(id)!==row.stageId || getActiveView()!=="crm" || accessRole==="guest") return;
    leave();
    if (!state.conversations.some(c=>c.id===id)) mergeRemoteState({partial:true,conversations:[row.chat]});
    window.crmStages.reveal(id);
    crmContactInfoOpen=false;
    openInboxConversation(id);
  });
  document.addEventListener("visibilitychange",()=>{if (!document.hidden && queue.size) paint();});
  return {update,select,leave};
})();
