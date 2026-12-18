// Each submission owns a fixed recipient and an ordered list. Never retry /messages in
// the background. Only an explicit rejection or a failed upload is safe to retry.
async function sendReplyBatch(draft, { upload, send, progress, accepted, templateItem }) {
  const { id, channel, phone, contactId, name, customName } = draft.conversation;
  const recipient = {
    channel, conversationId: id, to: channel === "whatsapp" ? phone : contactId,
    phone, contactId, name, customName: customName || "",
  };
  const total = draft.items.length;
  if (draft.sending || draft.disposed || draft.uncertain || (!total && !draft.text.trim()) ||
      draft.items.some(item => !item.prepared || item.error)) return;
  // Only the exact file reviewed by the user can incur a template charge.
  if (templateItem && (channel !== "whatsapp" || !draft.items.includes(templateItem) || draft.reply ||
      templateItem.shareLink || !["image","video"].includes(templateItem.type) ||
      (total > 1 && templateItem.text.trim()))) throw new Error("Revisa el archivo de la plantilla.");
  const reply = draft.reply;
  if (reply && (reply.channel !== channel || reply.conversationId !== id || !reply.id)) {
    throw new Error("La cita no pertenece a esta conversación. Selecciona otro mensaje.");
  }
  const post = async (text, item, consume) => {
    if (reply && !draft.accepted && draft.reply !== reply) {
      throw new Error("Se quitó la cita durante la preparación. Revisa tu borrador.");
    }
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
      const item = templateItem || draft.items[0];
      draft.index = draft.items.indexOf(item);
      const label = total > 1 ? `${total - draft.items.length + 1} de ${total} · ` : "";
      if (!item.uploaded) {
        progress(label + "Subiendo archivo…");
        const uploaded = await upload(item, text => progress(label + text), recipient);
        if (draft.disposed) return;
        if (!uploaded?.mediaId && !uploaded?.storagePath) throw new Error("La carga quedó incompleta.");
        item.uploaded = uploaded;
      }
      if (templateItem) {
        await post("", item, () => {
          draft.items.splice(draft.items.indexOf(item), 1);
          draft.index = Math.max(0, Math.min(draft.index, draft.items.length - 1));
          // Meta requires the approved body. Leave the comment as unsent text.
          if (item.text.trim()) draft.text = item.text;
        });
        break;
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
  const review = document.createElement("dialog");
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
        return toast("Tienes un borrador. Termínalo o retíralo antes de recuperar el archivo.");
      }
      active.text = caption;
      addFiles(active, [file]);
    },
  });
  const messenger = createMessengerWindow({api, refreshButtons:updateButtons, getActiveConversation,
    clearRejection(draft) {
      if (draft.messengerError) setFeedback(draft);
      draft.messengerError = false;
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

  function clearRemovedReply(id) {
    if (!id) return;
    for (const draft of drafts.values()) {
      if (draft.reply?.id !== id) continue;
      draft.reply = null;
      if (draft === active) renderQuote();
    }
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
    if (review.open && !replyWindow.closed) {
      closeReview();
      toast("El chat ya permite enviar sin plantilla. Revisa tu borrador.");
    }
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
    messenger.lock(disabled);
    submit.disabled = disabled || messenger.blocked || (wa && !whatsappReady) || pending || (!count && !input.value.trim());
    const title = draft?.sending ? "Enviando…" : messenger.blocked ? "Revisa el plazo de Messenger" :
      messenger.confirmed ? "Enviar respuesta de agente" : wa && !whatsappReady ? "WhatsApp sin conexión" :
      wa && replyWindow.closed ? (["image","video"].includes(selected(draft)?.type) ? "Enviar con plantilla" : "Continuar en WhatsApp") :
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
    const video = item.type === "video";
    const silent = video && (item.mute || item.sourceHasAudio === false);
    byId("replyFileInfo").textContent = `${draft.index + 1} de ${draft.items.length} · ${size}${silent && item.prepared ? " · Sin audio" : ""}`;
    const audio = byId("replyVideoAudio");
    audio.hidden = !video || item.sourceHasAudio === false;
    if (!audio.hidden) {
      audio.title = silent ? "Restaurar audio" : "Quitar audio";
      audio.setAttribute("aria-label",audio.title);
      audio.setAttribute("aria-pressed",String(!!silent));
      audio.querySelector("[data-audio-action]").textContent = audio.title;
      audio.querySelector("[data-sound-on]").hidden = !!silent;
      audio.querySelector("[data-sound-off]").hidden = !silent;
    }
    const download = byId("replyDownload");
    // Never offer the original with sound while a silent copy is pending or failed.
    const pendingMute = item.mute && !item.prepared;
    if (pendingMute) download.removeAttribute("href");
    else download.href = item.url;
    download.download = file.name;
    download.hidden = pendingMute || (!item.prepared && item.type === "document");
    form.querySelector('[data-step="-1"]').hidden = draft.index === 0;
    form.querySelector('[data-step="1"]').hidden = draft.index + 1 === draft.items.length;
    const source = pendingMute ? "" : item.previewUrl || item.url;
    if (previewed !== source) {
      body.querySelector("audio,video")?.pause();
      body.replaceChildren();
      previewed = source;
      if (pendingMute) {
        body.textContent = "Video sin audio";
      } else if (item.type === "document") {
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
    item.convertVideo ||= convertVideo;
    item.progress = item.mute ? "Quitando el audio…" : "Preparando archivo…";
    preparation = preparation.then(async () => {
      if (signal.aborted) return;
      try {
        const { channel } = draft.conversation;
        if (!item.file.size) throw new Error("El archivo está vacío.");
        let file = item.file;
        if (channel === "whatsapp" || item.type === "video") {
          const { prepareWhatsAppMedia, hasAudioTrack } = await import("./media-tools.js?v=20261218-mute-1");
          if (signal.aborted) return;
          if (item.type === "video" && item.sourceHasAudio === undefined) {
            item.sourceHasAudio = await hasAudioTrack(file,signal);
            if (signal.aborted) return;
          }
          const options = {
            type: item.type, voice: item.voice, signal, convertVideo: item.convertVideo, mute: item.mute,
            ...(channel !== "whatsapp" ? {videoLimit:25 * 1024 * 1024} : {}),
            onProgress(text) {
              if (signal.aborted || item.progress === text) return;
              item.progress = text;
              if (active === draft && !selected(draft)?.shareLink && !draft.items.some(it => it.error)) {
                const i = draft.items.indexOf(item);
                byId("replyPreparation").textContent = `${draft.items.length > 1 ? `Archivo ${i + 1} · ` : ""}${text}`;
              }
            },
          };
          if (channel === "whatsapp" || item.mute || item.recorded || item.convertVideo) {
            try {
              file = await prepareWhatsAppMedia(file, options);
            } catch (error) {
              if (signal.aborted || error.code !== "VIDEO_INCOMPATIBLE" || !item.recorded || options.convertVideo) throw error;
              file = await prepareWhatsAppMedia(file, { ...options, convertVideo:true });
            }
            if (item.mute && !signal.aborted && await hasAudioTrack(file,signal) !== false) {
              throw new Error("No se pudo verificar que el video esté sin audio.");
            }
          }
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
        if (type === "video" && getMediaFileType(item.file) === "image") item.sourceHasAudio = false;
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

  function addFiles(draft, files, voice = false, videoOptions = {}) {
    if (!draft || draft.disposed || draft.sending || draft.uncertain || !files.length) return;
    if (draft === active) form.querySelectorAll("details").forEach(menu => { menu.open = false; });
    draft.index = draft.items.length;
    for (const file of files) {
      const item = {
        file, voice, type: voice ? "audio" : getMediaFileType(file), url: URL.createObjectURL(file),
        text: draft.text, prepared: null, uploaded: null, ...videoOptions,
      };
      draft.text = "";
      draft.items.push(item);
      prepare(draft, item);
    }
    draft.notice = "";
    draft.error = false;
    refresh(draft);
  }

  // The destination can acquire a draft while the source files are loading.
  // Check before switching chats and again when installing the preview.
  function canForwardTo(id) {
    if (typeof id !== "string" || !id.trim() || capture || review.open) return false;
    const draft = drafts.get(id);
    if (!draft) return true;
    if (locked(draft) || draft.checking || draft.stopping || draft.reply || draft.items.length || draft.text) return false;
    return draft !== active || (!input.value && !messenger.confirmed);
  }

  function prepareForward(id, content) {
    if (!canEdit() || active.conversation.id !== id || !canForwardTo(id)) return false;
    const { text = "", files = [] } = content || {};
    if (typeof text !== "string" || !Array.isArray(files) || (!files.length && !text.trim())) return false;
    for (const file of files) {
      if (!(file instanceof File) || !file.size) return false;
    }
    // Copy only the editable content. Uploads, replies and template choices
    // from the original conversation must never follow it to another chat.
    const draft = active;
    draft.text = text;
    try {
      if (files.length) addFiles(draft, files);
      else {
        setFeedback(draft);
        refresh(draft);
      }
      return true;
    } catch {
      // Roll back even when only part of a batch acquired preview URLs.
      draft.items.splice(0).forEach(dispose);
      draft.index = 0;
      draft.text = "";
      refresh(draft);
      return false;
    }
  }

  function toggleVideoAudio(draft) {
    const item = selected(draft);
    if (item?.type !== "video" || item.sourceHasAudio === false) return;
    // A new item invalidates any pending send check and any previously uploaded
    // copy. Rebuild from the original so restoring audio never compounds losses.
    dispose(item);
    const next = {
      ...item, mute: !item.mute, url: URL.createObjectURL(item.file),
      controller: null, uploaded: null, prepared: null,
    };
    draft.items[draft.index] = next;
    setFeedback(draft);
    prepare(draft, next);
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
      messenger.select(active);
      updateButtons();
      return;
    }
    // A paste or mobile autocomplete can update the control before its
    // input event. Preserve that text on the source chat when switching.
    if (active && !locked(active) && input.value) (selected(active) || active).text = input.value;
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
    messenger.select(active);
    refresh();
  }

  function leave() {
    viewVersion++;
    closeReview();
    replyWindow.select(null);
    messenger.select(null);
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
      if (canEdit() && (!field.dataset.chat || field.dataset.chat === active.conversation.id)) {
        if (field.name === "cameraVideoFile") {
          if (files.some(file => getMediaFileType(file) !== "video")) setFeedback(active,"Elige un archivo de video.",true);
          else addFiles(active, files, false, { mute:field.dataset.audio !== "true" });
        } else addFiles(active, files);
      }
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
    session.mic?.getTracks().forEach(track => track.stop());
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
    const session = { kind, draft: active };
    capture = session;
    setFeedback(active);
    updateButtons();
    if (kind === "camera") {
      Object.assign(session, {mode:"photo",audio:false,facing:"environment"});
      body.querySelector("audio,video")?.pause();
      camera.showModal();
      return connectCamera(session);
    }
    recording.hidden = false;
    byId("recordingTime").textContent = "";
    byId("recordingLabel").textContent = "Activando micrófono…";
    recording.classList.remove("live");
    recording.querySelector("[data-pause-voice]").disabled = true;
    recording.querySelector("[data-finish-voice]").disabled = true;
    try {
      if (!window.MediaRecorder) throw new Error("MediaRecorder");
      const stream = await navigator.mediaDevices.getUserMedia({ audio:true });
      if (capture !== session) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      session.stream = stream;
      beginRecording(session);
    } catch {
      captureFailure(session, "No se pudo grabar. Revisa el permiso de micrófono o adjunta un audio.");
    }
  }

  function renderCamera(session, message = "") {
    if (capture !== session) return;
    const video = session.mode === "video";
    const live = !!session.recorder;
    const disabled = live || session.busy;
    const fallback = !session.stream || (video && (!window.MediaRecorder || session.nativeVideo));
    const control = selector => camera.querySelector(selector);
    for (const option of camera.querySelectorAll("[data-camera-mode]")) {
      option.disabled = disabled;
      option.setAttribute("aria-pressed",String(option.dataset.cameraMode === session.mode));
    }
    const audio = control("[data-camera-audio]");
    audio.hidden = !video;
    audio.disabled = disabled;
    audio.setAttribute("aria-pressed",String(session.audio));
    audio.title = session.audio ? "Desactivar micrófono" : "Activar micrófono";
    control("[data-mic-off]").hidden = session.audio;
    control("[data-mic-on]").hidden = !session.audio;
    control("[data-switch-camera]").disabled = disabled;
    control("[data-switch-camera]").hidden = !session.stream || session.devices?.length === 1 || live;
    control("[data-take-photo]").hidden = video || fallback;
    control("[data-take-photo]").disabled = disabled;
    control("[data-record-video]").hidden = !video || live || fallback;
    control("[data-record-video]").disabled = disabled;
    control("[data-stop-video]").hidden = !live;
    control("[data-stop-video]").disabled = !!session.busy;
    control("[data-native-camera]").hidden = !fallback || session.busy;
    control("[data-native-camera]").textContent = video ? "Elegir o grabar video" : "Elegir o tomar foto";
    byId("cameraTimer").hidden = !live;
    byId("cameraNotice").textContent = message || (fallback
      ? video && !session.audio
        ? "La cámara del dispositivo puede grabar sonido. El CRM lo quitará antes de enviar."
        : "Usa la cámara o la galería de tu dispositivo."
      : "");
    camera.classList.toggle("is-recording",live);
    camera.classList.toggle("use-device",fallback && !session.busy);
  }

  async function connectCamera(session, deviceId) {
    session.busy = true;
    session.stream?.getTracks().forEach(track => track.stop());
    session.stream = null;
    const video = camera.querySelector("video");
    video.srcObject = null;
    renderCamera(session, "Abriendo la cámara…");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          ...(deviceId ? { deviceId: { exact:deviceId } } : { facingMode:{ ideal:session.facing } }),
          width:{ ideal:1280 }, height:{ ideal:720 },
        },
      });
      if (capture !== session) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      session.stream = stream;
      video.srcObject = stream;
      await video.play();
      if (capture !== session) return;
      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings();
      session.deviceId = settings.deviceId;
      session.facing = settings.facingMode || session.facing;
      track.onended = () => {
        if (capture !== session || session.stream !== stream) return;
        if (session.recorder) finishVideo(session);
        else {
          session.stream = null;
          video.srcObject = null;
          renderCamera(session);
        }
      };
      if (navigator.mediaDevices.enumerateDevices) {
        navigator.mediaDevices.enumerateDevices().then(devices => {
          if (capture !== session || session.stream !== stream) return;
          session.devices = devices.filter(device => device.kind === "videoinput");
          if (!session.busy && !session.recorder) renderCamera(session);
        }).catch(()=>{});
      }
    } catch {
      if (capture !== session) return;
      session.stream?.getTracks().forEach(track => track.stop());
      session.stream = null;
      video.srcObject = null;
    }
    session.busy = false;
    renderCamera(session);
  }

  function finishVideo(session) {
    if (!session?.recorder || session.recorder.state === "inactive") return;
    session.busy = true;
    clearInterval(session.timer);
    renderCamera(session, "Preparando la vista previa…");
    session.recorder.stop();
  }

  async function recordVideo(session) {
    if (session.busy || session.recorder || session.mode !== "video" || !session.stream) return;
    session.busy = true;
    if (session.audio) {
      renderCamera(session, "Activando el micrófono…");
      try {
        const mic = await navigator.mediaDevices.getUserMedia({ audio:true, video:false });
        if (capture !== session || !session.stream) {
          mic.getTracks().forEach(track => track.stop());
          session.busy = false;
          renderCamera(session);
          return;
        }
        session.mic = mic;
      } catch {
        session.busy = false;
        session.audio = false;
        renderCamera(session, "No se pudo activar el micrófono. Puedes grabar sin audio.");
        return;
      }
    }
    // Preview never includes audio. Only add an audio track to the recorder
    // after a deliberate opt-in, without changing the preview stream.
    const tracks = [...session.stream.getVideoTracks(), ...(session.mic?.getAudioTracks() || [])];
    const parts = [];
    let size = 0;
    try {
      const types = [
        session.audio ? "video/mp4;codecs=avc1.42E01E,mp4a.40.2" : "video/mp4;codecs=avc1.42E01E",
        "video/mp4", session.audio ? "video/webm;codecs=vp8,opus" : "video/webm;codecs=vp8", "video/webm"
      ];
      const mimeType = types.find(type => MediaRecorder.isTypeSupported?.(type));
      const recorder = new MediaRecorder(new MediaStream(tracks), {
        ...(mimeType ? { mimeType } : {}), videoBitsPerSecond:2500000,
      });
      recorder.ondataavailable = event => {
        if ((capture !== session && !session.keep) || !event.data.size) return;
        parts.push(event.data);
        size += event.data.size;
        if (size >= 90 * 1024 * 1024) finishVideo(session);
      };
      recorder.onerror = () => captureFailure(session,"No se pudo grabar el video. Vuelve a intentarlo.");
      recorder.onstop = () => {
        if (session.draft.disposed || (capture !== session && !session.keep)) return;
        session.draft.stopping = false;
        if (capture === session) cancelCapture();
        if (!parts.length) return setFeedback(session.draft, "No se grabó video. Intenta de nuevo.",true);
        const type = (parts[0].type || recorder.mimeType || "video/webm").split(";")[0];
        const ext = type === "video/mp4" ? "mp4" : "webm";
        const file = new File(parts, "video-" + Date.now() + "." + ext, {type});
        addFiles(session.draft,[file],false,{ recorded:true, sourceHasAudio:session.audio });
        if (size >= 90 * 1024 * 1024) setFeedback(session.draft, "Se detuvo la grabación por el tamaño del archivo.");
      };
      recorder.start(1000);
      session.recorder = recorder;
      session.busy = false;
      const started = performance.now();
      byId("cameraTimer").textContent = "0:00";
      session.timer = setInterval(() => {
        const seconds = Math.floor((performance.now() - started)/1000);
        byId("cameraTimer").textContent = Math.floor(seconds / 60) + ":" + String(seconds%60).padStart(2,"0");
      },250);
      renderCamera(session);
    } catch {
      session.mic?.getTracks().forEach(track => track.stop());
      session.mic = null;
      session.busy = false;
      session.nativeVideo = true;
      renderCamera(session);
    }
  }

  camera.addEventListener("click", event => {
    const button = event.target.closest("button");
    const session = capture;
    if (!button || button.disabled || session?.kind !== "camera" || session.busy) return;
    const data = button.dataset;
    if ("stopVideo" in data) return finishVideo(session);
    if (session.recorder) return;
    if (data.cameraMode) session.mode = data.cameraMode;
    if ("cameraAudio" in data) session.audio = !session.audio;
    if ("switchCamera" in data) {
      session.facing = session.facing === "environment" ? "user" : "environment";
      const devices = session.devices || [];
      const index = devices.findIndex(device => device.deviceId === session.deviceId);
      const next = devices.length ? devices[(index+1)%devices.length] : null;
      return connectCamera(session, next?.deviceId);
    }
    if ("recordVideo" in data) return recordVideo(session);
    if ("nativeCamera" in data) {
      const name = session.mode === "video" ? "cameraVideoFile" : "cameraFile";
      form.elements[name].dataset.audio = String(session.audio);
      cancelCapture();
      return pick(name);
    }
    renderCamera(session);
  });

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
    if (session?.mode !== "photo" || session.busy || !video.videoWidth) return;
    session.busy = true;
    renderCamera(session);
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
    if (!document.hidden) return;
    if (capture?.kind === "camera") {
      if (capture.recorder) {
        capture.keep = true;
        capture.draft.stopping = true;
      }
      cancelCapture();
    } else if (capture?.recorder?.state === "recording") recording.querySelector("[data-pause-voice]").click();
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
    if ("toggleVideoAudio" in data) return toggleVideoAudio(active);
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

  // Enter can open this review but never authorize a charge. The recipient and file
  // must still match the preview when a person confirms a template send.
  review.id = "waTemplateReview";
  review.setAttribute("aria-labelledby", "waTemplateTitle");
  document.body.append(review);
  let catalogRequest;
  function closeReview() {
    catalogRequest?.abort();
    catalogRequest = null;
    if (review.open) review.close();
    review.replaceChildren();
  }

  function showManualSend(draft) {
    const recipient = draft.conversation.phone || draft.conversation.contactId;
    const phone = normalizePhone(recipient);
    const text = input.value.trim();
    const item = selected(draft);
    const file = item?.prepared;
    const files = draft.items.map(i => i.prepared);
    let shareable = false;
    try { shareable = file && navigator.share && navigator.canShare?.({ files }); } catch {}
    closeReview();
    review.innerHTML = `<header><h2 id="waTemplateTitle">Continuar en WhatsApp</h2>
        <button type="button" aria-label="Cerrar" data-wa-cancel>×</button></header>
      <p>Para <strong dir="auto">${escapeHtml(getConversationDisplayName(draft.conversation))}</strong> · ${escapeHtml(recipient || "")}</p>
      <p class="wa-template-body" dir="auto"></p>
      <p>Después de 24 horas, Meta solo acepta plantillas aprobadas desde el CRM. Puedes continuar en WhatsApp o esperar a que el cliente escriba.</p>
      <p>${file ? "Si abres el chat, adjunta los archivos manualmente. " : ""}${draft.reply ? "La cita se queda en el CRM. " : ""}El borrador se conservará aquí.</p>
      <div class="wa-billing-actions">
        ${shareable ? '<button type="button" data-wa-forward-files>Compartir archivos</button>' : ""}
        ${/^\d{7,15}$/.test(phone) ? '<button type="button" data-wa-open-text>Abrir WhatsApp</button>' : ""}
        <button type="button" data-wa-refresh-window>Actualizar</button>
      </div>`;
    review.querySelector(".wa-template-body").textContent = [file?.name, text].filter(Boolean).join(" · ");
    review.querySelector("[data-wa-cancel]").onclick = closeReview;
    review.querySelector("[data-wa-refresh-window]").onclick = () => {
      closeReview();
      replyWindow.verify();
    };
    const valid = () => {
      const ok = draft === active && canEdit() && normalizePhone(active.conversation.phone || active.conversation.contactId) === phone &&
        text === input.value.trim() && files.length === draft.items.length &&
        files.every((f,i) => f === draft.items[i].prepared);
      if (!ok) { closeReview(); toast("El borrador cambió. Vuelve a revisarlo."); }
      return ok;
    };
    const open = review.querySelector("[data-wa-open-text]");
    if (open) open.onclick = () => {
      if (!valid()) return;
      window.open("https://wa.me/" + phone + (text ? "?text=" + encodeURIComponent(text) : ""), "_blank", "noopener,noreferrer");
      closeReview();
    };
    const share = review.querySelector("[data-wa-forward-files]");
    if (share) share.onclick = async () => {
      if (!valid()) return;
      try { await navigator.share({files}); if (draft === active) closeReview(); }
      catch (error) { if (error.name !== "AbortError") toast("Guarda y adjunta los archivos directamente en WhatsApp."); }
    };
    review.showModal();
  }

  async function showTemplates() {
    const draft = active;
    const item = selected(draft);
    const file = item?.prepared;
    if (!canEdit() || !replyWindow.closed || !file || item.error || !["image","video"].includes(item.type)) return;
    if (item.shareLink) return showManualSend(draft);
    const recipient = draft.conversation.phone;
    const comment = item.text || "";
    const count = draft.items.length;
    body.querySelector("video")?.pause();
    closeReview();
    const request = catalogRequest = new AbortController();
    const title = item.type === "video" ? "video" : "foto";
    review.innerHTML = `<header><h2 id="waTemplateTitle">Enviar con plantilla</h2>
        <button type="button" aria-label="Cerrar" data-wa-cancel>×</button></header>
      <p>Para <strong dir="auto">${escapeHtml(getConversationDisplayName(draft.conversation))}</strong> · ${escapeHtml(recipient || "")}</p>
      <div class="wa-template-file">
        ${item.type === "video" ? '<video playsinline muted controls preload="metadata"></video>' : '<img alt="Foto seleccionada">'}
        <div><strong dir="auto">${escapeHtml(file.name)}</strong><small>${formatBytes(file.size)}${item.type==="video" && (item.mute || item.sourceHasAudio===false) ? " · Sin audio" : ""}</small></div>
      </div>
      <div data-wa-options role="status">Consultando plantillas de Meta…</div>`;
    review.querySelector("video,img").src = item.url;
    review.querySelector("[data-wa-cancel]").onclick = closeReview;
    review.showModal();
    const options = review.querySelector("[data-wa-options]");
    if (draft.reply || (count > 1 && comment.trim())) {
      options.textContent = draft.reply
        ? "La plantilla no admite citas. Quita la cita y vuelve a pulsar Enviar. El archivo se conserva."
        : "Las plantillas usan texto fijo. Quita el comentario de esta foto o video, o deja un solo archivo.";
      return;
    }
    try {
      const result = await api("/api/whatsapp/media-templates", {signal:request.signal});
      if (request !== catalogRequest) return;
      if (!result.allowed) {
        options.textContent = "Para usar plantillas entra con el código de administración. También puedes compartir el archivo desde tu teléfono.";
        return;
      }
      replyWindow.billing(result.billing?.blocked === true);
      if (result.billing?.blocked) {
        const share = form.querySelector("[data-wa-share]");
        options.innerHTML = `<div class="wa-billing">
            <strong>Meta bloqueó el envío por un problema de pago</strong>
            <p>Revisa WhatsApp Bormex en Cuentas de mensajes. Tu archivo se conserva.</p>
            <a href="https://business.facebook.com/latest/billing_hub?business_id=1209100500255320" target="_blank" rel="noopener noreferrer">Revisar facturación de WhatsApp ↗</a>
          </div>
          <p>${share.hidden ? "Guarda el archivo y adjúntalo al chat en WhatsApp." : "Para compartirlo ahora, elige WhatsApp y el contacto en tu dispositivo."}</p>
          <div class="wa-billing-actions">
            <button type="button" data-wa-manual>${share.hidden ? "Volver al archivo" : "Compartir " + title}</button>
            <button type="button" data-wa-recheck>Volver a consultar</button>
          </div>`;
        options.querySelector("[data-wa-recheck]").onclick = showTemplates;
        options.querySelector("[data-wa-manual]").onclick = () => {
          const ready = request === catalogRequest && active === draft && canEdit() &&
            selected(active) === item && item.prepared === file && draft.conversation.phone === recipient;
          closeReview();
          if (ready && !share.hidden) share.click();
        };
        return;
      }
      const matches = result.templates.filter(option => option.type === item.type && option.status === "APPROVED");
      if (!matches.length) {
        options.textContent = result.pending?.includes(item.type)
          ? "Meta está revisando la plantilla. Podrás usarla cuando la apruebe."
          : "Aún no hay una plantilla aprobada para esta " + (item.type === "image" ? "foto." : "clase de archivo.") +
            " Se necesita una plantilla con encabezado de " + title + " y texto fijo. Puedes compartir el archivo desde el teléfono.";
        return;
      }
      options.innerHTML = `<label ${matches.length === 1 ? "hidden" : ""}>Plantilla aprobada<select data-wa-choice>${matches.map((option,i) =>
        `<option value="${i}">${escapeHtml(option.name)} · ${escapeHtml(option.language)}</option>`).join("")}</select></label>
        <p class="wa-template-body" dir="auto"></p>
        ${count > 1 ? "<p>Se enviará solo este archivo. Los demás quedarán pendientes.</p>" : ""}
        ${comment.trim() ? "<p>Se enviará el texto aprobado. Tu comentario quedará como borrador sin enviar.</p>" : ""}
        <p><span data-wa-category></span> · Meta puede cobrar este envío.</p>
        <label class="wa-template-confirm"><input type="checkbox"> El cliente pidió este archivo y aceptó recibirlo por WhatsApp.</label>
        <button type="button" data-wa-confirm disabled>Enviar ${title} con plantilla</button>`;
      const select = options.querySelector("select");
      const consent = options.querySelector("input");
      const confirm = options.querySelector("button");
      const update = () => {
        const option = matches[select.selectedIndex];
        options.querySelector(".wa-template-body").textContent = option.text;
        options.querySelector("[data-wa-category]").textContent = option.category === "UTILITY" ? "Utilidad" : "Marketing";
        consent.checked = false;
        confirm.disabled = true;
      };
      select.onchange = update;
      consent.onchange = () => { confirm.disabled = !consent.checked; };
      update();
      confirm.onclick = () => {
        if (request !== catalogRequest || !consent.checked || confirm.disabled) return;
        confirm.disabled = true;
        const choice = matches[select.selectedIndex];
        if (active !== draft || selected(active) !== item || draft.conversation.phone !== recipient ||
            item.prepared !== file || !canEdit() || !replyWindow.closed || draft.items.length !== count ||
            draft.reply || (item.text || "") !== comment || item.error || item.shareLink || !whatsappReady) {
          closeReview();
          return toast("El chat o el archivo cambió. Revisa el borrador antes de enviar.");
        }
        closeReview();
        submitDraft({...choice, confirmed:true});
      };
    } catch (error) {
      if (request === catalogRequest) options.textContent = error.status ? error.message : "No se pudo consultar a Meta. Vuelve a intentarlo.";
    }
  }

  // Held Enter from the composer must never confirm a billable send.
  review.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.repeat || event.target.closest("[data-wa-confirm]"))) event.preventDefault();
    event.stopPropagation();
  });
  for (const name of ["click","paste"]) review.addEventListener(name,event=>event.stopPropagation());
  review.addEventListener("cancel",event=>{ event.preventDefault(); closeReview(); });
  form.querySelector("[data-wa-template]").addEventListener("click", showTemplates);

  form.addEventListener("submit", event => {
    event.preventDefault();
    submitDraft();
  });

  async function submitDraft(mediaTemplate) {
    if (!canEdit() || (!mediaTemplate && (submit.disabled || submit.hidden))) return;
    const draft = active, view = viewVersion;
    // If the user sends immediately after opening the chat, finish the first
    // check before uploading. Never submit a different draft after the await.
    const pendingCheck = replyWindow.pending || messenger.pending;
    if (!mediaTemplate && pendingCheck) {
      if (draft.checking) return;
      const value = input.value, items = draft.items.slice(), reply = draft.reply;
      draft.checking = true;
      const confirmed = messenger.confirmed;
      try { await pendingCheck; } finally { draft.checking = false; }
      if (messenger.pending || confirmed !== messenger.confirmed) return;
      if (view !== viewVersion || draft !== active || !canEdit() || submit.disabled || submit.hidden ||
          value !== input.value || reply !== draft.reply || items.length !== draft.items.length ||
          items.some((item, i) => item !== draft.items[i])) return;
    }
    if (replyWindow.closed && !mediaTemplate) {
      if (review.open || draft.conversation.channel !== "whatsapp") return;
      return ["image","video"].includes(selected(draft)?.type) ? showTemplates() : showManualSend(draft);
    }
    if (mediaTemplate && !replyWindow.closed) return;
    // This opt-in belongs only to this chat and the manually submitted batch.
    const agent = draft.conversation.channel === "messenger" && messenger.consume(draft);
    draft.messengerError = false;
    const restoreFocus = [input, submit, document.body].includes(document.activeElement);
    clearTimeout(draft.feedbackTimer);
    for (const menu of form.querySelectorAll("details")) menu.open = false;
    let historyError = "", progressItem = null;
    try {
      await sendReplyBatch(draft, {
        templateItem: mediaTemplate ? selected(draft) : null,
        upload: (item, onProgress, recipient) => uploadFile(draft, item, onProgress, recipient),
        async send(payload) {
          const timer = setTimeout(() => {
            if (!draft.disposed && draft.sending) setFeedback(draft, "Esperando confirmación del canal…");
          }, 4000);
          try {
            if (mediaTemplate) payload.mediaTemplate = mediaTemplate;
            if (agent) payload.messengerAgent = true;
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
      if (mediaTemplate && [141006,131042].includes(Number(error.code)) && draft === active) replyWindow.billing(true);
      const messengerClosed = draft.conversation.channel === "messenger" && [2018278,2534022].includes(Number(error.code));
      if (messengerClosed) messenger.reject(draft);
      if (agent && error.status === 409) messenger.recheck(draft);
      const pending = draft.items.length && !expired && !messengerClosed && !agent && !mediaTemplate ? " Pulsa Enviar para reintentar solo lo pendiente." : "";
      const reason = messengerClosed && !agent && messenger.offersAgent(draft)
        ? "Venció el envío normal. Si respondes a una consulta pendiente, marca la casilla y pulsa Enviar."
        : error.message || "No se pudo completar el envío";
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
  }

  return { select, leave, reset, replyTo, clearRemovedReply, canForwardTo, prepareForward, hasFiles: () => !!active?.items.length,
    observeWindow(messages) {
      replyWindow.observe(messages);
      messenger.observe(messages);
    }, recoveryActions: replyWindow.actions };
}

// Only a customer message renews the service window. The server checks the
// full history again at send time, including when this tab has been suspended.
function createReplyWindow({ api, apiBlob, getActiveConversation, refreshButtons, restore, toast, normalizePhone }) {
  const notice = document.querySelector("[data-wa-window]");
  const thread = document.getElementById("messageThread");
  const native = notice.querySelector("[data-wa-native]");
  const share = notice.querySelector("[data-wa-share]");
  const templateButton = notice.querySelector("[data-wa-template]");
  const check = notice.querySelector("[data-wa-check]");
  const hint = notice.querySelector("[data-wa-hint]");
  let session = null;
  let expiryTimer, request, transfer;
  let blocked = false;
  const active = s => s && session === s && getActiveConversation()?.id === s.id;

  function paint(s) {
    if (!active(s)) return;
    const follow = thread.dataset.followBottom === "true";
    notice.hidden = !s.closed;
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
    templateButton.hidden = true;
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

  // A payment rejection concerns a paid send, not the customer's 24h window.
  const paymentFailure = m => [131042,141006].includes(Number(m.deliveryError?.code));
  const canRecover = m => m.channel === "whatsapp" && m.direction === "outbound" && m.status === "failed" &&
    (expired(m) || paymentFailure(m)) && m.attachments?.[0]?.storagePath && ["image","video"].includes(m.attachments[0].type);

  function canShareFile(file) {
    try { return Boolean(navigator.share && navigator.canShare?.({ files:[file] })); }
    catch { return false; }
  }

  const types = {
    image: { "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp" },
    video: { "video/mp4":"mp4", "video/3gpp":"3gp", "video/quicktime":"mov" },
  };
  const shareSupport = new Map();
  function supportsFileShare(attachment) {
    if (!navigator.share || !navigator.canShare || typeof File === "undefined") return false;
    const type = (attachment.mimeType || "").split(";")[0].toLowerCase() || (attachment.type === "video" ? "video/mp4" : "image/jpeg");
    const ext = types[attachment.type][type];
    if (!ext) return false;
    if (!shareSupport.has(type)) shareSupport.set(type, canShareFile(new File(["."], "archivo." + ext, {type})));
    return shareSupport.get(type);
  }

  function actions(message) {
    if (!canRecover(message)) return "";
    const attachment = message.attachments[0];
    const label = attachment.type === "video" ? "video" : "foto";
    const direct = supportsFileShare(attachment)
      ? `<button type="button" data-wa-share-recovery title="Elige la app y el contacto">Compartir ${label}</button>` : "";
    return `<div class="wa-recovery">${direct}<button type="button" data-wa-restore>Preparar ${label}</button>
      <button type="button" data-wa-save>Guardar ${label}</button></div>`;
  }

  async function shareRecovery(s, message, file, secondTap) {
    const fallback = "Guarda el archivo y adjúntalo en WhatsApp.";
    if (!canShareFile(file)) return toast(fallback);
    try {
      if (secondTap || navigator.userActivation?.isActive !== false) {
        await navigator.share({files:[file]});
        return;
      }
    } catch (error) {
      if (!active(s) || error.name === "AbortError") return;
      if (secondTap || error.name !== "NotAllowedError") return toast(fallback);
    }
    // A slow download can outlive the original tap. Retain only this file
    // in this chat, so the next explicit tap can open the picker synchronously.
    if (!active(s)) return;
    s.ready = { id:message.id, path:message.attachments[0].storagePath, file };
    toast("Archivo listo. Pulsa Compartir de nuevo y elige WhatsApp y el contacto.");
  }

  thread.addEventListener("click", async event => {
    const button = event.target.closest("[data-wa-restore],[data-wa-save],[data-wa-share-recovery]");
    if (!button) return;
    event.preventDefault();
    const s = session;
    if (!active(s) || transfer) return;
    const bubble = button.closest("[data-thread-key]");
    const id = bubble?.dataset.threadKey?.slice(4);
    const message = s.messages?.find(m => m.id === id && m.conversationId === s.id);
    if (!message || !canRecover(message)) return;
    const attachment = message.attachments[0];
    const direct = button.hasAttribute("data-wa-share-recovery");
    const download = button.hasAttribute("data-wa-save");
    const current = transfer = new AbortController();
    button.disabled = true;
    try {
      const ready = s.ready;
      s.ready = null;
      if (direct && ready?.id === id && ready.path === attachment.storagePath) {
        await shareRecovery(s, message, ready.file, true);
        return;
      }
      const video = attachment.type === "video";
      const blob = await apiBlob("/api/media/message/" + encodeURIComponent(id) + "/0/" + (video ? "video.mp4" : "foto.jpg"), { signal: current.signal });
      if (!active(s) || current.signal.aborted || !bubble.isConnected ||
          !s.messages?.some(m => m.id === id && m.conversationId === s.id && canRecover(m) &&
            m.attachments[0].storagePath === attachment.storagePath)) return;
      const type = blob.type.split(";")[0].toLowerCase();
      const ext = types[attachment.type][type];
      if (!blob.size || !ext) throw new Error();
      const name = (attachment.filename || (video ? "video" : "foto")).replace(/\.[^.]*$/, "").replace(/[\\/\x00-\x1f]/g, "_") + "." + ext;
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
      const file = new File([blob], name, { type });
      if (direct) {
        await shareRecovery(s, message, file, false);
        return;
      }
      const caption = message.mediaTemplate || paymentFailure(message) || /^\[(image|photo|video)\]$/i.test(message.text || "")
        ? "" : message.text || attachment.caption || "";
      restore(s.id, file, caption);
    } catch {
      if (active(s) && !current.signal.aborted) toast("No se pudo recuperar el archivo. Vuelve a intentarlo.");
    } finally {
      if (transfer === current) transfer = null;
      button.disabled = false;
    }
  });

  function updateShare(item) {
    const file = item?.prepared;
    const media = ["image","video"].includes(item?.type);
    const video = item?.type === "video";
    const shareLabel = video ? "Compartir video" : "Compartir foto";
    templateButton.hidden = !session?.closed || !media || !file || Boolean(item.error);
    const available = session?.closed && file && media && !item.error && canShareFile(file);
    // No persistent warning when a conversation is idle. The normal send
    // action routes through the live catalog, even after a past payment failure.
    notice.hidden = templateButton.hidden;
    if (!notice.hidden) {
      templateButton.textContent = blocked ? "Consultar plantilla" : "Ver plantilla";
      hint.textContent = blocked ? "Consulta si Meta ya habilitó el pago." : "Revisa el texto aprobado al enviar.";
    }
    share.textContent = shareLabel;
    share.hidden = !available;
    share.onclick = !available ? null : async () => {
      // User chooses the app and recipient. Never mark a system share as delivered.
      try { await navigator.share({ files: [file] }); }
      catch (error) { if (error.name !== "AbortError") toast("Guarda el archivo y adjúntalo en WhatsApp."); }
    };
  }

  check.addEventListener("click", verify);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) verify(); });
  return {
    select, actions, reject, updateShare, verify,
    billing(value) {
      blocked = value;
      if (active(session)) {
        refreshButtons();
      }
    },
    observe,
    get pending() { return session?.pending; },
    get closed() { return !!session?.closed; },
  };
}


// Meta determines whether a standard response is accepted. Some ad threads
// stay open longer than 24 hours. A tagged reply always needs an agent's
// explicit choice and a fresh server-side check for each outgoing message.
function createMessengerWindow({api, refreshButtons, getActiveConversation, clearRejection}) {
  const panel = document.querySelector("[data-msgr-window]");
  const hint = panel.querySelector("[data-msgr-hint]");
  const agent = panel.querySelector("[data-msgr-agent]");
  const label = agent.closest("label");
  const inbox = panel.querySelector("[data-msgr-inbox]");
  const check = panel.querySelector("[data-msgr-refresh]");
  let state = null;
  const current = s => s && s === state && s.id === getActiveConversation()?.id;
  const confirmed = () => Boolean(current(state) && state.eligible && agent.checked);

  function render(s) {
    if (!current(s)) return;
    panel.hidden = !(s.eligible || s.expired || s.draft.messengerClosed || s.error);
    label.hidden = !s.eligible;
    if (!s.eligible) agent.checked = false;
    inbox.hidden = !s.pageId;
    if (s.pageId) inbox.href = "https://business.facebook.com/latest/inbox/messenger?asset_id=" + encodeURIComponent(s.pageId);
    hint.textContent = s.error || (s.expired ? "Pasaron 7 días. Espera un mensaje nuevo del cliente."
      : s.eligible ? "Respuesta de agente hasta el " + new Date(s.until).toLocaleString("es-MX",
          {day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}) + "."
      : "Meta cerró el plazo. Espera un mensaje del cliente o actualiza el chat.");
    refreshButtons();
  }

  function verify(s) {
    if (!current(s)) return;
    s.pending = readWindow(s);
  }

  async function readWindow(s) {
    clearTimeout(s.timer);
    s.request?.abort();
    const request = s.request = new AbortController();
    check.disabled = true;
    const timeout = setTimeout(() => request.abort(), 7500);
    try {
      const info = await api("/api/conversations/" + encodeURIComponent(s.id) + "/window?channel=messenger", {signal:request.signal});
      if (!current(s) || request !== s.request) return;
      const at = Date.parse(info.lastInboundAt), now = Date.parse(info.serverTime);
      s.pageId = info.pageId;
      s.until = Date.parse(info.agentUntil);
      s.error = "";
      s.expired = s.draft.messengerExpired = s.until <= now;
      s.eligible = info.agentEligible === true && s.until > now;
      if (at && at > (s.draft.closedAtInbound || 0) && now - at < 86400000) {
        s.draft.messengerClosed = false;
        clearRejection(s.draft);
      }
      if (at) s.lastInbound = at;
      const next = s.eligible ? s.until : at + 86400000;
      if (next > now) s.timer = setTimeout(() => verify(s), Math.min(next - now + 1000, 604801000));
    } catch {
      if (!current(s) || request !== s.request) return;
      s.eligible = false;
      s.error = "No se pudo comprobar el plazo. Pulsa Actualizar para volver a consultarlo.";
    } finally {
      clearTimeout(timeout);
      if (current(s) && request === s.request) {
        s.pending = null;
        check.disabled = false;
        render(s);
      }
    }
  }

  function select(draft) {
    const chat = draft?.conversation;
    if (draft && state?.draft === draft && state.id === chat.id) return;
    clearTimeout(state?.timer);
    state?.request?.abort();
    state = null;
    panel.hidden = true;
    label.hidden = true;
    agent.checked = false;
    inbox.removeAttribute("href");
    if (chat?.channel !== "messenger") return;
    state = { draft, id:chat.id, pageId:chat.businessAccountId, latest:null, expired:draft.messengerExpired };
    verify(state);
  }

  function observe(messages) {
    const s = state;
    if (!current(s)) return;
    const m = messages.findLast(m => m.conversationId === s.id && m.direction === "inbound" && !m.reaction);
    if (!m || m.id === s.latest) return;
    const previous = s.latest;
    s.latest = m.id;
    if (Date.parse(m.at) > (s.lastInbound || 0) && (previous || s.lastInbound)) {
      agent.checked = false;
      s.eligible = false;
      label.hidden = true;
      verify(s);
    }
  }

  agent.addEventListener("change", () => {
    if (confirmed()) clearRejection(state.draft);
    refreshButtons();
  });
  check.addEventListener("click", () => { agent.checked = false; refreshButtons(); verify(state); });
  return {
    select, observe,
    lock(disabled) { agent.disabled = disabled; },
    get blocked() { return Boolean(state && (state.expired || state.draft.messengerClosed) && !confirmed()); },
    offersAgent(draft) { return state?.draft === draft && state.eligible; },
    get pending() { return state?.pending; },
    get confirmed() { return confirmed(); },
    consume(draft) {
      const selected = state?.draft === draft && confirmed();
      agent.checked = false;
      return selected;
    },
    reject(draft) {
      draft.messengerClosed = true;
      draft.messengerError = true;
      if (state?.draft !== draft) return;
      draft.closedAtInbound = state.lastInbound;
      render(state);
      if (!state.eligible) verify(state);
    },
    recheck(draft) { if (state?.draft === draft) verify(state); },
  };
}
