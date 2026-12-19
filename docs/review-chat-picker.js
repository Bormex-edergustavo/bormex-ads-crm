// The chat is fixed by the ticket. Reuse the CRM's authenticated reads without
// taking any attachment URL or conversation ID from the document.
window.reviewChatPicker = (() => {
  const dialog = document.createElement("dialog");
  dialog.id = "reviewChatPicker";
  dialog.setAttribute("aria-labelledby", "reviewPickerTitle");
  dialog.setAttribute("aria-describedby", "reviewPickerContact");
  document.getElementById("reviewsView").append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const types = { all:"Todos", image:"Fotos", document:"Archivos" };
  const limit = 16 * 1024 * 1024;
  const dateTime = new Intl.DateTimeFormat("es-MX", { day:"2-digit", month:"2-digit", year:"2-digit",
    hour:"2-digit", minute:"2-digit", hourCycle:"h23" });
  const sourceKeys = new WeakMap();
  let session, handoff;

  function active(s) {
    if (!s || session !== s) return false;
    if (s.valid()) return true;
    close();
    return false;
  }

  function release(item) {
    if (!item.asset) return;
    item.asset.controller.abort();
    if (item.asset.url) URL.revokeObjectURL(item.asset.url);
    item.tile.querySelector("img")?.removeAttribute("src");
    item.asset = null;
  }

  function close() {
    const s = session;
    session = null;
    s?.observer?.disconnect();
    s?.items.forEach(release);
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }

  function mediaKind(a) {
    if (!a || /^(sticker|audio|video)$/i.test(a.type) || /^(audio|video)\//i.test(a.mimeType)) return;
    const type = getAttachmentType(a);
    if (type === "image") return type;
    if (type !== "document") return;
    const inferred = inferAttachmentTypeFromName(a.filename || a.title);
    if (inferred === "audio" || inferred === "video") return;
    return /^image\//i.test(a.mimeType) ? "image" : inferred;
  }

  function available(s, message) {
    return message?.id && message.conversationId === s.chatId && ["inbound","outbound"].includes(message.direction) &&
      Array.isArray(message.attachments) && !/^(reaction|sticker)$/i.test(message.type) && !messageTools.isHidden(message);
  }

  function tileFor(item) {
    const {message, attachment:a, type} = item;
    const date = new Date(message.at);
    const dateLabel = Number.isFinite(date.getTime()) ? dateTime.format(date) : "";
    const sender = message.direction === "outbound" ? "Enviado" : "Recibido";
    const ext = item.name.match(/\.([a-z0-9]{1,6})$/i)?.[1].toUpperCase() || (a.mimeType === "application/pdf" ? "PDF" : "Archivo");
    const icon = '<svg aria-hidden="true" viewBox="0 0 24 24" width="29" height="29" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.5"><path d="M6 2h8l5 5v15H5V2zM14 2v6h5M8 12h8M8 16h6"/></svg>';
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.reviewPick = "";
    button.title = item.name;
    button.disabled = Number(a.size) > limit;
    const preview = button.disabled ? "Supera 16 MB" : type === "image"
      ? '<img alt="" decoding="async"><span>Cargando…</span>'
      : icon + '<span>' + ext + '</span>';
    button.innerHTML = `<span class="review-chat-media">${preview}<b aria-hidden="true"></b></span>
      <strong dir="auto">${escapeHtml(item.name)}</strong>
      <span class="review-chat-direction">${sender}</span><time>${dateLabel}</time>`;
    return button;
  }

  // Reconcile by message and attachment, not grid position. An older page
  // or a withdrawal can change visible positions while files are loading.
  function sync() {
    const s = session;
    if (!active(s)) return;
    const items = new Map();
    const messages = messageTools.history(s.chatId, { includeSearch:true }).filter(m => available(s,m))
      .sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
    for (const message of messages) {
      message.attachments.forEach((a,index) => {
        const type = mediaKind(a);
        if (!type) return;
        const source = JSON.stringify([s.chatId,message.id,index]);
        const key = JSON.stringify([source,message.channel,message.direction,a.id,a.storagePath,
          a.storagePath || a.id ? null : a.url,a.filename,a.mimeType,a.type,a.size]);
        let item = s.items.get(key);
        if (!item) {
          const name = String(a.filename || a.title || (type === "image" ? "Foto" : "Documento"));
          item = {source,key,type,name,attachment:a,message,index};
          item.tile = tileFor(item);
          s.tiles.set(item.tile,item);
          item.tile.onclick = () => toggle(s,item);
        }
        item.message = message;
        items.set(key,item);
      });
    }
    let lost = false;
    for (const [key,item] of s.items) {
      if (items.has(key)) continue;
      if (s.chosen.delete(item)) lost = true;
      s.observer?.unobserve(item.tile);
      item.tile.remove();
      release(item);
    }
    s.items = items;
    const grid = $(".review-chat-grid");
    let position = 0;
    for (const item of items.values()) {
      if (grid.children[position] !== item.tile) grid.insertBefore(item.tile,grid.children[position] || null);
      position++;
    }
    if (lost) status("Se retiró un archivo. Revisa tu selección.");
    paint(s);
  }

  function status(text) { $("[role=status]").textContent = text; }

  function paint(s) {
    const order = new Map([...s.chosen].map((item,i) => [item,i+1]));
    let visible = 0;
    for (const item of s.items.values()) {
      const tile = item.tile;
      tile.hidden = s.filter !== "all" && s.filter !== item.type;
      tile.setAttribute("aria-pressed", String(order.has(item)));
      tile.querySelector("b").textContent = order.get(item) || "";
      if (tile.hidden) {
        s.observer?.unobserve(tile);
        if (!order.has(item)) release(item);
        continue;
      }
      visible++;
      if (item.type === "image" && !tile.disabled) {
        if (s.observer) s.observer.observe(tile);
        else if (!item.asset) preview(s,item);
      }
    }
    const meta = getConversationMessageState(s.chatId);
    const empty = $(".review-chat-empty");
    empty.hidden = !!visible;
    empty.textContent = meta.loading ? "Cargando…" : "No hay archivos de este tipo en los mensajes cargados.";
    const older = $("[data-review-older]");
    older.hidden = meta.loaded && !meta.hasMore && !meta.error;
    older.disabled = meta.loading || s.busy;
    older.textContent = meta.loading ? "Cargando…" : meta.error ? "Reintentar carga del historial" : "Cargar mensajes anteriores";
    const use = $("[data-review-use]");
    use.disabled = s.busy || !order.size;
    use.textContent = s.busy ? "Preparando…" : s.slot === "note" ? "Usar nota" :
      order.size > 1 ? "Usar " + order.size + " comprobantes" : "Usar comprobante";
  }

  function toggle(s,item) {
    if (!active(s) || s.busy || !s.items.has(item.key)) return;
    if (!s.chosen.delete(item)) {
      if (s.slot === "note") {
        for (const old of s.chosen) if (old.tile.hidden) release(old);
        s.chosen.clear();
      }
      s.chosen.add(item);
      if (item.type === "image" && !item.asset) preview(s,item);
    }
    status("");
    paint(s);
  }

  // Images are loaded near the viewport. Documents are fetched on confirmation.
  function assetFor(s,item) {
    if (item.asset) return item.asset;
    const asset = item.asset = {controller:new AbortController()};
    const {signal} = asset.controller;
    asset.ready = (async () => {
      if (s.loading < 4) s.loading++;
      else await new Promise(resolve => s.queue.push(resolve));
      if (!active(s) || signal.aborted || !available(s,item.message)) throw new Error();
      let file = s.seed?.get(item.key) || await messageTools.copyFile(item.message,item.index,signal);
      s.seed?.delete(item.key);
      if (!active(s) || signal.aborted || !file.size || file.size > limit || /^(video|audio)\//i.test(file.type)) {
        throw new Error(file.size > limit ? "limit" : "");
      }
      if (item.type === "image" && !/svg/i.test(file.type)) {
        // A photo sent as a document can arrive with a generic MIME type.
        const ext = file.name.match(/\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?)$/i)?.[1].toLowerCase();
        if (ext && (!file.type || file.type === "application/octet-stream")) {
          const mime = ext === "jpg" ? "jpeg" : ext === "tif" ? "tiff" : ext;
          file = new File([file],file.name,{type:"image/" + mime});
        }
        asset.url = URL.createObjectURL(file);
        const img = new Image();
        img.src = asset.url;
        try { await img.decode(); }
        catch (e) {
          // Some browsers cannot preview HEIC/TIFF. Keep the original file.
          if (!/^image\/(heic|heif|tiff|avif)$/i.test(file.type)) throw e;
          URL.revokeObjectURL(asset.url);
          asset.url = "";
        }
      }
      if (signal.aborted) throw new Error();
      asset.file = file;
      sourceKeys.set(file,item.source);
      return file;
    })().finally(() => {
      if (s.queue.length) s.queue.shift()();
      else s.loading--;
    });
    return asset;
  }

  async function preview(s,item) {
    const asset = assetFor(s,item);
    const label = item.tile.querySelector(".review-chat-media span");
    label.textContent = "Cargando…";
    try {
      await asset.ready;
      if (!active(s) || item.asset !== asset) return;
      if (asset.url) item.tile.querySelector("img").src = asset.url;
      label.textContent = asset.url ? "" : "Sin vista previa";
    } catch (error) {
      if (!active(s) || item.asset !== asset) return;
      release(item);
      label.textContent = error.message === "limit" ? "Supera 16 MB" : "Sin vista previa";
    }
  }

  async function choose(s) {
    if (!active(s) || s.busy || !s.chosen.size) return;
    const selected = [...s.chosen];
    sync();
    if (selected.some(item => !s.chosen.has(item))) return;
    s.busy = true;
    paint(s);
    const files = [];
    let failed;
    try {
      for (const item of selected) {
        failed = item;
        status("Preparando " + (files.length+1) + " de " + selected.length);
        files.push(await assetFor(s,item).ready);
        if (!active(s)) return;
      }
    } catch (error) {
      if (!active(s)) return;
      release(failed);
      const name = failed.name.length > 48 ? failed.name.slice(0,45) + "…" : failed.name;
      status(error.message === "limit" ? `«${name}» supera los 16 MB.` :
        `No se pudo recuperar «${name}». Vuelve a intentarlo o elige otro archivo.`);
      return;
    } finally {
      if (active(s)) {
        s.busy = false;
        sync();
      }
    }
    if (!active(s) || selected.some(item => !s.chosen.has(item))) return;
    // Only keep already-read bytes during the synchronous move from note to
    // proofs. No private URLs or files persist after the picker is dismissed.
    const ready = new Map();
    for (const item of s.items.values()) if (item.asset?.file) ready.set(item.key,item.asset.file);
    close();
    handoff = ready;
    try { s.onChoose(files); } finally { handoff = null; }
  }

  function open({chatId,name,slot,valid,onChoose,glide}) {
    close();
    if (!chatId || !valid() || !["note","proof"].includes(slot)) return;
    const s = session = {chatId,slot,valid,onChoose,filter:"all",items:new Map(),tiles:new WeakMap(),chosen:new Set(),queue:[],loading:0,seed:handoff};
    dialog.dataset.slot = slot;
    dialog.classList.toggle("review-handoff", Boolean(handoff));
    const title = slot === "note" ? "Elige la nota" : "Elige los comprobantes";
    const kind = document.body.dataset.reviewKind === "supplement" ? "Complemento" : "Venta";
    dialog.innerHTML = `<header><div><h2 id="reviewPickerTitle" tabindex="-1" autofocus>${title}</h2>
        <p id="reviewPickerContact">${kind} · ${escapeHtml(name)}</p></div>
        <button type="button" data-review-cancel aria-label="Cerrar">×</button></header>
      <div class="review-chat-toolbar">
        <div role="group" aria-label="Tipo de archivo">${Object.entries(types).map(([id,label]) =>
          `<button type="button" data-review-filter="${id}" aria-pressed="${id === "all"}">${label}</button>`).join("")}</div>
        <button type="button" aria-pressed="false" data-review-size aria-label="Ampliar miniaturas" title="Ampliar miniaturas">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <circle cx="10" cy="10" r="7"/><path d="M15 15l6 6M7 10h6M10 7v6"/></svg></button>
      </div>
      <div class="review-chat-scroll"><div class="review-chat-grid"></div>
        <p class="review-chat-empty"></p><button type="button" data-review-older></button></div>
      <p role="status"></p>
      <footer><button type="button" class="secondary-button" data-review-cancel>Cancelar</button>
        <button type="button" class="primary-button" data-review-use disabled></button></footer>`;
    const scroll = $(".review-chat-scroll");
    if ("IntersectionObserver" in window) {
      s.observer = new IntersectionObserver(entries => {
        if (!active(s)) return;
        for (const {target,isIntersecting} of entries) {
          const item = s.tiles.get(target);
          if (!item || s.items.get(item.key) !== item || target.hidden) continue;
          if (isIntersecting) preview(s,item);
          else if (!s.chosen.has(item)) release(item);
        }
      }, {root:scroll,rootMargin:"80px 0px"});
    }
    dialog.querySelectorAll("[data-review-cancel]").forEach(button => button.onclick = close);
    const filters = dialog.querySelectorAll("[data-review-filter]");
    for (const filter of filters) filter.onclick = () => {
      if (!active(s) || s.busy) return;
      const changed = s.filter !== filter.dataset.reviewFilter;
      filters.forEach(button => button.setAttribute("aria-pressed",String(button === filter)));
      s.filter = filter.dataset.reviewFilter;
      scroll.scrollTop = 0;
      paint(s);
      if (changed) glide?.(scroll,{opacity:.55,transform:"translateY(5px)"},180);
    };
    const size = $("[data-review-size]");
    size.onclick = () => {
      const large = scroll.classList.toggle("review-chat-large");
      size.setAttribute("aria-pressed",String(large));
      // Animate the visible viewport only. The grid may contain years of media.
      glide?.(scroll,{opacity:.7,transform:large ? "scale(.97)" : "scale(1.025)"},210);
    };
    $("[data-review-use]").onclick = () => choose(s);
    const meta = getConversationMessageState(chatId);
    async function load() {
      if (!active(s) || meta.loading || s.busy) return;
      const pending = loadConversationMessages(chatId,{older:meta.loaded && meta.hasMore,force:!!meta.error});
      paint(s);
      await pending;
      if (active(s)) sync();
    }
    $("[data-review-older]").onclick = load;
    dialog.showModal();
    sync();
    if (!meta.loaded && !meta.loading) load();
  }

  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", event => event.stopPropagation());
  return {open,close,sync,sourceKey:file => sourceKeys.get(file)};
})();
