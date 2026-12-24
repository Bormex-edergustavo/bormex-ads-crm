// Documents are always read as local bytes. No external viewer, PDF links,
// forms or scripts. Drawing a single page also works on mobile WebKit.
const pdfPreviews = (() => {
  function isPdf(name, type) {
    return /^application\/pdf\s*(?:;|$)/i.test(String(type || "").trim()) ||
      /\.pdf(?:[?#].*)?$/i.test(String(name || "").trim());
  }

  const read = (source, signal) => typeof source === "function" ? source(signal) : source;

  async function readPdf(blob, signal) {
    if (!(blob instanceof Blob) || !blob.size || blob.size > 100 * 1024 * 1024 ||
        !(await blob.slice(0, 1024).text()).includes("%PDF-")) throw new Error("Invalid PDF");
    signal.throwIfAborted();
    const [lib, bytes] = await Promise.all([
      import("./vendor/pdfjs-6.5.438/pdf.min.mjs"), blob.arrayBuffer()
    ]);
    signal.throwIfAborted();
    lib.GlobalWorkerOptions.workerSrc = new URL("vendor/pdfjs-6.5.438/pdf.worker.min.mjs", document.baseURI).href;
    const task = lib.getDocument({
      data:new Uint8Array(bytes), isEvalSupported:false, useWasm:false, useSystemFonts:true,
      canvasMaxAreaInBytes:32 * 1024 * 1024
    });
    signal.addEventListener("abort", () => task.destroy().catch(() => {}), {once:true});
    return task.promise;
  }

  async function draw(doc, number, maxSide, signal) {
    const page = await doc.getPage(number);
    signal.throwIfAborted();
    const {width, height} = page.getViewport({scale:1});
    if (!Number.isFinite(width + height) || width <= 0 || height <= 0) throw new Error("Invalid page");
    const viewport = page.getViewport({scale:maxSide / Math.max(width, height)});
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    canvas.setAttribute("aria-label", "Página " + number + " de " + doc.numPages);
    const job = page.render({canvas, viewport});
    const cancel = () => job.cancel();
    signal.addEventListener("abort", cancel, {once:true});
    try {
      await job.promise;
      signal.throwIfAborted();
      return canvas;
    } finally {
      signal.removeEventListener("abort", cancel);
      page.cleanup();
    }
  }

  // Limit the number of simultaneous downloads and workers, including when a
  // long list of old confirmations appears or the user scrolls past it quickly.
  const waiting = new Map(), queue = new Set();
  let running = 0;
  const observer = typeof IntersectionObserver === "function" && new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      const job = waiting.get(target);
      if (!job || job.started) continue;
      if (isIntersecting) queue.add(job);
      else queue.delete(job);
    }
    pump();
  }, {rootMargin:"180px 0px"});

  const removed = new MutationObserver(records => {
    if (!records.some(r => r.removedNodes.length)) return;
    for (const [el, job] of waiting) if (!el.isConnected) job.cancel();
    if (viewer && !viewer.trigger.isConnected) close();
  });
  function watch() {
    if (waiting.size || viewer) removed.observe(document.body, {subtree:true, childList:true});
    else removed.disconnect();
  }

  function pump() {
    while (running < 2 && queue.size) {
      const job = queue.values().next().value;
      queue.delete(job);
      job.started = true;
      running++;
      job.run().finally(() => { running--; pump(); });
    }
  }

  function placeThumbnail(el, canvas) {
    canvas.style.cssText = "display:block;width:100%;height:100%;min-width:0;min-height:0;object-fit:contain";
    el.replaceChildren(canvas);
  }

  function thumbnail(el, source, {onError, onReady} = {}) {
    waiting.get(el)?.cancel();
    const controller = new AbortController();
    const {signal} = controller;
    const job = {
      cancel() {
        if (waiting.get(el) !== job) return;
        waiting.delete(el);
        queue.delete(job);
        if (observer) observer.unobserve(el);
        controller.abort();
        watch();
      },
      async run() {
        try {
          if (!el.isConnected) return;
          const file = await read(source, signal);
          signal.throwIfAborted();
          const doc = await readPdf(file, signal);
          const side = Math.min(900, Math.max(160, 2 * Math.max(el.clientWidth, el.clientHeight)));
          const canvas = await draw(doc, 1, side, signal);
          if (signal.aborted || !el.isConnected) return;
          placeThumbnail(el, canvas);
          onReady?.(doc.numPages);
        } catch (error) {
          if (!signal.aborted && el.isConnected) onError?.(error);
        } finally {
          job.cancel();
        }
      }
    };
    waiting.set(el, job);
    watch();
    if (observer) observer.observe(el);
    else { queue.add(job); queueMicrotask(pump); }
    return job.cancel;
  }

  const dialog = document.getElementById("pdfViewer");
  const find = selector => dialog.querySelector(selector);
  const viewport = find(".pdf-viewport"), sheet = find(".pdf-sheet"), notice = find(".pdf-notice");
  const controls = find("footer"), status = find("[role=status]"), save = find("[data-pdf-save]");
  const prev = find("[data-pdf-prev]"), next = find("[data-pdf-next]"), retry = find("[data-pdf-retry]");
  const zoomOut = find("[data-pdf-out]"), zoomIn = find("[data-pdf-in]"), fit = find("[data-pdf-fit]");
  const levels = [1, 1.5, 2, 3, 4, 6];
  let viewer;
  const current = state => viewer === state && state.trigger.isConnected && dialog.open;

  function close() {
    if (dialog.open) dialog.close();
    if (!viewer) return;
    viewer.controller.abort();
    if (viewer.url) URL.revokeObjectURL(viewer.url);
    viewer = null;
    save.removeAttribute("href");
    save.removeAttribute("download");
    save.hidden = controls.hidden = retry.hidden = true;
    find("#pdfName").textContent = status.textContent = "";
    sheet.replaceChildren();
    watch();
  }

  function size(index = viewer?.zoom) {
    const canvas = sheet.firstElementChild;
    if (!viewer || !canvas) return;
    const factor = levels[index];
    const scale = Math.min((viewport.clientWidth - 28) / canvas.width, (viewport.clientHeight - 28) / canvas.height);
    const x = (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth;
    const y = (viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight;
    canvas.style.width = Math.round(canvas.width * scale * factor) + "px";
    canvas.style.height = Math.round(canvas.height * scale * factor) + "px";
    viewer.zoom = index;
    fit.textContent = Math.round(factor * 100) + "%";
    zoomOut.disabled = index === 0;
    zoomIn.disabled = index === levels.length - 1;
    viewport.scrollTo(x * viewport.scrollWidth - viewport.clientWidth / 2, y * viewport.scrollHeight - viewport.clientHeight / 2);
  }

  function fail(state, error) {
    if (!current(state)) return;
    state.controller.abort();
    controls.hidden = true;
    sheet.replaceChildren();
    notice.hidden = false;
    retry.hidden = error.name === "PasswordException";
    status.textContent = retry.hidden ? "PDF protegido con contraseña. Descárgalo para abrirlo."
      : error.status === 404 || error.status === 410 ? "El archivo ya no está disponible."
      : state.url ? "Vista previa no disponible. Puedes descargar el archivo original."
      : "No se pudo cargar el PDF. Revisa tu conexión e inténtalo de nuevo.";
  }

  async function showPage(state, number) {
    prev.disabled = next.disabled = true;
    try {
      const doc = state.doc;
      const canvas = await draw(doc, number, 2304, state.controller.signal);
      if (!current(state)) return;
      sheet.replaceChildren(canvas);
      // A retry or a large file may reach the viewer before a thumbnail exists.
      // Reuse the drawn page rather than fetching or parsing the document again.
      const frame = state.thumbnail?.frame;
      if (number === 1 && frame && !frame.querySelector("canvas")) {
        waiting.get(frame)?.cancel();
        const copy = document.createElement("canvas");
        const scale = 560 / Math.max(canvas.width, canvas.height);
        copy.width = Math.max(1, Math.round(canvas.width * scale));
        copy.height = Math.max(1, Math.round(canvas.height * scale));
        copy.getContext("2d").drawImage(canvas, 0, 0, copy.width, copy.height);
        placeThumbnail(frame, copy);
        state.thumbnail.onReady(doc.numPages);
      }
      state.page = number;
      find("[data-pdf-page]").textContent = number + " / " + doc.numPages;
      prev.disabled = number <= 1;
      next.disabled = number >= doc.numPages;
      notice.hidden = true;
      controls.hidden = false;
      // Disabling a focused page button leaves keyboard focus on the body in Chromium.
      if (!dialog.contains(document.activeElement)) viewport.focus({preventScroll:true});
      size(0);
      viewport.scrollTo(0,0);
    } catch (error) { fail(state, error); }
  }

  async function open(trigger, source, name, thumbnail) {
    if (viewer) close();
    const state = viewer = {trigger, source, name, thumbnail, zoom:0, controller:new AbortController()};
    const {signal} = state.controller;
    find("#pdfName").textContent = name;
    status.textContent = "Preparando PDF…";
    notice.hidden = false;
    dialog.showModal();
    watch();
    try {
      const blob = await read(source, signal);
      if (!current(state)) return;
      // This URL is for download only. Never navigate to untrusted file bytes.
      save.href = state.url = URL.createObjectURL(blob.slice(0, blob.size, "application/octet-stream"));
      save.download = /\.pdf$/i.test(name) ? name : name + ".pdf";
      save.hidden = false;
      state.doc = await readPdf(blob, signal);
      if (current(state)) await showPage(state, 1);
    } catch (error) { fail(state, error); }
  }

  find("[data-pdf-close]").onclick = close;
  dialog.addEventListener("close", () => { if (!dialog.open) close(); });
  dialog.addEventListener("click", e => { if (e.target === dialog) close(); });
  retry.onclick = () => {
    viewer.thumbnail?.invalidate();
    open(viewer.trigger, viewer.source, viewer.name, viewer.thumbnail);
  };
  prev.onclick = () => showPage(viewer, viewer.page - 1);
  next.onclick = () => showPage(viewer, viewer.page + 1);
  zoomOut.onclick = () => size(viewer.zoom - 1);
  zoomIn.onclick = () => size(viewer.zoom + 1);
  fit.onclick = () => size(0);
  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (!viewer || controls.hidden || viewer.zoom || !["ArrowLeft","ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    (event.key === "ArrowLeft" ? prev : next).click();
  });
  new ResizeObserver(() => { if (viewer && dialog.open) size(); }).observe(viewport);
  return {isPdf, thumbnail, open, close, readPdf, draw};
})();
