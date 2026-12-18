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
    if (s !== session || s.chat !== activeConversationId || s.role !== accessRole || getActiveView() !== "crm") return;
    return state.messages.find(m => m.id === s.id && m.conversationId === s.chat && canRemove(m));
  }
  function close() {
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
    const blob = await apiBlob(path, { signal });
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
  async function prepare(s, target) {
    const m = current(s);
    if (!m || !canForward(m)) return close();
    if (s.request) return;
    const status = find("[data-tool-status]");
    const busy = "Ese chat ya tiene un borrador o un envío pendiente. Termínalo antes de reenviar.";
    if (!chatComposer.canForwardTo(target.id)) { status.textContent = busy; return; }
    const request = s.request = new AbortController();
    const summary = identity(target), fileSet = signature(m), text = bodyText(m);
    s.search?.abort();
    clearTimeout(s.timer);
    find("[data-forward-results]").inert = true;
    find("input").readOnly = true;
    status.textContent = "Preparando para " + getConversationDisplayName(target) + "…";
    try {
      const files = [];
      for (let i = 0; i < attachments(m).length; i++) {
        files.push(await copyFile(m, i, request.signal));
        if (request.signal.aborted) return;
      }
      if (s !== session) return;
      const original = current(s);
      const recipient = state.conversations.find(row => row.id === target.id) || target;
      if (!original || !canForward(original) || bodyText(original) !== text ||
          signature(original) !== fileSet || identity(recipient) !== summary) {
        close();
        return toast("El mensaje o el destinatario cambió. Vuelve a elegirlo.");
      }
      if (!chatComposer.canForwardTo(target.id)) { status.textContent = busy; return; }
      const content = { text, files };
      close();
      openTeamConversation(recipient);
      if (identity(getActiveConversation() || {}) !== summary || !chatComposer.prepareForward(target.id, content)) return toast("No se pudo preparar el reenvío. Revisa el borrador.");
    } catch {
      if (s === session) status.textContent = "No se pudo recuperar el archivo. Revisa el original y vuelve a intentarlo.";
    } finally {
      if (s === session) {
        s.request = null;
        find("[data-forward-results]").inert = false;
        find("input").readOnly = false;
      }
    }
  }

  function forward(m) {
    if (!canForward(m)) return;
    const s = begin(m, "Reenviar a", `<input type="search" data-forward-search placeholder="Buscar por nombre o teléfono" aria-label="Buscar por nombre o teléfono" autocomplete="off" maxlength="100">
      <small>Elige un chat para revisar el mensaje antes de enviarlo.</small>
      <div data-forward-results></div>`);
    if (!s) return;
    const input = find("input"), results = find("[data-forward-results]"), status = find("[data-tool-status]");
    const draw = (query, extra = []) => {
      const rows = new Map();
      for (const c of [...state.conversations, ...extra]) {
        if (!c.id || !["whatsapp","messenger","instagram"].includes(c.channel) || rows.has(c.id)) continue;
        const searchable = normalizeInboxSearch([getConversationDisplayName(c), c.name, c.phone, c.contactId, c.customName, c.whatsappProfileName, c.whatsappContactName].join(" "));
        if (query && !searchable.includes(query) && !(/^[+\d ()-]+$/.test(query) && query.replace(/\D/g,"") &&
          String(c.phone || "").replace(/\D/g,"").includes(query.replace(/\D/g,"")))) continue;
        rows.set(c.id, c);
      }
      const ordered = [...rows.values()].sort((a,b) => Number(b.id === s.chat) - Number(a.id === s.chat) ||
        Date.parse(b.lastAt || 0) - Date.parse(a.lastAt || 0)).slice(0,100);
      results.innerHTML = ordered.map(c => `<button type="button" data-forward-chat="${escapeHtml(c.id)}">
        ${renderConversationAvatar(c)}<span><strong dir="auto">${escapeHtml(getConversationDisplayName(c))}</strong>
        <small>${escapeHtml([getChannelLabel(c.channel),c.phone || c.contactId].filter(Boolean).join(" · "))}</small>
        ${c.id === s.chat ? '<small class="current-chat">Chat actual</small>' : ""}</span></button>`).join("");
      results.scrollTop = 0;
      results.onclick = event => {
        const target = rows.get(event.target.closest("[data-forward-chat]")?.dataset.forwardChat);
        if (target) prepare(s, target);
      };
      status.textContent = !ordered.length ? "Sin coincidencias." : rows.size > 100 ? "Escribe para buscar entre todos tus contactos." : "";
    };
    input.oninput = () => {
      s.search?.abort();
      clearTimeout(s.timer);
      const query = normalizeInboxSearch(input.value);
      draw(query);
      if (query.length < 2) return;
      const search = s.search = new AbortController();
      if (!results.children.length) status.textContent = "Buscando…";
      s.timer = setTimeout(async () => {
        try {
          const term = /^[+\d ()-]+$/.test(query) ? query.replace(/\D/g,"") : query;
          const data = await api("/api/conversations/search?query=" + encodeURIComponent(term) + "&limit=100", {signal:search.signal});
          if (s === session && !search.signal.aborted) draw(query, data.conversations);
        } catch {
          if (s === session && !search.signal.aborted) status.textContent = "Sólo se muestran los chats cargados. Intenta otra búsqueda.";
        }
      }, 280);
    };
    draw("");
    input.focus({preventScroll:true});
  }
  dialog.addEventListener("click", event => { if (event.target.closest("[data-message-cancel]")) close(); });
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && (event.repeat || event.target.matches("input"))) event.preventDefault();
  });
  return { isRemoved, isRevoke, isDeleted, isHidden, history, threadRows, lastText, placeholder, canRemove, canForward, forward, remove, close };
})();
