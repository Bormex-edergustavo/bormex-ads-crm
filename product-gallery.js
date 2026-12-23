// Opened on demand from the composer. No contact information leaves this dialog.
function createProductGallery(issueTicket) {
  const byId = id => document.getElementById(id);
  const dialog = byId("productGallery"), preview = byId("productPreview");
  const search = byId("productSearch"), grid = byId("productGrid"), results = byId("productResults");
  const empty = results.querySelector(".product-empty"), more = byId("productMore");
  const feedback = dialog.querySelector(".product-feedback");
  const attach = byId("productAttach"), selection = byId("productSelected");
  const viewer = byId("productViewer"), choose = byId("productChoose");
  const labels = {iman:"Imán", llavero:"Llavero", pin:"Pin"};
  const fold = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
  const create = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  // Keep a small in-memory cache only for this signed-in panel session.
  const thumbCache = new Map();
  let active, catalog, catalogAt = 0, lastProduct = "iman", observer, currentPreview;
  const endpoint = "https://bormex-galeria-crm.bormex-lab-b647d41a.workers.dev/read";

  // Coalesce concurrent renewals. The short-lived ticket stays in memory and
  // in headers, never in a link, history entry or the outgoing attachment.
  async function read(s, filename, signal = s.life.signal) {
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      if (!s.ticket) {
        s.ticket = issueTicket(s.life.signal).catch(error => {
          s.ticket = null;
          throw error;
        });
      }
      const pending = s.ticket, token = await pending;
      signal.throwIfAborted();
      const response = await fetch(endpoint, {
        headers:{Authorization:"Bearer " + token, "X-Gallery-File":filename},
        credentials:"omit", redirect:"error", referrerPolicy:"no-referrer", cache:"no-store", signal,
      });
      if (response.ok) return response;
      await response.body?.cancel();
      if (response.status !== 401) break;
      if (s.ticket === pending) s.ticket = null;
    }
    throw new Error("No se pudo descargar el archivo.");
  }

  async function original(s, item, signal = s.life.signal) {
    if (s.last?.id === item.id) return s.last.file;
    const video = item.kind === "video", ext = video ? ".mp4" : ".jpg";
    const r = await read(s, item.id + ext, signal);
    const data = await r.blob();
    signal.throwIfAborted();
    const hash = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
    const hex = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
    if (data.size !== item.bytes || hex !== item.id || data.type !== (video ? "video/mp4" : "image/jpeg")) {
      throw new Error("El archivo llegó incompleto.");
    }
    signal.throwIfAborted();
    const name = labels[item.product] + " - " + item.title.replace(/[/\\:*?"<>|]/g, "") + ext;
    const file = new File([data], name, {type:data.type});
    s.last = {id:item.id, file};
    return file;
  }

  function clearTiles() {
    observer?.disconnect();
    grid.querySelectorAll("img[src]").forEach(img => URL.revokeObjectURL(img.src));
    grid.replaceChildren();
  }

  async function thumbnail(img) {
    const s = active, key = img.dataset.id;
    if (!s || !grid.contains(img)) return;
    try {
      let data = thumbCache.get(key);
      if (!data) {
        const res = await read(s, "t-" + key + ".webp");
        data = await res.blob();
        if (active !== s) return;
        if (data.type !== "image/webp" || !data.size) throw new Error();
        if (thumbCache.size >= 150) thumbCache.delete(thumbCache.keys().next().value);
        thumbCache.set(key, data);
      }
      if (grid.contains(img)) img.src = URL.createObjectURL(data);
    } catch {
      if (active === s && grid.contains(img)) img.alt = "Ver original";
    }
  }

  function controls(s) {
    const n = s.chosen.size;
    attach.disabled = !n || s.busy;
    if (!s.busy) attach.textContent = n ? "Adjuntar (" + n + ")" : "Adjuntar";
    selection.hidden = !n;
    selection.disabled = s.busy;
    selection.textContent = s.review ? "Volver" : "Ver selección";
    const count = s.matches.length;
    byId("productCount").textContent = s.ready ? count.toLocaleString("es-MX") +
      (count === 1 ? " archivo" : " archivos") : "";
    dialog.querySelector(".product-controls").inert = s.busy;
    results.inert = s.busy;
    const keys = [...s.chosen.keys()];
    for (const mark of grid.querySelectorAll("[data-product-toggle]")) {
      const number = keys.indexOf(mark.dataset.productToggle) + 1;
      mark.setAttribute("aria-pressed", String(number > 0));
      mark.firstElementChild.textContent = number || "";
    }
  }

  function append(s) {
    const start = grid.childElementCount;
    for (const item of s.matches.slice(start, start + 36)) {
      const tile = create("div","product-tile");
      tile.dataset.productTile = item.id;
      const view = create("button","product-view");
      view.type = "button";
      view.dataset.productView = item.id;
      const label = (s.review ? labels[item.product] + " · " : "") + item.title;
      const description = (item.kind === "video" ? "video" : "foto") + " de " + labels[item.product].toLowerCase() + " · " + item.title;
      view.setAttribute("aria-label", "Ver " + description);
      const img = create("img","product-thumb");
      img.alt = "";
      img.dataset.id = item.id;
      img.decoding = "async";
      view.append(img,create("span","product-caption",label));
      view.title = label;
      if (item.kind === "video") {
        const time = Math.floor(item.duration / 60) + ":" + String(item.duration % 60).padStart(2,"0");
        view.append(create("span","product-duration",time));
      }
      const mark = create("button","product-mark");
      mark.type = "button";
      mark.dataset.productToggle = item.id;
      mark.setAttribute("aria-label","Seleccionar " + description);
      mark.append(create("span","product-number"));
      tile.append(view,mark);
      grid.append(tile);
      observer.observe(img);
    }
    more.hidden = grid.childElementCount >= s.matches.length;
    controls(s);
  }

  function filter(s) {
    const words = fold(search.value).split(/\s+/).filter(Boolean);
    s.matches = s.review ? [...s.chosen.values()] : (s.catalog || []).filter(item =>
      item.product === s.product && (s.kind === "all" || s.kind === item.kind) &&
      words.every(word => item.index.includes(word)));
    for (const btn of dialog.querySelectorAll("[data-product]")) {
      btn.setAttribute("aria-pressed", String(!s.review && s.product === btn.dataset.product));
    }
    for (const btn of dialog.querySelectorAll("[data-kind]")) {
      btn.setAttribute("aria-pressed", String(!s.review && s.kind === btn.dataset.kind));
    }
    dialog.querySelector(".product-filters").hidden = s.review;
    feedback.hidden = true;
    clearTiles();
    results.scrollTop = 0;
    empty.hidden = !!s.matches.length;
    empty.querySelector("span").textContent = s.ready ? "Sin resultados. Prueba otro destino o cambia el filtro." : "Cargando productos…";
    empty.querySelector("button").hidden = true;
    append(s);
  }

  function toggle(s, item) {
    if (s.chosen.has(item.id)) s.chosen.delete(item.id);
    else s.chosen.set(item.id,item);
    feedback.hidden = true;
    if (s.review) {
      s.review = !!s.chosen.size;
      filter(s);
    } else controls(s);
  }

  function back() {
    currentPreview?.controller.abort();
    currentPreview = null;
    const media = viewer.querySelector("img,video");
    if (media) {
      media.pause?.();
      URL.revokeObjectURL(media.src);
    }
    viewer.replaceChildren();
    if (preview.open) preview.close();
  }

  async function show(s, item) {
    const p = currentPreview = {item, controller:new AbortController()};
    byId("productPreviewTitle").textContent = labels[item.product] + " · " + item.title;
    choose.textContent = s.chosen.has(item.id) ? "Quitar de la selección" : "Seleccionar";
    viewer.textContent = "Cargando…";
    preview.showModal();
    try {
      const file = await original(s, item, p.controller.signal);
      if (p !== currentPreview || active !== s) return;
      const media = document.createElement(item.kind === "video" ? "video" : "img");
      if (item.kind === "video") {
        media.playsInline = true;
        media.controls = true;
        media.preload = "auto";
      } else media.alt = item.title;
      media.src = URL.createObjectURL(file);
      viewer.replaceChildren(media);
    } catch {
      if (p === currentPreview) viewer.textContent = "No se pudo cargar. Vuelve a abrir el archivo.";
    }
  }

  function close() {
    if (!active) return;
    active.life.abort();
    active = null;
    back();
    clearTiles();
    byId("productRecipient").textContent = search.value = "";
    if (dialog.open) dialog.close();
  }

  function reset() {
    close();
    catalog = null;
    catalogAt = 0;
    thumbCache.clear();
    lastProduct = "iman";
    byId("productPreviewTitle").textContent = "";
  }

  async function load(s) {
    filter(s);
    if (catalog && Date.now() - catalogAt < 60_000) return;
    try {
      const response = await read(s,"catalog.json");
      const list = await response.json();
      if (active !== s) return;
      if (!Array.isArray(list) || !list.length || !list.every(item =>
        Object.hasOwn(labels,item.product) && ["image","video"].includes(item.kind) &&
        /^[a-f0-9]{64}$/.test(item.id) && typeof item.title === "string" &&
        typeof item.tags === "string" && item.bytes > 0 && item.bytes <= 16 * 1024 * 1024)) throw new Error();
      catalog = list.map(item => ({...item, index:fold(item.title+" "+item.tags)}));
      catalogAt = Date.now();
      // A late refresh belongs to the next opening once the user starts browsing.
      if (s.ready && (s.interacted || results.scrollTop)) return;
      s.catalog = catalog;
      s.ready = true;
      filter(s);
    } catch {
      if (active !== s || s.ready) return;
      empty.querySelector("span").textContent = "No se pudo abrir la galería. Revisa tu conexión y tu acceso al CRM.";
      empty.querySelector("button").hidden = false;
    }
  }

  function open(product, recipient, apply) {
    close();
    const s = active = {
      product:product || lastProduct, kind:"all", chosen:new Map(), apply, catalog, ready:!!catalog,
      life:new AbortController(), matches:[], busy:false, review:false,
    };
    lastProduct = s.product;
    observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting && active === s) {
        observer.unobserve(entry.target);
        thumbnail(entry.target);
      }
    }, {root:results,rootMargin:"110px"});
    byId("productRecipient").textContent = "Para " + recipient;
    dialog.showModal();
    load(s);
    dialog.querySelector('[data-product="' + s.product + '"]').focus({preventScroll:true});
  }

  async function applySelection(s) {
    if (s.busy || !s.chosen.size) return;
    s.busy = true;
    controls(s);
    feedback.hidden = true;
    try {
      const chosen = [...s.chosen.values()], files = [];
      // Keep order regardless of network timing. Never install a partial batch.
      for (let i = 0; i < chosen.length; i += 3) {
        attach.textContent = "Cargando " + (i+1) + "/" + chosen.length;
        const batch = await Promise.all(chosen.slice(i,i+3).map(item => original(s,item)));
        if (active !== s) return;
        files.push(...batch);
      }
      s.apply(files);
      close();
    } catch {
      if (active !== s) return;
      feedback.textContent = "No se completó la descarga. Pulsa Adjuntar para volver a intentar.";
      feedback.hidden = false;
      s.busy = false;
      controls(s);
    }
  }

  for (const event of ["pointerdown", "click", "input", "keydown", "wheel"]) {
    dialog.addEventListener(event, () => { if (active) active.interacted = true; }, true);
  }
  search.oninput = () => { if (active && !active.busy && active.ready) filter(active); };
  dialog.onclick = event => {
    const s = active, button = event.target.closest("button");
    if (!s || !button) return;
    if (button.hasAttribute("data-product-close")) return close();
    if (s.busy) return;
    const data = button.dataset;
    if ("productRetry" in data) return load(s);
    if (data.product) {
      s.product = lastProduct = data.product;
      s.review = false;
    } else if (data.kind) s.kind = data.kind;
    else if (button === more) return append(s);
    else if (button === selection) s.review = !s.review;
    else if (button === attach) return applySelection(s);
    else {
      const item = s.matches.find(row => row.id === (data.productToggle || data.productView));
      if (item) return data.productToggle ? toggle(s,item) : show(s,item);
      return;
    }
    if (s.ready || empty.querySelector("button").hidden) filter(s);
  };
  preview.onclick = event => {
    if (event.target.closest("[data-product-back]")) back();
    else if (event.target === choose && currentPreview) {
      const item = currentPreview.item;
      back();
      toggle(active,item);
    }
  };
  for (const el of [dialog,preview]) {
    el.onkeydown = e => { if (e.key === "Escape") e.stopPropagation(); };
    el.oncancel = e => { e.preventDefault(); el === preview ? back() : close(); };
  }
  return {open, close, reset};
}
