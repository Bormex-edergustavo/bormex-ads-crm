// Keep the controls with their message node. CRM refreshes reconcile the thread by ID.
const threadMedia = (() => {
  const thread = document.getElementById("messageThread");
  const gallery = document.getElementById("mediaGallery");
  const viewport = gallery.querySelector(".gallery-viewport");
  const caption = gallery.querySelector("strong");
  const download = gallery.querySelector("[data-save-file]");
  const zoom = gallery.querySelector("[data-zoom]");
  let files = [], selected = 0;
  const icon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="21" height="21" aria-hidden="true">${path}</svg>`;
  const saveIcon = icon('<path d="M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3"/>');
  const enlarge = icon('<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>');
  const play = icon('<path fill="currentColor" d="M6 4v16l13-8z"/>');
  const pause = icon('<path stroke-width="4" d="M8 5v14m8-14v14"/>');

  function preview(url, type, label, attachment = {}) {
    const src = escapeHtml(url), name = escapeHtml(label);
    const link = `href="${src}" target="_blank" rel="noreferrer noopener" download="${name}" data-save-file`;
    const save = `<a class="thread-save" ${link} title="Descargar" aria-label="Descargar ${name}">${saveIcon}</a>`;
    if (type === "image") return `<a class="message-media-link" href="${src}" target="_blank" rel="noreferrer noopener" aria-label="Abrir ${name}">
      <img class="message-media" src="${src}" alt="${name}" loading="lazy" ${attachment.oldPhoto ? "data-old-photo" : ""} referrerpolicy="no-referrer" data-media-preview />
    </a>`;
    if (type === "video") return `<div class="message-video-card">
      <video class="message-media" controls playsinline preload="none" src="${src}" aria-label="${name}" data-media-preview></video>
      <div class="video-actions"><button type="button" data-expand-video aria-label="Ampliar video" title="Ampliar video">${enlarge}</button>${save}</div>
    </div>`;
    if (type === "audio") return `<div class="message-audio-card">
      <audio class="message-audio" preload="none" src="${src}" hidden aria-label="${name}" data-media-preview></audio>
      <button type="button" data-play-audio aria-label="Reproducir audio">${play}</button>
      <div class="voice-details">
        <input type="range" min="0" max="1000" step="1" value="0" disabled aria-label="Posición del audio" />
        <div><time>0:00</time><span>${attachment.voice ? "Nota de voz" : name}</span></div>
      </div>
      <button type="button" data-rate aria-label="Cambiar velocidad de reproducción" title="Cambiar velocidad">1×</button>
      ${save}
    </div>`;
    const ext = label.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toUpperCase() || "DOC";
    const detail = [attachment.size && formatBytes(attachment.size), attachment.shareLink && "Enlace de 7 días"].filter(Boolean).join(" · ");
    if (type === "document" && typeof pdfPreviews !== "undefined" && pdfPreviews.isPdf(label, attachment.mimeType) && mediaPath(url)) {
      const manual = attachment.size > autoPreviewLimit;
      return `<div class="thread-pdf">
        <button type="button" data-pdf-open aria-label="Ver PDF ${name}" title="${name}">
          <span class="pdf-paper" aria-hidden="true" ${manual ? "data-large-pdf" : ""}>${manual ? "Toca para ver el PDF" : "Preparando PDF…"}</span>
          <span class="pdf-info">
            <b class="file-extension" data-extension="PDF">PDF</b>
            <span><strong dir="auto">${name}</strong><span data-pdf-details>${escapeHtml(detail || "Ver documento")}</span></span>
          </span>
        </button>
        ${save}
      </div>`;
    }
    return `<a class="message-file-link" ${link} aria-label="Descargar ${name}">
      <b class="file-extension" data-extension="${ext}">${ext}</b>
      <div>${name}${detail ? `<span>${escapeHtml(detail)}</span>` : ""}</div>${saveIcon}
    </a>`;
  }

  // Keep the original URL on native players so Safari can request byte ranges.
  // Hidden <audio> elements have no layout box, so observe their visible cards.
  const observer = typeof IntersectionObserver === "function" && new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !thread.contains(target)) continue;
      observer.unobserve(target);
      const player = target.querySelector("audio,video");
      if (player?.preload === "none" && player.paused && !player.readyState && !player.error) {
        player.preload = "metadata";
      }
    }
  }, { root: thread, rootMargin: "100px 0px" });

  function observe() {
    for (const anchor of pdfFiles.keys()) if (!thread.contains(anchor)) pdfFiles.delete(anchor);
    for (const card of thread.querySelectorAll(".thread-pdf")) {
      if (pdfThumbnails.has(card)) continue;
      const anchor = card.querySelector("[data-save-file]");
      const page = card.querySelector(".pdf-paper");
      const details = card.querySelector("[data-pdf-details]");
      const info = details.textContent;
      const thumbnail = {
        frame:page,
        invalidate:() => pdfFiles.delete(anchor),
        onReady(count) {
          const text = count === 1 ? "1 página" : count + " páginas";
          details.textContent = text + (info === "Ver documento" ? "" : " · " + info);
        },
        onError(error) {
          if (error.name !== "PasswordException") pdfFiles.delete(anchor);
          page.textContent = error.manual ? "Toca para ver el PDF"
            : error.name === "PasswordException" ? "PDF protegido con contraseña"
            : "Vista previa no disponible. Toca para reintentar.";
        }
      };
      pdfThumbnails.set(card, thumbnail);
      if (!page.hasAttribute("data-large-pdf")) {
        pdfPreviews.thumbnail(page, signal => readPdfFile(anchor, signal, true), thumbnail);
      }
    }
    if (!observer) return; // Without an observer, native controls still load on play.
    observer.disconnect();
    for (const player of thread.querySelectorAll('[data-media-preview][preload="none"]')) {
      observer.observe(player.parentElement);
    }
  }

  async function refreshUrl(src, retry = false, signal) {
    const url = new URL(src, document.baseURI);
    const path = mediaPath(url);
    if (path) {
      const token = url.searchParams.get("ticket");
      // On an explicit retry use the server's clock, even if the device's
      // clock suggests the ticket is still valid.
      if (retry || !token || !(Number(token.split(".")[0]) > Date.now()/1000 + 60)) {
        const fresh = await api(path + "?renew=1", {signal});
        url.searchParams.set("ticket", fresh.ticket);
      }
      if (retry) url.searchParams.set("retry", String(Date.now()));
    }
    return url.href;
  }

  function mediaPath(src) {
    let url;
    try { url = new URL(src, document.baseURI); }
    catch { return ""; }
    const base = new URL(API_BASE || "/", document.baseURI);
    const prefix = base.pathname.replace(/\/$/, "");
    if (url.origin !== base.origin || !url.pathname.startsWith(prefix + "/")) return "";
    const path = url.pathname.slice(prefix.length);
    return /^\/api\/media\/(?:whatsapp\/\d{1,40}|message\/[^/]+\/\d+)\/[^/]+$/.test(path) ? path : "";
  }

  async function failed(media, card) {
    if (card.hidden || !card.isConnected) return;
    // A lazy attachment may first come into view after its ticket expires.
    if (!media.dataset.retried && media.src) {
      const url = new URL(media.src);
      const ticket = url.searchParams.get("ticket");
      const expired = ticket && !(Number(ticket.split(".")[0]) > Date.now()/1000 + 60);
      const recentPhoto = media.tagName === "IMG" && !media.hasAttribute("data-old-photo");
      if (mediaPath(url) && (!ticket || recentPhoto || expired)) {
        media.dataset.retried = "true";
        try {
          const src = await refreshUrl(media.src, true);
          if (!card.isConnected) return;
          if (card === media) download.href = src;
          else {
            const link = card.matches("a") ? card : card.querySelector("[data-save-file]");
            if (link) link.href = src;
          }
          media.src = src;
          return;
        } catch { /* leave a manual retry in the message */ }
      }
    }
    const type = { IMG: "la foto", VIDEO: "el video", AUDIO: "el audio" }[media.tagName];
    const fallback = document.createElement("div");
    fallback.className = "thread-media-recovery";
    fallback.innerHTML = `<p role="alert"></p>
      <button type="button" data-retry-media>Reintentar</button>
      <a data-save-file rel="noreferrer noopener">Descargar</a>`;
    fallback.querySelector("p").textContent = media.error?.code === 3
      ? "El navegador no pudo reproducir " + type + "."
      : "No se pudo cargar " + type + ".";
    if (media.hasAttribute("data-old-photo")) {
      fallback.querySelector("p").textContent = "No se pudo abrir esta foto. Reintenta o revisa el original en WhatsApp.";
    }
    const save = fallback.querySelector("a");
    save.href = media.src;
    save.download = media.alt || media.getAttribute("aria-label") || "archivo";
    fallback.querySelector("button").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      let src;
      try { src = await refreshUrl(media.src, true); }
      catch { button.disabled = false; return; }
      if (!card.isConnected) return;
      fallback.remove();
      card.hidden = false;
      if (card === media) {
        zoom.hidden = media.tagName === "VIDEO";
        download.href = src;
        gallery.querySelector("[role=status]").textContent = "";
      } else {
        const link = card.matches("a") ? card : card.querySelector("[data-save-file]");
        if (link) link.href = src;
      }
      if (media.tagName === "IMG") media.loading = "eager";
      else media.preload = "metadata";
      media.src = src;
    });
    if (card === media) {
      zoom.hidden = true;
      viewport.classList.remove("zoomed");
    }
    card.hidden = true;
    card.after(fallback);
  }

  thread.addEventListener("error", ({ target }) => {
    if (target.matches?.("[data-media-preview]")) failed(target, target.parentElement);
  }, true);

  function timeLabel(seconds) {
    const n = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
    return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
  }

  function updateAudio({ target: audio }) {
    if (!audio.matches(".message-audio")) return;
    const card = audio.closest(".message-audio-card");
    const button = card.querySelector("[data-play-audio]");
    const playing = !audio.paused && !audio.ended;
    if (playing !== button.classList.contains("playing")) {
      button.classList.toggle("playing", playing);
      button.setAttribute("aria-label", playing ? "Pausar audio" : "Reproducir audio");
      button.innerHTML = playing ? pause : play;
    }
    const input = card.querySelector("input");
    input.disabled = !Number.isFinite(audio.duration) || !audio.duration;
    input.value = !input.disabled && !audio.ended ? Math.round(1000 * audio.currentTime / audio.duration) : 0;
    const elapsed = timeLabel(audio.currentTime);
    input.setAttribute("aria-valuetext", elapsed + " de " + timeLabel(audio.duration));
    card.querySelector("time").textContent = playing || (audio.currentTime && !audio.ended) ? elapsed : timeLabel(audio.duration);
  }

  for (const event of ["timeupdate","durationchange","play","pause","ended"]) thread.addEventListener(event, updateAudio, true);
  thread.addEventListener("input", ({ target }) => {
    if (!target.matches(".message-audio-card input")) return;
    const audio = target.closest(".message-audio-card").querySelector("audio");
    if (Number.isFinite(audio.duration)) audio.currentTime = audio.duration * Number(target.value) / 1000;
  });
  thread.addEventListener("play", event => {
    for (const other of thread.querySelectorAll("audio,video")) if (other !== event.target && !other.paused) other.pause();
  }, true);

  // Use the same expiring media ticket for the preview and original. Fetch
  // PDF bytes only from our two media endpoints, never a remote viewer.
  const autoPreviewLimit = 16 * 1024 * 1024;
  const pdfFiles = new Map(), pdfRequests = new WeakMap(), pdfThumbnails = new WeakMap();

  async function fetchFile(anchor, signal, automatic = false) {
    const url = anchor.href;
    const options = { signal, referrerPolicy:"no-referrer", cache:"no-store" };
    if (anchor.closest(".thread-pdf")) options.redirect = "error";
    let src = await refreshUrl(url, false, signal);
    let response = await fetch(src, options);
    if (response.status === 401 && src === url && anchor.isConnected) {
      const fresh = await refreshUrl(src, true, signal);
      if (fresh !== src && anchor.isConnected && anchor.href === url) {
        await response.body?.cancel();
        src = fresh;
        response = await fetch(src, options);
      }
    }
    if (!response.ok) throw Object.assign(new Error(), {status:response.status});
    const blob = automatic ? await readSmallFile(response) : await response.blob();
    if (!anchor.isConnected || anchor.href !== url || !blob.size) throw new Error();
    if (src !== url) anchor.href = src;
    return blob;
  }

  // A WhatsApp message can omit the size. Stop streaming at the same limit
  // even if the server also omitted Content-Length.
  async function readSmallFile(response) {
    const length = Number(response.headers.get("content-length"));
    const tooLarge = Object.assign(new Error(), {manual:true});
    if (length > autoPreviewLimit) {
      await response.body?.cancel();
      throw tooLarge;
    }
    if (length || !response.body) return response.blob();
    const reader = response.body.getReader(), chunks = [];
    let bytes = 0;
    while (true) {
      const {value, done} = await reader.read();
      if (done) return new Blob(chunks, {type:"application/pdf"});
      bytes += value.byteLength;
      if (bytes > autoPreviewLimit) {
        await reader.cancel();
        throw tooLarge;
      }
      chunks.push(value);
    }
  }

  // Key by the actual message node, not the filename. Share in-flight reads
  // with the viewer but retain at most a few recent files for this thread.
  async function readPdfFile(anchor, signal, automatic) {
    if (pdfFiles.has(anchor)) return pdfFiles.get(anchor);
    const pending = pdfRequests.get(anchor);
    if (pending) {
      try { return await pending; }
      catch (error) { if (automatic || (!error.manual && error.name !== "AbortError")) throw error; }
    }
    signal?.throwIfAborted();
    if (!thread.contains(anchor) || !mediaPath(anchor.href)) throw new Error();
    const request = fetchFile(anchor, signal, automatic);
    pdfRequests.set(anchor, request);
    try {
      const blob = await request;
      if (blob.size <= autoPreviewLimit && thread.contains(anchor)) {
        pdfFiles.set(anchor, blob);
        while (pdfFiles.size > 6 || [...pdfFiles.values()].reduce((sum, file) => sum + file.size, 0) > 24 * 1024 * 1024) {
          pdfFiles.delete(pdfFiles.keys().next().value);
        }
      }
      return blob;
    } finally {
      if (pdfRequests.get(anchor) === request) pdfRequests.delete(anchor);
    }
  }

  async function saveFile(anchor) {
    if (anchor.getAttribute("aria-busy") === "true") return;
    anchor.setAttribute("aria-busy", "true");
    const url = anchor.href, filename = anchor.download;
    try {
      const pdf = anchor.closest(".thread-pdf");
      const blob = await (pdf ? readPdfFile(anchor) : fetchFile(anchor));
      if (!anchor.isConnected) return;
      const extension = blob.type.split(";")[0].split("/")[1];
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      const withExtension = /\.[a-z0-9]{1,8}$/i.test(filename) || !/^[a-z0-9]{2,6}$/i.test(extension || "");
      link.download = pdf && !/\.pdf$/i.test(filename) ? filename + ".pdf"
        : withExtension ? filename : filename + "." + extension;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (error) {
      if (!anchor.isConnected || anchor.href !== url) return;
      const message = error.status === 410 || error.status === 404 ? "El archivo no está disponible en el CRM. Revisa el original en el chat de origen."
        : error.status === 401 || error.status === 403 ? "No se pudo validar el acceso a este archivo."
        : "No se pudo descargar el archivo. Comprueba tu conexión e inténtalo de nuevo.";
      const note = anchor.closest(".thread-media-recovery")?.querySelector("p");
      if (note && !anchor.closest("[data-whatsapp-photo]")?.querySelector("[data-old-photo]")) note.textContent = message;
      else if (note) toast(message);
      else if (gallery.open) gallery.querySelector("[role=status]").textContent = message;
      else toast(message);
    } finally { anchor.removeAttribute("aria-busy"); }
  }

  function display(index) {
    if (!files[index]) return;
    selected = index;
    const source = files[index];
    const isVideo = source.tagName === "VIDEO";
    const title = source.alt || source.getAttribute("aria-label") || (isVideo ? "Video" : "Foto");
    caption.textContent = title;
    gallery.querySelector("small").textContent = (index + 1) + " de " + files.length;
    gallery.querySelector("[role=status]").textContent = "";
    gallery.querySelector('[data-shift="-1"]').hidden = index === 0;
    gallery.querySelector('[data-shift="1"]').hidden = index + 1 === files.length;
    download.href = source.src;
    download.download = title;
    zoom.hidden = isVideo;
    zoom.setAttribute("aria-pressed", "false");
    viewport.classList.remove("zoomed");
    viewport.querySelector("video")?.pause();
    const media = source.cloneNode(false);
    media.hidden = false;
    media.removeAttribute("loading");
    media.removeAttribute("class");
    media.removeAttribute("data-media-preview");
    media.addEventListener("error", () => {
      if (media.parentElement === viewport) failed(media, media);
    });
    if (isVideo) {
      source.pause();
      media.preload = "metadata";
      const resumeAt = source.currentTime;
      if (resumeAt) media.addEventListener("loadedmetadata", () => { media.currentTime = resumeAt; }, { once: true });
    }
    viewport.replaceChildren(media);
    viewport.scrollTo(0, 0);
  }

  thread.addEventListener("click", event => {
    const trigger = event.target.closest("[data-pdf-open]");
    if (trigger) {
      const card = trigger.closest(".thread-pdf");
      const anchor = card.querySelector("[data-save-file]");
      pdfPreviews.open(trigger, signal => readPdfFile(anchor, signal), anchor.download, pdfThumbnails.get(card));
      return;
    }
    const anchor = event.target.closest("[data-save-file]");
    if (anchor) { event.preventDefault(); saveFile(anchor); return; }
    const card = event.target.closest(".message-audio-card");
    if (card) {
      const audio = card.querySelector("audio");
      if (event.target.closest("[data-play-audio]")) {
        if (!audio.paused) audio.pause();
        else audio.play().catch(error => {
          if (error.name !== "AbortError" && !audio.error && card.isConnected) toast("No se pudo reproducir el audio. Puedes intentar descargarlo.");
        });
      }
      const rate = event.target.closest("[data-rate]");
      if (rate) {
        audio.playbackRate = audio.playbackRate >= 2 ? 1 : audio.playbackRate + .5;
        rate.textContent = audio.playbackRate + "×";
      }
      return;
    }
    const source = event.target.closest(".message-media-link")?.querySelector("img")
      || event.target.closest("[data-expand-video]")?.closest(".message-video-card").querySelector("video");
    if (!source || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    files = [...thread.querySelectorAll("img[data-media-preview],video[data-media-preview]")];
    gallery.showModal();
    display(files.indexOf(source));
  });
  gallery.addEventListener("click", event => {
    if (event.target.closest("[data-close-gallery]") || event.target === viewport) return gallery.close();
    const save = event.target.closest("[data-save-file]");
    if (save) { event.preventDefault(); saveFile(save); return; }
    const shift = event.target.closest("[data-shift]");
    if (shift) return display(selected + Number(shift.dataset.shift));
    if (event.target.closest("[data-zoom],.gallery-viewport img")) {
      const larger = viewport.classList.toggle("zoomed");
      zoom.setAttribute("aria-pressed", String(larger));
      viewport.scrollTo((viewport.scrollWidth - viewport.clientWidth)/2, (viewport.scrollHeight - viewport.clientHeight)/2);
    }
  });
  gallery.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.target.tagName === "VIDEO" || viewport.classList.contains("zoomed")) return;
    if (event.key === "ArrowLeft") display(selected - 1);
    if (event.key === "ArrowRight") display(selected + 1);
  });
  gallery.addEventListener("close", () => {
    viewport.querySelector("video")?.pause();
    viewport.replaceChildren();
    download.removeAttribute("href");
    files = [];
  });
  function leave() {
    if (typeof pdfPreviews !== "undefined") pdfPreviews.close();
    pdfFiles.clear();
    if (gallery.open) gallery.close();
    for (const item of thread.querySelectorAll("audio,video")) if (!item.paused) item.pause();
  }
  return { preview, leave, observe };
})();
