const paymentReviews = (() => {
  // An existing team bookmark may still receive the previous Pages document.
  if (!document.getElementById("reviewDeleteDialog")) {
    const page = new URL(location.href);
    if (page.searchParams.get("formulario") !== "eliminar-20261208") {
      page.searchParams.set("formulario","eliminar-20261208");
      location.replace(page.href);
    } else {
      const message = document.getElementById("reviewMessage");
      if (message) message.textContent = "Actualiza la página para abrir Confirmaciones.";
    }
    return {open() {},lock() {}};
  }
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
  let previewVersion = 0;
  document.body.dataset.reviewKind = kind;
  let requestId = "", uploadBatch = "", uploading = false, epoch = 0;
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
    previewVersion++;
    $("reviewDialog").close();
    $("reviewPreview").replaceChildren();
    $("reviewZoom").hidden = true;
    $("reviewOpenPdf").hidden = true;
    $("reviewOpenPdf").removeAttribute("href");
    zoomIndex = 0;
    $("reviewDownload").removeAttribute("href");
    $("reviewDownload").removeAttribute("download");
    $("reviewFilename").textContent = "";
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
    closeAddProofs(); closeDeleteReview();
    for (const id of ["reviewAddTitle","reviewDeleteTitle","reviewDeleteNote","reviewDeleteDetail","reviewReceipt"]) {
      $(id).textContent = "";
    }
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
    $("reviewSaleExcelFilter").value = "all";
  }
  // The two choices have different widths and may wrap on narrow screens.
  const tabs = workspace.querySelectorAll(".review-tabs");
  function positionSelection(group) {
    const active = group.querySelector('[aria-pressed="true"]');
    if (!active?.offsetWidth) return;
    group.style.setProperty("--selected-x", active.offsetLeft + "px");
    group.style.setProperty("--selected-y", active.offsetTop + "px");
    group.style.setProperty("--selected-width", active.offsetWidth + "px");
    group.style.setProperty("--selected-height", active.offsetHeight + "px");
    group.classList.add("review-tabs-ready");
  }
  const resizeTabs = new ResizeObserver(entries => {
    for (const entry of entries) positionSelection(entry.target);
  });
  tabs.forEach(group => resizeTabs.observe(group));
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
      ? "Confirma aquí que recibiste el pago y que cargaste la venta al sistema y al Excel."
      : "Confirma aquí que recibiste el pago y que cargaste el complemento al Excel.";
    $("reviewEntryLabel").textContent = kind === "sale" ? "Sistema" : "Excel";
    $("reviewSaleExcelLabel").hidden = kind !== "sale";
    $("reviewFilters").hidden = scope === "archived";
    tabs.forEach(positionSelection);
  }
  workspace.querySelectorAll("[data-kind],[data-scope]").forEach(b=>b.onclick=()=>{
    if (uploading) return;
    if (b.dataset.kind && kind !== b.dataset.kind) {
      kind = b.dataset.kind;
      document.body.dataset.reviewKind = kind;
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
  // A thumbnail and its viewer use the same authenticated original. Keep at
  // most 16 MiB of images from the current list in memory, never in storage.
  const originals = new Map(), inFlight = new Map();
  const maxOriginals = 16 * 1024 * 1024;
  function readFile(path) {
    if (originals.has(path)) return originals.get(path);
    if (inFlight.has(path)) return inFlight.get(path);
    const { signal } = thumbnailLoads;
    const pending = request(path, {signal}).then(response => response.blob()).then(blob => {
      if (!signal.aborted && blob.type.startsWith("image/") && blob.size <= maxOriginals) {
        let size = blob.size;
        for (const original of originals.values()) size += original.size;
        for (const [id, original] of originals) {
          if (size <= maxOriginals) break;
          size -= original.size;
          originals.delete(id);
        }
        originals.set(path, blob);
      }
      return blob;
    }).finally(() => { if (!signal.aborted) inFlight.delete(path); });
    inFlight.set(path, pending);
    return pending;
  }
  const thumbnailObserver = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !entry.target.isConnected) continue;
      thumbnailObserver.unobserve(entry.target);
      loadThumbnail(entry.target, thumbnailLoads.signal);
    }
  }, {rootMargin:"160px"}) : null;

  function resetThumbnails(keepOriginals = false) {
    previewVersion++;
    thumbnailObserver?.disconnect();
    thumbnailLoads.abort();
    thumbnailLoads = new AbortController();
    inFlight.clear();
    if (!keepOriginals) originals.clear();
  }

  async function loadThumbnail(frame, signal) {
    let url;
    try {
      const blob = await readFile(frame.dataset.path);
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
      frame.classList.add("review-loaded");
      frame.replaceChildren(canvas);
    } catch {
      if (!signal.aborted) {
        originals.delete(frame.dataset.path);
        frame.textContent = "Abrir imagen";
      }
    } finally {
      frame.removeAttribute("aria-busy");
      if (url) URL.revokeObjectURL(url);
    }
  }

  function attachmentTile(row,slot,name,type,label,thumbnails) {
    const path = "/records/"+row.id+"/"+slot;
    const tile = button("Ver "+label.toLowerCase(), () => preview(path,name,label));
    tile.className = "review-file-tile";
    tile.setAttribute("aria-label", "Ver "+label.toLowerCase());
    tile.title = name;
    const frame = document.createElement("span");
    frame.className = "review-file-frame";
    frame.setAttribute("aria-hidden","true");
    if (type?.startsWith("image/")) {
      frame.dataset.path = path;
      const previous = thumbnails.get(path);
      if (previous) frame.append(previous);
      else {
        frame.textContent = "Cargando…";
        frame.setAttribute("aria-busy","true");
        if (thumbnailObserver) thumbnailObserver.observe(frame);
        else queueMicrotask(() => { if (frame.isConnected) loadThumbnail(frame, thumbnailLoads.signal); });
      }
    } else {
      frame.textContent = type === "application/pdf" ? "PDF" : "Archivo";
    }
    const caption = document.createElement("span");
    caption.textContent = label;
    tile.replaceChildren(frame,caption);
    return tile;
  }
  const zoomLevels = [1, 1.5, 2, 3, 4, 6];
  let zoomIndex = 0;
  function sizePreview(index = zoomIndex) {
    const viewport = $("reviewPreview");
    const stage = viewport.firstElementChild;
    const media = stage?.firstElementChild;
    if (!media || !viewport.clientWidth || !viewport.clientHeight) return;
    const oldWidth = stage.offsetWidth, oldHeight = stage.offsetHeight;
    const centerX = (viewport.scrollLeft + viewport.clientWidth / 2 - stage.offsetLeft) / Math.max(oldWidth, 1);
    const centerY = (viewport.scrollTop + viewport.clientHeight / 2 - stage.offsetTop) / Math.max(oldHeight, 1);
    let width = viewport.clientWidth, height = viewport.clientHeight;
    if (media.tagName === "IMG") {
      if (!media.naturalWidth) return;
      const fit = Math.min(width / media.naturalWidth, height / media.naturalHeight, 1);
      width = media.naturalWidth * fit;
      height = media.naturalHeight * fit;
    }
    zoomIndex = index;
    const factor = zoomLevels[index];
    stage.style.width = Math.round(width * factor)+"px";
    stage.style.height = Math.round(height * factor)+"px";
    if (media.tagName === "IFRAME") {
      media.style.width = Math.round(width)+"px";
      media.style.height = Math.round(height)+"px";
      media.style.transform = "scale("+factor+")";
    }
    viewport.scrollLeft = index ? stage.offsetLeft + centerX * stage.offsetWidth - viewport.clientWidth / 2 : 0;
    viewport.scrollTop = index ? stage.offsetTop + centerY * stage.offsetHeight - viewport.clientHeight / 2 : 0;
    $("reviewZoomLevel").textContent = Math.round(factor * 100)+"%";
    $("reviewZoomOut").disabled = index === 0;
    $("reviewZoomFit").disabled = index === 0;
    $("reviewZoomIn").disabled = index === zoomLevels.length - 1;
  }
  $("reviewZoomOut").onclick = () => sizePreview(Math.max(0, zoomIndex-1));
  $("reviewZoomIn").onclick = () => sizePreview(Math.min(zoomLevels.length-1, zoomIndex+1));
  $("reviewZoomFit").onclick = () => sizePreview(0);
  new ResizeObserver(() => { if ($("reviewDialog").open) sizePreview(); }).observe($("reviewPreview"));
  async function preview(path,name,label) {
    const selection = ++previewVersion;
    let blob;
    try { blob = await readFile(path); }
    catch (error) {
      if (selection === previewVersion) throw error;
      return;
    }
    if (selection !== previewVersion || document.body.dataset.view !== "reviews") return;
    closePreview(); previewUrl=URL.createObjectURL(blob);
    const area=$("reviewPreview");
    $("reviewFilename").textContent=label+" · "+name; $("reviewDownload").download=name; $("reviewDownload").href=previewUrl;
    const pdf = blob.type === "application/pdf";
    const image = blob.type.startsWith("image/") && blob.type !== "image/svg+xml";
    if (pdf || image) {
      const stage = document.createElement("div");
      stage.className = "review-zoom-stage";
      area.append(stage);
      $("reviewZoom").hidden = false;
      if (pdf) {
        const frame = document.createElement("iframe");
        frame.title = name;
        frame.src = previewUrl+"#view=FitH&toolbar=1";
        stage.append(frame);
        $("reviewOpenPdf").href = previewUrl;
        $("reviewOpenPdf").hidden = false;
      } else {
        const img = new Image();
        img.alt = name;
        img.onload = () => { if (area.contains(img)) sizePreview(); };
        img.onerror = () => {
          if (!area.contains(img)) return;
          $("reviewZoom").hidden = true;
          area.textContent = "Descarga este archivo para revisarlo.";
        };
        stage.append(img);
        img.src = previewUrl;
      }
    } else area.textContent="Descarga este archivo para revisarlo.";
    $("reviewDialog").showModal();
    sizePreview(0);
  }
  $("reviewClose").onclick=closePreview;
  $("reviewDialog").oncancel=e=>{e.preventDefault();closePreview();};
  const date=s=>new Date(s).toLocaleString("es-MX",{dateStyle:"medium",timeStyle:"short"});
  async function changeMark(row, action, column) {
    const stamp = row[column];
    const path = "/records/"+row.id+"/"+(stamp ? "undo-" : "")+action;
    let updated;
    try {
      const options = {method:"POST"};
      if (stamp) options.body = JSON.stringify({marked_at:stamp});
      updated = await (await request(path,options)).json();
    } catch (error) {
      if (error.status === 409) await list();
      throw error;
    }
    if (updated.is_archived && row.id === lastReceipt()?.id) sessionStorage.removeItem(receiptKey());
    const reopened = row.is_archived && !updated.is_archived;
    if (reopened && kind === row.kind) { scope = "active"; resetFilters(); }
    await list(false, !reopened && kind === row.kind);
    const saved = $("review-" + row.id + "-" + column);
    if (saved && saved.checked === Boolean(updated[column])) saved.closest(".review-mark").classList.add("review-saved");
    const result = updated.is_archived ? "Completado. Puedes consultarlo en Archivados."
      : reopened ? "Marca deshecha. Volvió a En seguimiento."
      : stamp ? "Marca deshecha." : "Marca guardada.";
    message("Registro #"+row.sequence_no+" · "+result);
    if (!stamp && updated.is_archived && updated[column]) {
      $("reviewMessage").append(" ", button("Deshacer última marca", () => changeMark(updated, action, column)));
    }
  }
  function renderStep(row, step) {
    const stamp = row[step.column];
    const label = document.createElement("label");
    label.className = stamp ? "review-mark done" : "review-mark";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = "review-" + row.id + "-" + step.column;
    checkbox.checked = Boolean(stamp);
    checkbox.disabled = role !== "reviewer";
    const name = document.createElement("span");
    name.className = "review-step-name";
    name.id = checkbox.id + "-name";
    name.textContent = step.label;
    checkbox.setAttribute("aria-labelledby", name.id);
    const status = document.createElement("span");
    status.className = "review-step-status";
    status.id = checkbox.id + "-status";
    const savedStatus = stamp ? step.done : step.pending || "Pendiente";
    status.textContent = savedStatus;
    checkbox.setAttribute("aria-describedby", status.id);
    label.append(checkbox, name, status);
    if (stamp) {
      const time = document.createElement("time");
      time.dateTime = stamp;
      time.textContent = date(stamp);
      label.append(time);
    }
    if (!checkbox.disabled) {
      checkbox.onchange = async () => {
        checkbox.disabled = true;
        label.setAttribute("aria-busy","true");
        status.textContent = "Guardando…";
        try {
          await changeMark(row, step.action, step.column);
        } catch (error) {
          message(error.message);
        } finally {
          // Keep the last saved state if the request failed before the row was refreshed.
          checkbox.checked = Boolean(stamp);
          checkbox.disabled = false;
          label.removeAttribute("aria-busy");
          status.textContent = savedStatus;
        }
        if (document.activeElement === document.body && document.body.dataset.view === "reviews" &&
            kind === row.kind && !workspace.hidden) {
          const target = $(checkbox.id) || $("reviewMessage").querySelector("button") || $("reviewListTitle");
          target.focus({preventScroll:true});
        }
      };
    }
    return label;
  }

  function renderRow(row, thumbnails) {
    const el = document.createElement("article");
    el.className = "review-row";
    el.dataset.recordId = row.id;
    const header = document.createElement("header");
    header.className = "review-row-heading";
    const info = document.createElement("div"), title = document.createElement("strong"), detail = document.createElement("small");
    title.textContent = "#" + row.sequence_no + " · " + row.note_name;
    const extras = row.extra_proofs || [];
    detail.textContent = date(row.created_at) + " · " + (extras.length ? (extras.length+1)+" comprobantes" : row.proof_name);
    info.append(title, detail);
    const sale = row.kind === "sale";
    const steps = [{column:"confirmed_at", action:"confirm", label:"Pago", done:"Recibido"}];
    if (sale) steps.push({column:"system_recorded_at", action:"record-system", label:"Sistema", done:"Cargada"});
    steps.push({column:"excel_recorded_at", action:"record-excel", label:"Excel", done:sale ? "Cargada" : "Cargado",
      pending:sale && row.is_archived ? "Sin confirmar (archivo anterior)" : "Pendiente"});

    const progress = document.createElement("span");
    progress.className = "review-progress";
    progress.textContent = steps.filter(step => row[step.column]).length + " de " + steps.length + " completados";
    header.append(info, progress);
    const marks = document.createElement("div");
    marks.className = "review-checklist";
    marks.setAttribute("role","group");
    marks.setAttribute("aria-label","Seguimiento del folio " + row.sequence_no);
    for (const step of steps) marks.append(renderStep(row, step));
    el.append(header, marks);
    if (role==="reviewer") {
      const files = document.createElement("div");
      files.className = "review-files";
      files.append(attachmentTile(row,"note",row.note_name,row.note_type,"Nota",thumbnails));
      files.append(attachmentTile(row,"proof",row.proof_name,row.proof_type,extras.length ? "Comprobante 1" : "Comprobante",thumbnails));
      extras.forEach((proof,index)=>files.append(attachmentTile(row,"proofs/"+proof.id,proof.name,proof.type,"Comprobante "+(index+2),thumbnails)));
      files.append(button("Agregar comprobantes",()=>openAddProofs(row)));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger-button review-delete";
      remove.textContent = sale ? "Eliminar venta" : "Eliminar complemento";
      remove.addEventListener("click", () => openDeleteReview(row));
      files.append(remove);
      el.append(files);
    }
    return el;
  }
  async function list(more=false, preserve=false) {
    syncFilters();
    if (role === "upload_only") {
      resetThumbnails();
      $("reviewList").replaceChildren();
      return;
    }
    const v=++version, area=$("reviewList");
    $("reviewMore").hidden=true;
    if (!more) {
      next = null;
      if (!preserve) {
        resetThumbnails();
        area.textContent = "Cargando…";
      }
      area.setAttribute("aria-busy","true");
      area.inert = true;
    }
    try {
      const filters = new URLSearchParams({kind,scope,status:$("reviewPaymentFilter").value});
      filters.set(kind === "sale" ? "system" : "excel", $("reviewEntryFilter").value);
      if (kind === "sale") filters.set("excel", $("reviewSaleExcelFilter").value);
      if (more) filters.set("before", next);
      const data = await (await request("/records?"+filters)).json();
      if (v!==version) return;
      const receipt = lastReceipt();
      if (!more && role === "reviewer" && scope === "active" && receipt &&
          $("reviewPaymentFilter").value === "all" && $("reviewEntryFilter").value === "all" && $("reviewSaleExcelFilter").value === "all") {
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
      // A saved check mark does not change the identity of an existing file.
      // Reuse already decoded pixels for exact record/slot matches only.
      const thumbnails = new Map();
      if (preserve) {
        for (const canvas of area.querySelectorAll(".review-file-frame canvas")) {
          thumbnails.set(canvas.parentElement.dataset.path, canvas);
        }
        resetThumbnails(true);
      }
      if (!more) area.replaceChildren();
      const visible = new Set(Array.from(area.children, el => el.dataset.recordId));
      for (const row of data.items) if (!visible.has(row.id)) {
        const item = renderRow(row, thumbnails);
        if (!preserve && area.children.length < 4) item.classList.add("review-arrival");
        area.append(item);
      }
      if (preserve) {
        for (const path of originals.keys()) {
          if (!thumbnails.get(path)?.isConnected) originals.delete(path);
        }
      }
      if (!area.childNodes.length) area.textContent = scope === "archived" ? "Aún no hay registros archivados." : "Sin registros en seguimiento con estos filtros.";
      next=data.next;$("reviewMore").hidden=!next;
    } catch (error) {
      if (v !== version) return;
      if (!more) { resetThumbnails(); area.replaceChildren(); }
      $("reviewMore").hidden = !next;
      message(error.message);
    } finally {
      if (v === version) {
        area.removeAttribute("aria-busy");
        area.inert = false;
      }
    }
  }
  $("reviewRefresh").onclick=()=>list(false,true);$("reviewMore").onclick=()=>list(true);
  const deleteDialog = $("reviewDeleteDialog"), deleteForm = $("reviewDeleteForm");
  let deleteRow = null;
  function closeDeleteReview() {
    deleteDialog.close();
    deleteRow = null;
    $("reviewDeleteError").textContent = "";
    disableForm(deleteForm,false);
  }
  function openDeleteReview(row) {
    previewVersion++;
    deleteRow = row;
    const item = row.kind === "sale" ? "la venta" : "el complemento de pago";
    const proofs = 1 + (row.extra_proofs?.length || 0);
    $("reviewDeleteTitle").textContent = "¿Eliminar " + item + " #" + row.sequence_no + "?";
    $("reviewDeleteNote").textContent = "Nota · " + row.note_name;
    $("reviewDeleteDetail").textContent = "Se eliminarán el folio, sus marcas, la nota y " +
      (proofs === 1 ? "1 comprobante." : proofs + " comprobantes.") + " Esta acción es permanente.";
    $("reviewDeleteError").textContent = "";
    deleteDialog.showModal();
    $("reviewDeleteCancel").focus();
  }
  $("reviewDeleteCancel").onclick = closeDeleteReview;
  deleteDialog.oncancel = event => {
    event.preventDefault();
    if (!$("reviewDeleteCancel").disabled) closeDeleteReview();
  };
  deleteForm.onsubmit = async event => {
    event.preventDefault();
    const row = deleteRow, session = epoch;
    if (!row || $("reviewDeleteCancel").disabled || role !== "reviewer") return;
    disableForm(deleteForm,true);
    $("reviewDeleteError").textContent = "";
    let removed = true, result = "Folio #" + row.sequence_no + " eliminado.";
    try {
      await request("/records/"+row.id,{
        method:"DELETE", body:JSON.stringify({confirmed:true, kind:row.kind, folio:row.sequence_no,
          proofs:1+(row.extra_proofs?.length || 0), marks:[row.confirmed_at,row.system_recorded_at,row.excel_recorded_at]})
      });
    } catch (error) {
      if (session !== epoch) return;
      if (error.status !== 409 && error.status !== 404) {
        $("reviewDeleteError").textContent = error.message;
        if (error.status === 503) await list();
        if (session !== epoch) return;
        disableForm(deleteForm,false);
        return;
      }
      removed = error.status === 404;
      result = error.message;
    }
    if (session !== epoch) return;
    closeDeleteReview();
    if (removed && row.id === lastReceipt()?.id) sessionStorage.removeItem(receiptKey());
    await list();
    if (session === epoch) { message(result); focusSteps(); }
  };
  const fileLimit = 16 * 1024 * 1024;
  const noteInput = $("noteFile"), noteSlot = noteInput.closest(".review-attachment");
  const addDialog = $("reviewAddDialog"), addForm = $("reviewAddForm");
  const addMessage = text => { $("reviewAddStatus").textContent = text; };
  let appendRow = null, appendBatch = "", appending = false;

  function resetDraft() { requestId = ""; uploadBatch = ""; }
  function setNotePreview(file) {
    const image = noteSlot.querySelector("img");
    if (image.src) URL.revokeObjectURL(image.src);
    image.removeAttribute("src");
    image.hidden = !file?.type.startsWith("image/");
    if (!image.hidden) image.src = URL.createObjectURL(file);
  }
  function proofPicker(input,onChange,feedback) {
    const list = input.closest(".review-attachment").querySelector("ol");
    let selected = [];
    function render() {
      for (const img of list.querySelectorAll("img")) URL.revokeObjectURL(img.src);
      list.replaceChildren();
      // Keep native file selection and pasted images in the same order.
      input.value = "";
      if (selected.length && typeof DataTransfer === "function") {
        const transfer = new DataTransfer();
        selected.forEach(file=>transfer.items.add(file));
        input.files = transfer.files;
      }
      input.required = selected.length === 0;
      selected.forEach((file,index)=>{
        const li = document.createElement("li");
        if (file.type.startsWith("image/")) {
          const img = new Image();
          img.alt = ""; img.src = URL.createObjectURL(file); li.append(img);
        }
        const label = document.createElement("span");
        label.textContent = (index+1)+". "+file.name;
        const remove = button("Quitar",()=>{
          selected.splice(index,1); render(); onChange(); feedback("");
        });
        remove.setAttribute("aria-label","Quitar comprobante "+(index+1));
        li.append(label,remove); list.append(li);
      });
    }
    function add(files) {
      if (!files.length) return;
      const invalid = files.find(file=>!file.size || file.size > fileLimit);
      if (invalid) { render(); feedback("«"+invalid.name+"» está vacío o supera los 16 MB."); return; }
      selected.push(...files); render(); onChange();
      feedback(selected.length === 1 ? "1 comprobante seleccionado." : selected.length+" comprobantes seleccionados.");
    }
    input.addEventListener("change",()=>add(Array.from(input.files)));
    return {add, files:()=>selected.slice(), reset:()=>{selected=[];render();}};
  }
  const proofs = proofPicker($("proofFile"),resetDraft,message);
  const laterProofs = proofPicker($("reviewAddFiles"),()=>{appendBatch="";},addMessage);
  form.addEventListener("reset",()=>{ setNotePreview(null); proofs.reset(); resetDraft(); });
  noteInput.addEventListener("change",()=>{ resetDraft(); setNotePreview(noteInput.files[0]); });
  document.addEventListener("paste", event => {
    if (uploading || appending || !role || workspace.hidden || document.body.dataset.view !== "reviews" ||
        $("reviewDialog").open || deleteDialog.open || $("authGate")) return;
    const clipboard = event.clipboardData;
    let images = Array.from(clipboard?.files || []).filter(file=>file.type.startsWith("image/"));
    if (!images.length) images = Array.from(clipboard?.items || []).filter(item=>item.kind==="file" && item.type.startsWith("image/")).map(item=>item.getAsFile()).filter(Boolean);
    if (!images.length) return;
    event.preventDefault();
    if (addDialog.open) { laterProofs.add(images); return; }
    const target = event.target.closest?.(".review-attachment");
    if (target?.dataset.slot === "proof" || (!target && noteInput.files.length)) { proofs.add(images); return; }
    if (images.length !== 1) { message("Elige una imagen para la nota o pega las imágenes en Comprobantes de pago."); return; }
    if (!images[0].size || images[0].size > fileLimit) { message("La imagen debe pesar hasta 16 MB."); return; }
    const transfer = new DataTransfer();
    transfer.items.add(images[0]); noteInput.files = transfer.files;
    noteInput.dispatchEvent(new Event("change",{bubbles:true})); message("Imagen pegada en la nota.");
  });

  async function stageFiles(id,batch,files,feedback,session) {
    for (let i=0; i<files.length; i++) {
      if (session !== epoch) throw new Error("El acceso ha cambiado.");
      feedback("Preparando comprobantes · "+(i+1)+" de "+files.length);
      const part = new FormData();
      part.set("id",id); part.set("batch",batch); part.set("position",String(i+1)); part.set("proof",files[i]);
      await request("/proof-uploads",{method:"POST",body:part});
    }
    if (session !== epoch) throw new Error("El acceso ha cambiado.");
  }
  function disableForm(target,disabled) { Array.from(target.elements).forEach(el=>{el.disabled=disabled;}); }
  form.onsubmit = async e => {
    e.preventDefault();
    if (uploading) return;
    const note = noteInput.files[0], files = proofs.files(), session = epoch;
    if (!note?.size || note.size > fileLimit || !files.length) { message("Adjunta una imagen de la nota y al menos un comprobante, de hasta 16 MB cada uno."); return; }
    uploading=true; requestId ||= crypto.randomUUID(); disableForm(form,true);
    try {
      const data = new FormData();
      data.set("id",requestId); data.set("kind",kind); data.set("note",note); data.set("proof",files[0]);
      if (files.length > 1) {
        uploadBatch ||= crypto.randomUUID();
        await stageFiles(requestId,uploadBatch,files.slice(1),message,session);
        data.set("batch",uploadBatch); data.set("count",String(files.length-1));
      }
      message("Guardando el folio…");
      const row = await (await request("/records",{method:"POST",body:data})).json();
      if (session !== epoch) return;
      sessionStorage.setItem(receiptKey(),JSON.stringify({id:row.id,number:row.sequence_no}));
      form.reset(); scope="active"; resetFilters();
      await list(); message("Registro #"+row.sequence_no+" guardado con "+files.length+(files.length===1?" comprobante.":" comprobantes.")); focusSteps();
    } catch(error) { if (session===epoch) message(error.message); }
    finally { uploading=false; disableForm(form,false); }
  };
  function closeAddProofs() {
    addDialog.close(); laterProofs.reset(); appendRow=null; appendBatch=""; addMessage("");
  }
  function openAddProofs(row) {
    if (appending) return;
    previewVersion++;
    laterProofs.reset(); appendRow=row; appendBatch=""; addMessage("");
    $("reviewAddTitle").textContent="Agregar comprobantes al folio #"+row.sequence_no;
    addDialog.showModal();
  }
  $("reviewAddCancel").onclick=closeAddProofs;
  addDialog.oncancel=event=>{event.preventDefault(); if (!appending) closeAddProofs();};
  addForm.onsubmit = async event => {
    event.preventDefault();
    const files=laterProofs.files(), row=appendRow, session=epoch;
    if (appending || !row || !files.length) return;
    appending=true; appendBatch ||= crypto.randomUUID(); disableForm(addForm,true);
    try {
      await stageFiles(row.id,appendBatch,files,addMessage,session);
      await request("/records/"+row.id+"/proofs",{method:"POST",body:JSON.stringify({batch:appendBatch,count:files.length})});
      if (session!==epoch) return;
      closeAddProofs(); await list(); message("Comprobantes guardados en el folio #"+row.sequence_no+".");
    } catch(error) { if (session===epoch) addMessage(error.message); }
    finally { appending=false; disableForm(addForm,false); }
  };
  return {open,lock};
})();
