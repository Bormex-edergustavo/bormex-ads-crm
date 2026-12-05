const paymentReviews = (() => {
  const publicKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRuYWplbGJ5emtyaWZ1a2Znbnh2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0MTQ1ODQsImV4cCI6MjA5MDk5MDU4NH0.uVdTA_AUvI_9B6l3YLcBn0CLNxSb0heCyoUK5VRRzI4";
  const endpoint = "https://tnajelbyzkrifukfgnxv.supabase.co/functions/v1/bormex-confirmaciones";
  const teamStorage = "bormex-review-team-v1";
  const invitePattern = /^#equipo=([A-Za-z0-9_-]{43})$/;
  const invite = invitePattern.exec(location.hash);
  window.addEventListener("hashchange", () => {
    if (invitePattern.test(location.hash)) location.reload();
  });
  if (invite) {
    sessionStorage.setItem(teamStorage, invite[1]);
    sessionStorage.removeItem("bormex-review-key");
    history.replaceState(history.state, "", location.pathname + location.search + "#confirmaciones-complementos");
  }
  function teamToken() {
    return sessionStorage.getItem(teamStorage) || localStorage.getItem(teamStorage);
  }
  async function accessKey(code) {
    const token = teamToken();
    if (!token || code.length >= 32) return code;
    const material = new TextEncoder().encode("crm-team-v1:"+token+":"+code);
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",material));
    return Array.from(bytes, byte => byte.toString(16).padStart(2,"0")).join("");
  }
  function rememberTeam() {
    const pending = sessionStorage.getItem(teamStorage);
    if (pending) {
      localStorage.setItem(teamStorage,pending);
      sessionStorage.removeItem(teamStorage);
    }
  }
  const $ = id => document.getElementById(id);
  const gate = $("reviewGate"), workspace = $("reviewWorkspace"), form = $("reviewUpload");
  const message = text => { $("reviewMessage").textContent = text; };
  const labels = {sale:["venta","Ventas"],supplement:["complemento de pago","Complementos de pago"]};
  let key = sessionStorage.getItem("bormex-review-key") || "", role = "";
  let kind = location.hash === "#confirmaciones-complementos" ? "supplement" : "sale", scope = "active", next = null, version = 0, previewUrl = "";
  let requestId = "", uploading = false, epoch = 0;
  const receiptKey = () => "bormex-review-receipt-"+kind;
  function lastReceipt() {
    try { return JSON.parse(sessionStorage.getItem(receiptKey())); } catch { return null; }
  }
  function focusSteps() {
    if (document.body.dataset.view === "reviews" && !workspace.hidden) $("reviewListTitle").focus();
  }
  async function request(path, options = {}, candidateKey) {
    const session = epoch;
    const r = await fetch(endpoint + path, {...options,cache:"no-store",headers:{
      authorization:"Bearer "+publicKey, apikey:publicKey, "x-review-key":candidateKey ?? key
    }});
    if (session !== epoch) throw new Error("El acceso ha cambiado.");
    if (!r.ok) {
      const data = await r.json().catch(()=>({}));
      if (r.status === 401 && candidateKey === undefined) lock();
      throw Object.assign(new Error(data.error || "No se pudo completar la operación."), {status:r.status});
    }
    return r;
  }
  function closePreview() {
    $("reviewDialog").close();
    $("reviewPreview").replaceChildren();
    $("reviewDownload").removeAttribute("href");
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
  }
  function lock() {
    epoch++; version++; role = ""; key = ""; requestId = ""; next = null;
    sessionStorage.removeItem("bormex-review-key");
    sessionStorage.removeItem("bormex-review-receipt-sale");
    sessionStorage.removeItem("bormex-review-receipt-supplement");
    $("reviewContinue").reset();
    $("reviewContinueStatus").textContent = "";
    scope = "active"; resetFilters();
    resetThumbnails(); closePreview(); form.reset(); $("reviewUnlock").reset();
    $("reviewList").replaceChildren(); workspace.hidden = true; gate.hidden = false;
    message("");
  }
  async function open(teamLogin = false) {
    scope = "active";
    resetFilters();
    if (!key) return;
    const session = epoch;
    try {
      const result = await (await request("/session")).json();
      if (session !== epoch) return;
      role = result.role;
      if (teamLogin && role === "reviewer") rememberTeam();
      sessionStorage.setItem("bormex-review-key",key);
      gate.hidden = true; workspace.hidden = false; $("reviewUnlock").reset();
      await list();
      if (location.hash.startsWith("#confirmaciones-")) focusSteps();
    } catch (e) { message(e.message); }
  }
  $("reviewUnlock").onsubmit = async e => {
    e.preventDefault();
    const code = e.currentTarget.elements.key.value.trim();
    const session = epoch;
    const candidate = await accessKey(code);
    if (epoch !== session) return;
    key = candidate;
    await open(candidate !== code);
  };
  $("reviewContinue").onsubmit = async e => {
    e.preventDefault();
    const login = e.currentTarget;
    const code = login.elements.key.value.trim();
    const session = epoch;
    const submit = login.querySelector("button");
    submit.disabled = true;
    $("reviewContinueStatus").textContent = "";
    try {
      const candidate = await accessKey(code);
      if (session !== epoch) return;
      const auth = await (await request("/session", {}, candidate)).json();
      if (session !== epoch) return;
      if (auth.role !== "reviewer") throw new Error("Abre el enlace privado del equipo e ingresa la clave compartida.");
      key = candidate; role = auth.role;
      if (candidate !== code) rememberTeam();
      sessionStorage.setItem("bormex-review-key",key);
      login.reset(); scope = "active"; resetFilters();
      await list(); focusSteps();
    } catch (error) {
      if (session === epoch) $("reviewContinueStatus").textContent = error.message;
    } finally { submit.disabled = false; }
  };
  $("reviewLock").onclick = lock;
  $("reviewCopyTeamLink").onclick = async () => {
    const token = localStorage.getItem(teamStorage);
    if (role !== "reviewer" || !token) return;
    const url = new URL(location.pathname,location.origin);
    url.hash = "equipo="+token;
    try {
      await navigator.clipboard.writeText(url.href);
      message("Enlace privado del equipo copiado.");
    } catch {
      message("Puedes copiar el enlace del archivo privado del equipo.");
    }
  };
  function resetFilters() {
    $("reviewPaymentFilter").value = "all";
    $("reviewEntryFilter").value = "all";
  }
  function syncFilters() {
    workspace.querySelectorAll("[data-kind]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.kind===kind)));
    workspace.querySelectorAll("[data-scope]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.scope===scope)));
    $("reviewUploadTitle").textContent = "Cargar "+labels[kind][0];
    $("reviewListTitle").textContent = "Siguientes pasos · "+labels[kind][1];
    const receipt = lastReceipt();
    $("reviewReceipt").hidden = !receipt || scope !== "active";
    $("reviewReceipt").textContent = receipt ? "Última carga en esta pestaña: "+labels[kind][0]+" #"+receipt.number+"." : "";
    $("reviewContinue").hidden = role === "reviewer";
    $("reviewQueues").hidden = role === "upload_only";
    $("reviewCopyTeamLink").hidden = role !== "reviewer" || !localStorage.getItem(teamStorage);
    if (!teamToken() && role !== "reviewer") $("reviewContinueStatus").textContent = "Para usar la clave compartida, abre el enlace privado del equipo en este navegador.";
    $("reviewRefresh").hidden = role === "upload_only";
    $("reviewContinueHelp").textContent = kind === "sale"
      ? "Confirma aquí que recibiste el pago y que cargaste la venta al sistema."
      : "Confirma aquí que recibiste el pago y que cargaste el complemento al Excel.";
    $("reviewEntryLabel").textContent = kind === "sale" ? "Sistema" : "Excel";
    $("reviewFilters").hidden = scope === "archived";
  }
  workspace.querySelectorAll("[data-kind],[data-scope]").forEach(b=>b.onclick=()=>{
    if (uploading) return;
    if (b.dataset.kind && kind !== b.dataset.kind) {
      kind = b.dataset.kind;
      scope = "active";
      resetFilters();
      form.reset(); requestId = "";
    }
    if (b.dataset.scope) { scope = b.dataset.scope; resetFilters(); }
    message(""); list();
  });
  $("reviewFilters").onchange = () => { message(""); list(); };
  function button(label, action) {
    const b=document.createElement("button"); b.type="button"; b.className="secondary-button"; b.textContent=label;
    b.onclick=async()=>{b.disabled=true; try { await action(); } catch(e){message(e.message);} finally{b.disabled=false;}};
    return b;
  }
  let thumbnailLoads = new AbortController();
  const thumbnailObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      thumbnailObserver.unobserve(entry.target);
      loadThumbnail(entry.target, thumbnailLoads.signal);
    }
  }, {rootMargin:"160px"}) : null;

  function resetThumbnails() {
    thumbnailObserver?.disconnect();
    thumbnailLoads.abort();
    thumbnailLoads = new AbortController();
  }

  async function loadThumbnail(frame, signal) {
    let url;
    try {
      const response = await request(frame.dataset.path, {signal});
      const blob = await response.blob();
      if (signal.aborted || !frame.isConnected) return;
      const image = new Image();
      url = URL.createObjectURL(blob);
      image.src = url;
      await image.decode();
      if (signal.aborted || !frame.isConnected) return;
      const scale = Math.min(1, 320 / image.naturalWidth, 220 / image.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      frame.replaceChildren(canvas);
    } catch {
      if (!signal.aborted) frame.textContent = "Abrir imagen";
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  function attachmentTile(row,slot) {
    const label = slot === "note" ? "Nota" : "Comprobante";
    const tile = button("Ver "+label.toLowerCase(), () => preview(row,slot));
    tile.className = "review-file-tile";
    tile.setAttribute("aria-label", "Ver "+label.toLowerCase());
    tile.title = row[slot+"_name"];
    const frame = document.createElement("span");
    frame.className = "review-file-frame";
    frame.setAttribute("aria-hidden","true");
    const type = row[slot+"_type"];
    if (type?.startsWith("image/")) {
      frame.textContent = "Cargando…";
      frame.dataset.path = "/records/"+row.id+"/"+slot;
      if (thumbnailObserver) thumbnailObserver.observe(frame);
      else queueMicrotask(() => loadThumbnail(frame, thumbnailLoads.signal));
    } else {
      frame.textContent = type === "application/pdf" ? "PDF" : "Archivo";
    }
    const caption = document.createElement("span");
    caption.textContent = label;
    tile.replaceChildren(frame,caption);
    return tile;
  }
  async function preview(row,slot) {
    const session=epoch;
    const blob=await (await request("/records/"+row.id+"/"+slot)).blob();
    if (session!==epoch || document.body.dataset.view!=="reviews") return;
    closePreview(); previewUrl=URL.createObjectURL(blob);
    const name=row[slot+"_name"], area=$("reviewPreview");
    $("reviewFilename").textContent=(slot==="note"?"Nota":"Comprobante")+" · "+name; $("reviewDownload").download=name; $("reviewDownload").href=previewUrl;
    if (blob.type==="application/pdf") {
      const frame=document.createElement("iframe");frame.title=name;frame.src=previewUrl;area.append(frame);
    } else if (blob.type.startsWith("image/") && blob.type !== "image/svg+xml") {
      const img = new Image();
      img.alt = name;
      img.onerror = () => { if (area.contains(img)) area.textContent="Descarga este archivo para revisarlo."; };
      img.src = previewUrl;
      area.append(img);
    } else area.textContent="Descarga este archivo para revisarlo.";
    $("reviewDialog").showModal();
  }
  $("reviewClose").onclick=closePreview;
  $("reviewDialog").oncancel=e=>{e.preventDefault();closePreview();};
  const date=s=>new Date(s).toLocaleString("es-MX",{dateStyle:"medium",timeStyle:"short"});
  function renderRow(row) {
    const el=document.createElement("article");el.className="review-row";el.dataset.recordId=row.id;
    const info=document.createElement("div"), title=document.createElement("strong"), detail=document.createElement("small");
    title.textContent="#"+row.sequence_no+" · "+row.note_name;
    detail.textContent = date(row.created_at)+" · "+row.proof_name;
    info.append(title,detail);el.append(info);
    const sale = row.kind === "sale";
    const entryStamp = sale ? row.system_recorded_at : row.excel_recorded_at;
    const marks = document.createElement("div");
    marks.className = "supplement-marks";
    for (const [stamp, done, pending] of [
      [row.confirmed_at, "Pago recibido", "Pago por confirmar"],
      [entryStamp, sale ? "Cargada al sistema" : "Cargado al Excel", sale ? "Pendiente de cargar al sistema" : "Pendiente de cargar al Excel"]
    ]) {
      const mark = document.createElement("span");
      mark.className = stamp ? "review-mark done" : "review-mark";
      mark.textContent = stamp ? done+" · "+date(stamp) : pending;
      marks.append(mark);
    }
    info.append(marks);
    if (role==="reviewer") {
      const actions=document.createElement("div");actions.className="review-row-actions";
      const files = document.createElement("div");
      files.className = "review-files";
      files.append(attachmentTile(row,"note"),attachmentTile(row,"proof"));
      el.append(files);
      const saveMark = async (action, text) => {
        const updated = await (await request("/records/"+row.id+"/"+action,{method:"POST"})).json();
        if (updated.is_archived && row.id === lastReceipt()?.id) sessionStorage.removeItem(receiptKey());
        await list();
        message(updated.is_archived ? "Registro #"+row.sequence_no+" completado. Puedes consultarlo en Archivados." : text+" · Registro #"+row.sequence_no);
      };
      if (!row.confirmed_at) actions.append(button("Confirmar pago recibido", () => saveMark("confirm","Pago recibido")));
      if (!entryStamp) {
        actions.append(sale
          ? button("Marcar cargada al sistema", () => saveMark("record-system","Carga al sistema confirmada"))
          : button("Marcar cargado al Excel", () => saveMark("record-excel","Carga al Excel confirmada")));
      }
      el.append(actions);
    }
    return el;
  }
  async function list(more=false) {
    syncFilters();
    if (role === "upload_only") {
      $("reviewList").replaceChildren();
      return;
    }
    const v=++version, area=$("reviewList");
    $("reviewMore").hidden=true;
    if (!more) {resetThumbnails();next=null;area.textContent="Cargando…";}
    try {
      const filters = new URLSearchParams({kind,scope,status:$("reviewPaymentFilter").value});
      filters.set(kind === "sale" ? "system" : "excel", $("reviewEntryFilter").value);
      if (more) filters.set("before", next);
      const data = await (await request("/records?"+filters)).json();
      if (v!==version) return;
      if (!more) area.replaceChildren();
      const receipt = lastReceipt();
      if (!more && role === "reviewer" && scope === "active" && receipt &&
          $("reviewPaymentFilter").value === "all" && $("reviewEntryFilter").value === "all") {
        const index = data.items.findIndex(item => item.id === receipt.id);
        if (index > 0) data.items.unshift(data.items.splice(index, 1)[0]);
        if (index === -1) {
          try {
            const current = await (await request("/records/"+encodeURIComponent(receipt.id))).json();
            if (v !== version) return;
            if (current.kind === kind && !current.is_archived) data.items.unshift(current);
            else { sessionStorage.removeItem(receiptKey()); syncFilters(); }
          } catch (error) {
            if (v !== version) return;
            if (error.status === 404) { sessionStorage.removeItem(receiptKey()); syncFilters(); }
            else message(error.message);
          }
        }
      }
      const visible = new Set(Array.from(area.children, el => el.dataset.recordId));
      for (const row of data.items) if (!visible.has(row.id)) area.append(renderRow(row));
      if (!area.childNodes.length) area.textContent = scope === "archived" ? "Aún no hay registros archivados." : "Sin registros en seguimiento con estos filtros.";
      next=data.next;$("reviewMore").hidden=!next;
    } catch(e) { if(v===version){if(!more)area.textContent="";$("reviewMore").hidden=!next;message(e.message);} }
  }
  $("reviewRefresh").onclick=()=>list();$("reviewMore").onclick=()=>list(true);
  const attachments = Array.from(form.querySelectorAll(".review-attachment"));
  function updateThumbnail(slot, file) {
    const image = slot.querySelector("img");
    if (image.src) URL.revokeObjectURL(image.src);
    image.removeAttribute("src");
    image.hidden = !file?.type.startsWith("image/");
    if (!image.hidden) image.src = URL.createObjectURL(file);
  }
  form.addEventListener("reset", () => {
    attachments.forEach(slot => updateThumbnail(slot, null));
  });
  form.addEventListener("change", event => {
    const slot = event.target.closest(".review-attachment");
    if (!slot) return;
    requestId = "";
    updateThumbnail(slot, event.target.files[0]);
  });
  document.addEventListener("paste", event => {
    if (uploading || !role || workspace.hidden || document.body.dataset.view !== "reviews" ||
        $("reviewDialog").open || $("authGate")) return;
    const clipboard = event.clipboardData;
    const item = Array.from(clipboard?.items || []).find(i => i.kind === "file" && i.type.startsWith("image/"));
    const image = item?.getAsFile() || Array.from(clipboard?.files || []).find(f => f.type.startsWith("image/"));
    if (!image) return;
    event.preventDefault();
    const slot = event.target.closest?.(".review-attachment") ||
      attachments.find(group => !group.querySelector("input").files.length);
    if (!slot) {
      message("Selecciona la nota o el comprobante para reemplazar su imagen.");
      return;
    }
    if (!image.size || image.size > 16777216) {
      message("La imagen debe pesar hasta 16 MB.");
      return;
    }
    const input = slot.querySelector("input");
    const transfer = new DataTransfer();
    transfer.items.add(image);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", {bubbles:true}));
    message(input.name === "note" ? "Imagen pegada en la nota." : "Imagen pegada en el comprobante.");
  });
  form.onsubmit=async e=>{
    e.preventDefault(); if(uploading)return;
    const data=new FormData(form);
    if (["note","proof"].some(k=>!data.get(k)?.size || data.get(k).size>16777216)) {message("Adjunta dos archivos de hasta 16 MB cada uno.");return;}
    uploading=true;requestId ||= crypto.randomUUID();
    data.set("id",requestId);data.set("kind",kind);
    Array.from(form.elements).forEach(el=>el.disabled=true);
    message("Subiendo archivos…");
    try {
      const row=await (await request("/records",{method:"POST",body:data})).json();
      sessionStorage.setItem(receiptKey(),JSON.stringify({id:row.id,number:row.sequence_no}));
      form.reset();requestId="";
      scope = "active"; resetFilters();
      await list();message("Registro #"+row.sequence_no+" guardado.");focusSteps();
    } catch(e) {message(e.message);}
    finally {uploading=false;Array.from(form.elements).forEach(el=>el.disabled=false);}
  };
  return {open,lock};
})();
