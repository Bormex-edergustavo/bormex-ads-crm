// Each submission owns a fixed recipient and an ordered list. Never retry /messages in
// the background. Only an explicit rejection or a failed upload is safe to retry.
async function sendReplyBatch(draft, { upload, send, progress, accepted }) {
  const { id, channel, phone, contactId, name, customName } = draft.conversation;
  const recipient = {
    channel, conversationId: id, to: channel === "whatsapp" ? phone : contactId,
    phone, contactId, name, customName: customName || "",
  };
  const total = draft.items.length;
  if (draft.sending || draft.disposed || draft.uncertain || (!total && !draft.text.trim()) ||
      draft.items.some(item => !item.prepared || item.error)) return;
  const reply = draft.reply;
  if (reply && (reply.channel !== channel || reply.conversationId !== id || !reply.id)) {
    throw new Error("La cita no pertenece a esta conversación. Selecciona otro mensaje.");
  }
  const post = async (text, item, consume) => {
    const media = item?.uploaded;
    let delta, receipt;
    try {
      delta = await send({
        ...recipient, text,
        ...(reply && !draft.accepted ? { replyToId: reply.id } : {}),
        ...(media ? {
          mediaType: media.type || item.type, mediaId: media.mediaId || "",
          mediaFilename: media.filename || item.prepared.name, mediaMimeType: media.mimeType || item.prepared.type,
          mediaStoragePath: media.storagePath || "", ...(item.voice ? { voice: true } : {}),
          ...(item.shareLink ? { shareLink: true } : {}),
        } : {}),
      });
      receipt = delta?.messages?.find(row => row.id && row.conversationId === id && row.direction !== "inbound");
      if (!receipt) throw new Error("Falta la confirmación del canal.");
    } catch (error) {
      const rejected = error.uncertain === false ||
        (error.uncertain !== true && error.status >= 400 && error.status < 500 && error.status !== 408);
      if (!rejected) draft.uncertain = { item, text };
      throw error;
    }
    if (draft.disposed) return;
    // Retire it before rendering. Even if the UI fails, it must not be sent twice.
    consume();
    if (reply && draft.reply === reply) draft.reply = null;
    draft.accepted++;
    accepted(delta, item);
    if (receipt.status === "failed") throw new Error("El canal reportó un fallo. Revisa el mensaje en el chat.");
  };
  draft.sending = true;
  draft.accepted = 0;
  try {
    if (!total) {
      progress("Enviando mensaje…");
      await post(draft.text.trim(), null, () => { draft.text = ""; });
    }
    while (draft.items.length && !draft.disposed) {
      const item = draft.items[0];
      draft.index = 0;
      const label = total > 1 ? `${total - draft.items.length + 1} de ${total} · ` : "";
      if (!item.uploaded) {
        progress(label + "Subiendo archivo…");
        const uploaded = await upload(item, text => progress(label + text), recipient);
        if (draft.disposed) return;
        if (!uploaded?.mediaId && !uploaded?.storagePath) throw new Error("La carga quedó incompleta.");
        item.uploaded = uploaded;
      }
      // An audio message has no caption. Social channels also need a separate text.
      if (item.text.trim() && (item.type === "audio" || channel !== "whatsapp")) {
        progress(label + "Enviando texto…");
        await post(item.text.trim(), null, () => { item.text = ""; });
        if (draft.disposed) return;
      }
      progress(label + "Enviando archivo…");
      await post(item.text.trim(), item, () => { draft.items.shift(); });
    }
  } finally {
    draft.sending = false;
  }
}

function bindReplyKeyboard(input, submit, canEdit) {
  let composing = false, enter = "";
  function send() {
    if (!canEdit() || submit.disabled || submit.hidden) return;
    if (input.form.requestSubmit) input.form.requestSubmit(submit);
    else submit.click();
  }
  submit.setAttribute("aria-keyshortcuts", "Enter");
  input.setAttribute("enterkeyhint", "send");
  input.title = "Enter para enviar · Shift + Enter para un salto de línea";
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; });
  input.addEventListener("blur", () => { composing = false; enter = ""; });
  input.addEventListener("input", () => { enter = ""; });
  input.addEventListener("keyup", event => {
    if (event.key === "Enter") enter = "";
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    // Safari can finish composition immediately before the committing Enter.
    if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 ||
        event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
      enter = "native";
      return;
    }
    event.preventDefault();
    if (event.repeat || enter === "send") return;
    enter = "send";
    send();
  });
  // Some phone keyboards insert a line break without a corresponding keydown.
  // Keep modified Enter native and never handle the same keystroke twice.
  input.addEventListener("beforeinput", event => {
    if (event.inputType !== "insertLineBreak" && event.inputType !== "insertParagraph") return;
    if (!event.cancelable || event.defaultPrevented || event.isComposing || composing || enter === "native") return;
    event.preventDefault();
    if (!enter) send();
  });
}

