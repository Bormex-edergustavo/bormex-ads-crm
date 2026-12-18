// These actions only change the local view and composer. Delivery is always
// handled by the usual channel-specific send flow after the user reviews it.
const messageTools = (() => {
  const dialog = document.createElement("dialog");
  dialog.id = "messageToolDialog";
  dialog.setAttribute("aria-labelledby", "messageToolTitle");
  document.body.append(dialog);
  const thread = document.getElementById("messageThread");
  let session, cachedKey, removed, latest;

  // No message contents, contact names or credentials in this preference.
  const key = () => "bormex:removed:v1:" + accessRole;
  function load() {
    if (cachedKey === key()) return;
    cachedKey = key();
    removed = new Map();
    latest = new Map();
    try {
      for (const [id,chat,at] of JSON.parse(localStorage.getItem(cachedKey) || "[]")) {
        if (!id || !chat) continue;
        removed.set(id, [chat, at]);
        if (at && at > (latest.get(chat) || 0)) latest.set(chat, at);
      }
    } catch { /* Storage can be unavailable in a private tab. */ }
  }
  function isRemoved(id) {
    load();
    return removed.has(id);
  }
  // Older webhook records did not retain type. Never hide a literal text
  // message or a file caption just because it contains a protocol label.
  function isRevoke(m, quoteChannel) {
    if (!m || (m.channel || quoteChannel) !== "whatsapp") return false;
    if (m.type) return String(m.type).toLowerCase() === "revoke";
    const legacySource = ["messages","smb_message_echoes"].includes(m.sourceField) ||
      (quoteChannel === "whatsapp" && !m.sourceField);
    return m.text === "[revoke]" && legacySource &&
      !m.attachments?.length && !m.replyToId && !m.replyTo;
  }
  const isDeleted = m => !!(m?.deleted || m?.status === "deleted" || m?.type === "deleted");
  const isHidden = m => isDeleted(m) || isRevoke(m) || isRemoved(m.id);

  // The list and stage previews share this index. A history page or inbox
  // delta replaces the array, so the old index can be collected on logout.
  const histories = new WeakMap();
  function history(chatId) {
    if (!state.messages) return [];
    let index = histories.get(state.messages);
    if (!index) {
      index = new Map();
      for (const m of state.messages) {
        if (!index.has(m.conversationId)) index.set(m.conversationId, []);
        index.get(m.conversationId).push(m);
      }
      histories.set(state.messages, index);
    }
    return index.get(chatId) || [];
  }
  function threadRows(rows) {
    if (session && !current(session)) close();
    return rows.filter(m => {
      const event = isRevoke(m);
      if (event || isDeleted(m)) chatComposer.clearRemovedReply(m.id);
      return !event;
    }).sort((a,b) => new Date(a.at || 0) - new Date(b.at || 0));
  }
  function lastText(chat) {
    load();
    const rows = history(chat.id);
    const lastAt = Date.parse(chat.lastAt);
    const last = chat.lastMessageId ? rows.find(m => m.id === chat.lastMessageId)
      : rows.findLast(m => Date.parse(m.at) === lastAt);
    if (isRevoke(last)) {
      const previous = rows.reduce((best, m) => !isRevoke(m) && Date.parse(m.at) <= Date.parse(last.at) &&
        (!best || Date.parse(m.at) >= Date.parse(best.at)) ? m : best, null);
      if (!previous) return "";
      return isHidden(previous) ? "Mensaje eliminado" : previous.text || messageActions.preview(previous);
    }
    if (isDeleted(last)) return "Mensaje eliminado";
    const at = latest.get(chat.id);
    if (!at || at !== lastAt) return chat.lastMessage;
    const id = chat.lastMessageId || last?.id;
    return id && !removed.has(id) ? chat.lastMessage : "Mensaje eliminado";
  }
  function save(message, hide) {
    cachedKey = null;
    load();
    const next = new Map(removed);
    if (hide) next.set(message.id, [message.conversationId, Date.parse(message.at) || 0]);
    else next.delete(message.id);
    try {
      localStorage.setItem(key(), JSON.stringify(Array.from(next, ([id, row]) => [id, ...row])));
    } catch {
      toast("El navegador no pudo guardar el cambio. Verifica el almacenamiento disponible.");
      return;
    }
    cachedKey = null;
    if (hide) chatComposer.clearRemovedReply(message.id);
    window.crmStages?.closePreview();
    renderCrm();
  }
  function placeholder(message) {
    const side = message.direction === "outbound" ? "outbound" : "inbound";
    const deleted = isDeleted(message);
    return `<div class="message-bubble ${side} message-hidden" data-thread-key="msg:${escapeHtml(message.id)}" data-content-key="${deleted ? "deleted" : "removed"}">
      <span>Mensaje eliminado</span>${deleted ? "" : '<button type="button" data-message-undo>Deshacer</button>'}</div>`;
  }
  function canRemove(message) {
    return Boolean(message?.id && message.conversationId && !isHidden(message) &&
      ["inbound","outbound"].includes(message.direction));
  }
  const attachments = m => Array.isArray(m.attachments) ? m.attachments : [];
  function bodyText(m) {
    const files = attachments(m);
    const text = String(m.text || "");
    if (files.length && (m.mediaTemplate || [131042,141006].includes(Number(m.deliveryError?.code)))) return "";
    if (/^\[(?:image|photo|video|audio|file|document|archivo|sticker|location|contacts?)(?:,\s*\w+)*\]$/i.test(text.trim())) {
      return files[0]?.caption || "";
    }
    return text || files[0]?.caption || "";
  }
  function canForward(m) {
    return canRemove(m) && m.type !== "reaction" && Boolean(attachments(m).length || bodyText(m).trim());
  }
  function current(s) {
    if (s !== session || s.role !== accessRole || getActiveView() !== "crm" || !accessRole || accessRole === "guest") return;
    if (s.team) return s.team.valid() && s.team;
    if (s.chat !== activeConversationId) return;
    if (s.picked && [...s.picked].some(i => !photoSource(s,s.photos[i]))) return;
    // A deletion can arrive while the picker is still open. Discard only
    // the withdrawn thumbnail if the selection itself is unaffected.
    if (s.tiles) for (const i of s.assets.keys()) {
      if (s.picked.has(i) || photoSource(s, s.photos[i])) continue;
      s.observer?.unobserve(s.tiles[i]);
      s.tiles[i].remove();
      releasePhoto(s,i);
    }
    return state.messages.find(m => m.id === s.id && m.conversationId === s.chat && canRemove(m));
  }
  function close() {
    if (session?.assets) stopGrid(session);
    dialog.classList.remove("photo-picker");
    session?.request?.abort();
    session?.search?.abort();
    clearTimeout(session?.timer);
    session = null;
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }
  const find = selector => dialog.querySelector(selector);
  function begin(m, title, content) {
    close();
    const s = session = { chat:m.conversationId, id:m.id, role:accessRole };
    if (!current(s)) { close(); return; }
    dialog.innerHTML = `<header><h2 id="messageToolTitle">${title}</h2>
      <button type="button" data-message-cancel aria-label="Cerrar">×</button></header>
      <div class="tool-excerpt" dir="auto"><span>${escapeHtml(messageActions.preview(m))}</span></div>${content}
      <div role="status" data-tool-status></div>`;
    dialog.showModal();
    return s;
  }
  function remove(m) {
    const s = begin(m, "¿Eliminar para mí?", `<p>Se ocultará para quienes usen este perfil en este navegador. El chat del cliente seguirá igual. Puedes deshacerlo aquí.</p>
      <footer><button type="button" data-message-cancel>Cancelar</button>
      <button type="button" data-remove-confirm>Eliminar para mí</button></footer>`);
    if (!s) return;
    find("[data-remove-confirm]").onclick = () => {
      const message = current(s);
      close();
      if (message) save(message, true);
    };
  }
  thread.addEventListener("click", event => {
    const button = event.target.closest("[data-message-undo]");
    if (!button) return;
    const id = button.closest("[data-thread-key]").dataset.threadKey.slice(4);
    const m = state.messages.find(row => row.id === id && row.conversationId === activeConversationId);
    if (m && !isDeleted(m) && !isRevoke(m) && isRemoved(id)) save(m, false);
  });
  window.addEventListener("storage", event => {
    if (event.key !== null && event.key !== key()) return;
    cachedKey = null;
    if (accessRole === "guest" || !accessRole) return;
    load();
    for (const id of removed.keys()) chatComposer.clearRemovedReply(id);
    if (session && !current(session)) close();
    window.reviewChatPicker?.sync();
    if (getActiveView() === "crm") {
      threadMedia.leave();
      window.crmStages?.closePreview();
      renderCrm();
    }
  });

  // Fetch private bytes only through the CRM, never by following an attachment URL.
  async function copyFile(m, index, signal) {
    const a = attachments(m)[index];
    const type = getAttachmentType(a);
    const name = mediaUrlFilename(a.filename || type, type).replace(/[\x00-\x1f\x7f]/g, "_");
    const filePath = encodeURIComponent(name);
    const path = m.channel === "whatsapp" && !a.storagePath && a.id
      ? `/api/media/whatsapp/${encodeURIComponent(a.id)}/${filePath}`
      : `/api/media/message/${encodeURIComponent(m.id)}/${index}/${filePath}`;
    const received = m.channel === "whatsapp" && !a.storagePath && /^\d{1,40}$/.test(a.id) &&
      m.direction === "inbound" && isPhoto(a);
    const blob = await apiBlob(path + (received ? "?photo=1" : ""), { signal });
    if (!blob.size || /^text\/html\b/i.test(blob.type)) throw new Error("Archivo no disponible");
    const mime = (blob.type && !/^application\/octet-stream/i.test(blob.type) ? blob.type : a.mimeType || blob.type).split(";")[0];
    const ext = { "image/png":"png", "image/webp":"webp", "image/gif":"gif", "audio/mpeg":"mp3",
      "audio/mp4":"m4a", "video/quicktime":"mov", "video/webm":"webm", "audio/webm":"webm" }[mime];
    return new File([blob], !a.filename && ext ? type + "." + ext : name, {type:mime});
  }
  function signature(m) {
    return JSON.stringify(attachments(m).map(a => [a.storagePath, a.id, a.filename, a.type, a.size]));
  }
  function identity(chat) {
    return [chat.id, chat.channel, chat.phone, chat.contactId].join("|");
  }
  const isPhoto = a => a && String(a.type).toLowerCase() !== "sticker" && getAttachmentType(a) === "image";
  function hasPhotos(m) {
    return canForward(m) && m.type !== "sticker" && attachments(m).some(isPhoto);
  }

  // Each tile points at one attachment, including when several photos belong
  // to a single message. Indices stay stable while older history is appended.
  function chatPhotos(chat) {
    const rows = history(chat).filter(hasPhotos).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return rows.flatMap(m => attachments(m).flatMap((a, index) => isPhoto(a)
      ? [{ id:m.id, at:m.at, index, key:signature(m), channel:m.channel }] : []));
  }

  function photoSource(s, photo) {
    if (s.team) return s.team.valid() && photo.file;
    const rows = history(s.chat);
    if (s.rows !== rows) {
      s.rows = rows;
      s.byId = new Map(rows.map(m => [m.id, m]));
    }
    const m = s.byId.get(photo.id);
    if (m && canForward(m) && m.channel === photo.channel && signature(m) === photo.key &&
        isPhoto(attachments(m)[photo.index])) return m;
  }

  function releasePhoto(s, i) {
    const asset = s.assets.get(i);
    if (!asset) return;
    s.assets.delete(i);
    asset.controller.abort();
    if (asset.url) URL.revokeObjectURL(asset.url);
  }

  function stopGrid(s, keepSelection = false) {
    s.observer?.disconnect();
    s.observer = null;
    s.tiles = null;
    for (const i of s.assets.keys()) {
      if (!keepSelection || !s.picked.has(i)) releasePhoto(s, i);
    }
  }

  // Use protected CRM reads. Team notes, sender names, URLs, provider
  // message IDs and reply context are never added to the outgoing draft.
  function photoAsset(s, i) {
    if (s.assets.has(i)) return s.assets.get(i);
    const photo = s.photos[i];
    const controller = new AbortController();
    const asset = { controller };
    s.assets.set(i, asset);
    asset.ready = (async () => {
      // Limit simultaneous full-resolution downloads and decodes on mobile.
      if (s.fetching < 4) s.fetching++;
      else await new Promise(resolve => s.queue.push(resolve));
      if (controller.signal.aborted) throw new Error("Carga cancelada");
      const source = photoSource(s, photo);
      if (!source) throw new Error("Foto no disponible");
      const { signal } = controller;
      let file;
      if (s.team) {
        const data = await apiBlob(`/api/team/files/${encodeURIComponent(photo.id)}`, {signal});
        if (data.size !== source.size) throw new Error("Archivo incompleto");
        file = new File([data], source.name, {type:source.type});
      } else {
        file = await copyFile(source, photo.index, signal);
      }
      if (signal.aborted || !file.size || !/^image\/[a-z0-9-]+$/.test(file.type)) throw new Error("Foto no disponible");
      asset.url = URL.createObjectURL(file);
      const check = new Image();
      check.src = asset.url;
      await check.decode();
      if (signal.aborted || !check.naturalWidth) throw new Error("Foto no disponible");
      return file;
    })().finally(() => {
      if (s.queue.length) s.queue.shift()();
      else s.fetching--;
    });
    return asset;
  }

  function previewTile(s, tile) {
    const i = Number(tile.dataset.photoPick);
    if (!tile.isConnected || !photoSource(s,s.photos[i])) {
      s.observer?.unobserve(tile);
      tile.remove();
      return;
    }
    const asset = photoAsset(s, i);
    const img = tile.querySelector("img");
    const active = () => session === s && tile.isConnected && s.assets.get(i) === asset;
    const failed = () => {
      if (!active()) return;
      releasePhoto(s, i);
      tile.dataset.failed = "";
      img.removeAttribute("src");
      tile.querySelector("small").textContent = "Reintentar";
    };
    delete tile.dataset.failed;
    tile.querySelector("small").textContent = "Cargando…";
    img.onerror = failed;
    asset.ready.then(() => {
      if (!active()) return;
      img.src = asset.url;
      tile.querySelector("small").textContent = "";
    }, failed);
  }

  function drawGrid(s) {
    s.search?.abort();
    clearTimeout(s.timer);
    stopGrid(s, true);
    dialog.classList.add("photo-picker");
    const older = !s.team && getConversationMessageState(s.chat).hasMore;
    dialog.innerHTML = `<header><h2 id="messageToolTitle">Seleccionar fotos</h2>
      <button type="button" data-message-cancel aria-label="Cancelar selección">×</button></header>
      <small>${s.team ? "Solo se copiarán las fotos. Las notas internas se quedan aquí." :
        "Toca las fotos en el orden en que quieres enviarlas. Puedes añadir comentarios después."}</small>
      <div class="photo-grid" role="group" aria-label="Fotos disponibles">
        ${s.photos.map((p,i) => `<button type="button" data-photo-pick="${i}" aria-pressed="false"
          aria-label="Foto ${i+1} · ${escapeHtml(new Date(p.at).toLocaleString("es-MX"))}">
          <img alt="" decoding="async"><small>Cargando…</small><b aria-hidden="true"></b></button>`).join("")}
        ${older ? '<button type="button" data-photos-older>Cargar mensajes anteriores</button>' : ""}
      </div>
      <div role="status" data-tool-status></div>
      <footer><span aria-live="polite" data-photo-count></span>
        <button type="button" data-photos-next>Reenviar</button></footer>`;
    const grid = find(".photo-grid");
    const next = find("[data-photos-next]");
    const tiles = s.tiles = [...grid.querySelectorAll("[data-photo-pick]")];
    const paint = () => {
      const order = new Map([...s.picked].map((i,j) => [i,j+1]));
      tiles.forEach((tile,i) => {
        tile.setAttribute("aria-pressed", String(order.has(i)));
        tile.querySelector("b").textContent = order.get(i) || "";
      });
      next.disabled = !s.picked.size;
      find("[data-photo-count]").textContent = s.picked.size === 1 ? "1 foto" : s.picked.size + " fotos";
    };
    grid.onclick = event => {
      const tile = event.target.closest("[data-photo-pick]");
      if (!tile) return;
      const i = Number(tile.dataset.photoPick);
      if (s.picked.has(i)) s.picked.delete(i);
      else if (tile.hasAttribute("data-failed")) return previewTile(s, tile);
      else s.picked.add(i);
      paint();
    };
    next.onclick = () => {
      if (!s.picked.size || session !== s) return;
      s.gridTop = grid.scrollTop;
      stopGrid(s, true);
      showDestinations(s);
    };
    if (older) find("[data-photos-older]").onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = "Cargando…";
      await loadConversationMessages(s.chat, {older:true});
      if (session !== s || !button.isConnected) return;
      const meta = getConversationMessageState(s.chat);
      if (meta.error) {
        button.disabled = false;
        button.textContent = "Reintentar";
        return;
      }
      const seen = new Set(s.photos.map(p => p.id));
      s.photos.push(...chatPhotos(s.chat).filter(p => !seen.has(p.id)));
      s.gridTop = grid.scrollTop;
      drawGrid(s);
    };
    paint();
    if (s.gridTop != null) grid.scrollTop = s.gridTop;
    else tiles[[...s.picked][0]]?.scrollIntoView({block:"center"});
    if (!("IntersectionObserver" in window)) return tiles.forEach(tile => previewTile(s,tile));
    s.observer = new IntersectionObserver((entries, observer) => {
      if (s.observer !== observer) return;
      for (const {target, isIntersecting} of entries) {
        const i = Number(target.dataset.photoPick);
        if (isIntersecting) previewTile(s,target);
        else if (!s.picked.has(i)) {
          releasePhoto(s,i);
          target.querySelector("img").removeAttribute("src");
        }
      }
    }, {root:grid,rootMargin:"125px 0px"});
    tiles.forEach(tile => s.observer.observe(tile));
  }

  function startGrid(s, photos, index) {
    if (!photos.length) return close();
    s.photos = photos;
    s.assets = new Map();
    s.queue = [];
    s.fetching = 0;
    s.picked = new Set(index >= 0 ? [index] : []);
    drawGrid(s);
  }

  function selectPhotos(m) {
    if (!hasPhotos(m)) return;
    const s = begin(m, "Seleccionar fotos", "");
    if (!s) return;
    const photos = chatPhotos(s.chat);
    startGrid(s, photos, photos.findIndex(p => p.id === m.id));
  }

  function teamPhotos(team) {
    if (!team.valid() || accessRole === "guest" || getActiveView() !== "crm") return;
    const photos = team.entries.filter(e => ["image/jpeg","image/png","image/webp"].includes(e.file?.type))
      .map(e => ({id:e.id, file:e.file, at:e.createdAt})).reverse();
    if (!photos.length) return;
    close();
    const s = session = {team, role:accessRole};
    dialog.showModal();
    startGrid(s, photos, -1);
  }

  // Use distinct names even for albums made entirely of "image.png" files.
  // The files keep their original bytes and do not carry internal filenames.
  async function selectedPhoto(s, i, order) {
    const asset = photoAsset(s, i);
    const file = await asset.ready;
    const subtype = file.type.slice(6);
    const ext = subtype === "jpeg" ? "jpg" : subtype === "x-png" ? "png" : subtype;
    return new File([file], "foto-" + (order + 1) + "." + ext, {type:file.type});
  }

  // A contact may be in the device's address book only. Prepare the files
  // before the click so the system picker opens inside the user's gesture.
  async function offerShare(s) {
    const button = find("[data-share-photos]");
    if (!button || !navigator.share || !navigator.canShare) return;
    const picks = [...s.picked];
    let files;
    try {
      files = await Promise.all(picks.map((i,j) => selectedPhoto(s,i,j)));
      if (session !== s || !button.isConnected || !navigator.canShare({files})) return;
    } catch { return; }
    button.hidden = false;
    button.onclick = async () => {
      if (s.sharing || s.request || session !== s) return;
      if (!current(s) || picks.some(i => !photoSource(s,s.photos[i]))) return close();
      s.sharing = button.disabled = true;
      try {
        await navigator.share({files});
        if (session === s) close();
      } catch (err) {
        if (session === s && err.name !== "AbortError") {
          find("[data-tool-status]").textContent = "No se pudo compartir. Prueba con menos fotos o elige un chat.";
        }
      } finally {
        s.sharing = button.disabled = false;
      }
    };
  }

  async function prepare(s, target) {
    const m = current(s);
    if (!m || (!s.picked && !canForward(m))) return close();
    if (s.request || s.sharing) return;
    const status = find("[data-tool-status]");
    const busy = "Ese chat ya tiene un borrador o un envío pendiente. Termínalo antes de reenviar.";
    if (!chatComposer.canForwardTo(target.id)) { status.textContent = busy; return; }
    const request = s.request = new AbortController();
    const summary = identity(target);
    const picks = s.picked && [...s.picked];
    const fileSet = picks ? null : signature(m), text = picks ? "" : bodyText(m);
    s.search?.abort();
    clearTimeout(s.timer);
    find("[data-forward-results]").inert = true;
    find("input").readOnly = true;
    status.textContent = "Preparando para " + getConversationDisplayName(target) + "…";
    try {
      const files = [];
      if (picks) {
        for (const i of picks) {
          try {
            files.push(await selectedPhoto(s, i, files.length));
          } catch (error) {
            releasePhoto(s, i);
            throw error;
          }
          if (request.signal.aborted) return;
        }
      } else {
        for (let i = 0; i < attachments(m).length; i++) {
          files.push(await copyFile(m, i, request.signal));
          if (request.signal.aborted) return;
        }
      }
      if (s !== session) return;
      const original = current(s);
      const recipient = state.conversations.find(row => row.id === target.id) || target;
      const valid = original && (picks ? picks.length && picks.every(i => photoSource(s, s.photos[i])) :
        canForward(original) && bodyText(original) === text && signature(original) === fileSet);
      if (!valid || identity(recipient) !== summary) {
        close();
        return toast("El mensaje o el destinatario cambió. Vuelve a elegirlo.");
      }
      if (!chatComposer.canForwardTo(target.id)) { status.textContent = busy; return; }
      close();
      if (s.team && !s.team.finish()) return;
      openTeamConversation(recipient);
      if (identity(getActiveConversation() || {}) !== summary || !chatComposer.prepareForward(target.id, {text,files})) {
        toast("No se pudo preparar el reenvío. Revisa el borrador.");
      }
    } catch {
      if (s === session) status.textContent = picks ? "No se pudieron recuperar todas las fotos. Revisa la selección o inténtalo de nuevo." :
        "No se pudo recuperar el archivo. Revisa el original y vuelve a intentarlo.";
    } finally {
      if (s === session) {
        s.request = null;
        find("[data-forward-results]").inert = false;
        find("input").readOnly = false;
        const more = find("[data-forward-more]");
        if (more) more.disabled = false;
      }
    }
  }

  function forward(m) {
    if (!canForward(m)) return;
    const s = begin(m, "Reenviar a", "");
    if (s) showDestinations(s);
  }

  function showDestinations(s) {
    const m = current(s);
    if (!m) return close();
    dialog.classList.remove("photo-picker");
    const count = s.picked?.size;
    const label = count === 1 ? "1 foto" : count + " fotos";
    dialog.innerHTML = `<header><h2 id="messageToolTitle">Reenviar a</h2>
      <button type="button" data-message-cancel aria-label="Cerrar">×</button></header>
      <div class="tool-excerpt">${count
        ? `<strong>${label}</strong><button type="button" data-photos-back>Cambiar selección</button>`
        : `<span dir="auto">${escapeHtml(messageActions.preview(m))}</span>${hasPhotos(m) ? '<button type="button" data-select-photos>Elegir más fotos</button>' : ''}`}</div>
      <input type="search" data-forward-search placeholder="Buscar por nombre o teléfono" aria-label="Buscar por nombre o teléfono" autocomplete="off" maxlength="100">
      <small>${count ? "Elige un contacto para revisar las fotos antes de enviarlas." : "Elige un chat para revisar el mensaje antes de enviarlo."}</small>
      <div data-forward-results></div>
      ${count ? '<button type="button" data-share-photos hidden>Compartir desde otra app</button>' : ""}
      <div role="status" data-tool-status></div>`;
    if (count) {
      find("[data-photos-back]").onclick = () => { if (!s.request && !s.sharing) drawGrid(s); };
      offerShare(s);
    } else if (hasPhotos(m)) find("[data-select-photos]").onclick = () => { if (!s.request) selectPhotos(m); };
    const input = find("input"), results = find("[data-forward-results]"), status = find("[data-tool-status]");
    let contacts, term, offset;
    const collect = (rows, limit = Infinity) => {
      for (const c of rows) {
        if (!c.id || !["whatsapp","messenger","instagram"].includes(c.channel) || contacts.has(c.id)) continue;
        const searchable = normalizeInboxSearch([getConversationDisplayName(c), c.name, c.phone, c.contactId, c.customName, c.whatsappProfileName, c.whatsappContactName].join(" "));
        if (term && !searchable.includes(term) && !(/^\d+$/.test(term) &&
          String(c.phone || "").replace(/\D/g,"").includes(term))) continue;
        contacts.set(c.id, c);
        if (contacts.size >= limit) break;
      }
    };
    function draw(more) {
      const previousTop = results.scrollTop;
      const ordered = [...contacts.values()].sort((a,b) => Number(b.id === s.chat) - Number(a.id === s.chat) ||
        Date.parse(b.lastAt || 0) - Date.parse(a.lastAt || 0));
      results.innerHTML = ordered.map(c => `<button type="button" data-forward-chat="${escapeHtml(c.id)}">
        ${renderConversationAvatar(c)}<span><strong dir="auto">${escapeHtml(getConversationDisplayName(c))}</strong>
        <small>${escapeHtml([getChannelLabel(c.channel),c.phone || c.contactId].filter(Boolean).join(" · "))}</small>
        ${c.id === s.chat ? '<small class="current-chat">Chat actual</small>' : ""}</span></button>`).join("") +
        (more ? '<button type="button" data-forward-more>Ver más contactos</button>' : "");
      results.scrollTop = offset > 100 ? previousTop : 0;
      status.textContent = !ordered.length ? "Sin coincidencias." : "";
    }
    // No stage or read filter: include synced contacts without previous messages.
    async function loadPage() {
      s.search?.abort();
      const search = s.search = new AbortController();
      const more = find("[data-forward-more]");
      if (more) more.disabled = true;
      if (!contacts.size || more) status.textContent = "Buscando…";
      try {
        const query = new URLSearchParams({channel:"all",q:term,offset,limit:100});
        const data = await api("/api/stages/chats?" + query, {signal:search.signal});
        if (s !== session || search.signal.aborted || !input.isConnected) return;
        offset += data.conversations.length;
        collect(data.conversations);
        draw(data.hasMore && data.conversations.length);
      } catch {
        if (s !== session || search.signal.aborted) return;
        if (more) more.disabled = false;
        status.textContent = "Solo se muestran los chats cargados. Intenta otra búsqueda.";
      }
    }
    results.onclick = event => {
      if (s.request) return;
      if (event.target.closest("[data-forward-more]")) return loadPage();
      const target = contacts.get(event.target.closest("[data-forward-chat]")?.dataset.forwardChat);
      if (target) prepare(s, target);
    };
    input.oninput = () => {
      s.search?.abort();
      clearTimeout(s.timer);
      const q = normalizeInboxSearch(input.value);
      term = /^[+\d ().-]+$/.test(q) ? q.replace(/\D/g,"") : q;
      contacts = new Map();
      offset = 0;
      collect(state.conversations, 100);
      draw(false);
      if (!contacts.size) status.textContent = "Buscando…";
      s.timer = setTimeout(loadPage, term ? 230 : 0);
    };
    input.oninput();
    input.focus({preventScroll:true});
  }
  dialog.addEventListener("click", event => { if (event.target.closest("[data-message-cancel]")) close(); });
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && (event.repeat || event.target.matches("input"))) event.preventDefault();
  });
  return { isRemoved, hasPhotos, selectPhotos, teamPhotos, isRevoke, isDeleted, isHidden, history, threadRows, lastText, placeholder, canRemove, canForward, copyFile, forward, remove, close };
})();
