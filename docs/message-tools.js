// These actions only change the local view and composer. Delivery is always
// handled by the usual channel-specific send flow after the user reviews it.
const messageTools = (() => {
  const dialog = document.createElement("dialog");
  dialog.id = "messageToolDialog";
  dialog.setAttribute("aria-labelledby", "messageToolTitle");
  document.body.append(dialog);
  const thread = document.getElementById("messageThread");
  const bar = document.getElementById("forwardBar");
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
  // Only a typed WhatsApp record can carry the provider placeholder.
  // A person may send either string as literal text. Never forward the
  // CRM instruction, including as a caption if the file arrived first.
  const legacyNotice = "Mensaje no disponible en el CRM. Pide al cliente que lo reenvíe como texto o archivo.";
  const isPlaceholder = text => !text || text === "[unsupported]" || text === legacyNotice;
  function whatsAppNotice(m, quoteChannel) {
    if (m?.type !== "unsupported" || (m.channel || quoteChannel) !== "whatsapp" || !isPlaceholder(m.text)) return "";
    switch (Number(m.unsupportedInfo?.code)) {
      case 131060: return "WhatsApp aún no entregó el contenido.";
      case 131051: return "Este tipo de mensaje no es compatible con el CRM.";
      default: return "El contenido de WhatsApp no está disponible en el CRM.";
    }
  }
  // The app echoes a separate album envelope with its own ID. It is
  // neither a sent text nor an image. Never group or discard by time.
  function isAlbumNotice(m) {
    return m?.type === "unsupported" && m.channel === "whatsapp" &&
      m.direction === "outbound" && m.sourceField === "smb_message_echoes" &&
      Number(m.unsupportedInfo?.code) === 131051 && m.unsupportedInfo.subtype === "album" &&
      isPlaceholder(m.text) && !m.attachments?.length;
  }
  // WhatsApp control records can survive in older pages or quote summaries.
  // Require the provider type. People can also send "[system]" as text.
  function isSystemEvent(m, quoteChannel) {
    return (m?.channel || quoteChannel) === "whatsapp" && ["system", "status"].includes(m?.type) &&
      !m.attachments?.length && (!m.text || m.text === "[" + m.type + "]") &&
      (!m.direction || ["inbound", "in", "system"].includes(m.direction));
  }
  const isProtocolEvent = (m, quoteChannel) => isRevoke(m, quoteChannel) || isAlbumNotice(m) || isSystemEvent(m, quoteChannel);
  const isDeleted = m => !!(m?.deleted || m?.status === "deleted" || m?.type === "deleted");
  const isHidden = m => isDeleted(m) || isProtocolEvent(m) || isRemoved(m.id);

  // The list and stage previews share this index. A history page or inbox
  // delta replaces the array, so the old index can be collected on logout.
  const histories = new WeakMap();
  function history(chatId, { includeSearch = false } = {}) {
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
    const live = index.get(chatId) || [];
    if (!includeSearch || typeof inboxSearch === "undefined") return live;
    return inboxSearch.withContext(chatId, live);
  }
  // A bubble opened from search can be outside the latest history page.
  // Only tools operating on the current thread should see those extra rows.
  const visibleRows = id => history(id, { includeSearch:true });
  // Match the history endpoint's (at, id) cursor even when older pages
  // arrive last or several album items share the same provider timestamp.
  function messageOrder(a, b) {
    return new Date(a.at || 0) - new Date(b.at || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  function threadRows(rows) {
    if (session && !current(session)) close();
    return rows.filter(m => {
      const event = isProtocolEvent(m);
      if (event || isDeleted(m)) chatComposer.clearRemovedReply(m.id);
      return !event;
    }).sort(messageOrder);
  }
  // The list and the stage preview can outlive their cached history page.
  // Keep only a confirmed ID per chat, scoped to the current session state.
  const systemSummaryIds = new WeakMap();
  function lastText(chat) {
    load();
    const rows = history(chat.id);
    const lastAt = Date.parse(chat.lastAt);
    const last = chat.lastMessageId ? rows.find(m => m.id === chat.lastMessageId)
      : rows.findLast(m => Date.parse(m.at) === lastAt);
    if (isAlbumNotice(last) && chat.lastMessageId) return "Álbum de WhatsApp";
    if (!chat.lastMessageId && chat.channel === "whatsapp" && isPlaceholder(chat.lastMessage) &&
        rows.some(m => isAlbumNotice(m) && Date.parse(m.at) === lastAt) &&
        !rows.some(m => !isAlbumNotice(m) && m.text === chat.lastMessage && Date.parse(m.at) === lastAt)) {
      return "Álbum de WhatsApp";
    }
    const marker = chat.channel === "whatsapp" && ["[system]", "[status]"].includes(chat.lastMessage);
    if (marker && chat.lastMessageId) {
      if (!systemSummaryIds.has(state)) systemSummaryIds.set(state, new Map());
      const ids = systemSummaryIds.get(state);
      if (isSystemEvent(last)) ids.set(chat.id, last.id);
      else if (last) ids.delete(chat.id);
      else if (ids.get(chat.id) === chat.lastMessageId) return "";
    }
    const systemSummary = marker && !chat.lastMessageId &&
      rows.some(m => isSystemEvent(m) && "[" + m.type + "]" === chat.lastMessage && Date.parse(m.at) === lastAt);
    if (isRevoke(last) || isSystemEvent(last) || systemSummary) {
      const previous = rows.reduce((best, m) => !isProtocolEvent(m) && Date.parse(m.at) <= Date.parse(last.at) &&
        (!best || Date.parse(m.at) >= Date.parse(best.at)) ? m : best, null);
      if (!previous) return "";
      return isHidden(previous) ? "Mensaje eliminado" : whatsAppNotice(previous) ? messageActions.preview(previous)
        : previous.text || messageActions.preview(previous);
    }
    if (isDeleted(last)) return "Mensaje eliminado";
    const at = latest.get(chat.id);
    const id = chat.lastMessageId || last?.id;
    if (at && at === lastAt && (!id || removed.has(id))) return "Mensaje eliminado";
    // A summary can lag behind the message update. Never guess which
    // message was last in a same-second batch without an explicit ID.
    const laggingNotice=chat.lastMessageId && last?.direction==="inbound" &&
      chat.lastMessage==="WhatsApp aún no entregó el contenido.";
    if (last?.channel === "whatsapp" && chat.channel === "whatsapp" && (isPlaceholder(chat.lastMessage) || laggingNotice) && Date.parse(last.at) === lastAt &&
        (chat.lastMessageId || !rows.some(row => row !== last && Date.parse(row.at) === lastAt))) {
      if (isRemoved(last.id)) return "Mensaje eliminado";
      if (whatsAppNotice(last) && last.waLeadCopy) return "Copia del anuncio · "+last.waLeadCopy;
      return whatsAppNotice(last) ? messageActions.preview(last) : last.text || messageActions.preview(last);
    }
    return chat.lastMessage;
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
    const text = whatsAppNotice(m) ? "" : String(m.text || "");
    if (files.length && (m.mediaTemplate || [131042,141006].includes(Number(m.deliveryError?.code)))) return "";
    if (/^\[(?:image|photo|video|audio|file|document|archivo|sticker|location|contacts?)(?:,\s*\w+)*\]$/i.test(text.trim())) {
      return files[0]?.caption || "";
    }
    return text || files[0]?.caption || "";
  }
  function canForward(m) {
    return canRemove(m) && !m.shippingFlow && m.type !== "reaction" && Boolean(attachments(m).length || bodyText(m).trim());
  }
  function current(s) {
    if (s !== session || s.role !== accessRole || getActiveView() !== "crm" || !accessRole || accessRole === "guest") return;
    if (s.team) return s.team.valid() && s.team;
    if (s.chat !== activeConversationId) return;
    if (s.inline) {
      for (const item of s.inline.values()) {
        const row = sourceRow(s, item);
        if (!row || bodyText(row) !== item.body) return;
      }
      return s;
    }
    if (s.picked && [...s.picked].some(i => !photoSource(s,s.photos[i]))) return;
    // A deletion can arrive while the picker is still open. Discard only
    // the withdrawn thumbnail if the selection itself is unaffected.
    if (s.tiles) for (const i of s.assets.keys()) {
      if (s.picked.has(i) || photoSource(s, s.photos[i])) continue;
      s.observer?.unobserve(s.tiles[i]);
      s.tiles[i].remove();
      releasePhoto(s,i);
    }
    const row = visibleRows(s.chat).find(m => m.id === s.id && canRemove(m));
    if (s.withdraw && (!row || s.withdraw !== withdrawalKey(row, getActiveConversation()))) return;
    return row;
  }
  function close() {
    if (session?.inline) endSelection();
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
  // Cloud API has no unsend operation. Opening a chat must never change
  // local visibility. Only a verified revoke can withdraw the original.
  function waNumber(value) {
    const phone = String(value || "");
    if (!/^\+?[1-9]\d{6,14}$/.test(phone)) return "";
    return phone.replace(/^\+/, "").replace(/^521(\d{10})$/, "52$1");
  }
  function withdrawalPhone(m, chat) {
    if (!canRemove(m) || m.channel !== "whatsapp" || chat?.channel !== "whatsapp" ||
        m.direction !== "outbound" || m.conversationId !== chat.id || !/^wamid\.\S{1,506}$/.test(m.id) ||
        !["sent", "delivered", "read"].includes(m.status) || m.revoked || m.hidden ||
        ["reaction", "unsupported", "system", "status", "protocol", "edit"].includes(m.type)) return "";
    const age = Date.now() - Date.parse(m.at);
    if (!(age >= 0 && age < 2 * 86400000)) return "";
    const phone = waNumber(m.to);
    if (!phone || chat.id !== "whatsapp_" + phone || waNumber(chat.phone || chat.contactId) !== phone ||
        (chat.contactId && waNumber(chat.contactId) !== phone)) return "";
    return phone;
  }
  function withdrawalKey(m, chat) {
    const phone = withdrawalPhone(m, chat);
    return phone && JSON.stringify([phone, m.from, m.at, m.type, m.text, signature(m)]);
  }
  function removeEveryone(m, bubble) {
    const chat = getActiveConversation();
    const phone = withdrawalPhone(m, chat);
    if (!phone) return toast("Revisa si WhatsApp Business todavía permite eliminar este mensaje.");
    const stamp = new Date(m.at).toLocaleString("es-MX", {
      day:"numeric", month:"short", hour:"2-digit", minute:"2-digit", second:"2-digit"
    });
    const destination = phone.replace(/^52(\d{10})$/, "521$1");
    const s = begin(m, "Eliminar para todos", `<div class="withdraw-contact">
        <strong dir="auto">${escapeHtml(getConversationDisplayName(chat))}</strong>
        <small><bdi>+${phone}</bdi> · ${escapeHtml(stamp)}</small>
      </div>
      <p>WhatsApp exige confirmar el borrado en la app. En la cuenta de Bormex, selecciona este mensaje y elige <strong>Eliminar → Eliminar para todos</strong>.</p>
      <div class="withdraw-links">
        <a href="whatsapp://send?phone=${destination}" data-native-whatsapp rel="noreferrer">Abrir la app</a>
        <button type="button" data-copy-phone>Copiar número</button>
      </div>
      <small>Si la app no está instalada aquí, busca el número en WhatsApp Business en el celular. Tienes dos días desde el envío.</small>
      <footer><button type="button" data-message-cancel>Cerrar</button>
      <button type="button" data-check-withdrawal>Comprobar borrado</button></footer>`);
    if (!s) return;
    s.withdraw = withdrawalKey(m, chat);
    if (!s.withdraw || !current(s)) return close();
    // Two photos can share the exact same timestamp. Reuse the visible
    // image without downloading it again or passing its URL to WhatsApp.
    const photo = bubble?.querySelector("img[data-media-preview]");
    if (photo?.naturalWidth && photo.naturalHeight) {
      const thumb = document.createElement("canvas");
      const scale = Math.min(1, 160 / Math.max(photo.naturalWidth, photo.naturalHeight));
      thumb.width = Math.max(1, Math.round(photo.naturalWidth * scale));
      thumb.height = Math.max(1, Math.round(photo.naturalHeight * scale));
      thumb.getContext("2d")?.drawImage(photo, 0, 0, thumb.width, thumb.height);
      find(".tool-excerpt").prepend(thumb);
    }
    // Only the operator can launch the native app. Never fall back to
    // a web page, prefill a draft or assume that opening the app worked.
    const status = find("[data-tool-status]");
    const valid = () => {
      if (current(s)) return true;
      if (session === s) close();
      return false;
    };
    find("[data-native-whatsapp]").onclick = event => {
      if (!valid()) event.preventDefault();
    };
    find("[data-copy-phone]").onclick = async () => {
      if (!valid()) return;
      try {
        await navigator.clipboard.writeText("+" + phone);
        if (valid()) status.textContent = "Número copiado.";
      } catch {
        if (valid()) status.textContent = "Selecciona y copia el número que aparece arriba.";
      }
    };
    const check = find("[data-check-withdrawal]");
    check.onclick = async () => {
      if (!valid() || check.disabled) return;
      check.disabled = true;
      status.textContent = "Consultando el historial del CRM…";
      s.request = new AbortController();
      try {
        // An old search result may be outside the newest 200 records.
        // Seek directly to its timestamp, following same-second ties only.
        const params = new URLSearchParams({limit:"40",before:new Date(Date.parse(m.at)+1).toISOString()});
        const cursors = new Set();
        while (valid()) {
          const page = await api(`/api/conversations/${encodeURIComponent(s.chat)}/messages?${params}`,
            {cache:"no-store", signal:s.request.signal});
          if (!valid()) return;
          if (page.conversationId !== s.chat || !Array.isArray(page.messages)) throw new Error();
          const row = page.messages.find(x => x.id === s.id);
          if (row) {
            if (row.conversationId !== s.chat || row.channel !== "whatsapp" ||
                row.direction !== "outbound" || row.at !== m.at) throw new Error();
            if (row.deleted === true && row.status === "deleted" && row.type === "deleted") {
              state.messages = mergeRemoteRows(state.messages, [row], ["at"]);
              close();
              renderCrm();
              toast("WhatsApp confirmó el retiro del mensaje.");
            } else {
              status.textContent = "El CRM aún no recibió la confirmación de WhatsApp.";
            }
            return;
          }
          if (!page.hasMore || page.nextBefore !== m.at || !page.nextBeforeId ||
              cursors.has(page.nextBeforeId)) throw new Error();
          cursors.add(page.nextBeforeId);
          params.set("before", page.nextBefore);
          params.set("beforeId", page.nextBeforeId);
        }
      } catch {
        if (valid()) status.textContent = "No se pudo consultar el historial. Inténtalo de nuevo.";
      } finally {
        check.disabled = false;
        s.request = null;
      }
    };
  }
  thread.addEventListener("click", event => {
    const button = event.target.closest("[data-message-undo]");
    if (!button) return;
    const id = button.closest("[data-thread-key]").dataset.threadKey.slice(4);
    const m = visibleRows(activeConversationId).find(row => row.id === id);
    if (m && !isDeleted(m) && !isProtocolEvent(m) && isRemoved(id)) save(m, false);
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
    const rows = visibleRows(chat).filter(hasPhotos).sort((a,b) => messageOrder(b,a));
    return rows.flatMap(m => attachments(m).flatMap((a, index) => isPhoto(a)
      ? [{ id:m.id, at:m.at, index, key:signature(m), channel:m.channel }] : []));
  }

  function sourceRow(s, item) {
    const rows = visibleRows(s.chat);
    if (s.rows !== rows) {
      s.rows = rows;
      s.byId = new Map(rows.map(m => [m.id, m]));
    }
    const m = s.byId.get(item.id);
    if (m && canForward(m) && m.channel === item.channel && signature(m) === item.key) return m;
  }

  function photoSource(s, photo) {
    if (s.team) return s.team.valid() && photo.file;
    const m = sourceRow(s, photo);
    if (m && isPhoto(attachments(m)[photo.index])) return m;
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

  // Save identifiers and the revision seen at click time. Never rely on the
  // visual row number; older history and incoming messages can both move it.
  const partKey = (id, index) => index + ":" + id;
  function toggleParts(s, m, only) {
    const files = attachments(m);
    const indices = only != null ? [only] : files.length ? files.map((_, i) => i) : [-1];
    const remove = indices.every(i => s.inline.has(partKey(m.id, i)));
    for (const index of indices) {
      const key = partKey(m.id, index);
      if (remove) s.inline.delete(key);
      else if (!s.inline.has(key)) s.inline.set(key, {
        id:m.id, channel:m.channel, index, key:signature(m), body:bodyText(m),
        photo:!!isPhoto(files[index]) && m.type !== "sticker",
      });
    }
  }

  function selectionLabel(s) {
    const n = s.inline?.size ?? s.picked.size;
    if (!n) return "Sin selección";
    if (!s.inline || [...s.inline.values()].every(p => p.photo)) return n === 1 ? "1 foto" : n + " fotos";
    return n === 1 ? "1 elemento" : n + " elementos";
  }

  function mark(parent, attribute, label, checked, order) {
    let button = parent.querySelector("[" + attribute + "]");
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.setAttribute(attribute, "");
      button.setAttribute("role", "checkbox");
      button.setAttribute("aria-label", label);
      parent.append(button);
    }
    button.setAttribute("aria-checked", String(checked));
    button.textContent = order || (checked === "mixed" ? "−" : checked ? "✓" : "");
  }

  function syncForward() {
    const s = session;
    if (!s?.inline) return;
    if (!current(s)) return close();
    const order = new Map([...s.inline.keys()].map((key,i) => [key,i+1]));
    const rows = new Map(visibleRows(s.chat).map(m => [m.id, m]));
    for (const bubble of thread.querySelectorAll(".message-bubble")) {
      const id = bubble.dataset.threadKey.slice(4);
      const m = rows.get(id);
      if (!canForward(m)) {
        clearMarks(bubble);
        continue;
      }
      const count = attachments(m).length;
      const position = order.get(partKey(id, count ? 0 : -1));
      let checked = !!position;
      if (count > 1) {
        let selected = 0;
        for (const part of bubble.querySelectorAll("[data-album-index]")) {
          const index = Number(part.dataset.albumIndex);
          const value = order.get(partKey(id, index));
          if (value) selected++;
          mark(part, "data-forward-part", "Seleccionar archivo " + (index+1) + " de " + count, !!value, value);
        }
        checked = selected === count ? true : selected ? "mixed" : false;
      }
      const label = count > 1 ? "Seleccionar los " + count + " archivos" : "Seleccionar " + messageActions.preview(m).slice(0,90);
      mark(bubble, "data-forward-pick", label, checked, count > 1 ? "" : position);
      bubble.classList.add("can-pick");
      bubble.classList.toggle("is-picked", !!checked);
    }
    bar.querySelector("[data-forward-count]").textContent = selectionLabel(s);
    bar.querySelector("[data-forward-next]").disabled = !s.inline.size;
  }

  function clearMarks(bubble) {
    bubble.querySelectorAll("[data-forward-pick],[data-forward-part]").forEach(el => el.remove());
    bubble.classList.remove("can-pick", "is-picked");
  }

  function endSelection() {
    bar.hidden = true;
    thread.classList.remove("is-forwarding");
    thread.querySelectorAll(".can-pick").forEach(clearMarks);
  }

  function forward(m) {
    if (!canForward(m) || thread.dataset.conversationId !== m.conversationId) return;
    close();
    const s = session = {chat:m.conversationId, role:accessRole, inline:new Map()};
    toggleParts(s, m);
    if (!current(s)) return close();
    const anchor = [...thread.children].find(el => el.dataset.threadKey === "msg:" + m.id);
    const top = anchor?.getBoundingClientRect().top;
    thread.classList.add("is-forwarding");
    bar.hidden = false;
    syncForward();
    if (anchor) {
      thread.scrollTop += anchor.getBoundingClientRect().top - top;
      anchor.querySelector("[data-forward-pick]")?.focus({preventScroll:true});
    }
  }

  thread.addEventListener("pointerdown", event => {
    if (session?.inline && event.target.closest(".message-bubble")) event.stopImmediatePropagation();
  }, true);
  thread.addEventListener("click", event => {
    const s = session;
    if (!s?.inline || dialog.open) return;
    const bubble = event.target.closest(".message-bubble");
    if (!bubble) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!current(s)) return close();
    const m = visibleRows(s.chat).find(row => row.id === bubble.dataset.threadKey.slice(4));
    if (!canForward(m)) return;
    const part = event.target.closest("[data-album-index]");
    toggleParts(s, m, part ? Number(part.dataset.albumIndex) : null);
    syncForward();
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !session?.inline || dialog.open || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    close();
  });
  bar.addEventListener("click", event => {
    const s = session;
    if (!s?.inline || dialog.open) return;
    if (event.target.closest("[data-forward-cancel]")) return close();
    if (!event.target.closest("[data-forward-next]") || !s.inline.size) return;
    s.photos = [...s.inline.values()];
    s.picked = s.photos.every(p => p.photo) ? new Set(s.photos.keys()) : null;
    // A previous set of previews may still be unwinding after going back.
    s.assets ??= new Map();
    s.queue ??= [];
    s.fetching ??= 0;
    showDestinations(s);
  });

  function changeSelection(s) {
    if (s.request || s.sharing) return;
    clearTimeout(s.timer);
    s.search?.abort();
    if (!s.inline) return drawGrid(s);
    stopGrid(s);
    dialog.close();
    dialog.replaceChildren();
    syncForward();
  }

  async function selectionDraft(s, signal) {
    const entries = [];
    const indices = s.picked || s.photos.keys();
    for (const i of indices) {
      const item = s.photos[i];
      if (s.picked || item.photo) {
        try {
          const file = await selectedPhoto(s, i, entries.length);
          // Only an explicit single-message forward includes its own caption.
          // Gallery selections, batches and internal team photos stay file-only.
          const row = !s.team && s.inline?.size === 1 && item.body && sourceRow(s, item);
          entries.push(row && attachments(row).length === 1 ? {file, text:item.body} : {file});
        } catch (error) {
          releasePhoto(s, i);
          throw error;
        }
      } else if (item.index === -1) {
        entries.push({text:item.body});
      } else {
        const m = sourceRow(s, item);
        if (!m) throw new Error("Archivo no disponible");
        const file = await copyFile(m, item.index, signal);
        entries.push({file, text:attachments(m).length === 1 ? item.body : ""});
      }
      if (signal.aborted) return;
    }
    if (entries.length === 1) return {text:entries[0].text || "", files:entries[0].file ? [entries[0].file] : []};
    if (entries.every(entry => entry.file && !entry.text)) return {text:"", files:entries.map(entry => entry.file)};
    return {entries};
  }

  async function prepare(s, target) {
    if (!current(s) || !(s.picked?.size || s.inline?.size)) return close();
    if (s.request || s.sharing) return;
    const status = find("[data-tool-status]");
    const busy = "Ese chat ya tiene un borrador o un envío pendiente. Termínalo antes de reenviar.";
    if (!chatComposer.canForwardTo(target.id)) { status.textContent = busy; return; }
    const request = s.request = new AbortController();
    const summary = identity(target);
    s.search?.abort();
    clearTimeout(s.timer);
    find("[data-forward-results]").inert = true;
    find("input").readOnly = true;
    find("[data-forward-stage]").disabled = true;
    status.textContent = "Preparando para " + getConversationDisplayName(target) + "…";
    try {
      const content = await selectionDraft(s, request.signal);
      if (s !== session || request.signal.aborted) return;
      const recipient = state.conversations.find(row => row.id === target.id) || target;
      if (!current(s) || identity(recipient) !== summary) {
        close();
        return toast("El mensaje o el destinatario cambió. Vuelve a elegirlo.");
      }
      if (!chatComposer.canForwardTo(target.id)) { status.textContent = busy; return; }
      close();
      if (s.team && !s.team.finish()) return;
      openTeamConversation(recipient);
      if (identity(getActiveConversation() || {}) !== summary || !chatComposer.prepareForward(target.id, content)) {
        toast("No se pudo preparar el reenvío. Revisa el borrador.");
      }
    } catch {
      if (s === session) status.textContent = "No se pudieron recuperar todos los archivos. Revisa la selección o inténtalo de nuevo.";
    } finally {
      if (s === session) {
        s.request = null;
        find("[data-forward-results]").inert = false;
        find("input").readOnly = false;
        find("[data-forward-stage]").disabled = false;
        const more = find("[data-forward-more]");
        if (more) more.disabled = false;
      }
    }
  }

  function contactMatches(c, term) {
    if (!c.id || !["whatsapp","messenger","instagram"].includes(c.channel)) return false;
    if (!term) return true;
    const names = [getConversationDisplayName(c), c.name, c.phone, c.contactId, c.customName, c.whatsappProfileName, c.whatsappContactName];
    return normalizeInboxSearch(names.join(" ")).includes(term) ||
      (/^\d+$/.test(term) && String(c.phone || "").replace(/\D/g,"").includes(term));
  }

  function orderContacts(contacts, recent) {
    const stamp = c => Date.parse(c.lastAt) || 0;
    const rows = [...contacts.values()].filter(c => !recent ||
      (stamp(c) && (c.lastMessage || c.lastMessageId || c.lastDirection)));
    rows.sort((a,b) => stamp(b) - stamp(a));
    return recent ? rows.slice(0,10) : rows;
  }

  function showDestinations(s) {
    if (!current(s)) return close();
    dialog.classList.remove("photo-picker");
    const stages = window.crmStages?.options() || [];
    dialog.innerHTML = `<header><h2 id="messageToolTitle">Reenviar a</h2>
      <button type="button" data-message-cancel aria-label="Cerrar">×</button></header>
      <div class="tool-excerpt"><strong>${selectionLabel(s)}</strong><button type="button" data-photos-back>Cambiar selección</button></div>
      <div class="forward-filters">
        <input type="search" data-forward-search placeholder="Nombre o número" aria-label="Buscar por nombre o número" autocomplete="off" maxlength="100">
        <select data-forward-stage aria-label="Filtrar por estatus">
          <option value="">Todos los estatus</option>
          ${stages.map(stage => `<option value="${escapeHtml(stage.id)}">${escapeHtml(stage.name)}</option>`).join("")}
        </select>
      </div>
      <small data-forward-heading></small>
      <div data-forward-results></div>
      ${s.picked ? '<button type="button" data-share-photos hidden>Compartir desde otra app</button>' : ""}
      <div role="status" data-tool-status></div>`;
    if (!dialog.open) dialog.showModal();
    find("[data-photos-back]").onclick = () => changeSelection(s);
    if (s.picked) offerShare(s);
    const input = find("input"), stage = find("[data-forward-stage]");
    const results = find("[data-forward-results]"), status = find("[data-tool-status]");
    let contacts, term, offset, recent;
    const collect = (rows, local) => {
      for (const c of rows) {
        if (local && stage.value && window.crmStages.stageIdFor(c.id) !== stage.value) continue;
        if (!contactMatches(c, term)) continue;
        const known = contacts.get(c.id);
        if (!known || (Date.parse(c.lastAt) || 0) >= (Date.parse(known.lastAt) || 0)) contacts.set(c.id,c);
        if (local && !recent && contacts.size >= 100) break;
      }
    };
    function draw(more, append = false) {
      const previousTop = results.scrollTop;
      const ordered = orderContacts(contacts, recent);
      find("[data-forward-heading]").textContent = recent ? "Chats recientes" : term ? "Resultados" : "Contactos";
      results.innerHTML = ordered.map(c => `<button type="button" data-forward-chat="${escapeHtml(c.id)}">
        ${renderConversationAvatar(c)}<span><strong dir="auto">${escapeHtml(getConversationDisplayName(c))}</strong>
        <small>${escapeHtml([getChannelLabel(c.channel),c.phone || c.contactId].filter(Boolean).join(" · "))}</small>
        ${c.id === s.chat ? '<small class="current-chat">Chat actual</small>' : ""}</span></button>`).join("") +
        (more ? '<button type="button" data-forward-more>Ver más contactos</button>' : "");
      results.scrollTop = append ? previousTop : 0;
      status.textContent = !ordered.length ? "Sin coincidencias." : "";
    }
    // The first screen always spans all stages and channels. A subsequent
    // page can also include synced contacts with no messages of their own.
    async function loadPage() {
      s.search?.abort();
      const search = s.search = new AbortController();
      const more = find("[data-forward-more]");
      if (more) more.disabled = true;
      if (!contacts.size || more) status.textContent = "Buscando…";
      try {
        const query = new URLSearchParams({channel:"all",q:term,offset,limit:recent && !more ? 10 : 100});
        if (stage.value) query.set("stageId", stage.value);
        const data = await api("/api/stages/chats?" + query, {signal:search.signal});
        if (s !== session || search.signal.aborted || !input.isConnected) return;
        offset += data.conversations.length;
        if (more) recent = false;
        if (!more && !recent) contacts.clear();
        collect(data.conversations, false);
        const hasMore = data.hasMore && data.conversations.length > 0;
        draw(hasMore || (recent && contacts.size > orderContacts(contacts,true).length), !!more);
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
    input.oninput = stage.onchange = () => {
      s.search?.abort();
      clearTimeout(s.timer);
      const q = normalizeInboxSearch(input.value);
      term = /^[+\d ().-]+$/.test(q) ? q.replace(/\D/g,"") : q;
      contacts = new Map();
      offset = 0;
      recent = !term && !stage.value;
      collect(state.conversations, true);
      // The local inbox can contain thousands of chats. Do not render all of
      // them when the user expands the first ten into the next page.
      if (recent) contacts = new Map(orderContacts(contacts,true).map(c => [c.id,c]));
      draw(false);
      if (!contacts.size) status.textContent = "Buscando…";
      s.timer = setTimeout(loadPage, term ? 230 : 0);
    };
    input.oninput();
    if (window.matchMedia("(pointer:fine)").matches) input.focus({preventScroll:true});
  }
  dialog.addEventListener("click", event => { if (event.target.closest("[data-message-cancel]")) close(); });
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && (event.repeat || event.target.matches("input"))) event.preventDefault();
  });
  return { isRemoved, whatsAppNotice, isAlbumNotice, hasPhotos, selectPhotos, teamPhotos, isRevoke, isProtocolEvent, isDeleted, isHidden, history, threadRows, lastText, placeholder, canRemove, canForward, copyFile, forward, syncForward, remove, withdrawalPhone, removeEveryone, close };
})();
