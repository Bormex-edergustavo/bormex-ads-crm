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
    return {open() {},lock() {},leave() {},fromChat() { location.reload(); }};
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
  // Motion never owns the focus, the file URL or the completion of an action.
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const moving = new Map();
  function stopMotion() {
    for (const animation of moving.values()) animation.cancel();
    moving.clear();
  }
  reduceMotion.addEventListener?.("change", stopMotion);
  function glide(node, from, duration = 230) {
    if (reduceMotion.matches || !node?.animate || !node.isConnected) return;
    moving.get(node)?.cancel();
    const animation = node.animate([from, {transform:"none", opacity:1}], {
      duration, easing:"cubic-bezier(.2,.86,.24,1)"
    });
    moving.set(node, animation);
    animation.onfinish = animation.oncancel = () => {
      if (moving.get(node) === animation) moving.delete(node);
    };
  }
  // Only interpolate visible records that actually moved after a mark.
  function recordPositions(area) {
    const positions = new Map();
    if (reduceMotion.matches) return positions;
    for (const item of area.children) {
      const box = item.getBoundingClientRect();
      if (box.top >= innerHeight) break;
      if (box.bottom > 0) positions.set(item.dataset.recordId, {item,top:box.top});
    }
    return positions;
  }
  const gate = $("reviewGate"), workspace = $("reviewWorkspace"), form = $("reviewUpload");
  const message = text => { $("reviewMessage").textContent = text; };
  const uploadStatus = text => { $("reviewUploadStatus").textContent = text; };
  const choice = $("reviewKindDialog");
  let origin = null, pendingChat = null, startSelection = false, adLookup = null;
  const labels = {sale:["venta","Ventas"],supplement:["complemento de pago","Complementos de pago"]};
  let key = sessionStorage.getItem("bormex-review-key") || "", role = "";
  let kind = location.hash === "#confirmaciones-complementos" ? "supplement" : "sale", scope = "active", next = null, version = 0, previewUrl = "";
  let previewVersion = 0, pdfController, previewSource;
  document.body.dataset.reviewKind = kind;
  let uploading = false, epoch = 0;
  const receiptKey = (category = kind) => "bormex-review-receipt-"+category;
  function lastReceipt(category = kind) {
    try { return JSON.parse(sessionStorage.getItem(receiptKey(category))); } catch { return null; }
  }
  function focusSteps() {
    if (document.body.dataset.view === "reviews" && !workspace.hidden) $("reviewListTitle").focus();
  }
  async function request(path, options = {}, candidateKey) {
    const session = epoch, access = candidateKey ?? key;
    const r = await fetch(endpoint + path, {...options,cache:"no-store",headers:{
      authorization:"Bearer "+publicKey, apikey:publicKey, "x-review-key":access
    }});
    if (session !== epoch) throw new Error("El acceso ha cambiado.");
    if (!r.ok) {
      const data = await r.json().catch(()=>({}));
      if (session !== epoch || (candidateKey === undefined && access !== key)) throw new Error("El acceso ha cambiado.");
      if (r.status === 401 && candidateKey === undefined) lock();
      throw Object.assign(new Error(data.error || "No se pudo completar la operación."), {status:r.status});
    }
    return r;
  }
  function closePreview() {
    previewVersion++;
    previewSource = null;
    moving.get($("reviewPreview").firstElementChild)?.cancel();
    pdfController?.abort();
    pdfController = null;
    $("reviewPages").hidden = true;
    $("reviewPrevPage").onclick = $("reviewNextPage").onclick = null;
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
    epoch++; version++; role = ""; key = ""; next = null;
    leave();
    clearOrigin();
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
      const result = await (await request("/session", {}, key)).json();
      if (session !== epoch) return;
      role = result.role;
      if (teamLogin && role === "reviewer") rememberTeam();
      sessionStorage.setItem("bormex-review-key",key);
      gate.hidden = true; workspace.hidden = false; $("reviewUnlock").reset();
      const loading = list();
      if (startSelection && origin && document.body.dataset.view === "reviews") {
        startSelection = false;
        if (!selectedNote) pickChatFiles("note");
        else if (!proofs.files().length) pickChatFiles("proof");
      }
      await loading;
      if (!origin && location.hash.startsWith("#confirmaciones-")) focusSteps();
    } catch (e) {
      if (session !== epoch) return;
      if (e.status === 401) {
        if (role) lock();
        else { key = ""; sessionStorage.removeItem("bormex-review-key"); }
      }
      message(e.message);
    }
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

  // Keep the CRM chat separate from the review credentials. The picker only
  // opens after the usual review sign-in, never from a public upload link.
  const hasDraft = () => Boolean(selectedNote || proofs.files().length);
  const chatButtons = [...form.querySelectorAll("[data-review-chat]")];
  function showOrigin() {
    $("reviewOrigin").hidden = !origin;
    $("reviewOriginName").textContent = origin?.name || "";
    $("reviewOriginDetail").textContent = origin ? labels[kind][1] : "";
    chatButtons.forEach(button => { button.hidden = !origin; });
    $("reviewPasteHelp").textContent = origin
      ? "Elige los archivos enviados o recibidos en este chat. También puedes adjuntarlos desde tu dispositivo o pegar imágenes."
      : "Elige un archivo o selecciona un recuadro y pega la imagen con Ctrl+V (⌘V en Mac).";
  }
  function clearOrigin() {
    origin = adLookup = null;
    startSelection = false;
    showOrigin();
  }
  function leave() {
    stopMotion();
    pendingChat = null;
    startSelection = false;
    if (choice.open) choice.close();
    window.reviewChatPicker?.close();
    if (origin && !hasDraft() && !uploading) clearOrigin();
  }
  function fromChat(chat) {
    if (!chat.valid()) return;
    if (uploading || appending) { message("Espera a que termine la carga actual."); return; }
    pendingChat = chat;
    $("reviewConflict").hidden = true;
    $("reviewKindContact").textContent = chat.name;
    choice.showModal();
  }
  function cancelChoice() {
    const chat = pendingChat;
    pendingChat = null;
    choice.close();
    chat?.back();
  }
  choice.addEventListener("cancel", e => { e.preventDefault(); cancelChoice(); });
  choice.querySelector("[data-review-cancel]").onclick = cancelChoice;
  $("reviewOrigin").querySelector("[data-review-back]").onclick = () => origin?.back();
  function selectKind(nextKind) {
    kind = nextKind;
    document.body.dataset.reviewKind = kind;
    scope = "active";
    resetFilters();
    adLookup = origin && kind === "sale" ? origin.attribution() : null;
    showOrigin();
  }
  function beginReview(nextKind, replace = false) {
    if (!pendingChat?.valid() || uploading) return cancelChoice();
    if (hasDraft() && (origin?.chatId !== pendingChat.chatId || nextKind !== kind || (origin && !origin.valid()))) {
      if (!replace) {
        $("reviewConflict").hidden = false;
        $("reviewConflictText").textContent = "Hay un borrador de " + labels[kind][0] +
          (origin ? " de " + origin.name : "") + ". ¿Qué quieres hacer con él?";
        $("reviewReplace").onclick = () => beginReview(nextKind,true);
        $("reviewKeep").focus();
        return;
      }
      form.reset();
    }
    origin = pendingChat.chatId ? pendingChat : null;
    pendingChat = null;
    choice.close();
    selectKind(nextKind);
    startSelection = !!origin;
    message("");
    $("reviewsView").scrollIntoView({block:"start"});
    if (!key) gate.querySelector("input").focus({preventScroll:true});
    open();
  }
  $("reviewKeep").onclick = () => {
    pendingChat = null;
    choice.close();
    open();
  };
  for (const option of choice.querySelectorAll("[data-review-kind]")) {
    option.onclick = () => beginReview(option.dataset.reviewKind);
  }
  function pickChatFiles(slot) {
    const chat = origin, access = epoch, category = kind;
    const valid = () => !!chat && origin === chat && access === epoch && kind === category && !!role &&
      !workspace.hidden && !uploading && document.body.dataset.view === "reviews" && chat.valid();
    if (!valid()) return uploadStatus("Vuelve a abrir el chat para seleccionar sus archivos.");
    window.reviewChatPicker.open({
      chatId:chat.chatId, name:chat.name, slot, valid, glide,
      onChoose(files) {
        if (!valid() || !files.length) return;
        if (slot === "note") {
          if (!setNote(files[0])) return;
          if (!proofs.files().length) pickChatFiles("proof");
        } else {
          proofs.add(files);
          form.querySelector("[data-review-chat=proof]").scrollIntoView({block:"nearest"});
        }
      },
    });
  }
  chatButtons.forEach(button => { button.onclick = () => pickChatFiles(button.dataset.reviewChat); });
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
    const changing = b.getAttribute("aria-pressed") !== "true";
    const shift = b.dataset.kind === "sale" || b.dataset.scope === "active" ? -12 : 12;
    if (b.dataset.kind && kind !== b.dataset.kind) {
      if (hasDraft() && !window.confirm("Hay archivos sin enviar. ¿Descartar el borrador de "+labels[kind][0]+" y cambiar de tipo?")) return;
      form.reset();
      selectKind(b.dataset.kind);
      glide($("reviewUploadTitle"), {opacity:.5,transform:"translateX("+shift+"px)"});
    }
    if (b.dataset.scope) { scope = b.dataset.scope; resetFilters(); }
    message(""); list(false, !changing, changing ? shift : 0);
  });
  $("reviewFilters").onchange = () => { message(""); list(); };
  function button(label, action) {
    const b=document.createElement("button"); b.type="button"; b.className="secondary-button"; b.textContent=label;
    b.onclick=async()=>{b.disabled=true; try { await action(); } catch(e){message(e.message);} finally{b.disabled=false;}};
    return b;
  }
  let thumbnailLoads = new AbortController();
  // A thumbnail and its viewer use the same authenticated original. Keep at
  // most 16 MiB of images and PDFs from this list in memory, never in storage.
  const originals = new Map(), inFlight = new Map();
  const maxOriginals = 16 * 1024 * 1024;
  function readFile(path) {
    if (originals.has(path)) return originals.get(path);
    if (inFlight.has(path)) return inFlight.get(path);
    const { signal } = thumbnailLoads;
    const pending = request(path, {signal}).then(response => response.blob()).then(async blob => {
      // Historical files may have a generic content type. Verify their bytes
      // before allowing the same document to open in the full PDF viewer.
      if ((!blob.type || blob.type.startsWith("application/octet-stream")) && await blob.slice(0,5).text() === "%PDF-") {
        blob = blob.slice(0,blob.size,"application/pdf");
      }
      if (!signal.aborted && (blob.type.startsWith("image/") || blob.type === "application/pdf") && blob.size <= maxOriginals) {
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
    // A late list refresh must not invalidate the active PDF page controls.
    if (!$("reviewDialog").open) previewVersion++;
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
    const tile = button("Ver "+label.toLowerCase(), () => preview(path,name,label,null,tile));
    tile.className = "review-file-tile";
    tile.setAttribute("aria-label", "Ver "+label.toLowerCase());
    tile.title = name;
    const frame = document.createElement("span");
    frame.className = "review-file-frame";
    frame.setAttribute("aria-hidden","true");
    const pdf = typeof pdfPreviews !== "undefined" && !type?.startsWith("image/") && pdfPreviews.isPdf(name,type);
    if (type?.startsWith("image/") || pdf) {
      frame.dataset.path = path;
      const previous = thumbnails.get(path);
      if (previous) frame.append(previous);
      else if (pdf) {
        // Keep the PDF label and its normal open/download action on failure.
        frame.textContent = "PDF";
        const {signal} = thumbnailLoads;
        queueMicrotask(() => {
          if (!signal.aborted && frame.isConnected) pdfPreviews.thumbnail(frame, () => readFile(path));
        });
      } else {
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
    const before = !reduceMotion.matches && index !== zoomIndex && stage.getBoundingClientRect();
    const oldWidth = stage.offsetWidth, oldHeight = stage.offsetHeight;
    const centerX = (viewport.scrollLeft + viewport.clientWidth / 2 - stage.offsetLeft) / Math.max(oldWidth, 1);
    const centerY = (viewport.scrollTop + viewport.clientHeight / 2 - stage.offsetTop) / Math.max(oldHeight, 1);
    let width = viewport.clientWidth, height = viewport.clientHeight;
    if (media.tagName === "IMG" || media.tagName === "CANVAS") {
      const w = media.naturalWidth ?? media.width, h = media.naturalHeight ?? media.height;
      if (!w || !h) return;
      const fit = Math.min(width / w, height / h, 1);
      width = w * fit;
      height = h * fit;
    }
    if (before) moving.get(stage)?.cancel();
    zoomIndex = index;
    const factor = zoomLevels[index];
    stage.style.width = Math.round(width * factor)+"px";
    stage.style.height = Math.round(height * factor)+"px";
    viewport.scrollLeft = index ? stage.offsetLeft + centerX * stage.offsetWidth - viewport.clientWidth / 2 : 0;
    viewport.scrollTop = index ? stage.offsetTop + centerY * stage.offsetHeight - viewport.clientHeight / 2 : 0;
    // The final scroll position is ready immediately. Repeated zooms start
    // from the current visible frame, including any in-flight transform.
    if (before?.width && before.height) {
      const after = stage.getBoundingClientRect();
      if (after.width && after.height) {
        const x = before.left - after.left, y = before.top - after.top;
        glide(stage,{transform:`translate(${x}px,${y}px) scale(${before.width/after.width},${before.height/after.height})`},200);
      }
    }
    $("reviewZoomLevel").textContent = Math.round(factor * 100)+"%";
    $("reviewZoomOut").disabled = index === 0;
    $("reviewZoomFit").disabled = index === 0;
    $("reviewZoomIn").disabled = index === zoomLevels.length - 1;
  }
  $("reviewZoomOut").onclick = () => sizePreview(Math.max(0, zoomIndex-1));
  $("reviewZoomIn").onclick = () => sizePreview(Math.min(zoomLevels.length-1, zoomIndex+1));
  $("reviewZoomFit").onclick = () => sizePreview(0);
  new ResizeObserver(() => { if ($("reviewDialog").open) sizePreview(); }).observe($("reviewPreview"));

  // WebKit can report an enabled PDF viewer and still leave blob frames blank.
  // Render only the visible page, using local code and bytes, with a bounded
  // canvas even for a full-resolution scan. Closing invalidates all pending work.
  async function renderPdf(blob, stage, generation) {
    const controller = pdfController = new AbortController();
    const active = () => previewVersion === generation && stage.isConnected && !controller.signal.aborted;
    const prev = $("reviewPrevPage"), next = $("reviewNextPage");
    const failed = () => {
      if (!active()) return;
      controller.abort();
      $("reviewPages").hidden = true;
      $("reviewZoom").hidden = true;
      $("reviewPreview").textContent = "Usa «Abrir PDF completo» o descarga el archivo para verlo.";
    };
    try {
      stage.textContent = "Preparando PDF…";
      const doc = await pdfPreviews.readPdf(blob,controller.signal);
      if (!active()) return;
      let currentPage = 0;
      async function draw(number) {
        prev.disabled = next.disabled = true;
        const canvas = await pdfPreviews.draw(doc,number,1950,controller.signal);
        if (!active()) return;
        stage.replaceChildren(canvas);
        $("reviewPages").hidden = doc.numPages === 1;
        $("reviewPageNumber").textContent = number+" / "+doc.numPages;
        prev.disabled = number <= 1;
        next.disabled = number >= doc.numPages;
        prev.onclick = () => draw(number-1).catch(failed);
        next.onclick = () => draw(number+1).catch(failed);
        sizePreview(0);
        const shift = currentPage ? Math.sign(number - currentPage) * 14 : 0;
        glide(canvas,{opacity:.35,transform:"translateX("+shift+"px)"},180);
        currentPage = number;
      }
      await draw(1);
    } catch { failed(); }
  }

  async function preview(path,name,label,localFile,source) {
    const selection = ++previewVersion;
    let blob;
    try {
      if (localFile) {
        // Other local documents stay download-only, even when labelled HTML.
        const pdf = (await localFile.slice(0,5).text()) === "%PDF-";
        const image = /^image\/(?:jpeg|png|gif|webp|avif|heic|heif|bmp|tiff)$/i.test(localFile.type);
        blob = localFile.slice(0,localFile.size,pdf ? "application/pdf" : image ? localFile.type : "application/octet-stream");
      } else blob = await readFile(path);
    }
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
        renderPdf(blob,stage,previewVersion);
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
    const dialog = $("reviewDialog");
    previewSource = source;
    const rect = source.getBoundingClientRect();
    const x = (rect.left + rect.width/2) / innerWidth;
    const y = (rect.top + rect.height/2) / innerHeight;
    dialog.style.transformOrigin = rect.width ? x*100+"% "+y*100+"%" : "center";
    dialog.showModal();
    sizePreview(0);
  }
  function dismissPreview() {
    const source = previewSource;
    closePreview();
    if (!source?.isConnected) return;
    source.focus({preventScroll:true});
    glide(source,{transform:"scale(.965)"},185);
  }
  $("reviewClose").onclick=dismissPreview;
  $("reviewDialog").oncancel=e=>{e.preventDefault();dismissPreview();};
  const date=s=>new Date(s).toLocaleString("es-MX",{dateStyle:"medium",timeStyle:"short"});
  async function changeMark(row, action, column) {
    const session = epoch, sourceScope = scope;
    const current = (group = sourceScope) => session === epoch && kind === row.kind && scope === group;
    const stamp = row[column];
    const path = "/records/"+row.id+"/"+(stamp ? "undo-" : "")+action;
    let updated;
    try {
      const options = {method:"POST"};
      if (stamp) options.body = JSON.stringify({marked_at:stamp});
      updated = await (await request(path,options)).json();
    } catch (error) {
      if (error.status === 409 && current()) await list(false,true);
      if (current()) throw error;
      return;
    }
    if (session !== epoch) return;
    if (updated.is_archived && row.id === lastReceipt(row.kind)?.id) sessionStorage.removeItem(receiptKey(row.kind));
    if (!current()) return;
    const reopened = row.is_archived && !updated.is_archived;
    if (reopened) { scope = "active"; resetFilters(); }
    await list(false, !reopened);
    if (!current(reopened ? "active" : sourceScope)) return;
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
    const complete = steps.filter(step => row[step.column]).length;
    progress.style.setProperty("--review-complete", (100 * complete / steps.length) + "%");
    progress.textContent = complete + " de " + steps.length + " completados";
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
  // Marks or uploads on later pages should not collapse the list to page one.
  // Replay only the visible pages with fresh cursors because a mark may move
  // a record in or out of the selected filters.
  let pagesShown = 0;
  async function readPages(filters, count, v) {
    const items = [];
    for (let page = 1; page <= count; page++) {
      const data = await (await request("/records?"+filters)).json();
      if (v !== version) return;
      items.push(...data.items);
      if (!data.next || page === count) return {items,next:data.next,pages:page};
      filters.set("before",data.next);
    }
  }
  async function list(more=false, preserve=false, shift=0) {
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
        pagesShown = 0;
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
      const data = await readPages(filters, preserve ? Math.max(1,pagesShown) : 1, v);
      if (!data || v!==version) return;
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
      const positions = preserve && recordPositions(area);
      if (!more) area.replaceChildren();
      const start = area.children.length;
      const visible = new Set(Array.from(area.children, el => el.dataset.recordId));
      for (const row of data.items) if (!visible.has(row.id)) {
        const item = renderRow(row, thumbnails);
        const order = area.children.length - start;
        if (!preserve && order < 4) {
          item.style.setProperty("--review-shift", shift+"px");
          item.style.animationDelay = order*16+"ms";
          item.classList.add("review-arrival");
        }
        area.append(item);
      }
      if (preserve) {
        if (positions.size) {
          for (const [id, {item,top}] of recordPositions(area)) {
            if (!positions.has(id)) continue;
            const dy = positions.get(id).top - top;
            if (Math.abs(dy) >= 1) glide(item, {transform:"translateY("+Math.max(-48,Math.min(48,dy))+"px)"});
          }
        }
        for (const path of originals.keys()) {
          if (!thumbnails.get(path)?.isConnected) originals.delete(path);
        }
      }
      if (!area.childNodes.length) area.textContent = scope === "archived" ? "Aún no hay registros archivados." : "Sin registros en seguimiento con estos filtros.";
      pagesShown = more ? pagesShown + data.pages : data.pages;
      next=data.next;$("reviewMore").hidden=!next;
    } catch (error) {
      if (v !== version) return;
      if (!more) {
        resetThumbnails();
        area.textContent = "No se pudo actualizar la lista. Pulsa Actualizar para volver a intentarlo.";
      }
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
        if (error.status === 503) await list(false,true);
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
    await list(false,true);
    if (session === epoch) { message(result); focusSteps(); }
  };
  const fileLimit = 16 * 1024 * 1024;
  const noteInput = $("noteFile"), noteSlot = noteInput.closest(".review-attachment");
  let selectedNote = null;
  function inspectButton(control, file, label, text) {
    control.dataset.reviewInspect = "";
    control.setAttribute("aria-label","Revisar "+label.toLowerCase()+" · "+file.name);
    control.title = "Revisar " + file.name;
    control.querySelector("span").textContent = text;
    if (typeof pdfPreviews !== "undefined" && !file.type.startsWith("image/") && pdfPreviews.isPdf(file.name,file.type)) {
      const frame = document.createElement("strong");
      frame.className = "review-draft-pdf";
      frame.setAttribute("aria-hidden","true");
      frame.textContent = "PDF";
      control.prepend(frame);
      queueMicrotask(() => { if (frame.isConnected) pdfPreviews.thumbnail(frame,file); });
    }
    control.onclick = () => preview(null,file.name,label,file,control).catch(()=>uploadStatus("No se pudo abrir el archivo."));
  }
  const addDialog = $("reviewAddDialog"), addForm = $("reviewAddForm");
  const addMessage = text => { $("reviewAddStatus").textContent = text; };
  let appendRow = null, appending = false;

  function setNote(file, native = false) {
    if (file && (!file.size || file.size > fileLimit)) {
      uploadStatus("La nota está vacía o supera los 16 MB.");
      if (native) setNote(selectedNote);
      return false;
    }
    selectedNote = file || null;
    noteInput.required = !file;
    if (!native) {
      noteInput.value = "";
      if (file && typeof DataTransfer === "function") {
        const transfer = new DataTransfer();
        transfer.items.add(file);
        noteInput.files = transfer.files;
      }
    }
    $("reviewNoteSelection").hidden = !file;
    const inspect = $("reviewNoteSelection").querySelector("button");
    inspect.querySelector(".review-draft-pdf")?.remove();
    if (file) inspectButton(inspect,file,"Nota",file.name);
    else {
      inspect.onclick = null;
      inspect.removeAttribute("aria-label");
      inspect.title = inspect.querySelector("span").textContent = "";
    }
    const image = noteSlot.querySelector("img");
    if (image.src) URL.revokeObjectURL(image.src);
    image.removeAttribute("src");
    image.hidden = !file?.type.startsWith("image/");
    if (!image.hidden) image.src = URL.createObjectURL(file);
    return true;
  }
  $("reviewClearNote").onclick = () => { setNote(null); uploadStatus(""); };
  function proofPicker(input,feedback) {
    const list = input.closest(".review-attachment").querySelector("ol");
    let selected = [];
    function render(firstNew = selected.length) {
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
        if (index >= firstNew && index < firstNew + 4) li.classList.add("review-proof-in");
        const inspect = document.createElement("button");
        inspect.type = "button";
        if (file.type.startsWith("image/")) {
          const img = new Image();
          img.alt = ""; img.src = URL.createObjectURL(file); inspect.append(img);
        }
        inspect.append(document.createElement("span"));
        inspectButton(inspect,file,"Comprobante "+(index+1),(index+1)+". "+file.name);
        const remove = button("Quitar",()=>{
          selected.splice(index,1); render(); feedback("");
        });
        remove.setAttribute("aria-label","Quitar comprobante "+(index+1));
        li.append(inspect,remove); list.append(li);
      });
    }
    function add(files) {
      if (!files.length) return;
      const invalid = files.find(file=>!file.size || file.size > fileLimit);
      if (invalid) { render(); feedback("«"+invalid.name+"» está vacío o supera los 16 MB."); return; }
      const key = file => window.reviewChatPicker?.sourceKey(file);
      const used = new Set(selected.map(key).filter(Boolean));
      const additions = files.filter(file => {
        const id = key(file);
        if (!id) return true;
        if (used.has(id)) return false;
        used.add(id);
        return true;
      });
      if (additions.length) {
        const firstNew = selected.length;
        selected.push(...additions);
        render(firstNew);
      }
      feedback((selected.length === 1 ? "1 comprobante seleccionado." : selected.length+" comprobantes seleccionados.") +
        (files.length !== additions.length ? " Se omitieron los comprobantes repetidos del chat." : ""));
    }
    input.addEventListener("change",()=>add(Array.from(input.files)));
    return {add, files:()=>selected.slice(), reset:()=>{selected=[];render();}};
  }
  const proofs = proofPicker($("proofFile"),uploadStatus);
  const laterProofs = proofPicker($("reviewAddFiles"),addMessage);
  form.addEventListener("reset",()=>{ setNote(null); proofs.reset(); uploadStatus(""); });
  noteInput.addEventListener("change",()=>{ uploadStatus(""); setNote(noteInput.files[0],true); });
  document.addEventListener("paste", event => {
    if (uploading || appending || !role || workspace.hidden || document.body.dataset.view !== "reviews" ||
        choice.open || $("reviewChatPicker")?.open || $("reviewDialog").open || deleteDialog.open || $("authGate")) return;
    const clipboard = event.clipboardData;
    let images = Array.from(clipboard?.files || []).filter(file=>file.type.startsWith("image/"));
    if (!images.length) images = Array.from(clipboard?.items || []).filter(item=>item.kind==="file" && item.type.startsWith("image/")).map(item=>item.getAsFile()).filter(Boolean);
    if (!images.length) return;
    event.preventDefault();
    if (addDialog.open) { laterProofs.add(images); return; }
    const target = event.target.closest?.(".review-attachment");
    if (target?.dataset.slot === "proof" || (!target && selectedNote)) { proofs.add(images); return; }
    if (images.length !== 1) return uploadStatus("Elige una imagen para la nota o pega las imágenes en Comprobantes de pago.");
    if (setNote(images[0])) uploadStatus("Imagen pegada en la nota.");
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
  // An upload may have committed even if the browser never saw its receipt.
  // Retain only opaque fingerprints and request IDs, never files, names,
  // credentials or contact details. A confirmed upload releases its key.
  const pendingTransfers = new Map();
  const transferPrefix = "bormex-confirmaciones-pendiente-v1-";
  async function identifyTransfer(scope, files, session) {
    const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
      b=>b.toString(16).padStart(2,"0")).join("");
    const textHash = value => hash(new TextEncoder().encode(JSON.stringify(value)));
    const content = [];
    // Process one file at a time, even when a folio has many attachments.
    for (const file of files) {
      if (session !== epoch) throw new Error("El acceso ha cambiado.");
      content.push(await hash(await file.arrayBuffer()));
    }
    const adding = scope[0] === "append";
    // A reselected note can have a different filename. Staged proof batches
    // also check names and order, separately from the folio identifier.
    const batchKey = await textHash(files.map((file,i)=>[content[i],file.name]));
    const key = transferPrefix + await textHash([scope, adding ? batchKey : [content[0],content.slice(1).sort()]]);
    function claim() {
      if (session !== epoch) throw new Error("El acceso ha cambiado.");
      const now = Date.now(), cutoff = now - 48 * 3600000;
      const valid = item => item?.at >= cutoff && item.at <= now + 60000 &&
        [item.id,item.batch].every(id=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id));
      let store, old;
      try {
        store = localStorage;
        for (const k of Object.keys(store)) {
          if (!k.startsWith(transferPrefix)) continue;
          let value;
          try { value = JSON.parse(store.getItem(k)); } catch { /* Ignore incomplete writes. */ }
          if (!valid(value)) store.removeItem(k);
          else if (k === key) old = value;
        }
      } catch { store = null; }
      for (const [k,item] of pendingTransfers) if (!valid(item)) pendingTransfers.delete(k);
      old ||= pendingTransfers.get(key);
      const item = {at:now, id:old?.id || crypto.randomUUID(), batchKey,
        batch:old?.batchKey === batchKey ? old.batch : crypto.randomUUID()};
      try {
        if (store) store.setItem(key,JSON.stringify(item));
        else pendingTransfers.set(key,item);
      } catch { pendingTransfers.set(key,item); }
      return {...item, complete() {
        pendingTransfers.delete(key);
        try {
          if (store && JSON.parse(store.getItem(key))?.id===item.id) store.removeItem(key);
        } catch { /* Keep the known ID if storage becomes unavailable. */ }
      }};
    }
    return typeof navigator !== "undefined" && navigator.locks?.request ? navigator.locks.request(key,claim) : claim();
  }
  function disableForm(target,disabled) { Array.from(target.elements).forEach(el=>{el.disabled=disabled;}); }
  form.onsubmit = async e => {
    e.preventDefault();
    if (uploading) return;
    const note = selectedNote, files = proofs.files(), session = epoch, chat = origin;
    const checkOrigin = () => {
      if (chat !== origin || (chat && !chat.valid())) throw new Error("El contacto cambió. Revisa el chat antes de continuar.");
    };
    if (!note?.size || note.size > fileLimit || !files.length) return uploadStatus("Adjunta la nota y al menos un comprobante, de hasta 16 MB cada uno.");
    if (choice.open || $("reviewChatPicker")?.open || workspace.hidden || !role) return;
    uploading=true; disableForm(form,true);
    let transfer;
    try {
      checkOrigin();
      uploadStatus("Verificando archivos…");
      transfer=await identifyTransfer(["new",kind,chat?.chatId || ""],[note,...files],session);
      if (session!==epoch) return;
      checkOrigin();
      const {id:requestId,batch:uploadBatch}=transfer;
      const data = new FormData();
      data.set("id",requestId); data.set("kind",kind); data.set("note",note); data.set("proof",files[0]);
      if (chat) {
        uploadStatus("Comprobando el chat de origen…");
        const adId = await adLookup;
        if (session !== epoch) return;
        checkOrigin();
        data.set("sourceConversationId",chat.chatId);
        if (kind === "sale" && adId) data.set("adId",adId);
      }
      if (files.length > 1) {
        await stageFiles(requestId,uploadBatch,files.slice(1),uploadStatus,session);
        checkOrigin();
        data.set("batch",uploadBatch); data.set("count",String(files.length-1));
      }
      uploadStatus("Guardando el folio…");
      const row = await (await request("/records",{method:"POST",body:data})).json();
      if (session !== epoch) return;
      if (row?.id !== requestId || row.sequence_no == null) throw new Error("Falta confirmar el folio. Reintenta con los mismos archivos.");
      try { sessionStorage.setItem(receiptKey(),JSON.stringify({id:row.id,number:row.sequence_no})); }
      catch { /* A failed UI preference must not repeat a successful upload. */ }
      transfer.complete();
      form.reset(); scope="active"; resetFilters();
      await list();
      if (session === epoch) {
        const summary = "Registro #"+row.sequence_no+" guardado con "+files.length+(files.length===1?" comprobante.":" comprobantes.");
        uploadStatus(summary); message(summary); focusSteps();
      }
    } catch(error) {
      if (error.status===410) transfer?.complete();
      if (session===epoch) uploadStatus(error.message + (transfer && !error.status ?
        " Revisa si ya existe el folio antes de repetir la carga desde otro equipo. Si falta, reintenta aquí con los mismos archivos." : ""));
    }
    finally { uploading=false; disableForm(form,false); }
  };
  function closeAddProofs() {
    addDialog.close(); laterProofs.reset(); appendRow=null; addMessage("");
  }
  function openAddProofs(row) {
    if (appending) return;
    previewVersion++;
    laterProofs.reset(); appendRow=row; addMessage("");
    $("reviewAddTitle").textContent="Agregar comprobantes al folio #"+row.sequence_no;
    addDialog.showModal();
  }
  $("reviewAddCancel").onclick=closeAddProofs;
  addDialog.oncancel=event=>{event.preventDefault(); if (!appending) closeAddProofs();};
  addForm.onsubmit = async event => {
    event.preventDefault();
    const files=laterProofs.files(), row=appendRow, session=epoch;
    if (appending || !row || !files.length) return;
    appending=true; disableForm(addForm,true);
    try {
      addMessage("Verificando archivos…");
      const transfer=await identifyTransfer(["append",row.id],files,session);
      if (session!==epoch) return;
      const appendBatch=transfer.batch;
      await stageFiles(row.id,appendBatch,files,addMessage,session);
      await request("/records/"+row.id+"/proofs",{method:"POST",body:JSON.stringify({batch:appendBatch,count:files.length})});
      if (session!==epoch) return;
      transfer.complete();
      closeAddProofs(); await list(false,true); message("Comprobantes guardados en el folio #"+row.sequence_no+".");
    } catch(error) { if (session===epoch) addMessage(error.message); }
    finally { appending=false; disableForm(addForm,false); }
  };
  return {open,lock,fromChat,leave};
})();