function createChatComposer({
  apiBlob, normalizePhone, toast,
  api, apiForm, getActiveConversation, getMediaFileType, validateMediaUpload, formatBytes, escapeHtml,
  getConversationDisplayName, previewMessage, onAccepted, onFinished,
}) {
  const byId = id => document.getElementById(id);
  const form = byId("replyForm"), input = form.elements.text, submit = byId("sendApiButton");
  const panel = form.closest(".crm-thread-panel"), picker = form.querySelector(".composer-attachments");
  const feedback = byId("replyFeedback"), thumbs = byId("replyThumbnails"), body = byId("replyPreviewBody");
  const camera = byId("replyCamera"), recording = byId("replyRecording");
  const quote = document.createElement("div");
  quote.className = "composer-quote";
  quote.hidden = true;
  quote.innerHTML = `
    <div id="composerQuoteText" role="status" aria-atomic="true">
      <div><strong dir="auto"></strong><small hidden>Solo en el primer mensaje</small></div>
      <span dir="auto"></span>
    </div>
    <button type="button" class="chat-icon-button" aria-label="Cancelar respuesta" title="Cancelar respuesta" data-cancel-reply>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M6 18L18 6"/></svg>
    </button>`;
  recording.before(quote);
  const drafts = new Map();
  let active = null, whatsappReady = false, preparation = Promise.resolve(), capture = null;
  let previewed = null, thumbnailKey = "", viewVersion = 0;
  const selected = draft => draft?.items[draft.index];
  const locked = draft => !draft || draft.sending || draft.disposed || draft.uncertain || capture;
  const canEdit = () => !locked(active) && active.conversation.id === getActiveConversation()?.id;

  const replyWindow = createReplyWindow({
    api, apiBlob, getActiveConversation, refreshButtons: updateButtons, normalizePhone, toast,
    restore(id, file, caption) {
      if (!canEdit() || active.conversation.id !== id) return;
      if (active.items.length || active.reply || active.text.trim()) {
        return toast("Tienes un borrador. Termínalo o retíralo antes de recuperar la foto.");
      }
      active.text = caption;
      addFiles(active, [file]);
    },
  });
  bindReplyKeyboard(input, submit, canEdit);

  function renderQuote() {
    const reply = active?.reply;
    if (quote.hidden && !reply) return;
    quote.hidden = !reply;
    const sender = reply ? (reply.own ? "Tú" : getConversationDisplayName(active.conversation) || "Contacto") : "";
    const summary = quote.querySelector("span");
    const name = quote.querySelector("strong");
    // Avoid re-announcing the same quote on every keystroke and polling tick.
    if (name.textContent !== sender) name.textContent = sender;
    if (summary.textContent !== (reply?.preview || "")) summary.textContent = reply?.preview || "";
    if (!reply) {
      input.removeAttribute("aria-describedby");
      return;
    }
    quote.classList.toggle("is-own", reply.own);
    quote.querySelector("button").disabled = Boolean(locked(active));
    const first = active.items[0];
    const separateText = first?.text.trim() && (first.type === "audio" || active.conversation.channel !== "whatsapp");
    quote.querySelector("small").hidden = active.items.length < 2 && !separateText;
    input.setAttribute("aria-describedby", "composerQuoteText");
  }

  function replyTo(message) {
    if (!canEdit() || !message?.id || message.status === "failed" ||
        message.conversationId !== active.conversation.id) return false;
    const { channel } = active.conversation;
    if (!["whatsapp", "messenger", "instagram"].includes(channel) || (message.channel && message.channel !== channel)) return false;
    // Keep only a display summary in memory. The server resolves the original
    // message from its ID, never from the client-supplied text or attachments.
    active.reply = {
      id: message.id, conversationId: message.conversationId, channel,
      own: message.direction === "outbound", preview: previewMessage(message) || "Mensaje",
    };
    form.querySelectorAll("details").forEach(menu => { menu.open = false; });
    const thread = byId("messageThread");
    const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight <= 4;
    renderQuote();
    if (atBottom) thread.scrollTop = thread.scrollHeight;
    input.focus({ preventScroll: true });
    return true;
  }

  function cancelReply() {
    active.reply = null;
    renderQuote();
    input.focus({ preventScroll: true });
  }

  form.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented ||
        !active?.reply || !canEdit() || form.querySelector("details[open]")) return;
    event.preventDefault();
    event.stopPropagation();
    cancelReply();
  });

  // The external wa.me link can only prefill the text. Keep the CRM draft intact.
  byId("openWhatsAppDraft").addEventListener("click", event => {
    if (active?.reply && (input.value.trim() || active.items.length) &&
        !window.confirm("WhatsApp se abrirá sin la cita. Tu borrador se conservará aquí. ¿Continuar?")) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  function dispose(item) {
    item.controller?.abort();
    URL.revokeObjectURL(item.url);
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }

  function setFeedback(draft, text = "", error = false) {
    draft.notice = text;
    draft.error = error;
    if (draft === active) showFeedback();
  }

  function showFeedback() {
    feedback.hidden = !active?.notice;
    feedback.classList.toggle("is-error", Boolean(active?.error));
    feedback.setAttribute("role", active?.error ? "alert" : "status");
    feedback.textContent = active?.notice || "";
    if (active?.uncertain) {
      const skip = document.createElement("button");
      skip.type = "button";
      skip.dataset.skipUncertain = "";
      skip.textContent = active.uncertain.item ? "Retirar archivo sin reenviarlo" : "Retirar texto sin reenviarlo";
      if (active.reply) skip.textContent = "Retirar mensaje y cita sin reenviarlos";
      feedback.append(" ", skip);
    }
  }

  function sizeInput() {
    input.style.height = "auto";
    input.style.height = `${Math.min(120, Math.max(38, input.scrollHeight))}px`;
  }

  function updateButtons() {
    const draft = active, count = draft?.items.length || 0;
    const wa = draft?.conversation.channel === "whatsapp", disabled = Boolean(locked(draft));
    const pending = draft?.items.some(item => !item.prepared || item.error);
    const mic = wa && !count && !input.value.trim() && !draft.sending && !draft.uncertain;
    renderQuote();
    form.classList.toggle("is-sending", Boolean(draft?.sending));
    form.querySelector(".composer-pill").hidden = !draft || !!draft.uncertain || capture?.kind === "voice";
    picker.inert = disabled;
    form.querySelector(".composer-emojis").inert = disabled;
    input.readOnly = disabled;
    byId("openWhatsAppDraft").hidden = !wa;
    byId("recordVoice").hidden = !mic;
    picker.querySelector("[data-record-voice]").hidden = !wa;
    submit.hidden = !!mic;
    replyWindow.updateShare(disabled ? null : selected(draft));
    submit.disabled = disabled || (wa && (replyWindow.closed || !whatsappReady)) || pending || (!count && !input.value.trim());
    const title = draft?.sending ? "Enviando…" : wa && replyWindow.closed ? "Plazo de WhatsApp vencido" : wa && !whatsappReady ? "WhatsApp sin conexión" :
      pending ? "Espera a que estén listos los archivos" : count > 1 ? `Enviar ${count} archivos` : "Enviar mensaje";
    submit.setAttribute("aria-label", title);
    submit.title = title;
    submit.dataset.count = count > 1 ? count : "";
    byId("replyFilePreview").querySelectorAll("button").forEach(button => { button.disabled = disabled; });
    byId("replyMediaStatus").textContent = wa
      ? whatsappReady ? "También puedes pegar o arrastrar archivos al chat." : "WhatsApp sin conexión. Puedes preparar un borrador."
      : draft?.conversation.channel === "instagram"
        ? "Instagram admite fotos, videos y audios." : "Fotos hasta 8 MB y otros archivos hasta 25 MB.";
  }

  function renderItem(draft, item) {
    const file = item.prepared || item.file;
    byId("replyFilename").textContent = item.voice ? "Nota de voz" : file.name;
    const size = item.prepared && item.file.size !== file.size
      ? `${formatBytes(item.file.size)} → ${formatBytes(file.size)}` : formatBytes(file.size);
    byId("replyFileInfo").textContent = `${draft.index + 1} de ${draft.items.length} · ${size}`;
    const download = byId("replyDownload");
    download.href = item.url;
    download.download = file.name;
    download.hidden = !item.prepared && item.type === "document";
    form.querySelector('[data-step="-1"]').hidden = draft.index === 0;
    form.querySelector('[data-step="1"]').hidden = draft.index + 1 === draft.items.length;
    const source = item.previewUrl || item.url;
    if (previewed !== source) {
      body.replaceChildren();
      previewed = source;
      if (item.type === "document") {
        const card = document.createElement("div");
        card.className = "reply-document";
        card.textContent = file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1].toUpperCase() || "DOC";
        body.append(card);
      } else {
        const media = document.createElement(item.type === "image" ? "img" : item.type);
        if (item.type === "image") {
          media.className = "reply-image-preview";
          media.alt = "Vista previa de la imagen";
        } else {
          media.controls = true;
          media.playsInline = true;
          media.preload = "metadata";
        }
        media.addEventListener("error", () => {
          if (media.parentNode === body) body.textContent = item.prepared ? "Vista previa no disponible en este navegador." : "Vista previa pendiente";
        });
        media.src = source;
        body.append(media);
      }
    }
    const key = draft.items.map(it => it.url + (it.error ? "!" : it.prepared ? "+" : "-")).join();
    if (key !== thumbnailKey) {
      thumbnailKey = key;
      thumbs.innerHTML = draft.items.map((it, i) => {
        const label = escapeHtml(it.file.name);
        const ext = it.file.name.match(/\.([a-z0-9]{1,5})$/i)?.[1].toUpperCase() || "DOC";
        const badge = { video: "▶", audio: "♫", document: it.shareLink ? "Enlace" : ext }[it.type];
        return `<button type="button" data-thumb="${i}" aria-label="${i + 1}. ${label}" title="${label}" class="${it.error ? "invalid" : it.prepared ? "" : "pending"}">${badge || `<img alt="" src="${it.url}">`}</button>`;
      }).join("");
    }
    [...thumbs.children].forEach((btn, i) => {
      const current = draft.index === i;
      btn.setAttribute("aria-pressed", String(current));
      if (current && (btn.offsetLeft < thumbs.scrollLeft || btn.offsetLeft + btn.offsetWidth > thumbs.scrollLeft + thumbs.clientWidth)) {
        thumbs.scrollLeft = btn.offsetLeft - (thumbs.clientWidth - btn.offsetWidth) / 2;
      }
    });
    const info = byId("replyPreparation");
    const problem = draft.items.findIndex(it => it.error);
    const preparing = draft.items.findIndex(it => !it.prepared && !it.error);
    info.hidden = draft.sending || (problem < 0 && preparing < 0 && item.prepared === item.file && !item.shareLink);
    info.classList.toggle("is-error", problem >= 0);
    if (!info.hidden) {
      if (item.error) {
        const action = item.canShareLink ? '<button type="button" data-share-link>Usar enlace de 7 días</button>'
          : `<button type="button" data-retry-prepare>${item.convertible ? "Convertir copia a MP4" : "Reintentar preparación"}</button>`;
        info.innerHTML = `${escapeHtml(item.error)} ${action}`;
      } else if (item.shareLink) {
        info.textContent = "Se enviará un enlace. Quien lo tenga podrá descargar el archivo durante 7 días.";
        if (problem >= 0) info.insertAdjacentHTML("beforeend", ` <button type="button" data-thumb="${problem}">Revisar archivo ${problem + 1}</button>`);
      } else if (problem >= 0) {
        info.innerHTML = `<button type="button" data-thumb="${problem}">Revisar archivo ${problem + 1}</button>`;
      } else if (preparing >= 0) {
        info.textContent = `${draft.items.length > 1 ? `Archivo ${preparing + 1} · ` : ""}${draft.items[preparing].progress}`;
      } else {
        info.textContent = "Copia lista para enviar. Se conserva el original.";
      }
    }
  }

  function refresh(draft = active) {
    if (draft !== active) return;
    // Leave the thread visible if the channel did not confirm the last attempt.
    const item = draft?.uncertain ? null : selected(draft);
    form.classList.toggle("has-selection", !!item);
    byId("replyFilePreview").hidden = !item;
    if (item) renderItem(draft, item);
    else {
      body.replaceChildren();
      thumbs.replaceChildren();
      byId("replyDownload").removeAttribute("href");
      previewed = null;
      thumbnailKey = "";
    }
    const text = (item || draft)?.text || "";
    if (input.value !== text) input.value = text;
    input.placeholder = !item ? "Escribe un mensaje" : item.type === "audio" || draft.conversation.channel !== "whatsapp"
      ? "Texto aparte (opcional)" : "Añade un comentario";
    input.setAttribute("aria-label", input.placeholder);
    showFeedback();
    updateButtons();
    sizeInput();
  }

  // Run expensive local media conversions one at a time even across conversations.
  function prepare(draft, item, convertVideo = false) {
    item.controller?.abort();
    item.controller = new AbortController();
    const { signal } = item.controller;
    item.error = "";
    item.convertible = false;
    item.progress = "Preparando archivo…";
    preparation = preparation.then(async () => {
      if (signal.aborted) return;
      try {
        const { channel } = draft.conversation;
        if (!item.file.size) throw new Error("El archivo está vacío.");
        let file = item.file;
        if (channel === "whatsapp") {
          const { prepareWhatsAppMedia } = await import("./media-tools.js?v=20261218-1");
          if (signal.aborted) return;
          file = await prepareWhatsAppMedia(file, {
            type: item.type, voice: item.voice, signal, convertVideo,
            onProgress(text) {
              if (signal.aborted || item.progress === text) return;
              item.progress = text;
              if (active === draft && !selected(draft)?.shareLink && !draft.items.some(it => it.error)) {
                const i = draft.items.indexOf(item);
                byId("replyPreparation").textContent = `${draft.items.length > 1 ? `Archivo ${i + 1} · ` : ""}${text}`;
              }
            },
          });
        }
        if (signal.aborted) return;
        const type = getMediaFileType(file, item.type);
        const error = validateMediaUpload(file, type, channel);
        if (error) throw new Error(error);
        if (file !== item.file) {
          // Older browsers may record MP4 natively but cannot decode Ogg Opus.
          // In that case let the user listen to the local source before sending.
          if (item.voice && !document.createElement("audio").canPlayType(file.type)) item.previewUrl = item.url;
          else URL.revokeObjectURL(item.url);
          item.url = URL.createObjectURL(file);
        }
        item.type = type;
        item.prepared = file;
      } catch (error) {
        if (signal.aborted) return;
        item.error = error.message || "No se pudo preparar el archivo.";
        item.convertible = error.code === "VIDEO_INCOMPATIBLE";
        item.canShareLink = error.canShareLink === true;
      }
      refresh(draft);
    });
  }

  function addFiles(draft, files, voice = false) {
    if (!draft || draft.disposed || draft.sending || draft.uncertain || !files.length) return;
    if (draft === active) form.querySelectorAll("details").forEach(menu => { menu.open = false; });
    draft.index = draft.items.length;
    for (const file of files) {
      const item = {
        file, voice, type: voice ? "audio" : getMediaFileType(file), url: URL.createObjectURL(file),
        text: draft.text, prepared: null, uploaded: null,
      };
      draft.text = "";
      draft.items.push(item);
      prepare(draft, item);
    }
    draft.notice = "";
    draft.error = false;
    refresh(draft);
  }

  function removeFiles(draft, all = false) {
    const removed = draft.items.splice(all ? 0 : draft.index, all ? draft.items.length : 1);
    removed.forEach(dispose);
    draft.index = Math.max(0, Math.min(draft.index, draft.items.length - 1));
    if (!draft.items.length) draft.text = removed[0]?.text || "";
    draft.notice = "";
    draft.error = false;
    refresh(draft);
  }

  function select(conversation, ready) {
    whatsappReady = ready;
    if (active && active.conversation.id === conversation?.id) {
      active.conversation = conversation;
      replyWindow.select(conversation);
      updateButtons();
      return;
    }
    leave();
    if (active && !active.items.length && !active.text && !active.reply && !active.sending && !active.uncertain && !active.error && !active.stopping) {
      drafts.delete(active.conversation.id);
    }
    active = null;
    if (conversation) {
      active = drafts.get(conversation.id) || { text: "", items: [], index: 0 };
      active.conversation = conversation;
      drafts.set(conversation.id, active);
    }
    replyWindow.select(conversation);
    refresh();
  }

  function leave() {
    viewVersion++;
    replyWindow.select(null);
    // Retain a recording as an unsent draft when the agent switches contacts.
    if (capture?.recorder) {
      capture.keep = true;
      capture.draft.stopping = true;
    }
    cancelCapture();
    form.querySelectorAll("details").forEach(menu => { menu.open = false; });
    panel.classList.remove("is-dropping");
    body.querySelector("audio, video")?.pause();
  }

  function reset() {
    leave();
    for (const draft of drafts.values()) {
      draft.disposed = true;
      clearTimeout(draft.feedbackTimer);
      draft.items.forEach(dispose);
    }
    drafts.clear();
    active = null;
    form.reset();
    refresh();
  }

  function pick(name) {
    const field = form.elements[name];
    field.dataset.chat = active.conversation.id;
    field.click();
    picker.open = false;
  }

  for (const field of form.querySelectorAll("input[type=file]")) {
    field.addEventListener("change", () => {
      const files = [...field.files];
      field.value = "";
      if (canEdit() && (!field.dataset.chat || field.dataset.chat === active.conversation.id)) addFiles(active, files);
      delete field.dataset.chat;
    });
    field.addEventListener("cancel", () => { delete field.dataset.chat; });
  }

  input.addEventListener("input", () => {
    if (!canEdit()) return;
    (selected(active) || active).text = input.value;
    if (active.notice && !active.error) setFeedback(active);
    sizeInput();
    updateButtons();
  });
  document.addEventListener("paste", event => {
    if (!canEdit() || !form.getClientRects().length || event.defaultPrevented) return;
    if (!panel.contains(event.target) && event.target !== document.body && event.target !== document) return;
    if (event.target !== input && event.target.closest?.("input,textarea,[contenteditable]")) return;
    const clipboard = event.clipboardData;
    let files = [...(clipboard?.files || [])];
    if (!files.length) files = [...(clipboard?.items || [])].filter(it => it.kind === "file").map(it => it.getAsFile()).filter(Boolean);
    if (!files.length) return; // Keep native text paste. Never fetch a URL from the clipboard.
    event.preventDefault();
    addFiles(active, files);
  });
  for (const type of ["dragenter", "dragover", "drop"]) panel.addEventListener(type, event => {
    const data = event.dataTransfer;
    if (!data?.types.includes("Files") && !data?.files.length) return;
    event.preventDefault();
    const editable = canEdit();
    panel.classList.toggle("is-dropping", editable && type !== "drop");
    if (type === "dragover") data.dropEffect = editable ? "copy" : "none";
    if (editable && type === "drop") addFiles(active, [...data.files]);
  });
  panel.addEventListener("dragleave", event => {
    if (!panel.contains(event.relatedTarget)) panel.classList.remove("is-dropping");
  });
  document.addEventListener("dragend", () => panel.classList.remove("is-dropping"));

  function cancelCapture() {
    const session = capture;
    if (!session) return;
    capture = null;
    clearInterval(session.timer);
    if (session.recorder && session.recorder.state !== "inactive") session.recorder.stop();
    session.stream?.getTracks().forEach(track => track.stop());
    if (camera.open) camera.close();
    camera.querySelector("video").srcObject = null;
    recording.hidden = true;
    updateButtons();
  }

  function captureFailure(session, message) {
    if (capture !== session) return;
    cancelCapture();
    setFeedback(session.draft, message, true);
  }

  async function startCapture(kind) {
    if (!canEdit()) return;
    picker.open = false;
    const voice = kind === "voice";
    if (!voice && window.matchMedia("(pointer: coarse)").matches) {
      pick("cameraFile");
      return;
    }
    const session = { kind, draft: active };
    capture = session;
    setFeedback(active);
    updateButtons();
    if (voice) {
      recording.hidden = false;
      byId("recordingTime").textContent = "";
      byId("recordingLabel").textContent = "Activando micrófono…";
      recording.classList.remove("live");
      recording.querySelector("[data-pause-voice]").disabled = true;
      recording.querySelector("[data-finish-voice]").disabled = true;
    } else {
      camera.showModal();
      camera.querySelector("[data-take-photo]").disabled = true;
    }
    try {
      if (voice && !window.MediaRecorder) throw new Error("MediaRecorder");
      const stream = await navigator.mediaDevices.getUserMedia(voice ? { audio: true } : { video: true });
      if (capture !== session) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      session.stream = stream;
      if (voice) beginRecording(session);
      else {
        const video = camera.querySelector("video");
        video.srcObject = stream;
        await video.play();
        if (capture === session) camera.querySelector("[data-take-photo]").disabled = false;
      }
    } catch {
      captureFailure(session, voice
        ? "No se pudo grabar. Revisa el permiso de micrófono o adjunta un audio."
        : "No se pudo abrir la cámara. Revisa los permisos o adjunta una foto.");
    }
  }

  function beginRecording(session) {
    const parts = [];
    const mime = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/mp4"]
      .find(type => MediaRecorder.isTypeSupported?.(type));
    const recorder = new MediaRecorder(session.stream, mime ? { mimeType: mime } : {});
    session.recorder = recorder;
    recorder.ondataavailable = event => {
      if ((capture === session || session.keep) && event.data.size) parts.push(event.data);
    };
    recorder.onerror = () => captureFailure(session, "Falló la grabación. Intenta de nuevo.");
    recorder.onstop = () => {
      if (session.draft.disposed || (capture !== session && !session.keep)) return;
      session.draft.stopping = false;
      if (capture === session) cancelCapture();
      if (!parts.length) return setFeedback(session.draft, "No se grabó audio. Intenta de nuevo.", true);
      const type = parts[0].type || recorder.mimeType || mime || "audio/webm";
      const ext = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "m4a" : "webm";
      addFiles(session.draft, [new File(parts, `voz-${Date.now()}.${ext}`, { type })], true);
    };
    session.elapsed = 0;
    session.started = performance.now();
    recorder.start();
    recording.querySelector("[data-pause-voice]").disabled = false;
    recording.querySelector("[data-finish-voice]").disabled = false;
    session.timer = setInterval(updateRecording, 250);
    updateRecording();
  }

  function updateRecording() {
    if (!capture?.recorder) return;
    const live = capture.recorder.state === "recording";
    const seconds = Math.floor((capture.elapsed + (live ? performance.now() - capture.started : 0)) / 1000);
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    if (byId("recordingTime").textContent !== clock) byId("recordingTime").textContent = clock;
    if (recording.classList.contains("live") === live) return;
    recording.classList.toggle("live", live);
    byId("recordingLabel").textContent = live ? "Grabando" : "Pausado";
    const pause = recording.querySelector("[data-pause-voice]");
    pause.title = live ? "Pausar grabación" : "Continuar grabación";
    pause.setAttribute("aria-label", pause.title);
    pause.children[0].hidden = !live;
    pause.children[1].hidden = live;
  }

  camera.addEventListener("cancel", cancelCapture);
  camera.querySelector("[data-close-camera]").addEventListener("click", cancelCapture);
  camera.querySelector("[data-take-photo]").addEventListener("click", event => {
    const session = capture, video = camera.querySelector("video");
    if (!session || !video.videoWidth) return;
    event.currentTarget.disabled = true;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    canvas.toBlob(blob => {
      if (capture !== session) return;
      if (!blob) return captureFailure(session, "No se pudo tomar la foto.");
      cancelCapture();
      addFiles(session.draft, [new File([blob], `foto-${Date.now()}.jpg`, { type: blob.type })]);
    }, "image/jpeg", .94);
  });
  window.addEventListener("pagehide", cancelCapture);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && capture?.recorder?.state === "recording") recording.querySelector("[data-pause-voice]").click();
  });

  form.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    const data = button.dataset;
    if ("discardVoice" in data) return cancelCapture();
    if ("finishVoice" in data && capture?.recorder?.state !== "inactive") {
      button.disabled = true;
      recording.querySelector("[data-pause-voice]").disabled = true;
      capture?.recorder?.stop();
      return;
    }
    if ("pauseVoice" in data && capture?.recorder) {
      if (capture.recorder.state === "recording") {
        capture.recorder.pause();
        capture.elapsed += performance.now() - capture.started;
      } else if (capture.recorder.state === "paused") {
        capture.started = performance.now();
        capture.recorder.resume();
      }
      updateRecording();
      return;
    }
    if ("skipUncertain" in data && active?.uncertain && !active.sending) {
      if (active.uncertain.item) dispose(active.items.shift());
      else (active.items[0] || active).text = "";
      active.reply = null;
      active.uncertain = null;
      active.notice = "";
      active.error = false;
      refresh();
      return;
    }
    if (!canEdit()) return;
    if ("cancelReply" in data) return cancelReply();
    if (data.pick) return pick(data.pick);
    if ("camera" in data) return startCapture("camera");
    if ("recordVoice" in data) return startCapture("voice");
    if (data.replyEmoji) {
      input.setRangeText(data.replyEmoji, input.selectionStart, input.selectionEnd, "end");
      form.querySelector(".composer-emojis").open = false;
      input.focus({ preventScroll: true });
      input.dispatchEvent(new Event("input"));
      return;
    }
    if ("removeReplyFile" in data) return removeFiles(active);
    if ("cancelSelection" in data) return removeFiles(active, true);
    if ("shareLink" in data && selected(active)?.canShareLink) {
      const item = selected(active);
      item.shareLink = true;
      item.prepared = item.file;
      item.error = "";
      refresh();
    }
    if ("retryPrepare" in data) {
      const item = selected(active);
      prepare(active, item, item.convertible);
      refresh();
    }
    if ("thumb" in data || data.step) {
      active.index = data.step ? active.index + Number(data.step) : Number(data.thumb);
      refresh();
    }
  });

  async function uploadFile(draft, item, onProgress, { channel, conversationId }) {
    const file = item.prepared;
    function checkSession() {
      if (draft.disposed) throw new DOMException("Sesión cerrada", "AbortError");
    }
    if (file.size > 2 * 1024 * 1024 && file.size <= 50 * 1024 * 1024) {
      const { uploadInParts } = await import("./upload-tools.js?v=20261218-1");
      return uploadInParts(file, {
        channel, conversationId, onProgress, ...(item.shareLink ? { shareLink: true } : {}),
        requestJson(path, data) {
          checkSession();
          return api(path, { method: "POST", body: JSON.stringify(data) });
        },
        requestForm(...args) {
          checkSession();
          return apiForm(...args);
        },
      });
    }
    const data = new FormData();
    data.set("file", file);
    data.set("mediaType", item.type);
    if (item.shareLink) data.set("shareLink", "true");
    data.set("channel", channel);
    data.set("conversationId", conversationId);
    return apiForm("/api/media/upload", data);
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!canEdit() || submit.disabled || submit.hidden) return;
    const draft = active, view = viewVersion;
    // If the user sends immediately after opening the chat, finish the first
    // check before uploading. Never submit a different draft after the await.
    if (replyWindow.pending) {
      if (draft.checking) return;
      const value = input.value, items = draft.items.slice(), reply = draft.reply;
      draft.checking = true;
      try { await replyWindow.pending; } finally { draft.checking = false; }
      if (view !== viewVersion || draft !== active || !canEdit() || submit.disabled || submit.hidden ||
          value !== input.value || reply !== draft.reply || items.length !== draft.items.length ||
          items.some((item, i) => item !== draft.items[i])) return;
    }
    if (replyWindow.closed) return;
    const restoreFocus = [input, submit, document.body].includes(document.activeElement);
    clearTimeout(draft.feedbackTimer);
    for (const menu of form.querySelectorAll("details")) menu.open = false;
    let historyError = "", progressItem = null;
    try {
      await sendReplyBatch(draft, {
        upload: (item, onProgress, recipient) => uploadFile(draft, item, onProgress, recipient),
        async send(payload) {
          const timer = setTimeout(() => {
            if (!draft.disposed && draft.sending) setFeedback(draft, "Esperando confirmación del canal…");
          }, 4000);
          try {
            return await api("/api/messages", { method: "POST", body: JSON.stringify(payload) });
          } finally {
            clearTimeout(timer);
          }
        },
        accepted(delta, item) {
          if (item) dispose(item);
          if (delta.historyError) historyError = "Un mensaje fue aceptado, pero no se guardó en el historial. No lo reenvíes.";
          onAccepted(delta);
        },
        progress(text) {
          draft.notice = text;
          draft.error = false;
          if (draft !== active) return;
          // Avoid measuring the text box and rebuilding previews before the POST
          // or on every chunk. Only a new file or a consumed caption needs it.
          const item = selected(draft);
          if (item && (item !== progressItem || item.text !== input.value)) refresh(draft);
          else {
            showFeedback();
            if (!item) updateButtons();
          }
          progressItem = item;
        },
      });
      const result = draft.accepted === 1 ? "Mensaje aceptado por el canal." : `${draft.accepted} mensajes aceptados por el canal.`;
      setFeedback(draft, historyError || result, !!historyError);
      if (!historyError) {
        draft.feedbackTimer = setTimeout(() => {
          if (!draft.disposed && draft.notice === result) setFeedback(draft);
        }, 3500);
      }
    } catch (error) {
      const expired = Number(error.code) === 131047;
      if (expired) replyWindow.reject(draft.conversation.id);
      const pending = draft.items.length && !expired ? " Pulsa Enviar para reintentar solo lo pendiente." : "";
      const reason = error.message || "No se pudo completar el envío";
      const rejected = reason + (/[.!?]$/.test(reason) ? "" : ".") + pending;
      const subject = draft.uncertain?.item?.file.name || draft.uncertain?.text.slice(0, 60);
      const uncertain = `No se pudo confirmar el envío de «${subject}». Revisa el chat antes de continuar. El mensaje no se reenviará.`;
      setFeedback(draft, [historyError, draft.uncertain ? uncertain : rejected].filter(Boolean).join(" "), true);
    } finally {
      if (!draft.disposed) {
        refresh(draft);
        if (restoreFocus && view === viewVersion && active === draft && canEdit() &&
            (document.activeElement === submit || document.activeElement === document.body) &&
            document.hasFocus() && input.getClientRects().length) {
          input.focus({ preventScroll: true });
        }
        if (draft.accepted || draft.uncertain) onFinished();
      }
    }
  });

  return { select, leave, reset, replyTo, hasFiles: () => !!active?.items.length,
    observeWindow: replyWindow.observe, recoveryActions: replyWindow.actions };
}

