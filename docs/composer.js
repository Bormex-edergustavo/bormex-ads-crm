function replyItemReady(item) {
  return !item.error && (item.type === "text" ? !!item.text.trim() : !!item.prepared);
}

const shippingFlowText = "Para preparar tu guía de envío, completa los datos de quien recibe el paquete.";
function replyRecipientKey({id,channel,contactId,phone,businessAccountId}) {
  return JSON.stringify([id,channel,contactId,phone,businessAccountId]);
}

function shippingFlowProblem(draft) {
  const flow = draft.shippingFlow;
  if (draft.conversation.channel !== "whatsapp" || flow.recipient !== replyRecipientKey(draft.conversation) ||
      !/^[a-f0-9]{64}$/.test(flow.token) || draft.reply || draft.items.length || draft.text !== shippingFlowText) {
    return "El borrador cambió. Retíralo y vuelve a pedir los datos desde Guías.";
  }
  if (!(Date.parse(flow.expiresAt) > Date.now())) return "El formulario venció. Retíralo y prepara otro desde Guías.";
  return "";
}

// Each submission owns a fixed recipient and an ordered list. Never retry /messages in
// the background. Only an explicit rejection or a failed upload is safe to retry.
async function sendReplyBatch(draft, { upload, send, progress, accepted, paid }) {
  const { id, channel, phone, contactId, name, customName } = draft.conversation;
  const recipient = {
    channel, conversationId: id, to: channel === "whatsapp" ? phone : contactId,
    phone, contactId, name, customName: customName || "",
  };
  const total = draft.items.length;
  const flow = draft.shippingFlow;
  if (draft.sending || draft.disposed || draft.uncertain || (!paid && !total && !draft.text.trim()) ||
      !draft.items.every(replyItemReady)) return;
  if (paid && (channel !== "whatsapp" || flow || !paid.choice.confirmed ||
      (paid.type !== "text" && (total !== 1 || !["image","video"].includes(paid.type) ||
       draft.items[0].type !== paid.type || draft.items[0].shareLink)))) {
    throw new Error("Revisa la plantilla y el archivo antes de enviar.");
  }
  if (flow) {
    const problem = shippingFlowProblem(draft);
    if (problem) throw new Error(problem);
  }
  const reply = paid ? null : draft.reply;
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
        ...(paid ? {mediaTemplate:paid.choice} : {}),
        ...(flow ? { shippingFlow: { token:flow.token } } : {}),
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
      if (!rejected) draft.uncertain = paid
        ? {item, text:paid.choice.text, template:true}
        : {item,text};
      throw error;
    }
    if (draft.disposed) return;
    // A definitive WhatsApp rejection may also arrive in a successful HTTP
    // response. Render that receipt but leave the unsent text and quote intact.
    if (!paid && !flow && !total && channel === "whatsapp" && receipt.status === "failed" &&
        Number(receipt.deliveryError?.code) === 131047) {
      accepted(delta, null, receipt);
      throw Object.assign(new Error("El plazo de WhatsApp venció."), {code:131047, uncertain:false});
    }
    // Retire it before rendering. Even if the UI fails, it must not be sent twice.
    consume();
    const retainedReply = reply && draft.reply === reply ? reply : null;
    if (retainedReply) draft.reply = null;
    draft.accepted++;
    accepted(delta, item, receipt, retainedReply);
    if (receipt.status === "failed") throw new Error("El canal reportó un fallo. Revisa el mensaje en el chat.");
  };
  draft.sending = true;
  draft.accepted = 0;
  try {
    if (paid?.type === "text") {
      progress("Enviando plantilla…");
      await post("", null, () => {});
      return;
    }
    if (!total) {
      progress("Enviando mensaje…");
      await post(draft.text.trim(), null, () => { draft.text = ""; draft.shippingFlow = null; });
    }
    while (draft.items.length && !draft.disposed) {
      const item = draft.items[0];
      draft.index = draft.items.indexOf(item);
      const label = total > 1 ? `${total - draft.items.length + 1} de ${total} · ` : "";
      if (item.type === "text") {
        progress(label + "Enviando texto…");
        await post(item.text.trim(), item, () => { draft.items.shift(); });
        continue;
      }
      if (!item.uploaded) {
        progress(label + "Subiendo archivo…");
        const uploaded = await upload(item, text => progress(label + text), recipient);
        if (draft.disposed) return;
        if (!uploaded?.mediaId && !uploaded?.storagePath) throw new Error("La carga quedó incompleta.");
        item.uploaded = uploaded;
      }
      if (paid) {
        progress("Enviando archivo con plantilla…");
        await post("", item, () => {
          draft.items.shift();
          draft.text = item.text;
          draft.index = 0;
        });
        return;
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
  productGalleryTicket, apiBlob, normalizePhone, toast, getShippingDevice = () => ({}),
  api, apiForm, getActiveConversation, getMediaFileType, validateMediaUpload, formatBytes, escapeHtml,
  getConversationDisplayName, previewMessage, onAccepted, onFinished,
}) {
  const byId = id => document.getElementById(id);
  const form = byId("replyForm"), input = form.elements.text, submit = byId("sendApiButton");
  const flowHeader = form.querySelector(".shipping-flow-preview"), flowButton = form.querySelector(".shipping-flow-cta");
  const flowWindow = byId("shippingFlowWindow"), refreshWindow = byId("refreshShippingWindow");
  const consent = byId("confirmShippingUtility"), templateSend = byId("sendShippingUtility");
  const recipientOptIn = byId("confirmShippingMarketingOptIn");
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
  // Last free-text send per recipient in this session only. Never infer a
  // draft from a historical failure, a paid template or another operator.
  const pendingTexts = new Map();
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
    const separateText = first?.type !== "text" && first?.text.trim() && (first.type === "audio" || active.conversation.channel !== "whatsapp");
    quote.querySelector("small").hidden = active.items.length < 2 && !separateText;
    input.setAttribute("aria-describedby", "composerQuoteText");
  }

  function replyTo(message) {
    if (!canEdit() || active.shippingFlow || !message?.id || message.status === "failed" ||
        message.conversationId !== active.conversation.id) return false;
    const { channel } = active.conversation;
    if (!["whatsapp", "messenger", "instagram"].includes(channel) || (message.channel && message.channel !== channel)) return false;
    // Keep only a display summary in memory. The server resolves the original
    // message from its ID, never from the client-supplied text or attachments.
    pendingTexts.delete(active.conversation.id);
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
    for (const [key, sent] of pendingTexts) {
      if (sent.id === id) pendingTexts.delete(key);
      else if (sent.reply?.id === id) sent.reply = null;
    }
    for (const draft of drafts.values()) {
      if (draft.reply?.id !== id) continue;
      draft.reply = null;
      if (draft === active) renderQuote();
    }
  }

  form.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented ||
        (!active?.reply && !active?.shippingFlow) || !canEdit() || form.querySelector("details[open]")) return;
    event.preventDefault();
    event.stopPropagation();
    if (active.shippingFlow) return removeShippingFlow(active);
    cancelReply();
  });

  // The external wa.me link can only prefill the text. Keep the CRM draft intact.
  byId("openWhatsAppDraft").addEventListener("click", event => {
    if (active?.shippingFlow) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (active?.reply && (input.value.trim() || active.items.length) &&
        !window.confirm("WhatsApp se abrirá sin la cita. Tu borrador se conservará aquí. ¿Continuar?")) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  function dispose(item) {
    item.controller?.abort();
    if (item.url) URL.revokeObjectURL(item.url);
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
      skip.textContent = active.uncertain.item?.file ? "Retirar archivo sin reenviarlo" : "Retirar texto sin reenviarlo";
      if (active.shippingFlow) skip.textContent = "Retirar formulario sin reenviarlo";
      if (active.reply) skip.textContent = "Retirar mensaje y cita sin reenviarlos";
      if (active.uncertain.template) skip.textContent = active.uncertain.item ?
        "Ya revisé el chat. Retirar archivo y conservar comentario" : "Ya revisé el chat. Conservar borrador";
      feedback.append(" ", skip);
    }
  }

  function sizeInput() {
    input.style.height = "auto";
    input.style.height = `${Math.min(120, Math.max(38, input.scrollHeight))}px`;
  }

  // A paid delivery is a separate, explicit action. Never store consent on
  // a draft, or reuse an approval after a change of chat or service window.
  let templateCheck = null;
  const templateNotes = {
    checking: "Ya pasaron 24 h. Consultando la plantilla de WhatsApp…",
    approved: "Ya pasaron 24 h. La plantilla abre el mismo formulario en WhatsApp.",
    marketing: "Ya pasaron 24 h. Meta clasifica esta plantilla como marketing. Abre el mismo formulario en WhatsApp.",
    pending: "Ya pasaron 24 h. Meta está revisando la plantilla. Si el cliente escribe, podrás enviar el formulario directamente.",
    billing: "Revisa la facturación de WhatsApp en Meta o espera a que el cliente escriba.",
    expired: "Esta solicitud ya terminó. Retira el borrador y abre Guías para revisar los datos.",
    unavailable: "La plantilla de WhatsApp no está disponible. Pulsa Actualizar o espera a que el cliente escriba.",
    unauthorized: "Abre Guías para comprobar la autorización de este equipo.",
  };
  function clearTemplate() {
    templateCheck?.controller.abort();
    templateCheck = null;
    consent.checked = false;
    recipientOptIn.checked = false;
  }
  async function checkTemplate(draft) {
    const flow = draft.shippingFlow;
    const controller = new AbortController();
    const check = templateCheck = { flow, status:"checking", controller };
    const timeout = setTimeout(() => controller.abort(), 18000);
    try {
      const result = await api("/api/shipping", {method:"POST", redirect:"error", signal:controller.signal, body:JSON.stringify({
        action:"flow-status", conversationId:draft.conversation.id, id:flow.id, ...getShippingDevice(),
      })});
      check.status = ["approved","pending","expired","billing"].includes(result?.utilityStatus) ? result.utilityStatus : "unavailable";
      if (check.status === "approved") {
        const reference = "BMX-" + flow.id.slice(0,8).toUpperCase();
        if (typeof result.utilityText === "string" && result.utilityText.includes(reference) &&
            !/https?:|www\./i.test(result.utilityText)) check.preview = result.utilityText;
        else check.status = "unavailable";
      } else if (result?.marketingStatus === "approved" && ["pending","unavailable"].includes(result.utilityStatus)) {
        check.status = "marketing";
        check.preview = shippingFlowText;
      }
    } catch (error) {
      check.status = error.status === 403 ? "unauthorized" : "unavailable";
    } finally {
      clearTimeout(timeout);
    }
    if (templateCheck === check && draft === active && draft.shippingFlow === flow && !draft.disposed) updateButtons();
  }
  consent.addEventListener("change", updateButtons);
  recipientOptIn.addEventListener("change", updateButtons);

  // The template is its own message. Keep the original draft (including
  // quotes and captions) until the customer answers and an agent sends it.
  const reviewDialog = byId("waTemplateDialog");
  const reviewButton = form.querySelector("[data-wa-templates]");
  const reviewChoice = byId("waTemplateChoice"), reviewStatus = byId("waTemplateStatus");
  const reviewCharge = byId("waTemplateConfirm"), reviewOptIn = byId("waTemplateOptIn");
  const reviewSend = byId("waTemplateSend"), reviewRetry = byId("waTemplateRetry");
  const templateLabels = {
    bormex_atencion_consulta_v1: "Continuar una consulta",
    bormex_revision_diseno_v1: "Revisar diseño afectado",
    bormex_foto_solicitada_v1: "Enviar la foto solicitada",
    bormex_video_solicitado_v1: "Enviar el video solicitado",
  };
  let review = null;

  function resetCharge() {
    reviewCharge.checked = reviewOptIn.checked = false;
    reviewSend.disabled = true;
  }
  function closeReview() {
    review?.controller.abort();
    review = null;
    resetCharge();
    if (reviewDialog.open) reviewDialog.close();
  }
  function currentReview(r) {
    return r && r === review && r.draft === active && r.view === viewVersion && canEdit() &&
      whatsappReady && replyWindow.closed && !replyWindow.pending && !active.shippingFlow &&
      r.recipient === replyRecipientKey(active.conversation) &&
      r.recipient === replyRecipientKey(getActiveConversation()) &&
      r.input === input.value && r.reply === active.reply && r.item === selected(active) &&
      r.count === active.items.length && r.prepared === r.item?.prepared;
  }
  function selectedOption() {
    return review?.options.find(t => t.name === reviewChoice.value);
  }
  function checkCharge() {
    const option = selectedOption();
    reviewSend.disabled = !currentReview(review) || !option || !reviewCharge.checked ||
      (option.category === "MARKETING" && !reviewOptIn.checked);
  }
  function showOption() {
    resetCharge();
    const option = selectedOption();
    if (!option || !currentReview(review)) return;
    const media = option.type !== "text", marketing = option.category === "MARKETING";
    const file = byId("waTemplateAttachment");
    file.hidden = !media;
    file.textContent = media ? review.prepared.name : "";
    byId("waTemplatePreview").textContent = option.text;
    byId("waTemplateNote").textContent = (media ?
      "Solo se enviarán este archivo y el texto aprobado. " :
      "Solo se enviará el texto aprobado. ") +
      (media ? "El comentario queda en el chat. " : "Tu borrador queda en el chat. ") +
      "Podrás enviar texto libre cuando el cliente responda.";
    byId("waTemplatePermission").hidden = !marketing;
    byId("waTemplateCharge").textContent = marketing ?
      "Acepto el posible cargo de Meta a tarifa de marketing." :
      "Acepto el posible cargo de Meta por esta plantilla de servicio.";
  }
  function unavailable(message) {
    reviewStatus.hidden = false;
    reviewStatus.textContent = message;
    reviewRetry.hidden = false;
    reviewSend.hidden = true;
    byId("waTemplateOptions").hidden = true;
    resetCharge();
  }
  async function openReview() {
    if (!canEdit() || !whatsappReady || !replyWindow.closed || replyWindow.pending ||
        active.shippingFlow || active.conversation.channel !== "whatsapp") return;
    closeReview();
    const draft = active, item = selected(draft);
    if (input.value !== (item || draft).text) syncInput();
    const r = review = { draft, item, prepared:item?.prepared, count:draft.items.length, reply:draft.reply,
      recipient:replyRecipientKey(draft.conversation), input:input.value, view:viewVersion,
      controller:new AbortController(), options:[] };
    if (!currentReview(r)) return closeReview();
    const contact = getConversationDisplayName(draft.conversation);
    const phone = draft.conversation.phone || draft.conversation.contactId;
    byId("waTemplateRecipient").textContent = [...new Set([contact,phone].filter(Boolean))].join(" · ");
    byId("waTemplateOptions").hidden = reviewRetry.hidden = reviewSend.hidden = true;
    reviewStatus.hidden = false;
    reviewStatus.textContent = "Consultando plantillas y facturación en Meta…";
    reviewDialog.showModal();
    const timeout = setTimeout(() => r.controller.abort(), 16000);
    try {
      const {deviceToken} = getShippingDevice();
      r.deviceToken = deviceToken;
      const catalog = await api("/api/whatsapp/media-templates", {
        ...(deviceToken ? {method:"POST",body:JSON.stringify({deviceToken})} : {}),
        signal:r.controller.signal, redirect:"error", cache:"no-store",
      });
      if (r !== review) return;
      if (!currentReview(r)) return closeReview();
      if (catalog.allowed !== true) return unavailable("Este navegador necesita autorización. Verifica el equipo en Guías o entra como administrador.");
      if (catalog.billing?.blocked) return unavailable("Meta bloqueó las plantillas por un problema de pago de WhatsApp Business. Revisa la facturación.");
      if (catalog.billing?.blocked !== false) return unavailable("No se pudo comprobar la facturación de WhatsApp. Pulsa Actualizar.");
      const media = r.count === 1 && item?.prepared && !item.shareLink &&
        ["image","video"].includes(item.type) ? item.type : "";
      r.options = catalog.templates.filter(t => t.status === "APPROVED" && t.language === "es_MX" &&
        ["UTILITY","MARKETING"].includes(t.category) && (t.type === "text" || (media && t.type === media)) &&
        Object.hasOwn(templateLabels,t.name) && t.text?.trim())
        .sort((a,b) => Number(a.type==="text")-Number(b.type==="text") ||
          Number(a.category==="MARKETING")-Number(b.category==="MARKETING") || a.name.localeCompare(b.name));
      if (!r.options.length) {
        const pending = catalog.pending?.some(type => type === "text" || type === media);
        return unavailable(pending ? "Meta está revisando la plantilla. Pulsa Actualizar más tarde o usa Abrir WhatsApp para enviar tu borrador." :
          "No hay una plantilla aprobada para este mensaje. Puedes abrir WhatsApp para enviarlo manualmente.");
      }
      reviewChoice.replaceChildren();
      for (const t of r.options) {
        const option = document.createElement("option");
        option.value = t.name;
        option.textContent = templateLabels[t.name];
        reviewChoice.append(option);
      }
      reviewChoice.value = r.options[0].name;
      reviewStatus.hidden = true;
      byId("waTemplateOptions").hidden = reviewSend.hidden = false;
      showOption();
    } catch (error) {
      if (r === review) unavailable(r.controller.signal.aborted ? "La consulta tardó demasiado. Pulsa Actualizar." :
        error.status === 403 ? "Verifica la autorización de este equipo en Guías." :
        "No se pudieron consultar las plantillas. Revisa la conexión y pulsa Actualizar.");
    } finally { clearTimeout(timeout); }
  }
  reviewButton.addEventListener("click", () => openReview());
  reviewRetry.addEventListener("click", () => openReview());
  byId("waTemplateCancel").addEventListener("click", closeReview);
  reviewDialog.addEventListener("cancel", closeReview);
  reviewDialog.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target !== reviewChoice) event.preventDefault();
  });
  reviewChoice.addEventListener("change", showOption);
  reviewCharge.addEventListener("change", checkCharge);
  reviewOptIn.addEventListener("change", checkCharge);
  reviewSend.addEventListener("click", () => {
    checkCharge();
    const option = selectedOption();
    if (reviewSend.disabled || !reviewDialog.open || reviewSend.hidden || !option) return;
    const choice = {name:option.name,language:option.language,category:option.category,text:option.text,confirmed:true,
      ...(option.category === "MARKETING" ? {recipientOptIn:true} : {}),
      ...(review.deviceToken ? {deviceToken:review.deviceToken} : {})};
    const paid = {choice,type:option.type};
    closeReview();
    submitDraft(false, paid);
  });

  function updateButtons() {
    if (review && !currentReview(review)) closeReview();
    reviewButton.disabled = !whatsappReady || !!replyWindow.pending || !replyWindow.closed || !canEdit();
    const draft = active, count = draft?.items.length || 0;
    const wa = draft?.conversation.channel === "whatsapp", disabled = Boolean(locked(draft));
    const flow = Boolean(draft?.shippingFlow);
    const flowProblem = flow && shippingFlowProblem(draft);
    const needsWindow = flow && !flowProblem && !replyWindow.open && (replyWindow.closed || !replyWindow.pending);
    if (!needsWindow || !replyWindow.closed || replyWindow.pending || !whatsappReady || draft.uncertain) clearTemplate();
    else if (!disabled && templateCheck?.flow !== draft.shippingFlow) {
      clearTemplate();
      checkTemplate(draft);
    }
    const marketing = templateCheck?.status === "marketing";
    const approved = templateCheck?.status === "approved" || marketing;
    flowWindow.hidden = !needsWindow;
    refreshWindow.disabled = disabled || !!replyWindow.pending || templateCheck?.status === "checking";
    byId("shippingUtilityConsent").hidden = templateSend.hidden = !approved;
    byId("shippingMarketingConsent").hidden = !marketing;
    const charge = byId("shippingChargeLabel");
    const chargeText = marketing ? "Acepto el posible cargo de Meta a tarifa de marketing." : "Acepto el posible cargo de Meta por este envío.";
    if (charge.textContent !== chargeText) charge.textContent = chargeText;
    consent.disabled = disabled || !approved;
    recipientOptIn.disabled = disabled || !marketing;
    templateSend.disabled = consent.disabled || !consent.checked || (marketing && !recipientOptIn.checked);
    const pending = draft && !draft.items.every(replyItemReady);
    const mixed = draft?.items.some(item => item.type === "text");
    const mic = wa && !count && !input.value.trim() && !draft.sending && !draft.uncertain;
    renderQuote();
    form.classList.toggle("has-shipping-flow", flow);
    if (flowHeader) flowHeader.hidden = !flow;
    if (flowButton) flowButton.hidden = !flow;
    if (flow) {
      const hint = byId("shippingFlowHint");
      const preview = approved ? templateCheck.preview : draft.text;
      if (input.value !== preview) {
        input.value = preview;
        sizeInput();
      }
      const note = flowProblem || (!whatsappReady ? "WhatsApp sin conexión" :
        replyWindow.pending ? "Comprobando el plazo de WhatsApp…" :
        replyWindow.open ? "Se abre en WhatsApp · Revisa y pulsa Enviar" :
        templateNotes[templateCheck?.status] || "No se pudo comprobar el plazo de WhatsApp. Pulsa Actualizar.");
      if (hint.textContent !== note) hint.textContent = note;
      hint.classList.toggle("is-error", Boolean(flowProblem));
      byId("removeShippingFlow").disabled = disabled;
      input.setAttribute("aria-describedby","shippingFlowHint");
    } else if (input.getAttribute?.("aria-describedby") === "shippingFlowHint") {
      input.removeAttribute("aria-describedby");
    }
    form.classList.toggle("is-sending", Boolean(draft?.sending));
    form.querySelector(".composer-pill").hidden = !draft || !!draft.uncertain || capture?.kind === "voice";
    picker.inert = disabled || flow;
    form.querySelector(".composer-emojis").inert = disabled || flow;
    input.readOnly = disabled || flow;
    byId("openWhatsAppDraft").hidden = !wa || flow;
    byId("recordVoice").hidden = !mic;
    picker.querySelector("[data-record-voice]").hidden = !wa;
    submit.hidden = !!mic || needsWindow;
    replyWindow.updateShare(disabled || flow ? null : draft, input.value.trim());
    messenger.lock(disabled);
    submit.disabled = disabled || Boolean(flowProblem) || needsWindow || messenger.blocked || (wa && !whatsappReady) || pending || (!count && !input.value.trim());
    const title = draft?.sending ? "Enviando…" : messenger.blocked ? "Revisa el plazo de Messenger" :
      messenger.confirmed ? "Enviar respuesta de agente" : wa && !whatsappReady ? "WhatsApp sin conexión" :
      flow ? "Enviar formulario de WhatsApp" : wa && replyWindow.closed ? "Revisar plantillas de WhatsApp" :
      pending ? "Revisa los mensajes pendientes" : count > 1 ? `Enviar ${count} ${mixed ? "mensajes" : "archivos"}` : "Enviar mensaje";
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
    const textOnly = item.type === "text";
    const hasText = draft.items.some(it => it.type === "text");
    const preview = byId("replyFilePreview");
    preview.setAttribute("aria-label", hasText ? "Vista previa de mensajes" : "Vista previa de archivos");
    thumbs.setAttribute("aria-label", hasText ? "Mensajes a enviar" : "Archivos a enviar");
    const remove = preview.querySelector("[data-remove-reply-file]");
    remove.title = textOnly ? "Quitar mensaje" : "Quitar archivo";
    remove.setAttribute("aria-label", remove.title);
    byId("replyFilename").textContent = textOnly ? "Mensaje de texto" : item.voice ? "Nota de voz" : file.name;
    const detail = textOnly ? "" : item.prepared && item.file.size !== file.size
      ? ` · ${formatBytes(item.file.size)} → ${formatBytes(file.size)}` : ` · ${formatBytes(file.size)}`;
    const video = item.type === "video";
    const silent = video && (item.mute || item.sourceHasAudio === false);
    byId("replyFileInfo").textContent = `${draft.index + 1} de ${draft.items.length}${detail}${silent && item.prepared ? " · Sin audio" : ""}`;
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
    if (textOnly || pendingMute) download.removeAttribute("href");
    else download.href = item.url;
    download.download = file?.name || "";
    download.hidden = textOnly || pendingMute || (!item.prepared && item.type === "document");
    const prev = form.querySelector('[data-step="-1"]'), next = form.querySelector('[data-step="1"]');
    prev.hidden = draft.index === 0;
    next.hidden = draft.index + 1 === draft.items.length;
    prev.setAttribute("aria-label", hasText ? "Mensaje anterior" : "Archivo anterior");
    next.setAttribute("aria-label", hasText ? "Mensaje siguiente" : "Archivo siguiente");
    const source = textOnly ? item : pendingMute ? "" : item.previewUrl || item.url;
    if (previewed !== source) {
      body.querySelector("audio,video")?.pause();
      body.replaceChildren();
      previewed = source;
      if (textOnly) {
        const card = document.createElement("div");
        card.className = "reply-text-preview";
        card.dir = "auto";
        card.textContent = item.text;
        body.append(card);
      } else if (pendingMute) {
        body.textContent = "Video sin audio";
      } else if (item.type === "document" && typeof pdfPreviews !== "undefined" && pdfPreviews.isPdf(file.name, file.type)) {
        const card = document.createElement("button");
        card.type = "button";
        card.dataset.pdfOpen = "";
        card.setAttribute("aria-label", "Ampliar PDF " + file.name);
        card.title = "Ampliar PDF";
        card.textContent = "Preparando PDF…";
        card.onclick = () => pdfPreviews.open(card, file, file.name);
        body.append(card);
        pdfPreviews.thumbnail(card, file, {onError() { card.textContent = "Vista previa no disponible"; }});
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
    const states = draft.items.map(it => replyItemReady(it) ? "" : it.error || it.type === "text" ? "invalid" : "pending");
    const key = draft.items.map((it, i) => (it.url || "text") + states[i]).join();
    if (key !== thumbnailKey) {
      thumbnailKey = key;
      thumbs.innerHTML = draft.items.map((it, i) => {
        const label = escapeHtml(it.file?.name || "Mensaje de texto");
        const ext = it.file?.name.match(/\.([a-z0-9]{1,5})$/i)?.[1].toUpperCase() || "DOC";
        const badge = { text: "Texto", video: "▶", audio: "♫", document: it.shareLink ? "Enlace" : ext }[it.type];
        return `<button type="button" data-thumb="${i}" aria-label="${i + 1}. ${label}" title="${label}" class="${states[i]}">${badge || `<img alt="" src="${it.url}">`}</button>`;
      }).join("");
    }
    [...thumbs.children].forEach((btn, i) => {
      const it = draft.items[i];
      if (it.type === "document" && !it.shareLink && typeof pdfPreviews !== "undefined" && pdfPreviews.isPdf(it.file.name, it.file.type) && !btn.classList.contains("pdf-thumb")) {
        btn.classList.add("pdf-thumb");
        pdfPreviews.thumbnail(btn, it.file);
      }
      const current = draft.index === i;
      btn.setAttribute("aria-pressed", String(current));
      if (current && (btn.offsetLeft < thumbs.scrollLeft || btn.offsetLeft + btn.offsetWidth > thumbs.scrollLeft + thumbs.clientWidth)) {
        thumbs.scrollLeft = btn.offsetLeft - (thumbs.clientWidth - btn.offsetWidth) / 2;
      }
    });
    const info = byId("replyPreparation");
    const problem = states.indexOf("invalid"), preparing = states.indexOf("pending");
    info.hidden = draft.sending || (problem < 0 && preparing < 0 && item.prepared === item.file && !item.shareLink);
    info.classList.toggle("is-error", problem >= 0);
    if (!info.hidden) {
      if (problem >= 0 && draft.items[problem].type === "text") {
        if (problem === draft.index) info.textContent = "Escribe un mensaje o quítalo de la selección.";
        else info.innerHTML = `<button type="button" data-thumb="${problem}">Completar el mensaje ${problem + 1}</button>`;
      } else if (item.error) {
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
    input.placeholder = !item || item.type === "text" ? "Escribe un mensaje" : item.type === "audio" || draft.conversation.channel !== "whatsapp"
      ? "Texto aparte (opcional)" : "Añade un comentario";
    input.setAttribute("aria-label", draft?.shippingFlow ? "Formulario de envío en WhatsApp" : input.placeholder);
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
    if (!draft || draft.disposed || draft.sending || draft.uncertain || draft.shippingFlow || !files.length) return;
    addEntries(draft, [...files].map((file, index) => ({ file, text: index === 0 ? draft.text : "" })), voice, videoOptions);
  }

  // A selected message remains its own editable entry even when it sits
  // between two photos. The order belongs to the user, not to media loading.
  function addEntries(draft, entries, voice = false, videoOptions = {}) {
    if (draft === active) form.querySelectorAll("details").forEach(menu => { menu.open = false; });
    draft.index = draft.items.length;
    draft.text = "";
    for (const { file, text = "" } of entries) {
      if (!file) {
        draft.items.push({ type: "text", text });
        continue;
      }
      const item = {
        file, voice, type: voice ? "audio" : getMediaFileType(file), url: URL.createObjectURL(file),
        text, prepared: null, uploaded: null, ...videoOptions,
      };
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
    if (typeof id !== "string" || !id.trim() || capture) return false;
    const draft = drafts.get(id);
    if (!draft) return true;
    if (locked(draft) || draft.checking || draft.stopping || draft.reply || draft.shippingFlow || draft.items.length || draft.text) return false;
    return draft !== active || (!input.value && !messenger.confirmed);
  }

  // Keep this capability in the originating chat's in-memory draft only.
  // Ordinary forwards, clipboard text and wa.me cannot carry an interactive button.
  function prepareShippingFlow(id, {token,id:requestId,expiresAt}) {
    if (!canEdit() || active.conversation.id !== id || !canForwardTo(id) || !requestId ||
        !flowHeader || !flowButton || !byId("shippingFlowHint") || active.conversation.channel !== "whatsapp" ||
        !/^[a-f0-9]{64}$/.test(token) || !(Date.parse(expiresAt)>Date.now())) return false;
    active.shippingFlow = {id:requestId,token,expiresAt,recipient:replyRecipientKey(active.conversation)};
    active.text = shippingFlowText;
    if (!replyWindow.open && !replyWindow.pending) replyWindow.verify();
    form.querySelectorAll("details").forEach(menu => { menu.open = false; });
    setFeedback(active);
    refresh();
    return true;
  }

  function removeShippingFlow(draft,focus=true) {
    draft.shippingFlow = null;
    draft.text = "";
    setFeedback(draft);
    refresh(draft);
    if (focus && draft === active) input.focus({preventScroll:true});
  }

  function syncShippingFlow(chat,id) {
    const draft = drafts.get(chat);
    if (!draft?.shippingFlow || draft.shippingFlow.id === id || draft.sending || draft.uncertain) return;
    removeShippingFlow(draft,false);
  }

  function prepareForward(id, content) {
    if (!canEdit() || active.conversation.id !== id || !canForwardTo(id)) return false;
    const { text = "", files = [], entries } = content || {};
    const validFile = file => file instanceof File && file.size > 0;
    if (typeof text !== "string" || !Array.isArray(files)) return false;
    if (entries !== undefined) {
      if (!Array.isArray(entries) || !entries.length || text || files.length) return false;
      for (const entry of entries) {
        if (!entry || (entry.text !== undefined && typeof entry.text !== "string")) return false;
        if (entry.file === undefined ? !entry.text?.trim() : !validFile(entry.file)) return false;
      }
    } else {
      if (!files.length && !text.trim()) return false;
      for (const file of files) if (!validFile(file)) return false;
    }
    // Copy only the editable content. Uploads and replies
    // from the original conversation must never follow it to another chat.
    const draft = active;
    draft.text = text;
    try {
      if (entries) addEntries(draft, entries);
      else if (files.length) addFiles(draft, files);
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
    if (!draft.items.length) draft.text = removed[0]?.type === "text" ? "" : removed[0]?.text || "";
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
    if (active && !locked(active) && !active.shippingFlow) (selected(active) || active).text = input.value;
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

  // A draft with attachments clips the menu at the bottom of the chat
  // header. Account for that space even on short or rotated screens.
  function fitAttachmentMenu() {
    if (!picker.open) return;
    const available = picker.getBoundingClientRect().top -
      Math.max(byId("threadHeader").getBoundingClientRect().bottom, window.visualViewport?.offsetTop || 0) - 22;
    picker.style.setProperty("--attachment-height", Math.max(100, Math.floor(available)) + "px");
  }
  picker.addEventListener("toggle", () => {
    if (picker.open) {
      fitAttachmentMenu();
      picker.querySelector(".chat-popover-content").scrollTop = 0;
    }
  });
  window.addEventListener("resize", fitAttachmentMenu);
  window.visualViewport?.addEventListener("resize", fitAttachmentMenu);
  if (typeof ResizeObserver === "function") new ResizeObserver(fitAttachmentMenu).observe(panel);

  let products;
  function browseProducts(product) {
    const draft = active, view = viewVersion, recipient = replyRecipientKey(draft.conversation);
    const current = () => view === viewVersion && draft === active && canEdit() && !draft.shippingFlow &&
      replyRecipientKey(draft.conversation) === recipient && replyRecipientKey(getActiveConversation()) === recipient;
    if (!current()) return;
    syncInput();
    picker.open = false;
    body.querySelector("audio, video")?.pause();
    products ||= createProductGallery(productGalleryTicket);
    products.open(product, getConversationDisplayName(draft.conversation), files => {
      if (!current()) return toast("Cambió el destinatario. Vuelve a elegir los productos en su chat.");
      const prior = { index:draft.index, text:draft.text, length:draft.items.length };
      try {
        addFiles(draft, files);
      } catch (error) {
        draft.items.splice(prior.length).forEach(dispose);
        draft.index = prior.index;
        draft.text = prior.text;
        refresh(draft);
        throw error;
      }
      // Restore desktop keyboard shortcuts only after the dialog has closed.
      if (window.matchMedia?.("(pointer:fine)").matches) queueMicrotask(() => {
        if (current()) input.focus({preventScroll:true});
      });
    });
  }

  function leave() {
    viewVersion++;
    products?.close();
    closeReview();
    clearTemplate();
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
    products?.reset();
    for (const draft of drafts.values()) {
      draft.disposed = true;
      clearTimeout(draft.feedbackTimer);
      draft.items.forEach(dispose);
    }
    drafts.clear();
    pendingTexts.clear();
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

  function syncInput() {
    if (!canEdit()) return;
    if (active.shippingFlow) return refresh();
    const item = selected(active) || active;
    pendingTexts.delete(active.conversation.id);
    const wasEmpty = !item.text.trim();
    item.text = input.value;
    if (item.type === "text") {
      body.querySelector(".reply-text-preview").textContent = item.text;
      if (wasEmpty !== !item.text.trim()) renderItem(active, item);
    }
    if (active.notice && !active.error) setFeedback(active);
    sizeInput();
    updateButtons();
  }
  input.addEventListener("input", syncInput);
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
    const editable = canEdit() && !active.shippingFlow;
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
      if (active.uncertain.template) {
        if (active.uncertain.item) {
          const file = active.items.shift();
          active.text = file.text;
          dispose(file);
        }
      } else {
        if (active.uncertain.item) dispose(active.items.shift());
        else (active.items[0] || active).text = "";
        active.reply = null;
        active.shippingFlow = null;
      }
      active.uncertain = null;
      active.notice = "";
      active.error = false;
      refresh();
      return;
    }
    if (!canEdit()) return;
    if (active.shippingFlow) {
      if ("removeShippingFlow" in data) removeShippingFlow(active);
      if ("refreshShippingWindow" in data && !refreshWindow.disabled && !flowWindow.hidden) {
        clearTemplate();
        setFeedback(active);
        replyWindow.verify();
        updateButtons();
      }
      if ("sendShippingUtility" in data) submitDraft(true);
      return;
    }
    if ("cancelReply" in data) return cancelReply();
    if ("productGallery" in data || data.productShortcut) return browseProducts(data.productShortcut);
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

  form.addEventListener("submit", event => {
    event.preventDefault();
    submitDraft();
  });

  async function submitDraft(withTemplate = false, paid = null) {
    if (!canEdit() || review) return;
    if (paid && (withTemplate || active.shippingFlow || !whatsappReady || !replyWindow.closed ||
        replyWindow.pending || active.conversation.channel !== "whatsapp")) return;
    // A keyboard correction or deletion can precede its input event. Use
    // the visible text, including for the selected caption in a batch.
    if (!active.shippingFlow && input.value !== (selected(active) || active).text) syncInput();
    const marketing = withTemplate && templateCheck?.status === "marketing";
    if (withTemplate) {
      if (!active.shippingFlow || templateCheck?.flow !== active.shippingFlow ||
          (marketing ? !recipientOptIn.checked : templateCheck.status !== "approved") ||
          input.value !== templateCheck.preview ||
          !whatsappReady || !replyWindow.closed || replyWindow.pending || messenger.pending || !consent.checked ||
          templateSend.hidden || templateSend.disabled || flowWindow.hidden) return;
    } else if (!paid && (submit.disabled || submit.hidden)) return;
    const draft = active, view = viewVersion;
    // One snapshot per click, including slow uploads and multi-part replies.
    const crmSeen = typeof chatReadSnapshot === "function"
      ? chatReadSnapshot(draft.conversation.id, "", true)?.messageIds || [] : [];
    const recipient = replyRecipientKey(draft.conversation);
    // If the user sends immediately after opening the chat, finish the first
    // check before uploading. Never submit a different draft after the await.
    const pendingCheck = replyWindow.pending || messenger.pending;
    if (pendingCheck) {
      if (draft.checking) return;
      const value = input.value, items = draft.items.map(item => ({ item, text: item.text })), reply = draft.reply, flow = draft.shippingFlow;
      draft.checking = true;
      const confirmed = messenger.confirmed;
      try { await pendingCheck; } finally { draft.checking = false; }
      if (replyWindow.pending || messenger.pending || confirmed !== messenger.confirmed || flow !== draft.shippingFlow) return;
      if (view !== viewVersion || draft !== active || !canEdit() || submit.disabled || submit.hidden ||
          value !== input.value || reply !== draft.reply || items.length !== draft.items.length ||
          items.some(({ item, text }, i) => item !== draft.items[i] || text !== item.text)) return;
    }
    if (recipient !== replyRecipientKey(draft.conversation) || recipient !== replyRecipientKey(getActiveConversation())) {
      setFeedback(draft, "Cambió el destinatario. Revisa el chat antes de enviar.", true);
      return;
    }
    if (draft.shippingFlow && ((!withTemplate && !replyWindow.open) || shippingFlowProblem(draft))) {
      updateButtons();
      return;
    }
    if (replyWindow.closed && !withTemplate && !paid) return openReview();
    // This opt-in belongs only to this chat and the manually submitted batch.
    let shippingDevice;
    if (withTemplate) {
      consent.checked = false;
      recipientOptIn.checked = false;
      try { shippingDevice = getShippingDevice(); }
      catch (error) { setFeedback(draft,error.message,true); updateButtons(); return; }
    }
    const agent = draft.conversation.channel === "messenger" && messenger.consume(draft);
    draft.messengerError = false;
    const restoreFocus = [input, submit, document.body].includes(document.activeElement);
    clearTimeout(draft.feedbackTimer);
    for (const menu of form.querySelectorAll("details")) menu.open = false;
    const freeText = !paid && !draft.shippingFlow && !draft.items.length && draft.conversation.channel === "whatsapp"
      ? {recipient, text:draft.text} : null;
    let historyError = "", progressItem = null;
    try {
      await sendReplyBatch(draft, {
        paid,
        upload: (item, onProgress, recipient) => uploadFile(draft, item, onProgress, recipient),
        async send(payload) {
          const timer = setTimeout(() => {
            if (!draft.disposed && draft.sending) setFeedback(draft, "Esperando confirmación del canal…");
          }, 4000);
          try {
            if (paid && (view !== viewVersion || draft !== active || replyWindow.pending || !replyWindow.closed ||
                !whatsappReady || !getActiveConversation() || recipient !== replyRecipientKey(getActiveConversation()) ||
                recipient !== replyRecipientKey(draft.conversation))) {
              throw Object.assign(new Error("Cambió el chat o el plazo. Revisa el borrador antes de enviar."), {uncertain:false});
            }
            if (agent) payload.messengerAgent = true;
            if (withTemplate) Object.assign(payload.shippingFlow, shippingDevice,
              marketing ? {confirmMarketing:true,recipientOptIn:true} : {confirmUtility:true});
            return await api("/api/messages", { method: "POST", body: JSON.stringify({ ...payload, crmSeen }) });
          } finally {
            clearTimeout(timer);
          }
        },
        accepted(delta, item, receipt, retainedReply) {
          if (item) dispose(item);
          pendingTexts.delete(draft.conversation.id);
          if (freeText && !["failed","delivered","read"].includes(receipt.status)) {
            pendingTexts.set(draft.conversation.id, {...freeText, id:receipt.id, reply:retainedReply});
          }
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
      const result = paid ? "Meta aceptó la plantilla. Espera la respuesta del cliente para enviar texto libre." :
        draft.accepted === 1 ? "Mensaje aceptado por el canal." : `${draft.accepted} mensajes aceptados por el canal.`;
      setFeedback(draft, historyError || result, !!historyError);
      if (!historyError) {
        draft.feedbackTimer = setTimeout(() => {
          if (!draft.disposed && draft.notice === result) setFeedback(draft);
        }, 3500);
      }
    } catch (error) {
      const expired = Number(error.code) === 131047;
      if (expired) replyWindow.reject(draft.conversation.id);
      if ((paid || withTemplate || (draft.shippingFlow && error.status === 409 && !expired)) &&
          draft === active && viewVersion === view && !draft.uncertain) {
        clearTemplate();
        replyWindow.verify();
      }
      if (expired && draft.shippingFlow && !draft.uncertain) return setFeedback(draft);
      const messengerClosed = draft.conversation.channel === "messenger" && [2018278,2534022].includes(Number(error.code));
      if (messengerClosed) messenger.reject(draft);
      if (agent && error.status === 409) messenger.recheck(draft);
      const pending = draft.items.length && !paid && !expired && !messengerClosed && !agent ? " Pulsa Enviar para reintentar solo lo pendiente." : "";
      const reason = expired ? "El plazo de WhatsApp venció. Conservamos tu borrador." : messengerClosed && !agent && messenger.offersAgent(draft)
        ? "Venció el envío normal. Si respondes a una consulta pendiente, marca la casilla y pulsa Enviar."
        : error.message || "No se pudo completar el envío";
      const rejected = reason + (/[.!?]$/.test(reason) ? "" : ".") + pending;
      const subject = draft.uncertain?.item?.file?.name || draft.uncertain?.text.slice(0, 60);
      const uncertain = `No se pudo confirmar el envío de «${subject}». Revisa el chat antes de continuar. El mensaje no se reenviará.`;
      setFeedback(draft, [historyError, draft.uncertain ? uncertain : rejected].filter(Boolean).join(" "), true);
    } finally {
      if (!draft.disposed) {
        refresh(draft);
        const earlyReceipt = pendingTexts.get(draft.conversation.id)?.earlyReceipt;
        if (draft === active && earlyReceipt) recoverExpiredText([earlyReceipt]);
        if (restoreFocus && view === viewVersion && active === draft && canEdit() &&
            (document.activeElement === submit || document.activeElement === document.body) &&
            document.hasFocus() && input.getClientRects().length) {
          input.focus({ preventScroll: true });
        }
        if (draft.accepted || draft.uncertain) onFinished();
      }
    }
  }

  function recoverExpiredText(messages) {
    const chat = active?.conversation;
    const sent = chat && pendingTexts.get(chat.id);
    if (!sent) return;
    const row = messages.find(m => m.id === sent.id && m.conversationId === chat.id &&
      m.direction === "outbound" && m.channel === "whatsapp");
    if (!row || !["failed","delivered","read"].includes(row.status)) return;
    // A delivery webhook can beat the send response. During its synchronous
    // render the outgoing text is still in the input until the batch unlocks.
    if (active.sending) { sent.earlyReceipt = row; return; }
    pendingTexts.delete(chat.id);
    if (row.status !== "failed" || Number(row.deliveryError?.code) !== 131047 ||
        sent.recipient !== replyRecipientKey(chat) || !canEdit() || active.checking || review ||
        active.text || input.value || active.items.length || active.reply || active.shippingFlow) return;
    active.text = sent.text;
    active.reply = sent.reply;
    setFeedback(active, "El plazo de WhatsApp venció. Recuperamos tu borrador.", true);
    refresh();
  }

  return { select, leave, reset, replyTo, clearRemovedReply, replyId:id => drafts.get(id)?.reply?.id || pendingTexts.get(id)?.reply?.id,
    canForwardTo, prepareForward, prepareShippingFlow, syncShippingFlow, hasFiles: () => !!active?.items.some(it => it.file),
    observeWindow(messages) {
      recoverExpiredText(messages);
      // Update a quoted placeholder in place without touching the draft.
      const reply = active?.reply;
      if (reply?.channel === "whatsapp") {
        const row = messages.find(m => m.id === reply.id && m.conversationId === reply.conversationId && m.channel === reply.channel);
        if (row) {
          const preview = previewMessage(row) || "Mensaje";
          if (preview !== reply.preview) { reply.preview = preview; renderQuote(); }
        }
      }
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
  const save = notice.querySelector("[data-wa-save]");
  const check = notice.querySelector("[data-wa-check]");
  const hint = notice.querySelector("[data-wa-hint]");
  let session = null;
  let expiryTimer, request, transfer;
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
    request = null;
    clearTimeout(expiryTimer);
    s.closed = true;
    s.confirmedOpen = false;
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
    let checkedInboundAt = 0;
    let failed = false;
    s.firstInboundAt = 0;
    s.confirmedOpen = false;
    check.disabled = true;
    s.pending = api("/api/conversations/" + encodeURIComponent(s.id) + "/window", { signal: current.signal })
      .then(info => {
        if (!active(s) || request !== current || current.signal.aborted) return;
        checkedInboundAt = Date.parse(info.lastInboundAt) || 0;
        if (typeof info.open !== "boolean") return;
        clearTimeout(expiryTimer);
        s.expiresAt = info.expiresAt;
        s.confirmedOpen = info.open;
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
      })
      .catch(() => {
        // On an inconclusive read keep any prior rejection. The send endpoint
        // remains the authority when there is no reliable evidence either way.
        failed = true;
      })
      .finally(() => {
        clearTimeout(timeout);
        if (session === s && request === current) {
          check.disabled = false;
          s.pending = null;
          if (!active(s)) return;
          // The first history page may arrive while /window is still reading
          // the prior conversation state. Recheck once, never reopen locally.
          if (!s.confirmedOpen && s.firstInboundAt > checkedInboundAt) return verify();
          paint(s);
          if (failed && s.closed) hint.textContent = "No se pudo comprobar el plazo. Pulsa Actualizar.";
        }
      });
    return s.pending;
  }

  function select(chat) {
    const id = chat?.channel === "whatsapp" ? chat.id : "";
    if (id && session?.id === id) return;
    clearTimeout(expiryTimer);
    request?.abort();
    transfer?.abort();
    transfer = null;
    share.onclick = null;
    save.removeAttribute("href");
    save.hidden = share.hidden = true;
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
    const event = messages.findLast(m => expired(m) || (m.direction === "inbound" && m.windowEligible !== false &&
      !m.deleted && m.status !== "deleted" && !["revoke","deleted","reaction","system","status"].includes(m.type) &&
      !(!m.type && m.sourceField === "messages" && m.text === "[revoke]" && !m.attachments?.length)));
    if (!event || event.id === s.latest) return;
    const first = !s.latest;
    s.latest = event.id;
    if (expired(event)) {
      // Show a recorded rejection immediately, even if the request is offline.
      s.closed = true;
      paint(s);
    } else if (first && s.pending) {
      s.firstInboundAt = Date.parse(event.at) || Infinity;
    }
    if (!first || (!s.pending && (s.closed || !s.confirmedOpen))) verify();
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

  // Keep external sharing separate from the API. Only the user can select
  // a recipient in the system picker. A share never consumes an unsent draft.
  function updateShare(draft, text = "") {
    const s = session, items = draft?.items || [];
    const item = items[draft?.index || 0];
    const ready = active(s) && s.closed && draft?.conversation?.id === s.id &&
      items.every(replyItemReady);
    notice.hidden = !ready;
    share.onclick = null;
    share.hidden = save.hidden = true;
    save.removeAttribute("href");
    if (!ready) {
      native.removeAttribute("href");
      return;
    }
    const phone = normalizePhone(draft.conversation.phone || draft.conversation.contactId);
    native.hidden = !/^\d{7,15}$/.test(phone);
    if (native.hidden) native.removeAttribute("href");
    else native.href = "https://wa.me/" + phone + (text ? "?text=" + encodeURIComponent(text) : "");
    // A native share cannot preserve interleaved texts and files. Hand off
    // the focused entry only so the user can keep the order without repeats.
    const mixed = items.some(i => i.type === "text");
    const files = mixed ? (item?.prepared ? [item.prepared] : []) : items.map(i => i.prepared);
    const payload = { files };
    if (text && files.length === 1) payload.text = text;
    if (item?.prepared) {
      save.hidden = false;
      save.href = item.url;
      save.download = item.prepared.name;
      save.textContent = files.length > 1 ? "Guardar selección" : "Guardar";
      try { share.hidden = !(navigator.share && navigator.canShare?.(payload)); } catch {}
    }
    hint.textContent = items.length > 1 ? "Para enviar archivos con plantilla, elige una sola foto o video." :
      item?.prepared && !["image","video"].includes(item.type) ? "Para este archivo, usa WhatsApp. Aquí puedes enviar una plantilla de texto." :
      "Elige una plantilla para responder desde el CRM. Meta puede cobrar el envío.";
    if (!share.hidden) {
      share.textContent = files.length > 1 ? "Compartir " + files.length : "Compartir";
      share.onclick = async () => {
        if (!active(s) || !s.closed || s.sharing) return;
        s.sharing = true;
        try { await navigator.share(payload); }
        catch (error) {
          if (active(s) && error.name !== "AbortError") toast("Guarda el archivo y adjúntalo en WhatsApp.");
        } finally { s.sharing = false; }
      };
    }
  }

  function continueInWhatsApp() {
    if (notice.hidden || !active(session) || !session.closed) return;
    if (!share.hidden) return share.onclick();
    if (!save.hidden) {
      hint.textContent = "Guarda y adjunta en WhatsApp. Tu borrador sigue aquí.";
      save.focus({ preventScroll:true });
      return;
    }
    if (!native.hidden && native.href) window.open(native.href, "_blank", "noopener,noreferrer");
    else toast("Revisa el número del contacto. Tu borrador sigue aquí.");
  }

  check.addEventListener("click", verify);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) verify(); });
  return {
    select, actions, reject, updateShare, verify,
    continueInWhatsApp,
    observe,
    get pending() { return session?.pending; },
    get open() { return Boolean(active(session) && !session.pending && session.confirmedOpen && !session.closed); },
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
