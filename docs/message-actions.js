// Patch only the controls and annotations. The thread owns media, text and receipts.
const messageActions = (() => {
  const thread = document.getElementById("messageThread");
  const picker = document.createElement("div");
  picker.id = "reactionPicker";
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", "Acciones del mensaje");
  picker.hidden = true;
  document.body.append(picker);

  const icon = path => `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const smile = icon('<circle cx="12" cy="12" r="9.4"/><path d="M8 14a4.6 4.6 0 0 0 8 0M9 9v.5m6-.5v.5"/>');
  const reply = icon('<path d="M9 4 2 11l7 7v-4.4c5.6 0 9.1 1 12.7 6C20 12.4 17 8.4 9 8.4z"/>');
  const plus = icon('<path d="M5 12h14M12 5v14"/>');
  const quick = ["👍","❤️","😂","😮","😢","🙏"];
  const more = "😀 😃 😄 😁 😆 😅 🤣 😊 😇 🥰 😍 🤩 😘 😋 😜 🤗 🫡 🤔 🫢 🤭 🤫 😎 🥳 😌 😏 🥹 🤓 😬 🙄 😴 😞 😕 🥺 😭 😡 🤯 😱 🤪 🫠 😓 🥲 👏 👋 🤝 🫶 🙌 💪 🤙 👌 ✌️ 🤞 👀 👎 👍🏻 👍🏼 👍🏽 👍🏾 👍🏿 🧡 💛 💚 🩵 💙 💜 🩷 🤍 💔 💖 💯 ✨ 🔥 🎉 🎂 🌹 🌟 🎁 💐 🥂 🚀 📦 🚚 📲 ⏰ 💰 📍 ✅ ☑️ ❌ ❓ ⚠️ 🔔".split(" ");
  const labels = { image:"📷 Foto", photo:"📷 Foto", video:"🎥 Video", audio:"🎧 Audio", document:"📄 Documento", file:"📄 Archivo", sticker:"Sticker", location:"📍 Ubicación", contacts:"Contacto" };
  const pending = new Set();
  const annotations = new WeakMap();
  let conversation, messages = new Map(), nodes = new Map(), open, press, flash, generation = 0;

  // Pure text, also used for the reply draft. Never use a media URL as a preview.
  function preview(message = {}) {
    const attachment = message.attachments?.[0];
    let text = String(message.text || "").trim().replace(/\s+/g, " ");
    const placeholder = text.match(/^\[(\w+)\]$/)?.[1]?.toLowerCase();
    const type = String(attachment?.type || placeholder || message.type || "").toLowerCase();
    const label = Object.hasOwn(labels, type) ? labels[type] : "";
    if (label && placeholder) text = "";
    const detail = text || attachment?.filename || attachment?.caption;
    const value = [label, detail !== label && detail].filter(Boolean).join(" · ") || "Mensaje";
    return value.length > 240 ? value.slice(0, 239).replace(/[\ud800-\udbff]$/, "") + "…" : value;
  }

  function capabilities(message) {
    const channel = message.channel;
    const configured = { whatsapp:remoteConfig.whatsappSendApiConfigured, messenger:remoteConfig.messengerPageConfigured, instagram:remoteConfig.instagramAccountConfigured };
    const whatsapp = channel === "whatsapp";
    const providerId = whatsapp ? /^wamid\..+/.test(message.id) : !/^(msg_\d+_|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$)/i.test(message.id);
    const respond = Boolean(typeof message.id === "string" && message.id.length && message.id.length <= 512 && !/[\s\x00-\x1f\x7f]/.test(message.id) &&
      providerId && configured[channel] && channel === conversation.channel && !message.deleted && !["deleted", "failed"].includes(message.status) &&
      message.type !== "reaction" && ["inbound", "outbound"].includes(message.direction));
    const react = respond && message.direction === "inbound" && (!whatsapp || Date.now() - Date.parse(message.at) <= 30 * 86400000);
    return { respond, react };
  }

  function contact() { return getConversationDisplayName(conversation) || "Contacto"; }
  // Meta may omit a presentation selector (e.g. ❤ and ❤️). Send the stored value unchanged for conflict checks.
  const emojiKey = value => String(value || "").replace(/[\ufe0e\ufe0f]/g, "");
  const originalId = message => message.replyToId || message.replyTo?.id;
  function quote(message) {
    const id = originalId(message);
    if (!id && !message.replyTo) return "";
    const original = messages.get(id) || message.replyTo;
    const author = original?.direction === "outbound" ? "Tú" : original?.direction === "inbound" ? contact() : "Mensaje anterior";
    const excerpt = original?.deleted || original?.status === "deleted" ? "Mensaje eliminado" :
      original?.text || original?.type || original?.attachments?.length ? preview(original) : "Carga mensajes anteriores para ver la cita";
    return `<button type="button" class="message-quote ${original?.direction === "outbound" ? "from-self" : ""}" title="Ir al mensaje original">
      <strong dir="auto">${escapeHtml(author)}</strong><bdi dir="auto">${escapeHtml(excerpt)}</bdi>
    </button>`;
  }

  function actions({ respond, react }) {
    if (!respond && !react) return "";
    return `<div class="message-tools" role="group" aria-label="Acciones del mensaje">
      ${react ? `<button type="button" data-react aria-haspopup="dialog" aria-expanded="false" aria-controls="reactionPicker" title="Reaccionar" aria-label="Reaccionar">${smile}</button>` : ""}
      ${respond ? `<button type="button" data-quote-reply title="Responder" aria-label="Responder">${reply}</button>` : ""}
    </div>`;
  }

  function reactions(message) {
    const { inbound, outbound } = message.reactions || {};
    if (!inbound && !outbound) return "";
    const label = [inbound && contact() + " · " + inbound, outbound && "Tú · " + outbound].filter(Boolean).join("   ");
    const symbols = emojiKey(inbound) === emojiKey(outbound) ? escapeHtml(outbound) + ' <b>2</b>' : [inbound, outbound].filter(Boolean).map(escapeHtml).join(" ");
    return `<button class="message-reactions" type="button" title="${escapeHtml(label)}" aria-label="Reacciones. ${escapeHtml(label)}" aria-haspopup="dialog" aria-expanded="false" aria-controls="reactionPicker">${symbols}</button>`;
  }

  function annotate(bubble, message) {
    const { respond, react } = capabilities(message);
    const citation = quote(message);
    const badges = reactions(message);
    const error = message.reactionError;
    const key = JSON.stringify([citation, badges, respond, react, error]);
    if (annotations.get(bubble) !== key) {
      annotations.set(bubble, key);
      bubble.querySelectorAll(".message-tools,.message-quote,.message-reactions,.reaction-error").forEach(el => el.remove());
      bubble.classList.toggle("has-message-tools", respond || react);
      bubble.classList.toggle("has-reactions", !!badges);
      if (citation) bubble.insertAdjacentHTML("afterbegin", citation);
      if (error) bubble.querySelector(".message-meta")?.insertAdjacentHTML("beforebegin",
        `<p class="reaction-error" role="status">Reacción no entregada. ${escapeHtml(error)}</p>`);
      if (respond || react || badges) bubble.insertAdjacentHTML("beforeend", actions({ respond, react }) + badges);
    }
    bubble.classList.toggle("is-reacting", pending.has(message.id));
  }

  function sync(chat, rows) {
    if (conversation?.id !== chat.id) leave();
    conversation = chat;
    messages = new Map(rows.filter(row => row.conversationId === chat.id).map(row => [row.id, row]));
    nodes.clear();
    for (const bubble of thread.children) {
      if (!bubble.classList.contains("message-bubble")) continue;
      const id = bubble.dataset.threadKey.slice(4);
      const message = messages.get(id);
      if (!message) continue;
      nodes.set(id, bubble);
      annotate(bubble, message);
    }
    if (open && !open.trigger.isConnected) close();
    if (open) position();
  }

  function current(bubble) {
    if (!conversation || !thread.contains(bubble) || getActiveView() !== "crm" ||
        getActiveConversation()?.id !== conversation.id || conversation.id !== thread.dataset.conversationId) return;
    const id = bubble.dataset.threadKey.slice(4);
    if (nodes.get(id) === bubble) return messages.get(id);
  }

  let jump = 0;
  async function goToOriginal(message) {
    const request = ++jump;
    const id = originalId(message);
    if (!nodes.has(id)) {
      const chatId = message.conversationId;
      const history = getConversationMessageState(chatId);
      if (!history.hasMore) return toast("El original no está disponible en este chat.");
      if (history.loading) return toast("El historial se está cargando.");
      toast("Buscando el mensaje original…");
      // Keep the thread contiguous. Bound loading per click in very long chats.
      for (let page = 0; page < 5 && history.hasMore && !nodes.has(id); page++) {
        const cursor = history.nextBefore, boundaryId = history.nextBeforeId;
        await loadConversationMessages(chatId, { older: true });
        if (request !== jump || conversation?.id !== chatId || getActiveView() !== "crm") return;
        if (history.error || (cursor === history.nextBefore && boundaryId === history.nextBeforeId)) break;
      }
      if (!nodes.has(id)) return toast(history.hasMore ? "Vuelve a pulsar la cita para buscar más atrás."
        : "El original no está disponible en este chat.");
    }
    const original = nodes.get(id);
    thread.dataset.followBottom = "false";
    const bounds = original.getBoundingClientRect();
    const space = Math.max(0, (thread.clientHeight - bounds.height) / 2);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    thread.scrollBy({ top: bounds.top - thread.getBoundingClientRect().top - space, behavior: reduce ? "instant" : "smooth" });
    original.tabIndex = -1;
    original.focus({ preventScroll:true });
    if (flash) flash.classList.remove("message-flash");
    flash = original;
    original.classList.add("message-flash");
    setTimeout(() => { if (original === flash) { flash.classList.remove("message-flash"); flash = null; } }, 1700);
  }

  function respondTo(message) {
    if (!capabilities(message).respond) return;
    if (!chatComposer.replyTo(message)) toast("Termina la acción actual antes de responder.");
  }

  async function reactTo(message, emoji) {
    const { id: messageId, conversationId } = message;
    if (pending.has(messageId) || !capabilities(message).react) return;
    const session = generation;
    pending.add(messageId);
    nodes.get(messageId)?.classList.add("is-reacting");
    try {
      const delta = await api("/api/messages/reaction", {
        method:"POST", body:JSON.stringify({ conversationId, messageId, emoji, previousEmoji:message.reactions?.outbound || "" }),
      });
      if (session !== generation) return;
      if (delta.messages?.some(row => row.conversationId === conversationId && row.id === messageId)) {
        applyRemoteState(delta);
        if (getActiveView() === "crm" && getActiveConversation()?.id === conversationId) renderCrm();
      } else if (!delta.historyError) {
        toast("No se pudo confirmar la reacción. Revisa el chat.");
      }
      if (delta.historyError) toast(delta.historyError);
    } catch (error) {
      if (session !== generation) return;
      toast(error.status && error.message || "No se pudo confirmar la reacción. Revisa el chat.");
      if (error.status === 409 && getActiveConversation()?.id === conversationId) {
        // Another operator changed the reaction. Refresh the message, never replay the POST.
        loadConversationMessages(conversationId, { force:true });
      }
    } finally {
      if (session === generation) {
        pending.delete(messageId);
        nodes.get(messageId)?.classList.remove("is-reacting");
      }
    }
  }

  function close(restore = false) {
    if (!open) return;
    const { trigger, bubble } = open;
    open = null;
    picker.hidden = true;
    picker.replaceChildren();
    bubble.classList.remove("actions-open");
    if (trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
    if (restore && trigger.isConnected) trigger.focus({ preventScroll:true });
  }

  // Outside the scrolling thread, bounded by the visible viewport even with the keyboard up.
  function position() {
    if (!open) return;
    const bounds = thread.getBoundingClientRect();
    const anchor = open.trigger.getBoundingClientRect();
    if (!anchor.width || anchor.bottom < bounds.top || anchor.top > bounds.bottom) return close();
    const v = window.visualViewport;
    const left = (v?.offsetLeft || 0) + 8, top = (v?.offsetTop || 0) + 8;
    const right = left + (v?.width || window.innerWidth) - 16;
    const bottom = top + (v?.height || window.innerHeight) - 16;
    picker.style.maxWidth = (right - left) + "px";
    picker.style.maxHeight = (bottom - top) + "px";
    const w = picker.offsetWidth, h = picker.offsetHeight;
    const x = Math.max(left, Math.min(bounds.right - w - 8, Math.max(bounds.left + 8, anchor.left + anchor.width / 2 - w / 2)));
    const y = anchor.top - 6 - h >= top ? anchor.top - 6 - h : Math.min(anchor.bottom + 6, bottom - h);
    picker.style.left = Math.min(x, right - w) + "px";
    picker.style.top = Math.max(top, y) + "px";
  }

  function emojiButtons(list, own) {
    return list.map(emoji => {
      const active = emojiKey(emoji) === emojiKey(own);
      const label = (active ? "Quitar reacción " : "Reaccionar con ") + emoji;
      return `<button type="button" data-emoji="${emoji}" aria-pressed="${active}" title="${label}" aria-label="${label}">${emoji}</button>`;
    }).join("");
  }

  function show(trigger, bubble, message) {
    const same = open?.trigger === trigger;
    close();
    if (same) return;
    const { respond, react } = capabilities(message);
    const { inbound, outbound } = message.reactions || {};
    const heartsOnly = conversation.channel === "instagram" && remoteConfig.instagramEmojiReactions !== true;
    if (pending.has(message.id)) return toast("Enviando reacción…");
    if (!respond && !react && !inbound && !outbound) return;
    open = { trigger, bubble };
    if (trigger.hasAttribute("aria-expanded")) trigger.setAttribute("aria-expanded", "true");
    bubble.classList.add("actions-open");
    picker.innerHTML = `
      ${react ? `<div class="reaction-line">
        ${heartsOnly ? emojiButtons(["❤️"], outbound) : emojiButtons(quick, outbound) +
          `<button type="button" data-more aria-expanded="false" aria-label="Más emojis" title="Más emojis">${plus}</button>`}
      </div>` : ""}
      ${inbound ? `<div class="reaction-author"><bdi>${escapeHtml(contact())}</bdi> ${escapeHtml(inbound)}</div>` : ""}
      ${outbound ? `<div class="reaction-author"><bdi>Tú</bdi> ${escapeHtml(outbound)}</div>` : ""}
      <div class="reaction-footer">
        ${respond ? `<button type="button" data-quote-reply>${reply} Responder</button>` : ""}
        ${outbound && react ? '<button type="button" data-emoji="">Quitar reacción</button>' : ""}
        ${!respond && !react ? '<button type="button" data-close>Cerrar</button>' : ""}
      </div>`;
    picker.hidden = false;
    picker.scrollTop = 0;
    position();
    picker.querySelector("button")?.focus({ preventScroll:true });
  }

  picker.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!open || !button) return;
    const message = current(open.bubble);
    if (!message) return close();
    if (button.hasAttribute("data-more")) {
      const expanded = !picker.querySelector(".reaction-more");
      if (expanded) button.parentElement.insertAdjacentHTML("afterend", `<div class="reaction-line reaction-more">${emojiButtons(more, message.reactions?.outbound)}</div>`);
      else picker.querySelector(".reaction-more").remove();
      button.setAttribute("aria-expanded", String(expanded));
      button.title = expanded ? "Menos emojis" : "Más emojis";
      button.setAttribute("aria-label", button.title);
      position();
      if (expanded && event.detail === 0) picker.querySelector(".reaction-more button").focus();
      return;
    }
    close(true);
    if (button.hasAttribute("data-quote-reply")) return respondTo(message);
    if (button.hasAttribute("data-emoji")) {
      const emoji = button.dataset.emoji;
      reactTo(message, emojiKey(emoji) === emojiKey(message.reactions?.outbound) ? "" : emoji);
    }
  });

  thread.addEventListener("click", event => {
    const button = event.target.closest("[data-react], [data-quote-reply], .message-quote, .message-reactions");
    if (!button) return;
    const bubble = button.closest(".message-bubble");
    const message = current(bubble);
    if (!message) return;
    if (button.matches("[data-quote-reply]")) return respondTo(message);
    if (button.matches(".message-quote")) return goToOriginal(message);
    show(button, bubble, message);
  });

  document.addEventListener("keydown", event => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return close(true);
    }
    if (event.repeat && ["Enter", " "].includes(event.key)) event.preventDefault();
    if (!picker.contains(event.target)) return;
    const delta = {ArrowLeft:-1, ArrowRight:1, ArrowDown:7, ArrowUp:-7}[event.key];
    if (!delta) return;
    event.preventDefault();
    const buttons = [...picker.querySelectorAll("button")];
    const next = buttons.indexOf(event.target) + delta;
    buttons[Math.min(buttons.length - 1, Math.max(0, next))].focus();
  }, true);
  const outside = event => {
    if (open && !picker.contains(event.target) && !open.trigger.contains(event.target)) close();
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("focusin", outside);

  function cancelPress() {
    clearTimeout(press?.timer);
    press = null;
  }
  thread.addEventListener("pointerdown", event => {
    cancelPress();
    if (event.pointerType !== "touch" || !event.isPrimary || event.target.closest("a,button,video,audio,input")) return;
    const bubble = event.target.closest(".message-bubble");
    const trigger = bubble?.querySelector(".message-tools button");
    if (!trigger) return;
    press = { x:event.clientX, y:event.clientY, timer:setTimeout(() => {
      cancelPress();
      const message = current(bubble);
      if (message && trigger.isConnected) show(trigger, bubble, message);
    }, 450) };
  });
  thread.addEventListener("pointermove", event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 9) cancelPress();
  });
  thread.addEventListener("contextmenu", event => {
    if (open?.bubble.contains(event.target)) event.preventDefault();
  });
  for (const event of ["pointerup", "pointercancel"]) document.addEventListener(event, cancelPress, true);
  thread.addEventListener("scroll", () => { cancelPress(); position(); }, { passive:true });
  window.addEventListener("resize", position);
  window.visualViewport?.addEventListener("resize", position);
  window.visualViewport?.addEventListener("scroll", position);

  function leave() {
    jump++;
    close();
    cancelPress();
    conversation = null;
    messages.clear();
    nodes.clear();
    flash?.classList.remove("message-flash");
    flash = null;
  }
  function reset() {
    leave();
    generation++;
    pending.clear();
  }
  return { sync, leave, reset, preview };
})();