// Only a customer message renews the service window. The server checks the
// full history again at send time, including when this tab has been suspended.
function createReplyWindow({ api, apiBlob, getActiveConversation, refreshButtons, restore, toast, normalizePhone }) {
  const notice = document.querySelector("[data-wa-window]");
  const thread = document.getElementById("messageThread");
  const native = notice.querySelector("[data-wa-native]");
  const share = notice.querySelector("[data-wa-share]");
  const check = notice.querySelector("[data-wa-check]");
  const hint = notice.querySelector("[data-wa-hint]");
  let session = null;
  let expiryTimer, request, transfer;
  const active = s => s && session === s && getActiveConversation()?.id === s.id;

  function paint(s) {
    if (!active(s)) return;
    const follow = thread.dataset.followBottom === "true";
    notice.hidden = !s.closed;
    if (s.closed) {
      const until = Date.parse(s.expiresAt);
      const date = Number.isFinite(until) && until <= Date.now() ? new Date(until).toLocaleString("es-MX",
        { day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" }) : "";
      s.hint = "Espera otro mensaje del cliente o usa una plantilla aprobada." + (date ? " Venció el " + date + "." : "");
    }
    refreshButtons();
    if (follow && thread.dataset.followBottom === "true") thread.scrollTop = thread.scrollHeight;
  }

  function reject(id) {
    const s = session;
    if (!s || s.id !== id) return;
    request?.abort();
    clearTimeout(expiryTimer);
    s.closed = true;
    s.pending = null;
    check.disabled = false;
    paint(s);
  }

  function verify() {
    const s = session;
    if (!active(s)) return;
    request?.abort();
    const current = request = new AbortController();
    const timeout = setTimeout(() => current.abort(), 6000);
    check.disabled = true;
    s.pending = api("/api/conversations/" + encodeURIComponent(s.id) + "/window", { signal: current.signal })
      .then(info => {
        if (!active(s) || request !== current || current.signal.aborted) return;
        if (typeof info.open !== "boolean") return;
        clearTimeout(expiryTimer);
        s.expiresAt = info.expiresAt;
        s.closed = !info.open;
        const ms = Date.parse(info.expiresAt) - Date.parse(info.serverTime);
        if (info.open && Number.isFinite(ms)) {
          expiryTimer = setTimeout(() => {
            if (!active(s)) return;
            s.closed = true;
            paint(s);
            verify();
          }, Math.min(86460000, Math.max(1000, ms)));
        }
        paint(s);
      })
      .catch(() => {
        // On an inconclusive read keep any prior rejection. The send endpoint
        // remains the authority when there is no reliable evidence either way.
        if (active(s) && request === current && s.closed) hint.textContent = "No se pudo comprobar el plazo. Pulsa Actualizar.";
      })
      .finally(() => {
        clearTimeout(timeout);
        if (session === s && request === current) {
          check.disabled = false;
          s.pending = null;
        }
      });
  }

  function select(chat) {
    const id = chat?.channel === "whatsapp" ? chat.id : "";
    if (id && session?.id === id) return;
    clearTimeout(expiryTimer);
    request?.abort();
    transfer?.abort();
    transfer = null;
    share.onclick = null;
    session = null;
    notice.hidden = true;
    native.removeAttribute("href");
    if (!id) return;
    session = { id, closed: false, pending: null, latest: null };
    const phone = normalizePhone(chat.phone || chat.contactId);
    native.hidden = !/^\d{7,15}$/.test(phone);
    if (!native.hidden) native.href = "https://wa.me/" + phone;
    verify();
  }

  const expired = m => m.direction === "outbound" && m.status === "failed" && Number(m.deliveryError?.code) === 131047;
  function observe(messages) {
    const s = session;
    if (!active(s)) return;
    s.messages = messages;
    const event = messages.findLast(m => m.direction === "inbound" || expired(m));
    if (!event || event.id === s.latest) return;
    const first = !s.latest;
    s.latest = event.id;
    if (expired(event)) {
      // Show a recorded rejection immediately, even if the request is offline.
      s.closed = true;
      paint(s);
    }
    if (!first || (s.closed && !s.pending)) verify();
  }

  function actions(message) {
    const photo = message.attachments?.[0];
    if (message.channel !== "whatsapp" || !expired(message) || photo?.type !== "image" || !photo.storagePath) return "";
    return `<div class="wa-recovery"><button type="button" data-wa-restore>Preparar foto</button>
      <button type="button" data-wa-save>Guardar foto</button></div>`;
  }

  thread.addEventListener("click", async event => {
    const button = event.target.closest("[data-wa-restore],[data-wa-save]");
    if (!button) return;
    event.preventDefault();
    const s = session;
    if (!active(s) || transfer) return;
    const bubble = button.closest("[data-thread-key]");
    const id = bubble?.dataset.threadKey?.slice(4);
    const message = s.messages?.find(m => m.id === id && m.conversationId === s.id);
    if (!message || !actions(message)) return;
    const download = button.hasAttribute("data-wa-save");
    const current = transfer = new AbortController();
    button.disabled = true;
    try {
      const blob = await apiBlob("/api/media/message/" + encodeURIComponent(id) + "/0/foto.jpg", { signal: current.signal });
      if (!active(s) || current.signal.aborted || !bubble.isConnected) return;
      const type = blob.type.split(";")[0].toLowerCase();
      const ext = { "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp" }[type];
      if (!blob.size || !ext) throw new Error();
      const photo = message.attachments[0];
      const name = (photo.filename || "foto").replace(/\.[^.]*$/, "").replace(/[\\/\x00-\x1f]/g, "_") + "." + ext;
      if (download) {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = name;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        return;
      }
      const caption = /^\[(image|photo)\]$/i.test(message.text || "") ? "" : message.text || photo.caption || "";
      restore(s.id, new File([blob], name, { type }), caption);
    } catch {
      if (active(s) && !current.signal.aborted) toast("No se pudo recuperar la foto. Vuelve a intentarlo.");
    } finally {
      if (transfer === current) transfer = null;
      button.disabled = false;
    }
  });

  function updateShare(item) {
    const file = item?.prepared;
    let available = false;
    if (session?.closed && file && navigator.share && navigator.canShare && item.type === "image") {
      try { available = navigator.canShare({ files: [file] }); } catch {}
    }
    if (session?.closed) {
      const text = item?.type === "image"
        ? available ? "Pulsa Compartir foto y elige WhatsApp y el contacto. El CRM conservará el borrador."
          : "Guarda la foto y adjúntala en WhatsApp o espera a que el cliente escriba."
        : session.hint;
      if (text && hint.textContent !== text) hint.textContent = text;
    }
    share.hidden = !available;
    share.onclick = !available ? null : async () => {
      // User chooses the app and recipient. Never mark a system share as delivered.
      try { await navigator.share({ files: [file] }); }
      catch (error) { if (error.name !== "AbortError") toast("Guarda la foto y adjúntala en WhatsApp."); }
    };
  }

  check.addEventListener("click", verify);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) verify(); });
  return {
    select, actions, reject, updateShare,
    observe,
    get pending() { return session?.pending; },
    get closed() { return !!session?.closed; },
  };
}
