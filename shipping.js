// Keep each capture separate from frozen quotes and payment state.
window.BormexShipping = (() => {
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  })[c]);
  const money = new Intl.NumberFormat("es-MX", { style:"currency", currency:"MXN" });
  const price = amount => money.format(amount) + " MXN";
  const dates = new Intl.DateTimeFormat("es-MX", { day:"numeric", month:"short", year:"numeric",
    hour:"2-digit", minute:"2-digit", hourCycle:"h23",timeZone:"America/Mexico_City" });
  const date = value => value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : "";
  const join = values => values.filter(Boolean).join(", ");
  const location = a => join([a.colony, a.city, a.state, a.postalCode]);
  const addressKeys = ["name","company","phone","email","street","interior","postalCode","state","city","colony","reference"];
  const parcelKeys = ["weight","length","width","height"];
  const catalog = window.BormexShippingCatalog;
  // Do not turn an ambiguous number (e.g. one containing an extension)
  // into a different, apparently valid recipient phone at quote time.
  const phone = value => {
    const raw=String(value ?? "").trim();
    const compact=raw.replace(/[\s().-]/g,"");
    if (/^\d{10}$/.test(compact)) return compact;
    return /^\+?521?\d{10}$/.test(compact) ? compact.slice(-10) : raw;
  };
  const address = a => Object.fromEntries(addressKeys.map(k => [k, k === "phone" ? phone(a?.phone) : String(a?.[k] || "")]));
  // A shortened chat title may keep only the city. Never strip a
  // different location or a company with a different name.
  function recipientFromLabel(to) {
    const key = text => String(text || "").trim().normalize("NFC").replace(/\s+/g," ").toLocaleLowerCase("es-MX");
    const route = text => key(text).replace(/\s*-\s*/g,"-").replace(/\.$/,"");
    const city = key(to?.city), state = key(to?.state);
    if (!city) return null;
    function prefix(text) {
      const label=String(text || "").trim().replace(/\s+·\s+/g," · ");
      const pos=label.lastIndexOf(" · ");
      if (pos<1) return "";
      const suffix=route(label.slice(pos+3));
      if (suffix!==route(city) && !(state && suffix===route(city+"-"+state))) return "";
      return label.slice(0,pos).trim();
    }
    const clean=prefix(to.name), name=clean || to.name;
    const business=prefix(to.company);
    const duplicate=business && key(business)===key(name);
    return clean || duplicate ? {...to,name,company:duplicate ? "" : to.company} : null;
  }
  const reviewName = "Quitamos la ubicación del chat de los datos del destinatario. Revisa el nombre completo y la empresa antes de cotizar.";
  const packageIcon = '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7 12 2l9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5v3.3"/></svg>';

  // Reuse the live CRM thread, composer and event listeners. Only the shipping
  // pane is redrawn on a quote, a tab switch or a pending request.
  function dockChat(dialog, pane) {
    const thread = document.getElementById("messageThread");
    const panel = thread.closest(".crm-thread-panel");
    const markers = new Map();

    function move(parent, node, before = null) {
      if (parent.moveBefore && node.isConnected) parent.moveBefore(node,before);
      else parent.insertBefore(node,before);
    }

    function preservePosition(change) {
      const bottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
      const top = () => thread.getBoundingClientRect().top;
      const y = top();
      const anchor = !bottom && [...thread.children].find(el => el.getBoundingClientRect().bottom > y);
      const offset = anchor && anchor.getBoundingClientRect().top - y;
      change();
      if (bottom) thread.scrollTop = thread.scrollHeight;
      else if (anchor?.isConnected) thread.scrollTop += anchor.getBoundingClientRect().top - top() - offset;
      thread.dataset.followBottom = String(bottom);
    }

    function mount() {
      preservePosition(() => {
        for (const node of [panel,document.getElementById("reactionPicker"),document.getElementById("toast")]) {
          if (!node) continue;
          const marker = document.createComment("CRM");
          node.before(marker);
          markers.set(node,marker);
          move(dialog,node,node === panel ? pane : null);
        }
        dialog.showModal();
        pane.querySelector("#shippingTitle").focus({preventScroll:true});
      });
    }

    function unmount() {
      if (!markers.size) return;
      preservePosition(() => {
        panel.querySelectorAll(".chat-popover[open]").forEach(menu => menu.open = false);
        thread.querySelectorAll("[data-ship-address]").forEach(el => el.remove());
        if (dialog.open) dialog.close();
        for (const [node,marker] of markers) {
          move(marker.parentNode,node,marker);
          marker.remove();
        }
        markers.clear();
        dialog.classList.remove("ship-chat-open");
      });
    }

    function show(open) {
      dialog.classList.toggle("ship-chat-open",open);
      const button = pane.querySelector("[data-ship=chat]");
      button.textContent = open ? "Volver a guía" : "Ver chat";
      button.setAttribute("aria-expanded",String(open));
      if (dialog.open && thread.dataset.followBottom === "true") thread.scrollTop = thread.scrollHeight;
    }

    function locate(s) {
      const control = pane.querySelector("[data-ship=locate]");
      if (!control) return;
      const buttons = [...thread.querySelectorAll("[data-ship-address]")];
      const source = buttons.find(b => b.dataset.shipAddress === s.usedMessage) ||
        buttons.reverse().find(b => s.addresses.get(b.dataset.shipAddress)?.fields.street);
      control.hidden = !source;
      return source?.closest(".message-bubble");
    }

    // Keep actions on their actual inbound bubble, including newly loaded pages.
    function annotate(s) {
      if (thread.dataset.conversationId !== s.conversationId) return;
      for (const bubble of thread.querySelectorAll(".message-bubble.inbound")) {
        const id = bubble.dataset.threadKey.slice(4);
        const current = bubble.querySelector("[data-ship-address]");
        if (!s.addresses.has(id)) { current?.remove(); continue; }
        if (current) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.shipAddress = id;
        button.textContent = "Usar datos para la guía";
        bubble.querySelector(".message-meta")?.before(button);
      }
      locate(s);
    }
    return {mount,unmount,show,annotate,locate,panel,thread,preservePosition};
  }

  function selectMessages(s,messages) {
    const rows = window.BormexShippingAddress.candidates({conversationId:s.conversationId,messages});
    s.candidate = rows.find(m => m.auto);
    s.correction = rows.find(m => m.correction);
    s.addresses = new Map(rows.filter(m => Object.keys(m.fields).length).map(m => [String(m.id),m]));
    return s.candidate;
  }

  // A correction invalidates older address suggestions from every source,
  // including a form and a past shipment. Never discard a manual draft.
  function superseded(s,at) {
    return !!s.correction && !(Date.parse(at)>Date.parse(s.correction.at));
  }

  function previousShipment(s) {
    return s.overview.shipments.find(row=>["ready","pending"].includes(row.status));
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
      ${field("email","Correo electrónico",'type="email" maxlength="120" autocapitalize="none"',2,key==="to")}
      ${key==="to" ? '<small class="ship-span-4 ship-email-note">Si dejas el correo vacío, Skydropx usará el del remitente para esta guía.</small>' : ""}
      ${field("street","Calle y número",'maxlength="45"',3)}
      ${field("interior","Interior",'maxlength="20"',1,true)}
      ${field("postalCode","Código postal",'inputmode="numeric" pattern="[0-9]{5}" maxlength="5" placeholder="00000" title="Código postal de 5 dígitos"')}
      ${field("colony","Colonia",`maxlength="80" list="colonies-${key}" placeholder="Elegir o escribir"`)}
      <datalist id="colonies-${key}"></datalist>
      ${field("city","Municipio o alcaldía",'maxlength="80"')}
      ${field("state","Estado",'maxlength="80"')}
      ${key==="to" ? '<p class="ship-span-4 ship-warn" data-review-state aria-live="polite" hidden></p>' : ""}
      <div class="ship-span-4 ship-postal"><select hidden data-colonies="${key}" aria-label="Elegir colonia por código postal"></select>
        <span aria-live="polite" data-postal="${key}">Escribe el código postal para buscar colonias.</span>
        <a href="postal/FUENTE.txt" target="_blank" rel="noopener noreferrer">Datos de GeoNames</a></div>
      ${field("reference","Referencia",key === "from" ? 'maxlength="30"' : 'maxlength="40"',4,key === "to")}
    </div>`;
  }

  // Keep sender and recipient lookups independent. Never let a late response
  // overwrite a different chat, imported address or user edit.
  const states = new Map([
    "Aguascalientes", "Baja California", "Baja California Sur", "Campeche", "Chiapas",
    "Chihuahua", "Ciudad de México|CDMX|Distrito Federal|DF", "Coahuila|Coahuila de Zaragoza",
    "Colima", "Durango", "Guanajuato", "Guerrero", "Hidalgo", "Jalisco", "México|Estado de México|Edomex",
    "Michoacán|Michoacán de Ocampo", "Morelos", "Nayarit", "Nuevo León", "Oaxaca", "Puebla",
    "Querétaro|Querétaro de Arteaga", "Quintana Roo", "San Luis Potosí", "Sinaloa", "Sonora",
    "Tabasco", "Tamaulipas", "Tlaxcala", "Veracruz|Veracruz de Ignacio de la Llave", "Yucatán", "Zacatecas"
  ].flatMap((group, i) => group.split("|").map(name => [stateKey(name), i])));
  function stateKey(value) {
    return value.normalize("NFD").replace(/[\u0300-\u036f.\s]/g, "").toLowerCase();
  }
  function stateWarning(state, places) {
    const expected = places[0]?.state;
    if (!expected || !places.every(p => p.state === expected)) return "";
    const a = states.get(stateKey(expected)), b = states.get(stateKey(state));
    return a !== undefined && b !== undefined && a !== b ?
      "El código postal aparece en " + expected + ". Confirma el estado y el código con el cliente." : "";
  }

  function appliedForm(s) {
    return s.applied && (s.applied===s.overview.form?.latest?.id ? s.overview.form.latest : s.customerForm);
  }

  function postalFields(form,key,valid,changed,applied) {
    const field = k => form.elements[key+"."+k];
    const cp=field("postalCode"), colony=field("colony"), city=field("city"), state=field("state");
    const hint=form.querySelector(`[data-postal="${key}"]`);
    const choose=form.querySelector(`[data-colonies="${key}"]`);
    const list=form.querySelector("#colonies-"+key);
    let previous="", revision=0, options=[];
    const normalize = x => x.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu,"");
    const advisory=form.querySelector("[data-review-state]");
    function advise() {
      if (key!=="to" || !advisory) return;
      const source=applied?.();
      const fromServer=source?.fieldWarnings?.state;
      const same=source && cp.value.trim()===source.address.postalCode && state.value.trim()===source.address.state;
      const message=(same && typeof fromServer==="string" && fromServer) ||
        (source ? stateWarning(state.value,options) : "");
      advisory.textContent=message;
      advisory.hidden=!message;
    }
    state.addEventListener("input",advise);
    function select(index) {
      const row=options[index];
      if (!row) return;
      if (!city.value.trim()) city.value=row.city;
      if (!state.value.trim()) state.value=row.state;
      colony.value=row.colony;
      choose.value=String(index);
      changed?.();
      advise();
      hint.textContent="Revisa los datos sugeridos. Puedes editarlos.";
    }
    choose.onchange=()=>{
      if (!valid()) return;
      if (choose.value==="") { colony.focus(); return; }
      select(Number(choose.value));
      colony.dispatchEvent(new Event("input",{bubbles:true}));
    };
    colony.addEventListener("change",()=>{
      const index=options.findIndex(v=>normalize(v.colony)===normalize(colony.value));
      if (index>=0 && valid()) select(index);
      else choose.value="";
    });
    async function lookup(imported=false) {
      const code=cp.value.trim();
      const id=++revision;
      if (!imported && previous && previous!==code) {
        for (const node of [colony,city,state]) { node.value=""; node.setCustomValidity(""); }
      }
      previous=/^\d{5}$/.test(code) ? code : "";
      list.replaceChildren();
      choose.hidden=true;
      options=[];
      advise();
      if (!previous) { hint.textContent="Escribe el código postal para buscar colonias."; return; }
      hint.textContent="Buscando colonias…";
      const current=()=>valid() && revision===id && cp.value.trim()===code;
      let rows;
      try { rows=await window.BormexPostal.lookup(code); }
      catch {
        if (current()) hint.textContent="No se pudo consultar el código postal. Escribe los datos a mano.";
        return;
      }
      if (!current()) return;
      if (!rows.length) { hint.textContent="No encontramos ese código. Revísalo o escribe el domicilio."; return; }
      options=rows;
      const first=rows[0];
      for (const [node,k] of [[city,"city"],[state,"state"],[colony,"colony"]]) {
        // Never silently clear a missing answer on a newly applied form.
        if (!(imported && applied?.()) && !node.value.trim() && rows.every(row=>row[k]===first[k])) node.value=first[k];
      }
      changed?.();
      advise();
      const index=rows.findIndex(row=>normalize(row.colony)===normalize(colony.value));
      if (rows.length>1) {
        choose.replaceChildren(new Option(`Elegir entre ${rows.length} colonias`,""));
        for (const [i,row] of rows.entries()) {
          choose.add(new Option(row.colony,String(i)));
          list.append(new Option(row.colony));
        }
        if (index>=0) choose.value=String(index);
        choose.hidden=false;
      }
      hint.textContent=colony.value && index<0 ? "Conservamos la colonia escrita. Verifica que corresponda al código postal." :
        rows.length>1 && !colony.value ? "Selecciona la colonia o escríbela." : "Revisa los datos sugeridos. Puedes editarlos.";
    }
    cp.addEventListener("input",()=>lookup());
    lookup(true);
    return ()=>lookup(true);
  }

  const formatDevice = code => String(code).replace(/^(\d{4})(\d{4})$/,"$1 $2");
  const deviceCode = code => esc(formatDevice(code));

  function devices(s) {
    const list = approved => s.devices.filter(d=>d.approved===approved).map(d =>
      `<div class="ship-rate ship-device" role="group" aria-label="Equipo ${deviceCode(d.code)}">
        <div><b class="ship-code">${deviceCode(d.code)}</b>
          <p>${approved ? "Autorizado" : "Solicitado"} · ${esc(date(d.approvedAt || d.createdAt))}</p>
          ${approved ? `<strong>${d.canBuy===true ? "Puede comprar guías" : "Sin permiso de compra"}</strong>` : ""}</div>
        ${approved && typeof d.canBuy==="boolean" ?
          `<button type="button" data-ship="${d.canBuy ? "revoke-buy" : "grant-buy"}" data-device="${esc(d.id)}">${d.canBuy ? "Retirar permiso de compra" : "Permitir compras"}</button>` : ""}
        <button type="button" data-ship="${approved ? "revoke-device" : "approve-device"}"
          data-device="${esc(d.id)}" class="${approved ? "" : "ship-primary"}">${approved ? "Retirar acceso" : "Autorizar"}</button></div>`
    ).join("");
    return `<section class="ship-card">
      <div class="ship-row"><h3>Equipos de Ventas</h3>
        <button type="button" data-ship="devices">Actualizar</button></div>
      <p>En el otro equipo, abre Guías desde cualquier chat. Autoriza solo si el número coincide con el de su pantalla.</p>
      <div class="ship-note">Autorizar permite cotizar y consultar guías y PDF en todos los chats de ese navegador. El permiso de compra se da por separado y permite usar el saldo de Skydropx.</div>
      <h4>Solicitudes pendientes</h4>
      ${list(false) || "<p>Sin solicitudes. Cuando abran Guías, pulsa Actualizar.</p>"}
    </section>
    <section class="ship-card"><h3>Equipos autorizados</h3>
      ${list(true) || "<p>Aún no hay equipos autorizados.</p>"}
    </section>`;
  }

  function connection(s) {
    if (s.overview.activation) {
      return `<section class="ship-card ship-activation">
        <div class="ship-row"><h3>Activa Guías en este equipo</h3>
          <b class="ship-code" data-ship-code>${deviceCode(s.overview.activation.code)}</b></div>
        <p>Pide a Administración que autorice este número en <strong>Guías → Equipos</strong>. Puedes llenar el formulario mientras esperas.</p>
        <div class="ship-row"><small data-ship-wait>Se activará automáticamente.</small>
          <button type="button" data-ship="check-device">Comprobar acceso</button></div>
      </section>`;
    }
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

  const reviewLabels = {name:"nombre",company:"empresa",phone:"teléfono",email:"correo",
    street:"calle y número",interior:"interior",postalCode:"código postal",colony:"colonia",
    city:"municipio",state:"estado",reference:"referencia"};
  // Customer forms have stricter requirements than operator-entered addresses.
  // Recheck edited values locally, including replies from older WhatsApp forms.
  function validEmail(value) {
    const [local, domain, ...extra] = value.split("@");
    if (!local || !domain || extra.length || /[\s<>,;:"()[\]\\]/.test(value) ||
        local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
    const labels = domain.split(".");
    return labels.length > 1 && labels.every(label =>
      /^[\p{L}\d](?:[\p{L}\d-]{0,61}[\p{L}\d])?$/u.test(label)) && /^\p{L}{2,63}$/u.test(labels.at(-1));
  }

  function formErrors(source,values=source?.address) {
    if (!source?.address || !values) return {};
    const read=a=>Object.fromEntries(addressKeys.map(k=>[k,String(a[k] ?? "").trim()]));
    const a=read(values), original=read(source.address), issues={};
    const limits={name:30,company:60,email:120,street:45,interior:20,colony:80,city:80,state:80,reference:40};
    const hasText=v=>/[\p{L}\d]/u.test(v);
    for (const k of addressKeys) {
      if (!a[k] && k!=="company" && k!=="interior") issues[k]="Falta este dato del cliente.";
      else if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(a[k])) issues[k]="Escribe el dato en una sola línea.";
      else if (a[k].length>limits[k]) issues[k]="Usa hasta "+limits[k]+" caracteres.";
    }
    if (!/\p{L}/u.test(a.name) || !/^[\p{L}\p{M} '’\-]+$/u.test(a.name)) issues.name||="Pide el nombre completo sin puntos, números ni ubicación.";
    if (!/^\d{10}$/.test(phone(a.phone))) issues.phone||="El teléfono debe tener 10 dígitos.";
    if (!validEmail(a.email)) issues.email||="Revisa el correo, por ejemplo nombre@ejemplo.com.";
    if (!/^(?!00)\d{5}$/.test(a.postalCode)) issues.postalCode||="Usa un código postal mexicano de 5 dígitos.";
    if (!/\p{L}/u.test(a.street) && !/^\d+\s*#\s*\d+$/.test(a.street)) issues.street||="Indica la calle o un cruce numerado como 5 # 31.";
    const combined=a.interior && a.street.length+6+a.interior.length>45;
    if (combined) {
      issues.street||="La calle y el interior con « Int. » deben sumar hasta 45 caracteres.";
      issues.interior||="Abrevia la calle o el interior hasta que quepan en 45 caracteres.";
    }
    for (const k of ["city","state"]) if (!/\p{L}/u.test(a[k])) issues[k]||="Escribe el nombre con letras.";
    for (const k of ["colony","reference"]) if (!hasText(a[k])) issues[k]||="Incluye letras o números.";
    const pairChanged=original.interior && original.street.length+6+original.interior.length>45 &&
      (a.street!==original.street || a.interior!==original.interior);
    for (const k of addressKeys) {
      // An unchanged server finding stays in force. A combined street limit
      // can be resolved by shortening either half of the printed address.
      if (a[k]!==original[k] || (pairChanged && (k==="street" || k==="interior"))) continue;
      const detail=source.fieldErrors?.[k];
      if (typeof detail==="string" && detail.trim()) issues[k]=detail.trim();
      else if (Array.isArray(source.address.reviewFields) && source.address.reviewFields.includes(k)) {
        issues[k]||="Confirma este dato con el cliente y corrígelo.";
      }
    }
    return issues;
  }

  const fieldTitle=k=>reviewLabels[k][0].toUpperCase()+reviewLabels[k].slice(1);

  function questionText(keys) {
    const questions={name:"Nombre completo sin puntos ni ubicación",phone:"Teléfono de 10 dígitos",
      email:"Correo electrónico completo",postalCode:"Código postal de 5 dígitos",
      street:"Calle y número",city:"Municipio o alcaldía",reference:"Referencia de entrega de hasta 40 caracteres"};
    return "Hola, para preparar tu envío, ¿me ayudas a confirmar estos datos?\n"+
      keys.map(k=>"• "+(questions[k] || fieldTitle(k))).join("\n")+"\n¡Gracias!";
  }

  function reviewBox(errors,applied) {
    const keys=addressKeys.filter(k=>errors[k]);
    if (!keys.length) return "";
    return `<div class="ship-field-review" data-form-review>
      <strong>${applied ? "Corrige estos datos antes de cotizar" : "Revisa el formulario recibido · Sin aplicar"}</strong>
      <ul>${keys.map(k=>`<li data-review-key="${k}">${applied ?
        `<button type="button" data-ship="review-field" data-field="${k}">${esc(fieldTitle(k))}</button>` :
        `<b>${esc(fieldTitle(k))}</b>`} · <span>${esc(errors[k])}</span></li>`).join("")}</ul>
      <button type="button" data-ship="copy-question">Copiar pregunta para el cliente</button>
    </div>`;
  }

  function formInfo(s) {
    if (s.overview.formUnavailable) return `<div class="ship-note ship-attention" role="alert">
      No se pudo consultar el formulario del cliente. Pulsa Actualizar antes de usar una dirección anterior.
      <button type="button" data-ship="form-info">Actualizar</button></div>`;
    const {pending,latest}=s.overview.form || {};
    const whatsapp=s.channel==="whatsapp";
    const native=whatsapp && s.overview.form?.nativeAvailable===true;
    const unavailable=whatsapp && !native;
    const limited=native && s.overview.form.nativeLimited===true;
    const filled=latest && s.applied===latest.id;
    const review=latest && !filled && (latest.fieldErrors || latest.address?.reviewFields) ? reviewBox(formErrors(latest),false) : "";
    const label=pending ? (whatsapp ? "Volver a preparar formulario" : "Volver a pasar el enlace al chat") :
      latest ? "Pedir nuevos datos" : "Pedir datos por chat";
    return `${latest ? `<div class="ship-row"><div>
        <strong>${review ? "Formulario para revisar" : filled ? "Datos del formulario en la guía" : "Formulario recibido"} · ${esc(date(latest.submittedAt))}</strong>
        <p>${esc(join([latest.address.name,latest.address.postalCode,latest.address.city]))}</p></div>
        <button type="button" data-ship="form-use">${filled ? "Restaurar datos" : "Usar datos"}</button></div>` : ""}
      ${review}
      ${!filled && latest?.fieldWarnings?.state ? `<p class="ship-warn">${esc(latest.fieldWarnings.state)}</p>` : ""}
      <div class="ship-row">
        <button type="button" data-ship="form-link" ${native ? 'data-native="true"' : unavailable ? "disabled" : ""}>${label}</button>
        <button type="button" class="ship-text" data-ship="form-info">Actualizar</button>
        ${pending ? '<button type="button" class="ship-text" data-ship="form-cancel">Cancelar solicitud</button>' : ""}
      </div>
      ${unavailable ? "<small>El formulario de WhatsApp no está disponible. Pulsa Actualizar para volver a comprobarlo.</small>" : ""}
      ${pending ? "<small>Solicitud vigente · Vence el "+esc(date(pending.expiresAt))+"</small>" : ""}
      ${!unavailable ? `<small>${native ? "El cliente completa sus datos dentro de WhatsApp." : "Formulario de un solo uso."} Revisa el mensaje y pulsa Enviar.</small>` : ""}
      ${limited ? '<small>Meta limita los envíos hasta verificar el negocio.</small>' : ""}`;
  }

  function newGuide(s) {
    const corrected = !s.applied && recipientFromLabel(s.draft.to);
    if (corrected) {
      s.draft.to = corrected;
      s.reviewName = corrected.name;
    }
    const {from,to,parcel,folio} = s.draft;
    const {configured,canBuy} = s.overview;
    const note = s.manualAddress ? "Domicilio editado en esta guía. Revísalo antes de cotizar." :
      s.fromQuote ? "Datos de la cotización guardada. Revisa el domicilio antes de cotizar." :
      s.applied ? "Datos recibidos por formulario. Revisa el domicilio antes de cotizar." :
      s.autoFilled ? "Datos tomados del mensaje. Revisa la dirección antes de cotizar." :
      s.restored ? "Conservamos los datos que capturaste. Puedes usar otro mensaje." :
      superseded(s,previousShipment(s)?.createdAt) ? "El cliente indicó una corrección. Confirma el domicilio antes de cotizar." :
      s.overview.recipient ?
      "Usamos los datos del último envío. Confirma la dirección con el cliente." : "Revisa que el nombre y el teléfono sean los de quien recibe.";
    const originReady = from.street && from.name && from.postalCode;
    return `${connection(s)}
      ${configured && !canBuy ? '<div class="ship-note">Puedes cotizar. Para comprar, pide a Administración el permiso de compra en Guías → Equipos.</div>' : ""}
      <form id="shippingDraft" method="dialog" autocomplete="off" novalidate>
        ${s.overview.quotes?.length ? `<div class="ship-note ship-row"><span>Última cotización · ${esc(date(s.overview.quotes[0].createdAt))}</span>
          <button type="button" data-ship="resume" data-i="0" class="ship-primary">Retomar cotización</button></div>` : ""}
        <section class="ship-card">
          <div class="ship-row"><h3>Destinatario</h3>
            <button hidden type="button" class="ship-text" data-ship="locate">Ver mensaje</button>
          </div>
          <p class="ship-warn" data-ship-name-review ${s.reviewName && s.reviewName===to.name ? "" : "hidden"}>${reviewName}</p>
          <p class="ship-warn" data-ship-name-signs ${!s.applied && /[.·]/.test(to.name) ? "" : "hidden"}>Skydropx puede rechazar nombres con puntos. Comprueba el nombre completo de quien recibe y evita abreviaturas.</p>
          <p data-destination-note>${note}</p>
          ${!s.overview.activation && configured ? `<div class="ship-request" data-request aria-live="polite">${formInfo(s)}</div>` : ""}
          <div data-applied-review aria-live="polite"></div>
          ${addressInputs("to",to)}<div data-reference-note>${referenceNote(to.reference)}</div>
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
            ${catalog.markup("consignment",esc)}
            ${catalog.markup("package",esc)}
            ${input("folio","Folio del pedido",folio,'maxlength="60"',4,true)}
          </div>
          <div class="ship-protection">
            <label class="ship-toggle"><span>Seguro de envío <small>Protección Skydropx</small></span>
              <input name="parcel.insured" type="checkbox" role="switch" aria-controls="shipValue" ${parcel.insured ? "checked" : ""}></label>
            <div id="shipValue" ${parcel.insured ? "" : "hidden"}>
              ${input("parcel.declaredValue","Valor de la mercancía (MXN)",parcel.declaredValue,`type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00" ${parcel.insured ? "" : "disabled"}`,4)}
              <div class="ship-row ship-insurance-tools">
                <span>El precio depende del trayecto, el paquete y el valor declarado.</span>
                <button type="button" data-ship="insurance" ${!configured ? "disabled" : ""}>Consultar costo del seguro</button>
              </div>
              <div data-ship-premium aria-live="polite"></div>
            </div>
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
  const cover = p => p?.insured ? "Con protección · Valor declarado " + price(p.declaredValue) : "Sin protección adicional";
  // amount already includes the premium. Do the subtraction in cents so the
  // two displayed components always add up to the quoted purchase amount.
  function insuranceCost(r) {
    if (!r?.insured || !Number.isFinite(r.amount) || !Number.isFinite(r.protectionAmount)) return null;
    const total=Math.round(r.amount*100), fee=Math.round(r.protectionAmount*100);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(fee) || fee<0 || fee>=total) return null;
    return {base:(total-fee)/100, fee:fee/100};
  }
  function premium(r) {
    if (!r.insured) return "";
    const cost=insuranceCost(r);
    return cost ? `<p class="ship-premium"><span>Envío ${price(cost.base)}</span> <strong>Seguro ${price(cost.fee)}</strong></p>` :
      '<p class="ship-warn">Seguro sin desglose. Actualiza la cotización.</p>';
  }
  function insuranceSummary(rates) {
    const costs=rates.map(insuranceCost);
    if (!costs.length || costs.some(c=>!c)) return "";
    const fees=new Set(costs.map(c=>c.fee));
    return fees.size===1 ? `<div class="ship-insurance-summary"><span>Seguro incluido en el total</span><strong>${price(costs[0].fee)}</strong></div>` :
      '<p>El costo del seguro cambia según el servicio. Revisa el desglose de cada opción.</p>';
  }
  function includedFee(r) {
    const cost=insuranceCost(r);
    return cost ? " (incluye seguro de "+price(cost.fee)+")" : "";
  }

  function quotes(s) {
    return `<div class="ship-row"><h3>Cotizaciones de este chat</h3><button type="button" data-ship="quotes">Recargar</button></div>
      ${s.overview.quotes.map((q,i) => `<section class="ship-card">
        <div class="ship-row"><span class="ship-tag ${expired(q) ? "ship-attention":"ship-ok"}">${expired(q) ? "Actualizar tarifas" : q.choice ? "Opción elegida" : q.options.length ? "Propuesta guardada" : "Cotizada"}</span>
          <time>${esc(date(q.createdAt))}</time></div>
        <strong>${esc(q.draft.to.name)}${q.draft.folio ? " · Folio "+esc(q.draft.folio) : ""}</strong>
        <p>${route(q.draft)} · ${esc(q.draft.to.city)}</p><p>${cover(q.draft.parcel)}</p>
        ${q.options.map((r,i) => `<div><div class="ship-row"><span>${i+1}. ${rateTitle(r)}</span><b>${price(r.amount)}</b></div>${premium(r)}</div>`).join("")}
        ${q.choice ? `<div class="ship-note">Elección guardada · ${rateTitle(q.choice)} · ${price(q.choice.amount)}${premium(q.choice)}</div>` : ""}
        <button type="button" data-ship="resume" data-i="${i}" class="ship-primary">Retomar cotización</button>
      </section>`).join("") || '<p class="ship-card">Al cotizar se guardarán aquí los datos del envío y las tarifas.</p>'}`;
  }

  function matchingRate(r,rates) {
    // A refreshed quote can reuse an ID. Never carry a customer's selection
    // over to a different carrier, service or protection.
    const same = x => x.carrier === r.carrier && x.service === r.service &&
      x.currency === r.currency && Boolean(x.insured) === Boolean(r.insured) &&
      (!r.insured || x.declaredValue === r.declaredValue);
    const exact = rates.findIndex(x => x.id === r.id && same(x));
    if (exact !== -1) return exact;
    const matches = rates.filter(same);
    return matches.length === 1 ? rates.indexOf(matches[0]) : -1;
  }

  function offerText(options) {
    return [options[0]?.insured ? "Te comparto las opciones de envío con protección incluida." : "Te comparto las opciones de envío.", ...options.map((r,i) =>
      `${i+1}. ${r.carrier} · ${r.service} · ${price(r.amount)}${includedFee(r)}` + (r.days == null ? "" : " · "+delivery(r.days))),
      "¿Cuál prefieres? La tarifa se confirma al comprar la guía."].join("\n");
  }

  // A proposal is stored as one ordered selection, even when the channel
  // needs several drafts. Keep whole rates, prices and numbering together.
  function offerParts(options,channel) {
    if (!options.length) return [];
    const fits = channel === "instagram"
      ? text => new TextEncoder().encode(text).length <= 1000
      : text => Array.from(text).length <= (channel === "whatsapp" ? 4096 : 2000);
    const full = offerText(options);
    if (fits(full)) return [full];
    const heading = "Opciones de envío" + (options[0].insured ? " con protección incluida" : "") + " y plazos estimados";
    const end = "¿Cuál prefieres? La tarifa se confirma al comprar la guía.";
    const lines = options.map((r,i) => {
      const days = r.days == null ? "" : Number(r.days) === 0 ? " · mismo día" :
        ` · ${r.days} ${Number(r.days) === 1 ? "día" : "días"}`;
      return `${i+1}. ${r.carrier} · ${r.service} · ${price(r.amount)}${includedFee(r)}${days}`;
    });
    const compact = [heading,...lines,end].join("\n");
    if (fits(compact)) return [compact];

    // Reserve room for the widest possible part number before grouping.
    const part = (rows,i,count) => [`${heading} · Parte ${i} de ${count}`,...rows,end].join("\n");
    const groups = [];
    let rows = [];
    for (const line of lines) {
      if (!fits(part([...rows,line],lines.length,lines.length))) {
        if (!rows.length || !fits(part([line],lines.length,lines.length))) return [];
        groups.push(rows);
        rows = [];
      }
      rows.push(line);
    }
    groups.push(rows);
    return groups.map((group,i) => part(group,i+1,groups.length));
  }

  function proposalIds(q,index) {
    const ids = oldProposal(q) ? [] : q.options.map(r => r.id);
    if (index == null) {
      if (ids.length === q.rates.length) return [];
      return [...new Set([...ids,...q.rates.map(r=>r.id)])];
    }
    const id = q.rates[index].id;
    return ids.includes(id) ? ids.filter(x => x !== id) : [...ids,id];
  }

  function proposalPreview(parts) {
    return `<section class="ship-card"><h3>Propuesta en ${parts.length} mensajes</h3>
      <p>Pasa cada parte al chat y pulsa Enviar antes de preparar la siguiente. Las opciones conservan su número.</p></section>
      ${parts.map((text,index) => `<section class="ship-card">
        <h4>Parte ${index+1} de ${parts.length}</h4>
        <p>${esc(text).replaceAll("\n","<br>")}</p>
        <button type="button" class="ship-primary" data-ship="share-part" data-i="${index}">Pasar parte ${index+1} al chat</button>
      </section>`).join("")}`;
  }

  function oldProposal(q) {
    return q.options.some(r => {
      const live = q.rates[matchingRate(r,q.rates)];
      return !live || live.id !== r.id || live.amount !== r.amount || live.days !== r.days || live.protectionAmount !== r.protectionAmount;
    });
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
      live.amount !== r.amount || live.days !== r.days || live.protectionAmount !== r.protectionAmount ?
        "Ahora "+price(live.amount)+includedFee(live)+" · "+delivery(live.days) : "";
    return `<div class="ship-rate"><div><strong>${esc(label)} · ${rateTitle(r)}</strong><p>${price(r.amount)} · ${delivery(r.days)}</p>
      ${premium(r)}${change ? `<p class="ship-warn">${esc(change)}</p>` : ""}</div>
      ${live && !expired(q) ? `<button type="button" data-ship="use-option" data-i="${idx}">${change ? "Revisar cambio" : "Elegir"}</button>` : ""}</div>`;
  }

  function rates(s) {
    const q = s.quote;
    const stale = expired(q);
    const previous = oldProposal(q);
    return `<section class="ship-card">
      <div class="ship-row"><h3>${q.quoteId ? "Cotización guardada" : "Tarifas de Skydropx"}</h3>
        ${q.quoteId ? '<button type="button" data-ship="requote">Actualizar tarifas</button>' : ""}</div>
      <p>${esc(s.draft.to.name)} · ${route(s.draft)}</p><p>${cover(s.draft.parcel)}</p>
      ${stale ? "" : insuranceSummary(q.rates)}
      ${stale ? '<p class="ship-note ship-attention">Actualiza las tarifas para continuar. Conservamos las direcciones, el paquete y las opciones originales.</p>' : ""}
      ${q.choice ? savedRate(q.choice,q,"Elección guardada") : ""}
      ${q.options.length ? `<h4>${previous ? "Propuesta anterior" : "Propuesta para el cliente"}</h4>
        ${q.options.map((r,i) => savedRate(r,q,"Opción "+(i+1))).join("")}
        ${previous && !stale ? `<p>Al seleccionar tarifas nuevas reemplazarás esta propuesta.</p>
          ${renewedOptions(q) ? '<button type="button" data-ship="renew-options">Mantener opciones con tarifas actuales</button>' : ""}` : ""}` : ""}
    </section>
    <section class="ship-card">
      <div class="ship-row"><h3>Tarifas de Skydropx</h3>
        ${!stale && q.rates.length > 1 ? `<button type="button" data-ship="all-options">${!previous && q.options.length === q.rates.length ? "Quitar todas" : "Proponer todas"}</button>` : ""}</div>
      <p>${q.rates.length ? "Marca las opciones que quieras. Se guardan en el orden en que las elijas." : s.draft.parcel.insured ?
        "No hay tarifas con protección confirmada. Revisa el valor declarado o desactiva el seguro y vuelve a cotizar." :
        "No hay tarifas para este trayecto. Revisa las direcciones y las medidas del paquete."}</p>
      ${q.rates.map((r,index) => {
        const pos = previous ? -1 : q.options.findIndex(x => x.id===r.id);
        return `<div class="ship-rate"><div><strong>${rateTitle(r)}</strong>
          <p>${delivery(r.days)}</p>${premium(r)}</div>
          <b>${r.insured ? "Total " : ""}${price(r.amount)}</b>
          ${stale ? "" : `<button type="button" data-ship="option" aria-pressed="${pos>=0}" data-i="${index}">
            ${pos>=0 ? "✓ Opción "+(pos+1) : "+ Proponer"}</button>
          <button type="button" data-ship="rate" data-i="${index}">Elegir</button>`}
        </div>`;
      }).join("")}
      ${s.overview.canBuy ? "" : "<p>Puedes guardar la elección para que alguien con permiso de compra genere la guía.</p>"}
    </section>`;
  }

  function review(s) {
    const {from,to,parcel,folio} = s.draft;
    const r = s.rate;
    function place(title, a) {
      return `<div><h4>${title}</h4><strong>${esc(join([a.name,a.company && a.company !== a.name ? a.company : ""]))}</strong>
        <p>${esc(join([a.street,a.interior && "Int. "+a.interior,location(a)]))}</p>${a.reference ? `<p>${esc(a.reference)}</p>` : ""}
        <p>${esc(a.phone)}${a.email ? " · "+esc(a.email) : ""}</p>
        ${a===to && !a.email ? '<p>Para esta guía se usará el correo del remitente.</p>' : ""}</div>`;
    }
    return `<section class="ship-card ship-review">
      <h3>Revisa tu envío${folio ? " · "+esc(folio) : ""}</h3>
      <div class="ship-rate"><div><strong>${esc(r.carrier)} · ${esc(r.service)}</strong>
        <p>${delivery(r.days)}</p></div><b data-ship-current>${price(r.amount)}</b></div>
      <div class="ship-protection">
        <label class="ship-toggle"><span>Seguro de envío
          <small data-ship-coverage-label>${parcel.insured ? "Con protección" : "Sin protección adicional"}</small></span>
          <input type="checkbox" role="switch" aria-label="Seguro de envío" data-ship-insured
            aria-controls="reviewDeclaredValue" ${parcel.insured ? "checked" : ""}></label>
        <label id="reviewDeclaredValue" ${parcel.insured ? "" : "hidden"}>Valor de la mercancía (MXN)
          <input data-ship-value type="number" required min="0.01" step="0.01" inputmode="decimal"
            placeholder="0.00" value="${esc(parcel.declaredValue ?? s.previousRate?.declaredValue ?? "")}"></label>
        <div data-ship-current>${premium(r)}</div>
        <div data-ship-coverage-actions hidden>
          <p>Último total · ${price(r.amount)}. Actualiza la tarifa para ver el nuevo importe con el mismo servicio.</p>
          <div class="ship-buttons">
            <button type="button" class="ship-primary" data-ship="apply-insurance">Actualizar tarifa</button>
            <button type="button" data-ship="cancel-insurance">Cancelar cambio</button>
          </div>
        </div>
      </div>
      ${s.previousRate && s.previousRate.amount !== r.amount ? `<p data-ship-current class="ship-note ship-attention">Precio anterior · ${price(s.previousRate.amount)}. El nuevo costo es ${price(r.amount)}.</p>` : ""}
      ${r.insured && s.previousRate && s.previousRate.protectionAmount !== r.protectionAmount && insuranceCost(s.previousRate) ?
        `<p data-ship-current class="ship-note ship-attention">Seguro anterior · ${price(s.previousRate.protectionAmount)}. Revisa el nuevo importe.</p>` : ""}
      ${s.overview.canBuy ? `<section data-ship-current class="ship-balance" aria-labelledby="shipBalanceTitle">
        <div class="ship-row"><h4 id="shipBalanceTitle">Saldo de Skydropx</h4>
          <button type="button" data-ship="balance">Actualizar saldo</button></div>
        <div data-ship-balance id="shipBalance" aria-live="polite" aria-atomic="true"></div>
      </section>` : ""}
      <p data-ship-current class="ship-warn">${s.overview.canBuy ? "Verifica que recibiste el pago. Al confirmar, Skydropx cobrará la guía " +
        (parcel.insured ? "con la protección incluida en el total." : "sin protección adicional.") : "Elección guardada. Un equipo con permiso de compra podrá generar la guía cuando reciban el pago."}</p>
      <div class="ship-check">${place("Remitente",from)}${place("Destinatario",to)}</div>
      <h4>Paquete</h4><p>${esc(parcel.weight)} kg · ${esc(parcel.length)} × ${esc(parcel.width)} × ${esc(parcel.height)} cm</p>
      <p>Producto · <strong data-description="consignment"></strong>Clave SAT ${esc(parcel.consignmentNote)}</p>
      <p>Empaque · <strong data-description="package"></strong>${esc(parcel.packageType)}</p>
      <p>La guía se comparte por separado desde Historial.</p>
    </section>`;
  }

  const labelReady = item => item?.status === "ready" && item.hasLabel;
  const trackingReady = item => item?.status === "ready" && item.tracking;

  function history(s) {
    const states = {ready:"Guía lista", pending:"En proceso", buying:"Compra en curso", failed:"No disponible", uncertain:"Por verificar"};
    return `<div class="ship-row"><h3>Guías de este chat</h3><button type="button" data-ship="reload">Recargar</button></div>
      ${s.overview.shipments.map((item,index) => `<section class="ship-card">
        <div class="ship-row"><span class="ship-tag ${item.status === "ready" ? "ship-ok" : item.status === "pending" ? "" : "ship-attention"}">${states[item.status] || "Por verificar"}</span>
        <time>${esc(date(item.createdAt))}</time></div>
        <div class="ship-row"><strong>${esc(join([item.carrier,item.service]))}</strong><b>${price(item.amount)}</b></div>
        ${item.insured ? `<p>Protección solicitada · Valor declarado ${price(item.declaredValue)}</p>${premium(item)}` : ""}
        <p>${esc(item.recipientName)}${item.folio ? " · Folio "+esc(item.folio) : ""}</p>
        ${trackingReady(item) ? `<p>Rastreo <strong class="ship-tracking">${esc(item.tracking)}</strong></p>` : ""}
        ${item.message ? `<p>${esc(item.message)}</p>` : ""}
        ${item.status==="failed" && recipientFromLabel(item.retryDraft?.to) ?
          '<p class="ship-warn" data-ship-name-diagnosis>Los datos del destinatario incluyen la ubicación del chat. Pulsa «Recuperar datos» y revisa el nombre completo de quien recibe y la empresa antes de volver a cotizar.</p>' : ""}
        ${["uncertain","buying"].includes(item.status) ? '<p class="ship-warn">Verifica el envío en Skydropx antes de comprar otra guía.</p>' : ""}
        <div class="ship-buttons">
          ${labelReady(item) ? `<button type="button" data-ship="pdf" data-i="${index}" class="ship-primary">Descargar PDF</button>` : ""}
          ${labelReady(item) ? `<button type="button" data-ship="print" data-i="${index}">Imprimir</button>` : ""}
          ${s.channel === "instagram" ? trackingReady(item) ? `<button type="button" data-ship="send-label" data-i="${index}">Enviar rastreo</button>` : "" :
            labelReady(item) ? `<button type="button" data-ship="send-label" data-i="${index}">Enviar guía</button>` : ""}
          ${item.canRefresh ? `<button type="button" data-ship="refresh" data-i="${index}">Actualizar</button>` : ""}
          ${s.overview.canManageDevices && item.status==="failed" && !item.canRefresh ? `<button type="button" data-ship="review-attempt" data-i="${index}">Verificar intento</button>` : ""}
          ${item.retryDraft ? `<button type="button" data-ship="retry-quote" data-i="${index}">Recuperar datos</button>` : ""}
        </div>
        ${labelReady(item) ? '<small>Revisa el mensaje en el chat y pulsa Enviar para compartirlo.</small>' : ""}
      </section>`).join("") || `<p class="ship-card">${s.unverified ? "El resultado de la compra está pendiente de verificación." : "Todavía no hay guías en este chat."}</p>`}`;
  }

  // Keep unfinished captures on this browser. Only open the store after
  // the server has checked access. Neither the panel code nor any Skydropx
  // secret participates in the draft. Use a non-exportable device key.
  const draftPrefix = role => "bormex.guia.v1."+role+".";
  const draftKeys = new Map();
  async function deviceKey(role) {
    const candidate=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    return new Promise((resolve,reject)=>{
      const db=indexedDB.open("bormex.guias.v1",1);
      db.onupgradeneeded=()=>db.result.createObjectStore("keys");
      db.onerror=db.onblocked=()=>reject(new Error("Sin acceso al almacenamiento"));
      db.onsuccess=()=>{
        const conn=db.result;
        try {
          const tx=conn.transaction("keys","readwrite");
          const store=tx.objectStore("keys"), current=store.get(role);
          current.onsuccess=()=>{ if (!current.result) store.add(candidate,role); };
          tx.oncomplete=()=>resolve(current.result || candidate);
          tx.onabort=()=>reject(tx.error);
        } catch (e) { reject(e); }
        finally { conn.close(); }
      };
    });
  }

  async function openDraftStore(role,scope) {
    if (!draftKeys.has(role)) draftKeys.set(role,deviceKey(role).catch(e=>{draftKeys.delete(role);throw e;}));
    const aad=new TextEncoder().encode(scope);
    const [key,hash]=await Promise.all([draftKeys.get(role),crypto.subtle.digest("SHA-256",aad)]);
    const name=draftPrefix(role)+Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
    const params=iv=>({name:"AES-GCM",iv,additionalData:aad});
    let previous=localStorage.getItem(name), change=0;
    let saved;
    if (previous) {
      const bytes=Uint8Array.from(atob(previous),c=>c.charCodeAt(0));
      const plain=await crypto.subtle.decrypt(params(bytes.slice(0,12)),key,bytes.slice(12));
      saved=JSON.parse(new TextDecoder().decode(plain));
      if (!saved?.draft?.to || !saved.draft.from || !saved.draft.parcel) throw new Error("Borrador incompleto");
    }
    return {
      saved,
      name,
      async write(json) {
        const revision=++change, iv=crypto.getRandomValues(new Uint8Array(12));
        const sealed=await crypto.subtle.encrypt(params(iv),key,new TextEncoder().encode(json));
        if (change!==revision) return;
        // A stale tab must not replace edits or recreate a purchased package.
        if (localStorage.getItem(name)!==previous) return "conflict";
        const payload=btoa(String.fromCharCode(...iv,...new Uint8Array(sealed)));
        localStorage.setItem(name,payload);
        previous=payload;
        return "saved";
      },
      remove() {
        change++;
        if (localStorage.getItem(name)!==previous) return false;
        localStorage.removeItem(name);
        previous=null;
        return true;
      },
      cancel() { change++; }
    };
  }

  function create({api,download,share,print,syncRequest}) {
    const dialog = document.createElement("dialog");
    dialog.id = "shippingDialog";
    dialog.setAttribute("aria-labelledby","shippingTitle");
    dialog.setAttribute("aria-describedby","shippingContact");
    const pane = document.createElement("div");
    pane.id = "shippingPane";
    dialog.append(pane);
    document.getElementById("crmView").append(dialog);
    const chat = dockChat(dialog,pane);
    const $ = selector => pane.querySelector(selector);
    const drafts = new Map();
    const draftsText = new WeakMap();
    const draftSources = new WeakMap();
    const pendingDrafts = new WeakSet();
    const buying = new Set();
    let session;

    const saving=new Map();
    const labels={
      saving:"Guardando borrador…", saved:"Borrador guardado en este navegador",
      restored:"Borrador recuperado", unavailable:"Sin guardar en este navegador",
      pending:"Borrador solo en esta pestaña", conflict:"Otra pestaña cambió el borrador. Reabre Guías."
    };
    function draftStatus(s,status) {
      s.draftStatus=status;
      if (session!==s || s.view!=="new") return;
      const label=$("[data-draft-status]");
      if (!label) return;
      label.textContent=labels[status] || "Envío nacional · México";
      label.classList.toggle("ship-warn",["unavailable","conflict"].includes(status));
      $("[data-ship=discard]").hidden=!(s.dirty || s.restored) || status==="conflict";
    }
    function saveCapture(s,pending) {
      const source={draftQuoteId:s.draftQuoteId,addressAt:s.addressAt,verified:s.verified,reviewName:s.reviewName,
        manualAddress:s.manualAddress,applied:s.applied,usedMessage:s.usedMessage,
        customerForm:s.applied ? s.customerForm : null};
      const record={draft:s.draft,pending,source};
      const json=JSON.stringify(record);
      draftsText.set(s.draft,pending);
      draftSources.set(s.draft,source);
      if (s.lastCapture===json || s.draftStatus==="conflict") return;
      s.lastCapture=json;
      drafts.delete(s.key);
      drafts.set(s.key,s.draft);
      if (drafts.size>30) drafts.delete(drafts.keys().next().value);
      if (s.overview?.activation) {
        pendingDrafts.add(s.draft);
        return draftStatus(s,"pending");
      }
      if (!s.store) return draftStatus(s,"unavailable");
      draftStatus(s,"saving");
      const job=s.store.write(json).then(status=>{
        if (!status || s.lastCapture!==json) return;
        if (status==="conflict" || drafts.get(s.key)===record.draft) drafts.delete(s.key);
        draftStatus(s,status);
      }).catch(()=>{
        if (s.lastCapture===json) {
          s.lastCapture=null;
          draftStatus(s,"unavailable");
        }
      }).finally(()=>{ if (saving.get(s.key)===job) saving.delete(s.key); });
      saving.set(s.key,job);
    }
    function changedDraft(s) {
      s.draftQuoteId=null;
      s.dirty=true;
      // A catalog choice and a pasted address update several controls in
      // one event. Snapshot them together, before the next user action.
      if (s.scheduled) return;
      s.scheduled=true;
      queueMicrotask(()=>{
        s.scheduled=false;
        if (session===s && s.dirty && s.view==="new") readDraft(s);
      });
    }
    function forgetDraft(s) {
      drafts.delete(s.key);
      s.lastCapture=null;
      s.draftStatus="";
      try { return s.store?.remove()!==false; }
      catch { return false; }
    }
    function revokeDraftAccess(s) {
      s.store?.cancel();
      s.store=null;
      s.lastCapture=null;
      s.draftStatus="";
      // Device access was withdrawn. Do not expose old captures if the
      // owner later registers this browser again.
      try {
        const prefix=draftPrefix(s.role);
        for (const name of Object.keys(localStorage)) if (name.startsWith(prefix)) localStorage.removeItem(name);
      } catch { /* Server authorization is still required on every open. */ }
    }
    async function restoreDraft(s,data) {
      if (s!==session || s.store || data?.activation || typeof data?.configured!=="boolean" ||
          !Array.isArray(data.shipments) || buying.has(s.key)) return;
      try {
        await saving.get(s.key);
        if (s!==session) return;
        const store=await openDraftStore(s.role,s.key);
        if (s!==session) return;
        s.store=store;
        if (s.draft || !store.saved) return;
        const {draft,pending,source}=store.saved;
        if (source.draftQuoteId && data.shipments.some(row=>row.id===source.draftQuoteId && row.status!=="failed")) {
          store.remove();
          return;
        }
        s.draft=draft;
        s.restored=true;
        Object.assign(s,source);
        draftsText.set(draft,pending || {});
        s.lastCapture=JSON.stringify(store.saved);
        s.draftStatus="restored";
      } catch {
        if (s===session) s.draftStatus="unavailable";
      }
    }
    window.addEventListener?.("storage",event=>{
      const s=session;
      if (!s?.store || (event.key!==null && event.key!==s.store.name)) return;
      s.store.cancel();
      drafts.delete(s.key);
      draftStatus(s,"conflict");
    });

    function readDraft(s) {
      const form = $("#shippingDraft");
      if (!form || s !== session) return;
      const group = (name, keys) => Object.fromEntries(keys.map(k => [k,form.elements[name+"."+k].value.trim()]));
      const parcel = group("parcel",parcelKeys);
      if (form.elements["parcel.insured"].checked) {
        parcel.insured=true;
        parcel.declaredValue=form.elements["parcel.declaredValue"].value.trim();
      }
      const pending = {};
      for (const [key,controller] of Object.entries(s.fields)) {
        parcel[key] = controller.code();
        if (!parcel[key]) pending[key] = controller.text();
      }
      s.draft = {from:group("from",addressKeys),to:group("to",addressKeys),parcel,folio:form.elements.folio.value.trim()};
      if (s.dirty) saveCapture(s,pending);
      else draftsText.set(s.draft,pending);
    }

    function close() {
      if (session) {
        clearTimeout(session.balanceTimer);
        clearTimeout(session.watch);
        readDraft(session);
        disposeFields(session);
      }
      session = null;
      chat.unmount();
      pane.replaceChildren();
    }

    function feedback(text="", error=false) {
      const note = $("[role=status]");
      note.removeAttribute("data-form-error");
      note.textContent = text;
      note.classList.toggle("ship-error",error);
    }

    function render(s,view,notice="",error=false) {
      disposeFields(s);
      s.editingCoverage=false;
      clearTimeout(s.balanceTimer);
      s.balance = null;
      clearTimeout(s.watch);
      s.view = view;
      const parts = view === "rates" || view === "parts" ? offerParts(s.quote.options,s.channel) : [];
      const mode = view === "new" ? newGuide(s) : view === "rates" ? rates(s) : view === "quotes" ? quotes(s) :
        view === "parts" ? proposalPreview(parts) :
        view === "review" ? review(s) : view === "history" ? history(s) :
        view === "devices" ? devices(s) :
        view === "error" ? '<button type="button" data-ship="retry">Volver a consultar</button>' : "";
      const footer = view === "new" ? `<div class="ship-draft"><span data-draft-status aria-live="polite"></span>
          <button type="button" class="ship-text" data-ship="discard" hidden>Descartar borrador</button></div><button form="shippingDraft" type="submit" class="ship-primary" data-ship="quote" ${s.overview.configured ? "" : "disabled"}>Cotizar envío</button>` :
        view === "rates" ? `<button type="button" data-ship="back">Editar datos</button>
          ${s.quote.quoteId ? `<button type="button" class="ship-primary" data-ship="share" ${!s.quote.options.length || oldProposal(s.quote) || expired(s.quote) ? "disabled" : ""}>${parts.length > 1 ? "Ver "+parts.length+" mensajes" : "Pasar al chat ("+s.quote.options.length+")"}</button>` : ""}` :
        view === "parts" ? '<button type="button" data-ship="rates">Volver a tarifas</button>' :
        view === "review" ? `<button type="button" data-ship="rates">Tarifas</button>
          ${s.overview.canBuy ? `<button type="button" class="ship-primary" data-ship="buy" aria-describedby="shipBalance" disabled>Confirmar compra · ${price(s.rate.amount)}</button>` :
          '<button type="button" class="ship-primary" data-ship="quotes">Ver cotizaciones</button>'}` : "";
      const inChat = dialog.open && !pane.contains(document.activeElement) && dialog.contains(document.activeElement);
      if (dialog.open && dialog.dataset.shipView !== view) {
        chat.preservePosition(() => { dialog.dataset.shipView = view; });
      } else dialog.dataset.shipView = view;
      pane.innerHTML = `
        <header>
          <span class="ship-emblem">${packageIcon}</span>
          <div><h2 id="shippingTitle" tabindex="-1" autofocus>Guías de envío</h2>
            <p id="shippingContact" dir="auto" title="${esc(s.contact.name || s.contact.phone)}">${esc(s.contact.name || s.contact.phone)}</p></div>
          <button type="button" data-toggle-thread-search title="Buscar en el chat" aria-label="Buscar en el chat">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
          </button>
          <button type="button" data-ship="chat" aria-controls="messageThread replyForm"></button>
          <button type="button" data-ship="close" aria-label="Cerrar" title="Cerrar">×</button>
        </header>
        <div class="ship-body">
        ${s.overview && !s.overview.activation ? `<div class="ship-nav${s.overview.canManageDevices?" ship-admin":""}" role="group" aria-label="Guías de Skydropx">
          <button type="button" data-ship="new" aria-pressed="${view === "new"}">Nueva guía</button>
          <button type="button" data-ship="quotes" aria-pressed="${["rates","parts","review","quotes"].includes(view)}">Cotizaciones (${s.overview.quotes?.length || 0})</button>
          <button type="button" data-ship="history" aria-pressed="${view === "history"}">Historial (${s.overview.shipments.length})</button>
          ${s.overview.canManageDevices ? `<button type="button" data-ship="devices" aria-pressed="${view==="devices"}">Equipos</button>` : ""}
        </div>` : ""}
        <div class="ship-scroll">${mode}</div>
        <p role="status" aria-live="polite" aria-atomic="true"></p>
        ${footer ? `<footer>${footer}</footer>` : ""}</div>`;
      chat.show(dialog.classList.contains("ship-chat-open"));
      showCorrection(s);
      feedback(notice,error);
      if (dialog.open && !inChat) $("#shippingTitle").focus({preventScroll:true});
      if (view === "review") {
        if (s.overview.canBuy) loadBalance(s);
        else describeParcel(s);
      }
      if (view === "new") {
        draftStatus(s,s.draftStatus);
        chat.locate(s);
        const form=$("#shippingDraft");
        s.postal=Object.fromEntries(["from","to"].map(key=>[key,postalFields(form,key,()=>session===s && form.isConnected,
          ()=>{
            if (key==="to") refreshFormReview(s);
            if (s.dirty) changedDraft(s);
          },()=>key==="to" && appliedForm(s))]));
        refreshFormReview(s);
        watchForm(s);
        const pending = draftsText.get(s.draft) || {};
        s.fields = {};
        for (const [kind,key] of Object.entries(catalog.keys)) {
          s.fields[key] = catalog.bind($(`[data-catalog="${kind}"]`),{
            esc,search:s.search,initial:s.draft.parcel[key],pending:pending[key],enabled:s.overview.configured,
            valid:()=>session===s && s.view==="new" && !s.busy,
            dirty:()=>{
              changedDraft(s);
              if (s.catalogError===key) { s.catalogError=null; feedback(); }
            }
          });
        }
      }
      if (view === "new" && s.overview.configured && !s.draft.from.street) {
        loadOrigins(s,true);
      }
      if (view==="new" && s.overview.activation) watchApproval(s);
    }

    // Saved quotes may need two catalog requests. Give the balance priority
    // and resolve the optional names one by one without blocking payment.
    async function describeParcel(s) {
      for (const label of pane.querySelectorAll("[data-description]")) {
        const active = () => session===s && s.view==="review" && label.isConnected;
        if (!active() || s.busy || label.dataset.loading) return;
        if (label.textContent) continue;
        const kind = label.dataset.description;
        const code = s.draft.parcel[catalog.keys[kind]];
        label.dataset.loading = "true";
        try {
          const name = await s.search.description(kind,code,active);
          if (active() && name) label.textContent = name+" · ";
        } catch { /* The codes are still shown when the catalog is offline. */ }
        finally { delete label.dataset.loading; }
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
      const controls = [...pane.querySelectorAll(".ship-body button:enabled, .ship-body input:enabled, .ship-body select:enabled")];
      controls.forEach(el => el.disabled = true);
      pane.setAttribute("aria-busy","true");
      feedback(notice);
      function finish() {
        s.busy = false;
        controls.forEach(el => el.disabled = false);
        pane.querySelectorAll("[data-ship=origin]").forEach(el => el.disabled=false);
        pane.removeAttribute("aria-busy");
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
        if (err?.status===403 && s.role==="sales" && s.overview && !s.overview.activation && !fail) {
          return load(s,"new");
        }
        const message = err?.message || "No se pudo completar la solicitud.";
        if (err?.unavailableLabel && s.view === "history") {
          const item = s.overview.shipments.find(row => row.id === err.unavailableLabel);
          if (item) {
            Object.assign(item,{status:"failed",hasLabel:false,tracking:"",message});
            const scroll = $(".ship-scroll").scrollTop;
            render(s,"history",message,true);
            $(".ship-scroll").scrollTop = scroll;
            return;
          }
        }
        if (fail) fail(message,err);
        else feedback(message,true);
      }
    }

    function refreshFormReview(s) {
      const form=$("#shippingDraft");
      if (s!==session || !form || s.view!=="new" || s.overview.activation) return;
      const source=appliedForm(s);
      const values=Object.fromEntries(addressKeys.map(k=>[k,form.elements["to."+k].value]));
      const errors=formErrors(source,values);
      if (source && values.email && form.elements["to.email"].validity.typeMismatch) {
        errors.email||="Comprueba que tu correo tenga el formato nombre@ejemplo.com.";
      }
      const area=$("[data-applied-review]");
      if (s.formError && !errors[s.formError]) {
        s.formError=null;
        if ($("[role=status]")?.hasAttribute("data-form-error")) feedback();
      }
      if (area) {
        const html=reviewBox(errors,true);
        if (area.innerHTML!==html) area.innerHTML=html;
      }
      let first;
      for (const k of addressKeys) {
        const field=form.elements["to."+k];
        const id="ship-check-"+k;
        let hint=$("#"+id);
        if (errors[k]) {
          first ||= field;
          if (!hint) {
            hint=document.createElement("small");
            hint.className="ship-field-error";
            hint.id=id;
            field.after(hint);
          }
          hint.textContent=errors[k];
          field.setAttribute("aria-invalid","true");
          field.setAttribute("aria-describedby",id);
          field.setCustomValidity(errors[k]);
        } else if (hint) {
          hint.remove();
          field.removeAttribute("aria-invalid");
          field.removeAttribute("aria-describedby");
          field.setCustomValidity("");
        }
      }
      const emailNote=$(".ship-email-note");
      if (emailNote) emailNote.hidden=!!source;
      for (const k of ["email","reference"]) {
        const field=form.elements["to."+k];
        field.required=!!source;
        field.closest("label").querySelector("span small").hidden=!!source;
      }
      return first;
    }

    async function copyQuestion(s,button) {
      const box=button.closest("[data-form-review]");
      const keys=Array.from(box.querySelectorAll("[data-review-key]"),item=>item.dataset.reviewKey)
        .filter(k=>addressKeys.includes(k));
      if (!keys.length) return;
      const text=questionText(keys);
      try {
        await navigator.clipboard.writeText(text);
        if (s===session && button.isConnected) feedback("Pregunta copiada. Pégala en el chat para revisarla y enviarla.");
      } catch {
        if (s!==session || !button.isConnected) return;
        let preview=box.querySelector("textarea");
        if (!preview) {
          preview=document.createElement("textarea");
          preview.readOnly=true;
          preview.setAttribute("aria-label","Pregunta para copiar");
          box.append(preview);
        }
        preview.value=text;
        preview.focus();
        preview.select();
        feedback("Copia la pregunta seleccionada y pégala en el chat.");
      }
    }

    function freshest(s) {
      const latest=s.overview.form?.latest;
      const last=previousShipment(s);
      if (!latest?.address || s.dirty || s.restored || s.quote || s.overview.form.pending) return;
      const date=Date.parse(latest.submittedAt);
      if (superseded(s,latest.submittedAt) || date<=Date.parse(last?.createdAt) || date<=Date.parse(s.overview.quotes?.[0]?.createdAt) ||
          (s.candidate?.auto && date<=Date.parse(s.candidate.at))) return;
      return latest;
    }
    function fillForm(s,latest,explicit=false) {
      s.draft.to=address(latest.address);
      s.addressAt=latest.submittedAt;
      s.verified=null;
      s.fromQuote=false;
      s.manualAddress=false;
      s.applied=latest.id;
      s.customerForm=latest;
      s.autoFilled=false;
      s.usedMessage="";
      if (s.view==="new" && $("#shippingDraft")) {
        setAddress("to",latest.address,explicit);
        $("[data-destination-note]").textContent="Datos recibidos por formulario. Revisa el domicilio antes de cotizar.";
        $("[data-reference-note]").innerHTML=referenceNote(s.draft.to.reference);
        chat.locate(s);
        showCorrection(s);
      }
    }
    function showForm(s,info) {
      if (!info || typeof info!=="object" || Array.isArray(info)) throw new Error("No se pudo comprobar el formulario. Pulsa Actualizar.");
      s.overview.formUnavailable=false;
      const changed=info.latest && info.latest.id!==s.overview.form?.latest?.id;
      s.overview.form=info;
      syncRequest?.(s.conversationId,info?.pending?.id);
      const latest=changed && freshest(s);
      if (latest) fillForm(s,latest);
      if (changed) feedback(latest ? "Llegaron los datos de envío. Revisa la dirección." :
        "Llegó un formulario. Pulsa Usar datos si quieres reemplazar el domicilio actual.");
      if ($("[data-request]")) $("[data-request]").innerHTML=formInfo(s);
      refreshFormReview(s);
      watchForm(s);
    }
    function watchForm(s) {
      clearTimeout(s.formWatch);
      if (s!==session || s.view!=="new" || !s.overview.form?.pending) return;
      const expected=s.overview.form;
      const current=()=>s===session && s.view==="new" && s.overview.form===expected;
      s.formWatch=setTimeout(async()=>{
        if (!current()) return;
        if (s.busy || document.hidden) return watchForm(s);
        try {
          const data=await s.api("form-info");
          if (!current()) return;
          if (s.busy || data?.pending?.id===expected.pending.id && data?.latest?.id===expected.latest?.id &&
              data?.nativeAvailable===expected.nativeAvailable && data?.nativeLimited===expected.nativeLimited) return watchForm(s);
          showForm(s,data);
        } catch(error) {
          if (!current()) return;
          if (error?.status===403 && !s.busy) return load(s,"new");
          watchForm(s);
        }
      },12000);
    }
    function stageForm(s) {
      return run(s,"Preparando formulario…", async()=>{
        const {token,pending,nativeAvailable,nativeLimited}=await s.api("form-link");
        if (s!==session) return;
        if (!/^[a-f0-9]{64}$/.test(token) || !pending?.id) throw new Error("No se pudo preparar el formulario.");
        showForm(s,{...s.overview.form,pending,nativeAvailable,nativeLimited});
        // The channel owns the delivery method, even if Meta's availability
        // changed while the request was being prepared.
        if (s.channel==="whatsapp") {
          if (nativeAvailable!==true) throw new Error("El formulario de WhatsApp ya no está disponible. Conservamos tu solicitud. Pulsa Actualizar para intentarlo de nuevo.");
          return share(s.conversationId,{shippingFlow:{token,id:pending.id,expiresAt:pending.expiresAt}},()=>session===s);
        }
        if (s.channel!=="messenger" && s.channel!=="instagram") throw new Error("Revisa el canal del chat y vuelve a abrir Guías.");
        const url="https://bormex-edergustavo.github.io/bormex-ads-crm/envio.html#"+token;
        const text="Para preparar tu guía de envío, completa este formulario de Bormex. El enlace es personal y vence el "+
          date(pending.expiresAt)+" (hora del centro de México).\n"+url;
        await share(s.conversationId,{text},()=>session===s);
      },()=>chat.show(true));
    }
    function markSeen(s,id) {
      if (id) s.api("form-seen",{id}).catch(()=>{}); // Cosmetic badge only.
    }
    function load(s,view) {
      const wasBuying = buying.has(s.key);
      if (s.view==="new") readDraft(s);
      return run(s,"Consultando guías…",async () => {
        const data=await s.api("overview");
        await restoreDraft(s,data);
        return data;
      }, data => {
        if (typeof data?.configured !== "boolean" || !Array.isArray(data.shipments) ||
            (data.quotes != null && !Array.isArray(data.quotes))) {
          throw new Error("El CRM no devolvió los datos de Guías. Vuelve a consultar.");
        }
        s.overview = data;
        if (data.form || data.activation) syncRequest?.(s.conversationId,data.form?.pending?.id);
        data.quotes ||= [];
        if (data.activation) {
          revokeDraftAccess(s);
          if (pendingDrafts.has(s.draft)) s.draftStatus="pending";
          s.beforeResume=null;
          view = "new";
          s.quote = s.rate = null;
          s.origins = [];
          s.search = catalog.source(s.api);
          // Keep only work written while waiting for approval. A previous
          // grant may have put private recipient or sender data in a draft.
          for (const [key,draft] of drafts) if (!pendingDrafts.has(draft)) drafts.delete(key);
          if (!pendingDrafts.has(s.draft)) {
            s.draft = null;
            s.applied=s.customerForm=s.reviewName=s.verified=s.addressAt=null;
            s.usedMessage="";
            s.manualAddress=s.fromQuote=false;
            s.restored = s.dirty = s.autoFilled = false;
          }
        }
        if (!s.draft) {
          const m = !data.formUnavailable && s.candidate;
          const last = previousShipment(s);
          const recipient = data.formUnavailable || superseded(s,last?.createdAt) ? null : data.recipient;
          s.autoFilled = m?.auto && (!recipient || Date.parse(m.at) > Date.parse(last?.createdAt));
          if (s.autoFilled) s.usedMessage = String(m.id);
          s.addressAt=s.autoFilled ? m.at : recipient ? last?.createdAt : null;
          s.draft = {to:address(s.autoFilled ? {...s.contact,...m.fields} : recipient || s.contact),
            from:address(data.origin),parcel:{packageType:"4G"},folio:""};
          const latest=freshest(s);
          if (latest) fillForm(s,latest);
        }
        if (s.dirty && !data.activation && s.draft && !s.lastCapture && s.draftStatus!=="conflict" && !s.quote) {
          if (pendingDrafts.has(s.draft) && data.origin && !Object.values(s.draft.from).some(Boolean)) {
            s.draft.from=address(data.origin);
          }
          saveCapture(s,draftsText.get(s.draft) || {});
        }
        const pending = wasBuying || buying.has(s.key);
        s.unverified = pending;
        render(s,pending ? "history" : view,pending ? "Compra en curso. Vuelve a consultar el historial en unos segundos." : "");
      }, message => s.overview ? feedback(message,true) : render(s,"error",message,true));
    }

    // Only poll the read-only overview while a matching number is on screen.
    // Never block typing or replay a shipping action when access is granted.
    function watchApproval(s) {
      clearTimeout(s.watch);
      if (session!==s || s.view!=="new" || !s.overview.activation) return;
      if (Date.parse(s.overview.activation.expiresAt) <= Date.now()) {
        $("[data-ship-wait]").textContent = "El número venció. Pulsa Comprobar acceso para renovarlo.";
        return;
      }
      s.watch = setTimeout(()=> {
        if (document.hidden || s.busy) watchApproval(s);
        else checkDevice(s);
      },5000);
    }

    async function checkDevice(s) {
      if (s.checking || !s.overview.activation) return;
      const valid = () => s===session && s.view==="new" && s.overview.activation;
      s.checking = true;
      clearTimeout(s.watch);
      try {
        const data = await s.api("overview");
        if (!valid()) return;
        if (data?.activation) {
          s.overview.activation = data.activation;
          $("[data-ship-code]").innerHTML = deviceCode(data.activation.code);
          $("[data-ship-wait]").textContent = "Esperando autorización…";
          return;
        }
        if (typeof data?.configured !== "boolean" || !Array.isArray(data.shipments)) throw new Error();
        await restoreDraft(s,data);
        if (!valid()) return;
        const current = document.activeElement;
        const input = current?.closest("#shippingDraft") ? current.name : "";
        const pos = input ? current.selectionStart : null;
        const top = current?.getBoundingClientRect().top;
        readDraft(s);
        pendingDrafts.delete(s.draft);
        if (data.origin && !Object.values(s.draft.from).some(Boolean)) s.draft.from = address(data.origin);
        s.overview = data;
        if (!data.formUnavailable && data.recipient && !s.dirty && !s.restored && !s.autoFilled && !superseded(s,previousShipment(s)?.createdAt)) {
          s.draft.to = address(data.recipient);
          s.addressAt=previousShipment(s)?.createdAt;
        }
        const latest=freshest(s);
        if (latest) fillForm(s,latest);
        s.lastCapture=null;
        render(s,"new","Equipo autorizado. Ya puedes consultar las guías de Ventas.");
        if (s.dirty) changedDraft(s);
        const next = input && $("#shippingDraft").elements[input];
        if (next) {
          next.focus({preventScroll:true});
          if (pos!=null) next.setSelectionRange(pos,pos);
          $(".ship-scroll").scrollTop += next.getBoundingClientRect().top - top;
        }
      } catch {
        if (valid()) $("[data-ship-wait]").textContent = "No se pudo comprobar. Se reintentará.";
      } finally {
        s.checking = false;
        watchApproval(s);
      }
    }

    function manage(s,action,deviceId) {
      if (!s.overview?.canManageDevices) return;
      if (action!=="devices") {
        const device=s.devices?.find(d=>d.id===deviceId);
        if (s.view!=="devices" || !device || device.approved!==(action!=="approve-device")) return;
        const code=formatDevice(device.code);
        if (action==="grant-buy" && (device.canBuy!==false || !window.confirm(
          "¿Permitir compras en el equipo "+code+"? Podrá ver el saldo de Skydropx y comprar guías con cargo a ese saldo desde todos los chats."))) return;
        if (action==="revoke-buy" && (device.canBuy!==true || !window.confirm(
          "¿Retirar al equipo "+code+" el permiso de comprar con cargo al saldo de Skydropx? Podrá seguir cotizando y consultando guías."))) return;
        if (action==="revoke-device" && !window.confirm("¿Retirar al equipo "+code+" todo el acceso a Guías, incluidas las compras, en todos los chats?")) return;
      }
      readDraft(s);
      return run(s,"Consultando equipos…",()=>s.api(action,{deviceId}),result=>{
        s.devices = result.devices;
        render(s,"devices",({
          "approve-device":"Equipo autorizado para cotizar y consultar guías.",
          "revoke-device":"Acceso retirado.",
          "grant-buy":"Permiso de compra concedido. En ese equipo, vuelve a abrir Guías.",
          "revoke-buy":"Permiso de compra retirado. El equipo conserva el acceso a Guías."
        })[action]);
      });
    }

    function open(context) {
      if (!catalog?.source || !window.BormexShippingAddress?.candidates) {
        return window.toast?.("No se cargaron los componentes de Guías. Actualiza la página e inténtalo de nuevo.");
      }
      close();
      if (!context?.conversationId) return;
      const {conversationId,name,role} = context;
      const key = JSON.stringify([context.server,role,context.channel,conversationId,context.identity]);
      const memory=drafts.get(key);
      const s = session = {
        key, conversationId, role, contact:{name,phone:phone(context.phone)},
        draft:memory, restored:!!memory, dirty:!!memory, channel:context.channel,
        draftStatus:memory ? pendingDrafts.has(memory) ? "pending" : "restored" : "",
        ...draftSources.get(memory),
        api:(action,fields) => api(action,{...fields,conversationId})
      };
      s.search = catalog.source(s.api);
      pane.removeAttribute("aria-busy");
      render(s,"loading");
      chat.mount();
      sync(context.messages);
      return load(s,"new").then(() => {
        if (s !== session || s.messages.length || !context.history || s.view !== "new" || s.applied || s.dirty || s.restored || s.overview.recipient || s.overview.formUnavailable || s.overview.activation) return;
        // When opening before the first page arrives, retain the existing
        // read-only fallback. Normal pagination belongs to the live thread.
        return run(s,"Buscando mensajes del cliente…",() => context.history(() => s === session), rows => {
          const candidate = selectMessages(s,rows);
          chat.annotate(s);
          if (candidate && !s.dirty) {
            s.draft.to = address({...s.contact,...candidate.fields});
            s.autoFilled = true;
            s.usedMessage = String(candidate.id);
            s.addressAt=candidate.at;
            render(s,"new");
          }
        });
      });
    }

    function needsReview(s) {
      return !!s.correction && !!s.draft && s.verified!==s.correction.id && superseded(s,s.addressAt);
    }

    // A late correction can arrive on the form, rates or payment screen.
    // Keep entered fields intact, but don't reuse an automatic suggestion or
    // a payable quote until the operator has checked the new information.
    function showCorrection(s) {
      const scroll=$(".ship-scroll");
      if (!scroll) return;
      const prior=$("[data-address-alert]");
      if (!needsReview(s) || !["new","rates","parts","review"].includes(s.view)) {
        prior?.remove();
        return;
      }
      if (prior) return;
      const warning=document.createElement("div");
      warning.className="ship-note ship-attention";
      warning.dataset.addressAlert="";
      warning.setAttribute("role","alert");
      warning.innerHTML='El cliente indicó una corrección. Verifica el domicilio con el último mensaje. '+
        (s.view==="new" ? '<button type="button" data-ship="verify-address">Confirmé el domicilio</button>' :
          '<button type="button" data-ship="back">Revisar domicilio</button>');
      scroll.prepend(warning);
    }

    function stopForCorrection(s) {
      if (!needsReview(s)) return false;
      showCorrection(s);
      feedback("El cliente indicó una corrección. Revisa y confirma el domicilio antes de continuar.",true);
      $("[data-address-alert]")?.scrollIntoView({block:"nearest"});
      return true;
    }

    function sync(messages = []) {
      const s = session;
      if (!s) return;
      if (!s.messages || s.messages.length !== messages.length || messages.some((m,i) => {
        const old = s.messages[i];
        return m.id !== old.id || m.at !== old.at || m.type !== old.type || m.text !== old.text ||
          m.manualOnly !== old.manualOnly;
      })) {
        const previous = s.correction?.id;
        s.messages = messages;
        selectMessages(s,messages);
        if (s.draft && previous!==s.correction?.id) {
          if (needsReview(s)) {
            clearTimeout(s.balanceTimer);
            s.balance=null;
            if (s.view==="new" && !s.manualAddress && !s.restored && !s.fromQuote && s.addressAt && $("#shippingDraft")) {
              s.draft.to=address(s.contact);
              s.applied=s.customerForm=null;
              s.usedMessage="";
              s.autoFilled=false;
              s.addressAt=null;
              setAddress("to",s.contact,false);
              $("[data-destination-note]").textContent="El cliente indicó una corrección. Confirma el domicilio antes de cotizar.";
              $("[data-reference-note]").replaceChildren();
              if ($("[data-request]")) $("[data-request]").innerHTML=formInfo(s);
            }
            if (s.view==="review" && s.overview.canBuy) blockPurchase(s,"El cliente indicó una corrección. Verifica el domicilio.");
            feedback("El cliente indicó una corrección. Confirma el domicilio antes de continuar.",true);
          }
          showCorrection(s);
        }
      }
      chat.annotate(s);
    }

    function setAddress(group, fields,focus=true) {
      const form = $("#shippingDraft");
      form.querySelector("[data-ship-premium]").replaceChildren();
      let a = address(fields);
      if (group==="to") {
        const corrected=!session.applied && recipientFromLabel(a);
        if (corrected) a=corrected;
        session.reviewName=corrected?.name;
        $("[data-ship-name-review]").hidden=!corrected;
        $("[data-ship-name-signs]").hidden=!!session.applied || !/[.·]/.test(a.name);
      }
      for (const k of addressKeys) {
        const input = form.elements[group+"."+k];
        input.value = a[k];
        input.setCustomValidity("");
      }
      changedDraft(session);
      session.postal[group]();
      const invalid=group==="to" && refreshFormReview(session);
      if (!focus) return;
      const target = invalid || form.elements[group+".name"];
      target.focus({preventScroll:true});
      target.scrollIntoView({block:"center"});
      feedback("Revisa la dirección y los datos de contacto antes de cotizar.");
    }

    function disposeFields(s) {
      clearTimeout(s.formWatch);
      s.postal=null;
      for (const field of Object.values(s.fields || {})) field.dispose();
      s.catalogError=null;
      s.fields = null;
    }

    const zoneKeys = ["postalCode","colony","city","state"];
    const dimensions = ["weight","length","width","height","declaredValue"];
    function affectsPremium(name) {
      const [section,key] = name.split(".");
      return section==="parcel" ? key==="insured" || dimensions.includes(key) :
        ["to","from"].includes(section) && zoneKeys.includes(key);
    }

    function checkInsurance(s) {
      if (stopForCorrection(s)) return;
      const form=$("#shippingDraft");
      if (!form || !form.elements["parcel.insured"].checked || !s.overview.configured) return;
      const box=form.querySelector("[data-ship-premium]");
      box.replaceChildren();
      // Skydropx quotes a route and a parcel without requiring the customer's
      // personal details, an invoice or a purchase.
      const draft={from:{},to:{},parcel:{insured:true}};
      for (const input of form.querySelectorAll("input[name]")) {
        if (!affectsPremium(input.name) || input.type==="checkbox") continue;
        const [section,key]=input.name.split(".");
        const value=input.value.trim();
        if (!value || !input.validity.valid || (input.maxLength>0 && value.length>input.maxLength)) {
          if (input.closest("details")) input.closest("details").open=true;
          input.focus();
          input.reportValidity();
          return feedback("Revisa los códigos postales, colonias, municipios, estados, medidas, peso y valor declarado.",true);
        }
        draft[section][key]=section==="parcel" ? Number(value) : value;
      }
      run(s,"Consultando el seguro en Skydropx…",()=>s.api("insurance",{draft}),data=>{
        if (!box.isConnected) return;
        const rates=data.rates.filter(r=>insuranceCost(r) && r.declaredValue===draft.parcel.declaredValue && r.currency==="MXN");
        if (!rates.length) {
          box.textContent="Skydropx no confirmó tarifas con seguro para estos datos. Revisa la ruta y el valor declarado.";
          return;
        }
        box.innerHTML=insuranceSummary(rates)+`<details open><summary>Desglose por servicio</summary>
          ${rates.map(r=>`<div class="ship-insurance-line">
            <span>${rateTitle(r)}</span>${premium(r)}<b>Total ${price(r.amount)}</b>
          </div>`).join("")}</details>
          <p>Al cotizar se actualizarán los importes. Esta consulta no genera una guía.</p>`;
        box.scrollIntoView({block:"start"});
      });
    }

    function quote(s,form) {
      if (stopForCorrection(s)) return;
      if (s.overview.activation) return feedback("Autoriza este equipo desde Guías → Equipos para cotizar.");
      if (!s.overview.configured || buying.has(s.key)) return feedback("Consulta el historial antes de cotizar.",true);
      const invalid=refreshFormReview(s);
      if (invalid) {
        invalid.focus({preventScroll:true});
        invalid.scrollIntoView({block:"center"});
        s.formError=invalid.name.slice(3);
        feedback("Revisa el campo «"+reviewLabels[s.formError]+"» del destinatario.",true);
        $("[role=status]").setAttribute("data-form-error","");
        return;
      }
      const recipient = Object.fromEntries(["name","company","city","state"].map(k=>[k,form.elements["to."+k].value]));
      const corrected = recipientFromLabel(recipient);
      if (corrected) {
        const name=form.elements["to.name"];
        name.value=corrected.name;
        name.setCustomValidity("");
        form.elements["to.company"].value=corrected.company;
        changedDraft(s);
        s.reviewName=corrected.name;
        $("[data-ship-name-review]").hidden=false;
        $("[data-ship-name-signs]").hidden=!/[.·]/.test(name.value);
        name.focus();
        name.scrollIntoView({block:"center"});
        return feedback("Revisa el nombre completo y pulsa «Cotizar envío» de nuevo.");
      }
      for (const field of form.querySelectorAll("input")) {
        if (field.disabled || field.type==="checkbox") continue;
        const picker = field.closest("[data-catalog]");
        if (picker) {
          const key = catalog.keys[picker.dataset.catalog];
          if (!s.fields[key].check()) {
            s.catalogError=key;
            return feedback(key === "consignmentNote" ?
              "Escribe qué producto envías y verifica la clave SAT sugerida." :
              "Busca y selecciona el tipo de empaque.",true);
          }
          continue;
        }
        field.value = field.value.trim();
        if (field.name.endsWith(".phone")) field.value = phone(field.value);
        // Native maxlength doesn't validate text that was filled by a script.
        field.setCustomValidity(field.maxLength > 0 && field.value.length > field.maxLength ?
          `Usa un máximo de ${field.maxLength} caracteres.` : "");
        if (field.name==="to.name" && field.value && !/\p{L}/u.test(field.value)) {
          field.setCustomValidity("Escribe el nombre de quien recibe.");
        }
        if (field.name==="to.street" && field.value && !/[\p{L}\d]/u.test(field.value)) {
          field.setCustomValidity("Revisa la calle y el número.");
        }
        if (field.name.endsWith(".interior") && field.value &&
            field.value.length + 6 + form.elements[field.name.replace(".interior",".street")].value.trim().length > 45) {
          field.setCustomValidity("Abrevia la calle. Con « Int. » y el número interior se permiten 45 caracteres en total.");
        }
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
      if (parcel.insured) parcel.declaredValue=Number(parcel.declaredValue);
      run(s,"Buscando tarifas en Skydropx…",() => s.api("quote",{draft:{...s.draft,parcel}}), data => {
        if (data.quoteId && s.applied) markSeen(s,s.applied);
        setQuote(s,data);
        if (data.quoteId) {
          s.draftQuoteId=data.quoteId;
          saveCapture(s,{});
        }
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
      if (stopForCorrection(s)) return;
      const q = s.quote, r = q.rates[i];
      if (!r || expired(q)) return render(s,"rates","Actualiza las tarifas para elegir una opción.",true);
      const previous = q.options.find(x => matchingRate(x,q.rates) === Number(i)) || q.choice;
      function show() {
        s.rate = r;
        s.previousRate = previous && matchingRate(previous,q.rates) === Number(i) ? previous : null;
        render(s,"review","Elección guardada en Cotizaciones.");
      }
      if (q.choice?.id === r.id && matchingRate(q.choice,q.rates)===Number(i) &&
          q.choice.amount === r.amount && q.choice.protectionAmount === r.protectionAmount && q.choice.days === r.days) return show();
      return change(s,"choose",{rateId:r.id},show);
    }

    function editCoverage(s) {
      if (s.busy || !s.quote || !s.rate) return;
      // An unfinished edit must never leave an earlier price payable.
      s.editingCoverage=true;
      clearTimeout(s.balanceTimer);
      s.balance=null;
      const pay=$("[data-ship=buy]");
      if (pay) {
        pay.disabled=true;
        pay.textContent="Confirmar compra";
      }
      for (const current of pane.querySelectorAll("[data-ship-current]")) current.hidden=true;
      const insured=$("[data-ship-insured]").checked;
      $("#reviewDeclaredValue").hidden=!insured;
      $("[data-ship-coverage-label]").textContent=insured ? "Con protección" : "Sin protección adicional";
      $("[data-ship-coverage-actions]").hidden=false;
      feedback();
    }

    function applyCoverage(s) {
      if (stopForCorrection(s)) return;
      if (!s.editingCoverage || s.view!=="review" || !s.quote || !s.rate || buying.has(s.key)) return;
      const insured=$("[data-ship-insured]").checked;
      const field=$("[data-ship-value]");
      if (insured && !field.reportValidity()) return;
      const declaredValue=insured ? field.valueAsNumber : undefined;
      if (insured===Boolean(s.draft.parcel.insured) && (!insured || declaredValue===s.draft.parcel.declaredValue)) {
        return render(s,"review");
      }
      const {quoteId,revision}=s.quote, previous=s.rate;
      return run(s,"Actualizando la tarifa en Skydropx…",()=>s.api("coverage",{
        quoteId,revision,insured,...(insured ? {declaredValue} : {})
      }),data=>{
        const selected=data.choice, parcel=data.draft?.parcel;
        if (data.quoteId!==quoteId || data.revision!==revision+1 || !parcel || !selected ||
            selected.carrier!==previous.carrier || selected.service!==previous.service || selected.currency!=="MXN" ||
            Boolean(parcel.insured)!==insured || Boolean(selected.insured)!==insured ||
            (insured && (selected.declaredValue!==declaredValue || parcel.declaredValue!==declaredValue || !insuranceCost(selected))) ||
            !data.rates?.some(r=>r.id===selected.id && r.amount===selected.amount)) {
          return feedback("Vuelve a abrir la cotización para comprobar el servicio y el seguro antes de pagar.",true);
        }
        setQuote(s,data);
        s.previousRate=previous;
        s.rate=selected;
        render(s,"review","Tarifa actualizada. Revisa el total antes de confirmar.");
      });
    }

    function stage(s,fields) {
      return run(s,"Preparando mensaje en este chat…",() => share(s.conversationId,fields,() => session===s),() => {
        chat.show(true);
      });
    }

    function blockPurchase(s,message) {
      clearTimeout(s.balanceTimer);
      s.balance=null;
      $("[data-ship=buy]").disabled=true;
      $("[data-ship=balance]").textContent="Reintentar consulta";
      $("[data-ship-balance]").innerHTML=`<p class="ship-warn">${esc(message)}</p>`;
    }

    function loadBalance(s) {
      if (session!==s || s.busy || s.editingCoverage || s.view!=="review" || !s.overview.canBuy || !s.rate || buying.has(s.key)) return;
      if (stopForCorrection(s)) return;
      clearTimeout(s.balanceTimer);
      s.balance=null;
      const box=$("[data-ship-balance]"), pay=$("[data-ship=buy]");
      const {amount}=s.rate;
      const quoteId=s.quote?.quoteId;
      // Count elapsed time, not the offset between this PC and Skydropx.
      // The server validates checkedAt and rechecks the account at purchase.
      const until=Date.now()+5*60_000;
      pay.disabled=true;
      box.textContent="Consultando saldo…";
      return run(s,"",()=>s.api("balance",quoteId ? {quoteId,revision:s.quote.revision ?? 0} : {}), data=>{
        if (data?.shipment) {
          const item=data.shipment;
          if (!quoteId || s.quote?.quoteId!==quoteId || item.id!==quoteId ||
              !["buying","pending","ready","failed","uncertain"].includes(item.status)) {
            return blockPurchase(s,"No se pudo verificar la guía de esta cotización. Revisa el Historial antes de pagar.");
          }
          if (!separateCapture(s,quoteId)) forgetDraft(s);
          return showShipment(s,quoteId,item,item.status==="ready" && item.hasLabel && s.channel!=="instagram" ?
            "Esta guía ya está comprada. Pulsa «Enviar guía» para preparar el PDF en el chat." :
            "Esta cotización ya está en el Historial. Revisa el estado de la guía.");
        }
        if (needsReview(s)) return blockPurchase(s,"El cliente indicó una corrección. Verifica el domicilio.");
        const {balance,currency,checkedAt}=data || {};
        const available=Math.round(balance*100), cost=Math.round(amount*100);
        if (currency!=="MXN" || !Number.isSafeInteger(available) || available/100!==balance ||
            !Number.isSafeInteger(cost) || cost<=0 || cost/100!==amount ||
            typeof checkedAt!=="string" || !Number.isFinite(Date.parse(checkedAt))) {
          return blockPurchase(s,"Skydropx no devolvió un saldo válido. Vuelve a consultarlo.");
        }
        const rest=available-cost;
        $("[data-ship=balance]").textContent="Actualizar saldo";
        box.innerHTML=`<dl>
          <div><dt>Saldo disponible</dt><dd>${price(available/100)}</dd></div>
          <div><dt>Importe de la guía</dt><dd>${price(cost/100)}</dd></div>
          <div class="${rest<0 ? "ship-warn" : ""}"><dt>${rest<0 ? "Faltan" : "Saldo estimado después de comprar"}</dt><dd>${price(Math.abs(rest)/100)}</dd></div>
        </dl><small>Consultado el ${esc(date(checkedAt))}</small>`;
        describeParcel(s);
        if (rest<0) return;
        const check=s.balance={checkedAt,until,amount,rate:s.rate,quote:s.quote};
        s.balanceTimer=setTimeout(()=>{
          if (session===s && s.balance===check) blockPurchase(s,"Actualiza el saldo para confirmar la compra.");
        },Math.max(0,until-Date.now()));
        pay.disabled=false;
      }, message=>blockPurchase(s,message+" Si ya pagaste, busca la guía en Historial."));
    }

    // A resumed quote may belong to an earlier order in the same chat.
    // Its purchase must never discard the new order, even on failure.
    function separateCapture(s,quoteId) {
      const previous=s.beforeResume;
      return !!previous && (previous.dirty || previous.restored) && previous.draftQuoteId!==quoteId;
    }
    function showShipment(s,quoteId,shipment,notice="") {
      s.quote = s.rate = null;
      const unrelated=separateCapture(s,quoteId);
      if (!unrelated) s.beforeResume=null;
      s.fromQuote=false;
      s.overview.quotes = s.overview.quotes.filter(q => q.quoteId !== quoteId);
      s.autoFilled = false;
      s.overview.shipments = [shipment,...s.overview.shipments.filter(item => item.id !== shipment.id)];
      if (unrelated) {
        Object.assign(s,s.beforeResume);
        s.beforeResume=null;
      } else if (shipment.status === "failed") {
        s.draftQuoteId=null;
        s.dirty=true;
        saveCapture(s,{});
      } else {
        s.overview.origin = s.draft.from;
        s.overview.recipient = s.draft.to;
        s.draft = {from:s.draft.from,to:s.draft.to,parcel:{packageType:"4G"},folio:""};
        s.dirty = s.restored = false;
      }
      render(s,"history",notice);
    }

    function purchase(s) {
      if (s!==session || s.busy || s.editingCoverage || s.view !== "review" || !s.overview.canBuy || buying.has(s.key)) return;
      if (stopForCorrection(s)) return;
      const check=s.balance;
      if (!check || s.quote!==check.quote || s.rate!==check.rate || check.amount!==s.rate.amount) return;
      if (Date.now()>=check.until) return blockPurchase(s,"Actualiza el saldo para confirmar la compra.");
      if (expired(s.quote)) return render(s,"rates","Actualiza las tarifas antes de comprar.",true);
      const {quoteId,revision} = s.quote;
      const {id:rateId,amount} = s.rate;
      buying.add(s.key);
      // Even if the dialog closes before a response, never offer the same
      // package as a fresh draft unless the provider rejected it explicitly.
      const unrelated=separateCapture(s,quoteId);
      if (!unrelated && !forgetDraft(s)) {
        buying.delete(s.key);
        return feedback("El borrador cambió o no se pudo retirar. Vuelve a abrir Guías y revisa el historial antes de comprar.",true);
      }
      clearTimeout(s.balanceTimer);
      s.balance=null;
      s.quote = s.rate = null;
      return run(s,"Procesando la compra. Consulta el historial si cierras esta ventana.",async () => {
        try {
          const protection=s.draft.parcel.insured ? {insured:true,declaredValue:s.draft.parcel.declaredValue} : {};
          return await s.api("buy",{quoteId,revision,rateId,amount,confirm:true,balanceCheckedAt:check.checkedAt,...protection});
        } finally {
          buying.delete(s.key);
        }
      }, ({shipment}) => showShipment(s,quoteId,shipment), (message,error) => {
        if (error?.beforePurchase===true && [402,403,412,503].includes(error.status)) {
          s.quote=check.quote;
          s.rate=check.rate;
          if (!unrelated) {
            s.dirty=true;
            saveCapture(s,{});
          }
          blockPurchase(s,message);
          feedback("La compra no se inició. Consulta el saldo antes de volver a confirmar.",true);
          return;
        }
        s.unverified = true;
        if (!unrelated) {
          s.beforeResume=null;
          s.draft = {from:s.draft.from,to:s.draft.to,parcel:{packageType:"4G"},folio:""};
          s.dirty = s.restored = false;
        }
        render(s,"history",message + " Recarga el historial y verifica el envío en Skydropx antes de comprar otra guía.",true);
      });
    }

    dialog.addEventListener("cancel",event => {
      if (event.target !== dialog) return;
      event.preventDefault();
      const menu = chat.panel.querySelector(".chat-popover[open]");
      if (menu) { menu.open = false; return; }
      if (chat.thread.classList.contains("is-forwarding")) return chat.panel.querySelector("[data-forward-cancel]").click();
      if (!chat.panel.querySelector("#threadSearchBar").hidden) return chat.panel.querySelector("[data-close-thread-search]").click();
      close();
    });
    dialog.addEventListener("close",event => { if (event.target === dialog && !dialog.open && session) close(); });
    chat.thread.addEventListener("click",event => {
      const s = session;
      const button = event.target.closest("[data-ship-address]");
      if (!button || !s || s.busy || s.view !== "new" || chat.thread.dataset.conversationId !== s.conversationId ||
          chat.thread.classList.contains("is-forwarding")) return;
      const fields = s.addresses.get(button.dataset.shipAddress)?.fields;
      if (!fields) return;
      chat.show(false);
      readDraft(s);
      // A partial message can correct a phone or a postal code. Only replace
      // the entire destination when the message contains an address.
      const base = fields.street && fields.postalCode ? s.contact : s.draft.to;
      const changedPostal=fields.postalCode && fields.postalCode!==s.draft.to.postalCode;
      if (fields.street && fields.postalCode) s.applied=s.customerForm=null;
      setAddress("to",{...base,...(changedPostal ? {colony:"",city:"",state:""} : {}),...fields});
      const form = $("#shippingDraft");
      $("[data-reference-note]").innerHTML = referenceNote(form.elements["to.reference"].value);
      s.autoFilled = true;
      s.fromQuote=false;
      s.addressAt=s.addresses.get(button.dataset.shipAddress).at;
      s.verified=null;
      s.manualAddress=false;
      s.usedMessage = button.dataset.shipAddress;
      showCorrection(s);
      if ($("[data-request]")) $("[data-request]").innerHTML=formInfo(s);
      chat.locate(s);
      $("[data-destination-note]").textContent = "Usamos los datos de este mensaje. Revisa la dirección antes de cotizar.";
    });
    pane.addEventListener("keydown",event => {
      event.stopPropagation();
      if (event.key !== "Enter" || event.isComposing) return;
      if (event.repeat) event.preventDefault();
    });
    pane.addEventListener("input",event => {
      const field = event.target;
      if (session?.view==="review" && field.matches("[data-ship-insured],[data-ship-value]")) return editCoverage(session);
      if (!session || !field.matches("input") || !field.closest("#shippingDraft")) return;
      if (affectsPremium(field.name)) $("[data-ship-premium]").replaceChildren();
      if (field.name === "to.name") {
        session.reviewName=null;
        $("[data-ship-name-review]").hidden=true;
        $("[data-ship-name-signs]").hidden=!!session.applied || !/[.·]/.test(field.value);
      }
      if (field.name === "to.reference") $("[data-reference-note]").innerHTML = referenceNote(field.value);
      if (field.name === "parcel.insured") {
        $("#shipValue").hidden=!field.checked;
        $("#shippingDraft").elements["parcel.declaredValue"].disabled=!field.checked;
      }
      if (field.name.endsWith(".street")) $("#shippingDraft").elements[field.name.replace(".street",".interior")].setCustomValidity("");
      changedDraft(session);
      if (field.name.startsWith("to.")) {
        session.manualAddress=true;
        $("[data-destination-note]").textContent="Domicilio editado en esta guía. Revísalo antes de cotizar.";
      }
      field.setCustomValidity("");
      if (field.name.startsWith("to.") && session.applied) refreshFormReview(session);
      if (field.name.startsWith("from.")) $(".ship-origin summary small")?.remove();
    });
    pane.addEventListener("submit",event => {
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
    pane.addEventListener("click",event => {
      const button = event.target.closest("button[data-ship]");
      const s = session;
      if (!button || !s || button.disabled) return;
      const {ship:action,i} = button.dataset;
      if (action === "close") return close();
      if (action === "chat") return chat.show(!dialog.classList.contains("ship-chat-open"));
      if (s.busy) return;
      const item = s.overview?.shipments[i];
      switch (action) {
        case "apply-insurance": return applyCoverage(s);
        case "cancel-insurance": if (s.editingCoverage) render(s,"review"); return;
        case "insurance": return checkInsurance(s);
        case "copy-question": return copyQuestion(s,button);
        case "review-field": {
          const target=$("#shippingDraft").elements["to."+button.dataset.field];
          target.focus({preventScroll:true});
          target.scrollIntoView({block:"center"});
          return;
        }
        case "form-link": return stageForm(s);
        case "form-info": return run(s,"Consultando el formulario…",()=>s.api("form-info"),data=>showForm(s,data));
        case "form-cancel":
          if (!s.overview.form?.pending || !window.confirm("¿Cancelar esta solicitud? El cliente ya no podrá enviar sus datos con este formulario.")) return;
          return run(s,"Cancelando solicitud…",()=>s.api("form-cancel",{id:s.overview.form.pending.id}),data=>showForm(s,data));
        case "verify-address":
          if (s.view!=="new" || !needsReview(s)) return;
          if (!$("#shippingDraft").elements["to.street"].value.trim()) return feedback("Escribe el domicilio actualizado antes de confirmarlo.",true);
          s.verified=s.correction.id;
          changedDraft(s);
          showCorrection(s);
          $("[data-destination-note]").textContent="Domicilio revisado tras la corrección del cliente.";
          return feedback("Domicilio revisado. Puedes cotizar.");
        case "form-use": {
          const latest=s.overview.form?.latest;
          if (!latest || ((s.dirty || s.restored || s.fromQuote) && !window.confirm("¿Sustituir el domicilio del destinatario por el del formulario?"))) return;
          readDraft(s);
          fillForm(s,latest,true);
          $("[data-request]").innerHTML=formInfo(s);
          markSeen(s,latest.id);
          return;
        }
        case "discard":
          if (s.view!=="new" || !window.confirm("¿Descartar la captura de este chat? Se conservarán los formularios, las cotizaciones y los envíos.")) return;
          if (!forgetDraft(s)) return feedback("El borrador cambió o no se pudo descartar. Vuelve a abrir Guías.",true);
          s.dirty=s.restored=s.autoFilled=s.manualAddress=s.fromQuote=false;
          s.applied=s.customerForm=s.reviewName=s.verified=s.addressAt=s.beforeResume=null;
          s.usedMessage="";
          s.draft={from:address(s.overview.origin),to:address(s.contact),parcel:{packageType:"4G"},folio:""};
          return render(s,"new","Borrador descartado. Puedes capturar un nuevo envío.");
        case "check-device": return checkDevice(s);
        case "devices":
        case "grant-buy":
        case "revoke-buy":
        case "approve-device":
        case "revoke-device": return manage(s,action,button.dataset.device);
        case "locate": {
          const bubble = chat.locate(s);
          if (!bubble) return;
          chat.show(true);
          chat.thread.dataset.followBottom = "false";
          const bounds = bubble.getBoundingClientRect();
          const offset = Math.max(10,(chat.thread.clientHeight-bounds.height)/2);
          chat.thread.scrollTop += bounds.top - chat.thread.getBoundingClientRect().top - offset;
          bubble.tabIndex = -1;
          bubble.focus({preventScroll:true});
          bubble.classList.add("message-flash");
          setTimeout(() => bubble.classList.remove("message-flash"),1700);
          return;
        }
        case "retry": return load(s,"new");
        case "history":
        case "quotes":
          readDraft(s);
          return load(s,action);
        case "resume":
          if (!s.overview.quotes[i] || buying.has(s.key)) return;
          readDraft(s);
          s.beforeResume ||= {draft:s.draft, draftQuoteId:s.draftQuoteId, applied:s.applied, customerForm:s.customerForm, autoFilled:s.autoFilled,
            usedMessage:s.usedMessage, restored:s.restored, dirty:s.dirty, fromQuote:s.fromQuote,
            manualAddress:s.manualAddress, addressAt:s.addressAt, verified:s.verified};
          s.applied=s.customerForm=null;
          s.usedMessage="";
          s.fromQuote=true;
          s.restored=s.manualAddress=false;
          s.verified=null;
          s.addressAt=s.overview.quotes[i].createdAt;
          setQuote(s,s.overview.quotes[i]);
          s.draftQuoteId=s.quote.quoteId;
          if (recipientFromLabel(s.draft.to)) {
            // A saved quote is immutable. Reopen its data for a fresh quote.
            s.quote=s.rate=null;
            changedDraft(s);
            s.autoFilled=false;
            return render(s,"new","Revisa el nombre completo y vuelve a cotizar.");
          }
          s.dirty = false;
          s.autoFilled = false;
          return render(s,"rates");
        case "retry-quote":
          if (!item?.retryDraft) return;
          s.applied=s.customerForm=null;
          s.draft = structuredClone(item.retryDraft);
          s.reviewName=null;
          s.addressAt=item.createdAt;
          s.verified=null;
          s.fromQuote=false;
          s.beforeResume=null;
          s.autoFilled = false;
          s.restored = true;
          changedDraft(s);
          return render(s,"new","Revisa los datos antes de volver a cotizar.");
        case "reload": return load(s,"history");
        case "new":
          if (s.view === "new") return;
          if (buying.has(s.key)) return feedback("Compra en curso. Vuelve a consultar el historial en unos segundos.");
          if (s.beforeResume) {
            Object.assign(s,s.beforeResume);
            s.beforeResume=null;
          }
          s.quote=s.rate=null;
          return render(s,"new");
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
        case "all-options":
        case "option": {
          const q = s.quote;
          if (s.view!=="rates" || !q?.quoteId || (action==="option" && !q.rates[i])) return;
          if (expired(q)) return render(s,"rates","Actualiza las tarifas.",true);
          const rateIds = proposalIds(q,i);
          const top = button.getBoundingClientRect().top;
          return change(s,"proposal",{rateIds},() => {
            const count = s.quote.options.length;
            render(s,"rates",count ? `Propuesta guardada con ${count} ${count===1 ? "opción" : "opciones"}.` : "Selección vacía. Conservamos la cotización.");
            const next = action === "all-options" ? $("[data-ship=all-options]") : pane.querySelectorAll("[data-ship=option]")[i];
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
        case "requote":
          if (stopForCorrection(s)) return;
          return change(s,"requote",{},() => {
            render(s,"rates","Tarifas actualizadas. Verifica el precio y el plazo antes de confirmar.");
          });
        case "share":
        case "share-part": {
          if (stopForCorrection(s)) return;
          if (s.view !== (action === "share" ? "rates" : "parts")) return;
          if (!s.quote.options.length || oldProposal(s.quote) || expired(s.quote)) return render(s,"rates","Actualiza la propuesta antes de compartirla.",true);
          const parts = offerParts(s.quote.options,s.channel);
          if (!parts.length) return feedback("Una tarifa es demasiado larga para este canal. Revisa la selección.",true);
          if (action === "share" && parts.length > 1) return render(s,"parts");
          const text = parts[action === "share" ? 0 : i];
          if (text) return stage(s,{text});
          return;
        }
        case "rate":
        case "use-option":
          return pick(s,i);
        case "back":
          s.quote=s.rate=null;
          s.beforeResume=null;
          return render(s,"new");
        case "rates": return render(s,"rates");
        case "balance": return loadBalance(s);
        case "buy": if (event.detail < 2) purchase(s); return;
        case "review-attempt":
          if (!s.overview.canManageDevices || item?.status!=="failed" || item.canRefresh) return;
          return run(s,"Consultando la tarifa, los envíos y los movimientos de Skydropx…",() => s.api("review-attempt",{id:item.id}), result => {
            if (result.movements==="possible" || result.shipments==="possible")
              return feedback("Hay un movimiento o envío que podría coincidir. Compruébalo en Skydropx antes de pagar otra vez.",true);
            const reason=result.rate==="origin" ? "Verifica la dirección del remitente en Skydropx." :
              result.rate==="changed" || result.rate==="rejected" || result.rate==="missing" ? "La tarifa cambió o ya no está disponible. Vuelve a cotizar." :
              recipientFromLabel(item.retryDraft?.to) ? "Recupera los datos y revisa el nombre completo de quien recibe." : "Confirma los datos y la tarifa antes de continuar.";
            const checked=result.movements==="not_found" && (result.shipments==="not_found" || result.shipments==="not_recent");
            feedback(checked ? "Sin coincidencias en los envíos recientes y movimientos consultados. "+reason :
              "Comprobación incompleta. Revisa los envíos y movimientos en Skydropx antes de pagar otra vez. "+reason,!checked);
          });
        case "refresh":
          return run(s,"Actualizando guía…",() => s.api("refresh",{id:item.id}), ({shipment}) => {
            s.overview.shipments[i] = shipment;
            const scroll = $(".ship-scroll").scrollTop;
            render(s,"history","Estado actualizado.");
            $(".ship-scroll").scrollTop = scroll;
          });
        case "send-label":
          if (s.channel==="instagram" ? !trackingReady(item) : !labelReady(item)) return;
          return stage(s,{labelId:item.id,tracking:item.tracking});
        case "print": return run(s,"Preparando impresión…",() => print(s.conversationId,item.id,() => session===s),
          () => feedback("Si no se abrió la impresión, usa Descargar PDF."));
        case "pdf": return run(s,"Preparando PDF…",() => download(s.conversationId,item.id,() => session===s),() => {});
      }
    });
    return {open,close,sync,clear() { close(); drafts.clear(); }};
  }
  return {create};
})();
