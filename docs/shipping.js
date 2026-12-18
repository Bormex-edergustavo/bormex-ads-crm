// Only the CRM session adapter knows the access code. Drafts live in this tab
// and are keyed by chat and role. A quote always refers to one frozen draft.
window.BormexShipping = (() => {
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  })[c]);
  const money = new Intl.NumberFormat("es-MX", { style:"currency", currency:"MXN" });
  const price = amount => money.format(amount) + " MXN";
  const dates = new Intl.DateTimeFormat("es-MX", { day:"numeric", month:"short", year:"numeric",
    hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
  const date = value => value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : "";
  const join = values => values.filter(Boolean).join(", ");
  const location = a => join([a.colony, a.city, a.state, a.postalCode]);
  const addressKeys = ["name","company","phone","email","street","postalCode","state","city","colony","reference"];
  const parcelKeys = ["weight","length","width","height","consignmentNote","packageType"];
  const phone = value => String(value || "").replace(/\D/g, "").replace(/^521?(?=\d{10}$)/, "");
  const address = a => Object.fromEntries(addressKeys.map(k => [k, k === "phone" ? phone(a?.phone) : String(a?.[k] || "")]));
  const packageIcon = '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7 12 2l9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5v3.3"/></svg>';

  function selectMessages(s,messages) {
    s.messages = window.BormexShippingAddress.candidates({conversationId:s.conversationId,messages});
    const candidate = s.messages.find(m => m.auto) ||
      s.messages.find(m => m.fields.street || m.fields.postalCode || m.fields.colony) || s.messages[0];
    s.source = candidate ? s.messages.indexOf(candidate) : 0;
    return candidate;
  }

  // Keep the original message visible next to the editable fields. The
  // operator can change messages without affecting anything already typed.
  function messagePanel(s) {
    const m = s.messages[s.source];
    const selector = s.messages.length > 1 ? `<select data-ship-source aria-label="Mensaje del cliente">
      ${s.messages.map((row,i) => `<option value="${i}" ${i===s.source?"selected":""}>${esc(
        (row.fields.street || row.fields.postalCode ? "Dirección · " : "") + row.when + " · " + row.text.replace(/\s+/g," ").slice(0,70)
      )}</option>`).join("")}</select>` : "";
    return `<div class="ship-row"><h4>Mensaje del cliente</h4>
      ${s.history ? '<button type="button" data-ship="earlier" class="ship-text">Buscar anteriores</button>' : ""}</div>
      ${selector}${m ? `<p class="ship-original" tabindex="0" dir="auto">${esc(m.text)}</p>
        ${Object.keys(m.fields).length ? `<button type="button" data-ship="suggest">Usar datos de este mensaje</button>` :
          '<small>Selecciona el texto para copiar los datos que necesites.</small>'}` :
        '<p>No hay mensajes de texto recibidos a la vista.</p>'}`;
  }

  function shortReference(text) {
    const first = text.split(/[,;]/)[0].trim();
    if (first.length >= 12 && first.length <= 40) return first;
    return text.slice(0,41).replace(/\s+\S*$/, "").slice(0,40).trim();
  }

  function referenceNote(value) {
    return value.length > 40 ? `<div class="ship-note ship-attention">
      La referencia tiene ${value.length} caracteres. Skydropx permite 40. Edítala o revisa esta versión breve.
      <button type="button" data-ship="shorten">Usar «${esc(shortReference(value))}»</button></div>` : "";
  }

  // Ignore password managers' e-mail suggestions on this shared CRM.
  function keyAutofill(name) {
    return name.endsWith(".email") ? 'autocomplete="off" data-1p-ignore data-lpignore="true"' : "";
  }
  function input(name, title, value, attrs = "", span = 2, optional = false) {
    return `<label class="ship-span-${span}"><span>${title}${optional ? " <small>(opcional)</small>" : ""}</span>
      <input name="${name}" ${keyAutofill(name)} value="${esc(value)}" ${attrs} ${optional ? "" : "required"}></label>`;
  }

  function addressInputs(key, a) {
    const field = (k, label, ...opts) => input(key + "." + k, label, a[k], ...opts);
    return `<div class="ship-grid">
      ${field("name","Nombre completo",'maxlength="30"')}
      ${field("company","Empresa",'maxlength="60" placeholder="Se usará el nombre"',2,true)}
      ${field("phone","Teléfono",'type="tel" inputmode="tel" pattern="[0-9]{10}" placeholder="10 dígitos" title="Usa los 10 dígitos del teléfono en México"')}
      ${field("email","Correo electrónico",'type="email" maxlength="120" autocapitalize="none"')}
      ${field("street","Calle y número",'maxlength="45"',3)}
      ${field("postalCode","C. P.",'inputmode="numeric" pattern="[0-9]{5}" maxlength="5" placeholder="00000" title="Código postal de 5 dígitos"',1)}
      ${field("colony","Colonia",'maxlength="80"')}
      ${field("city","Municipio o alcaldía",'maxlength="80"')}
      ${field("state","Estado",'maxlength="80"')}
      ${field("reference","Referencia",key === "from" ? 'maxlength="30"' : 'maxlength="40"',2,key === "to")}
    </div>`;
  }

  function connection(s) {
    if (s.overview.configured) return "";
    if (!s.overview.canConfigure) return `<div class="ship-note">Puedes preparar el envío. Para cotizar, pide a administración que vincule la cuenta de Skydropx.</div>`;
    return `<form class="ship-card ship-connect" method="dialog" autocomplete="off">
      <h3>Vincula Skydropx para empezar</h3>
      <p>Abre <a href="https://pro.skydropx.com/merchant_stores/applications" target="_blank" rel="noopener noreferrer">Conexiones → API de Skydropx ↗</a> y copia las credenciales de producción de Bormex. La cuenta quedará vinculada al CRM para todos los chats.</p>
      <div class="ship-grid">
        ${input("clientId","Client ID","","autocomplete=off spellcheck=false autocapitalize=none")}
        ${input("clientSecret","Client Secret","","type=password autocomplete=new-password spellcheck=false")}
      </div>
      <button type="submit" class="ship-primary" data-ship="connect">Vincular Skydropx</button>
    </form>`;
  }

  function newGuide(s) {
    const {from,to,parcel,folio} = s.draft;
    const {configured,canBuy} = s.overview;
    const note = s.autoFilled ? "Datos tomados del mensaje. Revisa la dirección antes de cotizar." :
      s.restored ? "Conservamos los datos que capturaste. Puedes usar otro mensaje." : s.overview.recipient ?
      "Usamos los datos del último envío. Confirma la dirección con el cliente." : "Revisa que el nombre y el teléfono sean los de quien recibe.";
    const originReady = from.street && from.name && from.postalCode;
    return `${connection(s)}
      ${configured && !canBuy ? '<div class="ship-note">Tu perfil permite cotizar. La compra requiere un perfil autorizado.</div>' : ""}
      <form id="shippingDraft" method="dialog" autocomplete="off" novalidate>
        ${s.overview.quotes?.length ? `<div class="ship-note ship-row"><span>Última cotización · ${esc(date(s.overview.quotes[0].createdAt))}</span>
          <button type="button" data-ship="resume" data-i="0" class="ship-primary">Retomar cotización</button></div>` : ""}
        <section class="ship-card">
          <h3>Destinatario</h3><p data-destination-note>${note}</p>
          <div class="ship-recipient">
            <aside class="ship-suggest">${messagePanel(s)}</aside>
            <div class="ship-fields">${addressInputs("to",to)}<div data-reference-note>${referenceNote(to.reference)}</div></div>
          </div>
        </section>
        <details class="ship-card ship-origin" ${originReady ? "" : "open"}>
          <summary>Remitente ${originReady ? `<small>${esc(join([from.name,from.city,from.postalCode]))}</small>` : ""}</summary>
          ${configured ? '<button type="button" data-ship="origins">Importar de Skydropx</button><div class="ship-options" data-origins aria-live="polite"></div>' : ""}
          ${addressInputs("from",from)}
        </details>
        <section class="ship-card">
          <h3>Paquete</h3>
          <div class="ship-grid">
            ${["Peso (kg)","Largo (cm)","Ancho (cm)","Alto (cm)"].map((title,i) => {
              const key = parcelKeys[i];
              return input("parcel."+key,title,parcel[key],`type="number" min="1" ${i ? 'inputmode="numeric" step="1"' : 'inputmode="decimal" step="any"'}`,1);
            }).join("")}
            <div class="ship-span-2">
              ${input("parcel.consignmentNote","Clave SAT del producto",parcel.consignmentNote,'inputmode="numeric" pattern="[0-9]{8}" maxlength="8" placeholder="8 dígitos" title="Clave de carta porte de 8 dígitos"')}
              ${configured ? '<button type="button" data-ship="consignment" class="ship-text">Buscar clave SAT</button>' : ""}
            </div>
            <div class="ship-span-2">
              ${input("parcel.packageType","Clave del empaque",parcel.packageType,'maxlength="10" autocapitalize="characters"')}
              ${configured ? '<button type="button" data-ship="package" class="ship-text">Buscar empaque</button>' : ""}
              <small data-box-hint ${parcel.packageType === "4G" ? "" : "hidden"}>4G · Caja de cartón</small>
            </div>
            <div class="ship-span-4" data-catalog hidden></div>
            ${input("folio","Folio del pedido",folio,'maxlength="60"',4,true)}
          </div>
        </section>
      </form>`;
  }

  function delivery(days) {
    if (days == null || days === "") return "Sin plazo estimado";
    if (Number(days) === 0) return "Mismo día estimado";
    return `Entrega estimada en ${esc(days)} ${Number(days) === 1 ? "día" : "días"}`;
  }

  const expired = q => Date.parse(q.expiresAt) <= Date.now();
  const route = d => `${esc(d.from.postalCode)} → ${esc(d.to.postalCode)} · ${esc(d.parcel.weight)} kg · ${esc(d.parcel.length)} × ${esc(d.parcel.width)} × ${esc(d.parcel.height)} cm`;
  const rateTitle = r => esc(join([r.carrier,r.service]));
  function quotes(s) {
    return `<div class="ship-row"><h3>Cotizaciones de este chat</h3><button type="button" data-ship="quotes">Recargar</button></div>
      ${s.overview.quotes.map((q,i) => `<section class="ship-card">
        <div class="ship-row"><span class="ship-tag ${expired(q) ? "ship-attention":"ship-ok"}">${expired(q) ? "Actualizar tarifas" : q.choice ? "Opción elegida" : q.options.length ? "Propuesta guardada" : "Cotizada"}</span>
          <time>${esc(date(q.createdAt))}</time></div>
        <strong>${esc(q.draft.to.name)}${q.draft.folio ? " · Folio "+esc(q.draft.folio) : ""}</strong>
        <p>${route(q.draft)} · ${esc(q.draft.to.city)}</p>
        ${q.options.map((r,i) => `<div class="ship-row"><span>${i+1}. ${rateTitle(r)}</span><b>${price(r.amount)}</b></div>`).join("")}
        ${q.choice ? `<div class="ship-note">Elección guardada · ${rateTitle(q.choice)} · ${price(q.choice.amount)}</div>` : ""}
        <button type="button" data-ship="resume" data-i="${i}" class="ship-primary">Retomar cotización</button>
      </section>`).join("") || '<p class="ship-card">Al cotizar se guardarán aquí los datos del envío y las tarifas.</p>'}`;
  }

  function matchingRate(r,rates) {
    const exact = rates.findIndex(x => x.id === r.id);
    if (exact !== -1) return exact;
    const matches = rates.filter(x => x.carrier === r.carrier && x.service === r.service);
    return matches.length === 1 ? rates.indexOf(matches[0]) : -1;
  }

  function offerText(options) {
    return ["Te comparto las opciones de envío.", ...options.map((r,i) =>
      `${i+1}. ${r.carrier} · ${r.service} · ${price(r.amount)}` + (r.days == null ? "" : " · "+delivery(r.days))),
      "¿Cuál prefieres? La tarifa se confirma al comprar la guía."].join("\n");
  }

  function oldProposal(q) {
    return q.options.some(r => !q.rates.some(x => x.id === r.id && x.amount === r.amount && x.days === r.days));
  }

  // Keep the numbering if every option can be matched one-to-one. Similar
  // services from another carrier, or two matches, require manual selection.
  function renewedOptions(q) {
    const ids = q.options.map(r => q.rates[matchingRate(r,q.rates)]?.id);
    return ids.length && ids.every(Boolean) && new Set(ids).size === ids.length ? ids : null;
  }

  function savedRate(r,q,label) {
    const idx = matchingRate(r,q.rates);
    const live = q.rates[idx];
    const change = !live ? "Sin coincidencia única. Revisa las tarifas." :
      live.amount !== r.amount || live.days !== r.days ? "Ahora "+price(live.amount)+" · "+delivery(live.days) : "";
    return `<div class="ship-rate"><div><strong>${esc(label)} · ${rateTitle(r)}</strong><p>${price(r.amount)} · ${delivery(r.days)}</p>
      ${change ? `<p class="ship-warn">${esc(change)}</p>` : ""}</div>
      ${live && !expired(q) ? `<button type="button" data-ship="use-option" data-i="${idx}">${change ? "Revisar cambio" : "Elegir"}</button>` : ""}</div>`;
  }

  function rates(s) {
    const q = s.quote;
    const stale = expired(q);
    const previous = oldProposal(q);
    return `<section class="ship-card">
      <div class="ship-row"><h3>${q.quoteId ? "Cotización guardada" : "Tarifas de Skydropx"}</h3>
        ${q.quoteId ? '<button type="button" data-ship="requote">Actualizar tarifas</button>' : ""}</div>
      <p>${esc(s.draft.to.name)} · ${route(s.draft)}</p>
      ${stale ? '<p class="ship-note ship-attention">Actualiza las tarifas para continuar. Conservamos las direcciones, el paquete y las opciones originales.</p>' : ""}
      ${q.choice ? savedRate(q.choice,q,"Elección guardada") : ""}
      ${q.options.length ? `<h4>${previous ? "Propuesta anterior" : "Propuesta para el cliente"}</h4>
        ${q.options.map((r,i) => savedRate(r,q,"Opción "+(i+1))).join("")}
        ${previous && !stale ? `<p>Al seleccionar tarifas nuevas reemplazarás esta propuesta.</p>
          ${renewedOptions(q) ? '<button type="button" data-ship="renew-options">Mantener opciones con tarifas actuales</button>' : ""}` : ""}` : ""}
    </section>
    <section class="ship-card">
      <h3>Tarifas de Skydropx</h3>
      <p>${q.rates.length ? "Marca hasta tres opciones. Se guardan en el orden en que las elijas." : "No hay tarifas para este trayecto. Revisa las direcciones y las medidas del paquete."}</p>
      ${q.rates.map((r,index) => {
        const pos = previous ? -1 : q.options.findIndex(x => x.id===r.id);
        return `<div class="ship-rate"><div><strong>${rateTitle(r)}</strong>
          <p>${delivery(r.days)}</p></div>
          <b>${price(r.amount)}</b>
          ${stale ? "" : `<button type="button" data-ship="option" aria-pressed="${pos>=0}" data-i="${index}" ${pos<0 && !previous && q.options.length>=3 ? "disabled" : ""}>
            ${pos>=0 ? "✓ Opción "+(pos+1) : "+ Proponer"}</button>
          <button type="button" data-ship="rate" data-i="${index}">Elegir</button>`}
        </div>`;
      }).join("")}
      ${s.overview.canBuy ? "" : "<p>Puedes guardar la elección para que administración compre la guía.</p>"}
    </section>`;
  }

  function review(s) {
    const {from,to,parcel,folio} = s.draft;
    const r = s.rate;
    function place(title, a) {
      return `<div><h4>${title}</h4><strong>${esc(join([a.name,a.company && a.company !== a.name ? a.company : ""]))}</strong>
        <p>${esc(join([a.street,location(a)]))}</p>${a.reference ? `<p>${esc(a.reference)}</p>` : ""}
        <p>${esc(a.phone)} · ${esc(a.email)}</p></div>`;
    }
    return `<section class="ship-card">
      <h3>Revisa tu envío${folio ? " · "+esc(folio) : ""}</h3>
      <div class="ship-rate"><div><strong>${esc(r.carrier)} · ${esc(r.service)}</strong>
        <p>${delivery(r.days)}</p></div><b>${price(r.amount)}</b></div>
      ${s.previousRate && s.previousRate.amount !== r.amount ? `<p class="ship-note ship-attention">Precio anterior · ${price(s.previousRate.amount)}. El nuevo costo es ${price(r.amount)}.</p>` : ""}
      <p class="ship-warn">${s.overview.canBuy ? "Verifica que recibiste el pago. Al confirmar, Skydropx cobrará la guía sin protección adicional." : "Elección guardada. Administración podrá comprar la guía cuando reciban el pago."}</p>
      <div class="ship-check">${place("Remitente",from)}${place("Destinatario",to)}</div>
      <h4>Paquete</h4><p>${esc(parcel.weight)} kg · ${esc(parcel.length)} × ${esc(parcel.width)} × ${esc(parcel.height)} cm · SAT ${esc(parcel.consignmentNote)} · Empaque ${esc(parcel.packageType)}</p>
      <p>La guía se comparte por separado desde Historial.</p>
    </section>`;
  }

  function history(s) {
    const states = {ready:"Guía lista", pending:"En proceso", buying:"Compra en curso", failed:"Fallida", uncertain:"Por verificar"};
    return `<div class="ship-row"><h3>Guías de este chat</h3><button type="button" data-ship="reload">Recargar</button></div>
      ${s.overview.shipments.map((item,index) => `<section class="ship-card">
        <div class="ship-row"><span class="ship-tag ${item.status === "ready" ? "ship-ok" : item.status === "pending" ? "" : "ship-attention"}">${states[item.status] || "Por verificar"}</span>
        <time>${esc(date(item.createdAt))}</time></div>
        <div class="ship-row"><strong>${esc(join([item.carrier,item.service]))}</strong><b>${price(item.amount)}</b></div>
        <p>${esc(item.recipientName)}${item.folio ? " · Folio "+esc(item.folio) : ""}</p>
        ${item.tracking ? `<p>Rastreo <strong class="ship-tracking">${esc(item.tracking)}</strong></p>` : ""}
        ${item.message ? `<p>${esc(item.message)}</p>` : ""}
        ${["uncertain","buying"].includes(item.status) ? '<p class="ship-warn">Verifica el envío en Skydropx antes de comprar otra guía.</p>' : ""}
        <div class="ship-buttons">
          ${item.hasLabel ? `<button type="button" data-ship="pdf" data-i="${index}" class="ship-primary">Descargar PDF</button>` : ""}
          ${item.hasLabel ? `<button type="button" data-ship="print" data-i="${index}">Imprimir</button>` : ""}
          ${s.channel === "instagram" ? item.tracking ? `<button type="button" data-ship="send-label" data-i="${index}">Enviar rastreo</button>` : "" :
            item.hasLabel ? `<button type="button" data-ship="send-label" data-i="${index}">Enviar guía</button>` : ""}
          ${item.canRefresh ? `<button type="button" data-ship="refresh" data-i="${index}">Actualizar</button>` : ""}
          ${item.retryDraft ? `<button type="button" data-ship="retry-quote" data-i="${index}">Recuperar datos</button>` : ""}
        </div>
        ${item.hasLabel ? '<small>Revisa el mensaje en el chat y pulsa Enviar para compartirlo.</small>' : ""}
      </section>`).join("") || `<p class="ship-card">${s.unverified ? "El resultado de la compra está pendiente de verificación." : "Todavía no hay guías en este chat."}</p>`}`;
  }

  function create({api,download,share,print}) {
    const dialog = document.createElement("dialog");
    dialog.id = "shippingDialog";
    dialog.setAttribute("aria-labelledby","shippingTitle");
    dialog.setAttribute("aria-describedby","shippingContact");
    document.body.append(dialog);
    const $ = selector => dialog.querySelector(selector);
    const drafts = new Map();
    const buying = new Set();
    let session;

    function readDraft(s) {
      const form = $("#shippingDraft");
      if (!form || s !== session) return;
      const group = (name, keys) => Object.fromEntries(keys.map(k => [k,form.elements[name+"."+k].value.trim()]));
      const parcel = group("parcel",parcelKeys);
      parcel.packageType = parcel.packageType.toUpperCase();
      s.draft = {from:group("from",addressKeys),to:group("to",addressKeys),parcel,folio:form.elements.folio.value.trim()};
      if (s.dirty) {
        drafts.delete(s.key);
        drafts.set(s.key,s.draft);
        if (drafts.size > 30) drafts.delete(drafts.keys().next().value);
      }
    }

    function close() {
      if (session) readDraft(session);
      session = null;
      if (dialog.open) dialog.close();
      dialog.replaceChildren();
    }

    function feedback(text="", error=false) {
      const note = $("[role=status]");
      note.textContent = text;
      note.classList.toggle("ship-error",error);
    }

    function render(s,view,notice="",error=false) {
      s.view = view;
      const mode = view === "new" ? newGuide(s) : view === "rates" ? rates(s) : view === "quotes" ? quotes(s) :
        view === "review" ? review(s) : view === "history" ? history(s) :
        view === "error" ? '<button type="button" data-ship="retry">Volver a consultar</button>' : "";
      const footer = view === "new" ? `<span>Envío nacional · México</span><button form="shippingDraft" type="submit" class="ship-primary" data-ship="quote" ${s.overview.configured ? "" : "disabled"}>Cotizar envío</button>` :
        view === "rates" ? `<button type="button" data-ship="back">Editar datos</button>
          ${s.quote.quoteId ? `<button type="button" class="ship-primary" data-ship="share" ${!s.quote.options.length || oldProposal(s.quote) || expired(s.quote) ? "disabled" : ""}>Pasar al chat (${s.quote.options.length}/3)</button>` : ""}` :
        view === "review" ? `<button type="button" data-ship="rates">Tarifas</button>
          ${s.overview.canBuy ? `<button type="button" class="ship-primary" data-ship="buy">Confirmar compra · ${price(s.rate.amount)}</button>` :
          '<button type="button" class="ship-primary" data-ship="quotes">Ver cotizaciones</button>'}` : "";
      dialog.classList.toggle("ship-wide",view==="new");
      dialog.innerHTML = `
        <header>
          <span class="ship-emblem">${packageIcon}</span>
          <div><h2 id="shippingTitle" tabindex="-1">Guías de envío</h2>
            <p id="shippingContact" dir="auto" title="${esc(s.contact.name || s.contact.phone)}">${esc(s.contact.name || s.contact.phone)}</p></div>
          <button type="button" data-ship="close" aria-label="Cerrar" title="Cerrar">×</button>
        </header>
        ${s.overview ? `<div class="ship-nav" role="group" aria-label="Guías de Skydropx">
          <button type="button" data-ship="new" aria-pressed="${view === "new"}">Nueva guía</button>
          <button type="button" data-ship="quotes" aria-pressed="${["rates","review","quotes"].includes(view)}">Cotizaciones (${s.overview.quotes?.length || 0})</button>
          <button type="button" data-ship="history" aria-pressed="${view === "history"}">Historial (${s.overview.shipments.length})</button>
        </div>` : ""}
        <div class="ship-scroll">${mode}</div>
        <p role="status" aria-live="polite" aria-atomic="true"></p>
        ${footer ? `<footer>${footer}</footer>` : ""}`;
      feedback(notice,error);
      $("#shippingTitle").focus({preventScroll:true});
      if (view === "new" && s.overview.configured && !s.draft.from.street) {
        loadOrigins(s,true);
      }
    }

    // Suggest the business addresses without defaulting to the first sender
    // in Skydropx. The manual list also covers other dispatch locations.
    async function loadOrigins(s, suggestions) {
      const box = $("[data-origins]");
      const request = s.originRequest = {};
      const current = () => s === session && s.originRequest === request &&
        s.view === "new" && box === $("[data-origins]");
      box.textContent = "Buscando remitentes…";
      try {
        const {origins} = await s.api("origins");
        if (!current()) return;
        const business = a => /\bbormex\b/i.test(a.company || "");
        s.origins = origins.filter(a => !suggestions || business(a)).sort((a,b) => Number(business(b))-Number(business(a)));
        box.innerHTML = s.origins.map((a,index) =>
          `<button type="button" data-ship="origin" data-i="${index}" ${s.busy ? "disabled" : ""}>
             <strong>${esc([a.company || a.name,a.city,a.postalCode].filter(Boolean).join(" · "))}</strong>
             <small>${esc(join([a.company ? a.name : "",a.street,a.colony]))}</small>
           </button>`
        ).join("") || (suggestions ? "" : "<p>No hay remitentes guardados. Escribe los datos abajo.</p>");
      } catch {
        if (current()) box.textContent = suggestions ? "" : "No se pudieron consultar los remitentes. Puedes escribir los datos.";
      }
    }

    async function run(s,notice,task,success,fail) {
      if (s !== session || s.busy) return;
      s.busy = true;
      const controls = [...dialog.querySelectorAll("button:enabled:not([data-ship=close]), input:enabled, select:enabled")];
      controls.forEach(el => el.disabled = true);
      dialog.setAttribute("aria-busy","true");
      feedback(notice);
      function finish() {
        s.busy = false;
        controls.forEach(el => el.disabled = false);
        dialog.querySelectorAll("[data-ship=origin]").forEach(el => el.disabled=false);
        dialog.removeAttribute("aria-busy");
        feedback();
      }
      try {
        const data = await task();
        if (s !== session) return;
        finish();
        success(data);
      } catch (err) {
        if (s !== session) return;
        finish();
        const message = err?.message || "No se pudo completar la solicitud.";
        if (fail) fail(message);
        else feedback(message,true);
      }
    }

    function load(s,view) {
      const wasBuying = buying.has(s.key);
      return run(s,"Consultando guías…",() => s.api("overview"), data => {
        s.overview = data;
        data.quotes ||= [];
        if (!s.draft) {
          const m = s.messages[s.source];
          const last = data.shipments.find(row => ["ready","pending"].includes(row.status));
          s.autoFilled = m?.auto && (!data.recipient || Date.parse(m.at) > Date.parse(last?.createdAt));
          s.draft = {to:address(s.autoFilled ? {...s.contact,...m.fields} : data.recipient || s.contact),
            from:address(data.origin),parcel:{packageType:"4G"},folio:""};
        }
        const pending = wasBuying || buying.has(s.key);
        s.unverified = pending;
        render(s,pending ? "history" : view,pending ? "Compra en curso. Vuelve a consultar el historial en unos segundos." : "");
      }, message => s.overview ? feedback(message,true) : render(s,"error",message,true));
    }

    function open(context) {
      close();
      if (!context?.conversationId) return;
      const {conversationId,name,role} = context;
      const key = JSON.stringify([role,conversationId]);
      const s = session = {
        key, conversationId, contact:{name,phone:phone(context.phone)},
        draft:drafts.get(key), restored:drafts.has(key), channel:context.channel, history:context.history,
        api:(action,fields) => api(action,{...fields,conversationId})
      };
      dialog.removeAttribute("aria-busy");
      render(s,"loading");
      dialog.showModal();
      selectMessages(s,context.messages || []);
      return load(s,"new").then(() => {
        if (s === session && !s.messages.length && s.history && s.view === "new") return earlier(s,true);
      });
    }

    function earlier(s,automatic=false) {
      readDraft(s);
      return run(s,"Buscando mensajes del cliente…",() => s.history(() => s === session), rows => {
        const count = s.messages.length;
        const candidate = selectMessages(s,rows);
        if (automatic && candidate?.auto && !s.restored && !s.dirty && !s.overview.recipient) {
          s.draft.to = address({...s.contact,...candidate.fields});
          s.autoFilled = true;
        }
        render(s,"new",count === rows.length ? "No se encontraron más mensajes de texto." : "");
      });
    }

    function setAddress(group, fields) {
      const form = $("#shippingDraft");
      const a = address(fields);
      addressKeys.forEach(k => form.elements[group+"."+k].value = a[k]);
      session.dirty = true;
      const target = form.elements[group+".name"];
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"center"});
      feedback("Revisa la dirección y los datos de contacto antes de cotizar.");
    }

    function lookup(s) {
      const field = $("[name=catalogQuery]");
      const query = field.value.trim();
      if (!query) {
        field.focus();
        return feedback("Escribe una descripción o un código para buscar.",true);
      }
      run(s,"Consultando el catálogo…",() => s.api("catalog",{kind:s.kind,query}), ({items}) => {
        s.items = items;
        $("[data-catalog-results]").innerHTML = items.map((item,index) =>
          `<button type="button" data-ship="choose" data-i="${index}"><b>${esc(item.code)}</b> · ${esc(item.name)}</button>`
        ).join("") || "<p>Sin coincidencias. Prueba con otra descripción.</p>";
        $("[data-catalog-results] button")?.focus({preventScroll:true});
        $("[data-catalog]").scrollIntoView({block:"nearest"});
      });
    }

    function showCatalog(s,kind) {
      const panel = $("[data-catalog]");
      const hide = s.kind === kind && !panel.hidden;
      s.kind = kind;
      panel.hidden = hide;
      panel.innerHTML = hide ? "" : `<div class="ship-row"><label>${kind === "package" ? "Tipo de empaque" : "Producto de la carta porte"}
        <input name="catalogQuery" maxlength="80" placeholder="Descripción o código" enterkeyhint="search"></label>
        <button type="button" data-ship="lookup">Buscar</button></div>
        <div class="ship-options" data-catalog-results></div>`;
      if (!hide) $("[name=catalogQuery]").focus();
    }

    function quote(s,form) {
      if (!s.overview.configured || buying.has(s.key)) return feedback("Consulta el historial antes de cotizar.",true);
      for (const field of form.querySelectorAll("input:not([name=catalogQuery])")) {
        field.value = field.value.trim();
        if (field.name.endsWith(".phone")) field.value = phone(field.value);
        if (field.name === "parcel.packageType") field.value = field.value.toUpperCase();
        // Native maxlength doesn't validate text that was filled by a script.
        field.setCustomValidity(field.maxLength > 0 && field.value.length > field.maxLength ?
          `Usa un máximo de ${field.maxLength} caracteres.` : "");
        if (!field.validity.valid) {
          if (field.closest("details")) field.closest("details").open = true;
          field.scrollIntoView({block:"center"});
          field.reportValidity();
          return;
        }
      }
      readDraft(s);
      const parcel = {...s.draft.parcel};
      for (const k of ["weight","length","width","height"]) parcel[k] = Number(parcel[k]);
      run(s,"Buscando tarifas en Skydropx…",() => s.api("quote",{draft:{...s.draft,parcel}}), data => {
        setQuote(s,data);
        render(s,"rates");
      });
    }

    function setQuote(s,data) {
      const q = s.quote = {revision:0, options:[], choice:null, ...data, rates:data.rates.slice().sort((a,b) => a.amount-b.amount)};
      if (q.draft) s.draft = structuredClone(q.draft);
      if (!q.quoteId) return;
      const index = s.overview.quotes.findIndex(x => x.quoteId === q.quoteId);
      if (index < 0) s.overview.quotes.unshift(q);
      else s.overview.quotes[index] = q;
    }

    function change(s,action,fields,after) {
      const {quoteId,revision} = s.quote;
      return run(s,action==="requote" ? "Consultando tarifas actuales…" : "Guardando…",
        () => s.api(action,{quoteId,revision,...fields}), data => {
          setQuote(s,data);
          after();
        });
    }

    function pick(s,i) {
      const q = s.quote, r = q.rates[i];
      if (!r || expired(q)) return render(s,"rates","Actualiza las tarifas para elegir una opción.",true);
      const previous = q.options.find(x => matchingRate(x,q.rates) === Number(i)) || q.choice;
      function show() {
        s.rate = r;
        s.previousRate = previous && matchingRate(previous,q.rates) === Number(i) ? previous : null;
        render(s,"review","Elección guardada en Cotizaciones.");
      }
      if (q.choice?.id === r.id && q.choice.amount === r.amount) return show();
      return change(s,"choose",{rateId:r.id},show);
    }

    function stage(s,fields) {
      return run(s,"Preparando mensaje en este chat…",() => share(s.conversationId,fields,() => session===s),close);
    }

    function purchase(s) {
      if (s.view !== "review" || !s.overview.canBuy || buying.has(s.key)) return;
      if (expired(s.quote)) return render(s,"rates","Actualiza las tarifas antes de comprar.",true);
      const {quoteId,revision} = s.quote;
      const {id:rateId,amount} = s.rate;
      buying.add(s.key);
      // Even if the dialog closes before a response, never offer the same
      // package as a fresh draft unless the provider rejected it explicitly.
      drafts.delete(s.key);
      s.quote = s.rate = null;
      run(s,"Procesando la compra. Consulta el historial si cierras esta ventana.",async () => {
        try {
          return await s.api("buy",{quoteId,revision,rateId,amount,confirm:true});
        } finally {
          buying.delete(s.key);
        }
      }, ({shipment}) => {
        s.overview.quotes = s.overview.quotes.filter(q => q.quoteId !== quoteId);
        s.autoFilled = false;
        s.overview.shipments = [shipment,...s.overview.shipments.filter(item => item.id !== shipment.id)];
        if (shipment.status === "failed") {
          drafts.set(s.key,s.draft);
        } else {
          s.overview.origin = s.draft.from;
          s.overview.recipient = s.draft.to;
          s.draft = {from:s.draft.from,to:s.draft.to,parcel:{packageType:"4G"},folio:""};
          s.dirty = s.restored = false;
        }
        render(s,"history");
      }, message => {
        s.unverified = true;
        s.draft = {from:s.draft.from,to:s.draft.to,parcel:{packageType:"4G"},folio:""};
        s.dirty = s.restored = false;
        render(s,"history",message + " Recarga el historial y verifica el envío en Skydropx antes de comprar otra guía.",true);
      });
    }

    dialog.addEventListener("cancel",event => { event.preventDefault(); close(); });
    dialog.addEventListener("close",() => { if (!dialog.open && session) close(); });
    dialog.addEventListener("keydown",event => {
      event.stopPropagation();
      if (event.key !== "Enter" || event.isComposing) return;
      if (event.repeat || event.target.name === "catalogQuery") event.preventDefault();
      if (!event.repeat && event.target.name === "catalogQuery" && session && !session.busy) lookup(session);
    });
    dialog.addEventListener("change",event => {
      const s = session;
      if (!s || s.busy || !event.target.matches("[data-ship-source]")) return;
      s.source = Number(event.target.value);
      $(".ship-suggest").innerHTML = messagePanel(s);
      $("[data-ship-source]")?.focus({preventScroll:true});
    });
    dialog.addEventListener("input",event => {
      const field = event.target;
      if (!session || !field.matches("input") || !field.closest("#shippingDraft")) return;
      if (field.name === "to.reference") $("[data-reference-note]").innerHTML = referenceNote(field.value);
      if (field.name === "catalogQuery") { $("[data-catalog-results]").replaceChildren(); return; }
      session.dirty = true;
      field.setCustomValidity("");
      if (field.name === "parcel.packageType") $("[data-box-hint]").hidden = field.value.toUpperCase() !== "4G";
      if (field.name.startsWith("from.")) $(".ship-origin summary small")?.remove();
    });
    dialog.addEventListener("submit",event => {
      event.preventDefault();
      event.stopPropagation();
      const s = session;
      if (!s || s.busy || s.view !== "new") return;
      const form = event.target;
      if (form.id === "shippingDraft") return quote(s,form);
      if (!form.matches(".ship-connect") || s.overview.configured || !s.overview.canConfigure) return;
      readDraft(s);
      const clientId = form.elements.clientId.value.trim();
      const clientSecret = form.elements.clientSecret.value.trim();
      form.reset();
      run(s,"Verificando la cuenta…",() => s.api("connect",{clientId,clientSecret}), data => {
        s.overview = data;
        if (!s.draft.from.street && data.origin) s.draft.from = address(data.origin);
        render(s,"new","Cuenta de Skydropx vinculada.");
      });
    });
    dialog.addEventListener("click",event => {
      const button = event.target.closest("button[data-ship]");
      const s = session;
      if (!button || !s || button.disabled) return;
      const {ship:action,i} = button.dataset;
      if (action === "close") return close();
      if (s.busy) return;
      const item = s.overview?.shipments[i];
      switch (action) {
        case "retry": return load(s,"new");
        case "history":
        case "quotes":
          readDraft(s);
          return load(s,action);
        case "resume":
          if (!s.overview.quotes[i] || buying.has(s.key)) return;
          readDraft(s);
          setQuote(s,s.overview.quotes[i]);
          s.dirty = false;
          s.autoFilled = false;
          return render(s,"rates");
        case "retry-quote":
          if (!item?.retryDraft) return;
          s.draft = structuredClone(item.retryDraft);
          s.autoFilled = false;
          s.restored = s.dirty = true;
          return render(s,"new","Revisa los datos antes de volver a cotizar.");
        case "reload": return load(s,"history");
        case "new":
          if (s.view === "new") return;
          if (buying.has(s.key)) return feedback("Compra en curso. Vuelve a consultar el historial en unos segundos.");
          return render(s,"new");
        case "earlier": return earlier(s);
        case "suggest": {
          const fields = s.messages[s.source]?.fields;
          if (!fields) return;
          setAddress("to",{...s.contact,...fields});
          $("[data-reference-note]").innerHTML = referenceNote(fields.reference || "");
          s.autoFilled = true;
          $("[data-destination-note]").textContent = "Usamos los datos de este mensaje. Revisa la dirección antes de cotizar.";
          return;
        }
        case "shorten": {
          const field = $("#shippingDraft").elements["to.reference"];
          field.value = shortReference(field.value);
          field.dispatchEvent(new Event("input",{bubbles:true}));
          field.focus();
          return;
        }
        case "origins": return loadOrigins(s,false);
        case "origin":
          if (!s.origins?.[i]) return;
          setAddress("from",s.origins[i]);
          $(".ship-origin summary small")?.remove();
          $("[data-origins]").replaceChildren();
          return;
        case "consignment":
        case "package": return showCatalog(s,action);
        case "lookup": return lookup(s);
        case "choose": {
          const key = s.kind === "package" ? "packageType" : "consignmentNote";
          const field = $("#shippingDraft").elements["parcel."+key];
          field.value = s.items[i].code;
          field.dispatchEvent(new Event("input",{bubbles:true}));
          showCatalog(s,s.kind);
          field.focus();
          return;
        }
        case "option": {
          const q = s.quote;
          if (s.view!=="rates" || !q?.rates[i]) return;
          if (expired(q)) return render(s,"rates","Actualiza las tarifas.",true);
          const id = q.rates[i].id, ids = oldProposal(q) ? [] : q.options.map(r => r.id);
          const rateIds = ids.includes(id) ? ids.filter(r => r!==id) : [...ids,id];
          if (rateIds.length > 3) return;
          const top = button.getBoundingClientRect().top;
          return change(s,"proposal",{rateIds},() => {
            render(s,"rates","Propuesta guardada. Pásala al chat y pulsa Enviar cuando esté lista.");
            const next = dialog.querySelectorAll("[data-ship=option]")[i];
            if (next) {
              $(".ship-scroll").scrollTop += next.getBoundingClientRect().top - top;
              next.focus({preventScroll:true});
            }
          });
        }
        case "renew-options": {
          const rateIds = renewedOptions(s.quote);
          if (!rateIds || expired(s.quote)) return render(s,"rates","Verifica las tarifas antes de actualizar la propuesta.",true);
          return change(s,"proposal",{rateIds},() => render(s,"rates","Guardamos las mismas opciones en su orden original con las tarifas actuales."));
        }
        case "requote": return change(s,"requote",{},() => {
          render(s,"rates","Tarifas actualizadas. Verifica el precio y el plazo antes de confirmar.");
        });
        case "share":
          if (!s.quote.options.length || oldProposal(s.quote) || expired(s.quote)) return render(s,"rates","Actualiza la propuesta antes de compartirla.",true);
          return stage(s,{text:offerText(s.quote.options)});
        case "rate":
        case "use-option":
          return pick(s,i);
        case "back": return render(s,"new");
        case "rates": return render(s,"rates");
        case "buy": if (event.detail < 2) purchase(s); return;
        case "refresh":
          return run(s,"Actualizando guía…",() => s.api("refresh",{id:item.id}), ({shipment}) => {
            s.overview.shipments[i] = shipment;
            const scroll = $(".ship-scroll").scrollTop;
            render(s,"history","Estado actualizado.");
            $(".ship-scroll").scrollTop = scroll;
          });
        case "send-label": return stage(s,{labelId:item.id,tracking:item.tracking});
        case "print": return run(s,"Preparando impresión…",() => print(s.conversationId,item.id,() => session===s),
          () => feedback("Si no se abrió la impresión, usa Descargar PDF."));
        case "pdf": return run(s,"Preparando PDF…",() => download(s.conversationId,item.id,() => session===s),() => {});
      }
    });
    return {open,close,clear() { close(); drafts.clear(); }};
  }
  return {create};
})();
