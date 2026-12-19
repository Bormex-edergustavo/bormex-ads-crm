// Animate state changes on stable surfaces. Rebuilding rows during an inbox
// refresh must never replay entrances or disturb the reading position.
window.crmMotion = (() => {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const small = window.matchMedia("(max-width: 760px)");
  const running = new Map();
  const inbox = document.getElementById("crmView");
  const list = document.getElementById("conversationList");
  const panel = inbox.querySelector(".crm-thread-panel");
  const threadNode = document.getElementById("messageThread");
  const ease = "cubic-bezier(.18,.82,.21,1)";
  const spring = "cubic-bezier(.21,.93,.24,1.06)";
  const settle = "cubic-bezier(.32,0,.32,1)";
  let choice, reveal;

  function enabled() {
    return !reduced.matches && !document.hidden && inbox.classList.contains("active");
  }
  function cancel() {
    choice = reveal = null;
    for (const motion of running.values()) motion.cancel();
    running.clear();
  }
  reduced.addEventListener("change", cancel);
  document.addEventListener("visibilitychange", cancel);

  function play(element, frames, duration, easing = "linear", delay = 0) {
    if (!enabled() || !element?.animate) return;
    running.get(element)?.cancel();
    const motion = element.animate(frames, { duration, easing, delay, fill: "backwards" });
    running.set(element, motion);
    motion.onfinish = motion.oncancel = () => {
      const target = motion.effect?.target || element;
      if (running.get(target) === motion) running.delete(target);
    };
    return motion;
  }
  function enter(element, from, duration, easing = ease, delay = 0) {
    return play(element, [from, { transform: "none", opacity: 1 }], duration, easing, delay);
  }
  function slide(element, x) {
    enter(element, { transform: "translateX(" + x + "px)", opacity: .64 }, 265);
  }

  // Each sliding highlight belongs to the scrollable strip. Counters, window
  // resizes and returning from another view should realign it without sliding.
  function trackSelection(strip, attribute) {
    let selected, left, top;
    function align() {
      const button = strip.querySelector("[" + attribute + '][aria-pressed="true"]');
      const next = button?.getAttribute(attribute);
      const changed = selected && next && selected !== next;
      selected = next;
      if (!enabled() || !button?.offsetWidth) {
        strip.classList.remove("has-stage-highlight");
        left = top = undefined;
        return;
      }
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = button;
      const direction = changed && left !== undefined && Math.sign(offsetTop - top || offsetLeft - left);
      top = offsetTop;
      left = offsetLeft;
      const style = strip.style;
      style.setProperty("--crm-stage-duration", direction ? "310ms" : "0ms");
      style.setProperty("--crm-stage-x", left + "px");
      style.setProperty("--crm-stage-y", offsetTop + "px");
      style.setProperty("--crm-stage-width", offsetWidth + "px");
      style.setProperty("--crm-stage-height", offsetHeight + "px");
      strip.classList.add("has-stage-highlight");
      if (direction) slide(list, direction * 10);
    }
    new MutationObserver(align).observe(strip, { childList: true, subtree: true,
      attributes: true, attributeFilter: ["aria-pressed"] });
    new ResizeObserver(align).observe(strip);
    reduced.addEventListener("change", align);
    document.addEventListener("visibilitychange", align);
  }
  trackSelection(document.getElementById("stageFilters"), "data-stage-filter");
  trackSelection(inbox.querySelector(".inbox-read-filters"), "data-read-filter");
  document.getElementById("crmChannelFilter").addEventListener("change", () => {
    enter(list, { transform: "translateY(6px)", opacity: .7 }, 205);
  });

  // Reveal just the first few matches in reading order. No message text or
  // duplicate nodes are needed, and paging the same search stays still.
  const results = document.getElementById("messageSearchResults");
  if (results) {
    let first;
    new MutationObserver(() => {
      const hits = results.hidden ? [] : results.querySelectorAll(".message-search-hit");
      const next = hits[0]?.dataset.messageId;
      if (next === first) return;
      first = next;
      if (!enabled() || !next) return;
      for (let i = 0; i < Math.min(5, hits.length); i++) {
        enter(hits[i], { transform: "translateY(6px)", opacity: .45 }, 205, ease, 16 * i);
      }
    }).observe(results, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  }

  // Let the mobile layout handle forward/back. Keep the scroll container in
  // place on desktop so exact-message navigation has a stable target.
  let conversation = "";
  new MutationObserver(() => {
    const next = threadNode.dataset.conversationId;
    if (next === conversation) return;
    if (conversation && next && !small.matches) {
      enter(threadNode, { opacity: .48 }, 215);
      slide(document.getElementById("threadHeader"), 10);
    }
    conversation = next;
  }).observe(threadNode, { attributes: true, attributeFilter: ["data-conversation-id"] });

  // The inbox redraws its buttons on every poll. Run the release motion on
  // the replacement button only for a real click, tap or keyboard selection.
  const rows = document.getElementById("chatRows");
  const header = document.getElementById("threadHeader");
  // If a pending history response replaces the row during release, move the
  // running effects to its replacement. Keep their clocks and easing intact.
  function retarget(motion, replacement) {
    const current = motion?.effect?.target;
    if (!current || current.isConnected || !replacement || running.get(current) !== motion) return;
    motion.effect.target = replacement;
    if (motion.effect.target !== replacement) return;
    running.delete(current);
    running.set(replacement, motion);
  }
  list.addEventListener("click", event => {
    const item = event.target.closest(".conversation-item");
    if (!item || !enabled()) return;
    const id = item.dataset.conversationId;
    const pick = choice = { id };
    reveal = id !== threadNode.dataset.conversationId ? id : null;
    requestAnimationFrame(() => {
      if (choice !== pick || threadNode.dataset.conversationId !== id || !enabled()) return;
      const selected = list.querySelector(".conversation-item.active");
      let photo, content;
      if (!small.matches && selected?.dataset.conversationId === id) {
        photo = play(selected.querySelector(".conversation-avatar"), [
          { transform: "scale(.91)", easing: ease },
          { transform: "translateY(-1px) scale(1.082)", offset: .48, easing: settle },
          { transform: "scale(.993)", offset: .83, easing: ease },
          { transform: "none" }
        ], 385);
        content = enter(selected.querySelector(".conversation-content"), { transform: "translateX(-2px) scale(.979)" }, 325, spring);
      }
      const profile = play(header.querySelector(".conversation-avatar"), [
        { transform: "scale(.79)", opacity: .55, easing: ease },
        { transform: "scale(1.06)", opacity: 1, offset: .58, easing: settle },
        { transform: "none", opacity: 1 }
      ], 385);
      const redraw = new MutationObserver(() => {
        if (choice !== pick || threadNode.dataset.conversationId !== id) return;
        retarget(profile, header.querySelector(".conversation-avatar"));
        const row = list.querySelector(".conversation-item.active");
        if (row?.dataset.conversationId !== id) return;
        retarget(photo, row.querySelector(".conversation-avatar"));
        retarget(content, row.querySelector(".conversation-content"));
      });
      redraw.observe(rows, {childList: true});
      redraw.observe(header, {childList: true});
      Promise.allSettled([photo?.finished, content?.finished, profile?.finished]).then(() => redraw.disconnect());
    });
  }, true);

  // Animate from the speaker's side. Keep the initial movement inside the
  // thread padding so scrollHeight never grows while following a new bubble.
  function arrive(bubble, message, delay) {
    if (message.deleted || message.status === "deleted" || bubble.classList.contains("message-hidden")) return;
    const sent = message.direction === "outbound";
    if (message.attachments?.length) {
      enter(bubble, { opacity: .5, transform: "translateY(7px) scale(.974)" }, 315, ease, delay);
      return;
    }
    play(bubble, [
      { opacity: .2, transform: sent ? "translate(6px,11px) scale(.76)" : "translate(-5px,7px) scale(.87)", easing: ease },
      { opacity: 1, transform: "translateY(-1px) scale(1.009)", offset: .56, easing: settle },
      { opacity: 1, transform: "none" }
    ], sent ? 415 : 365, "linear", delay);
  }

  let previous;
  function thread(container, id, messages, following) {
    const tail = messages.at(-1)?.id;
    const count = messages.length - (previous?.length || 0);
    const appended = previous?.id === id && count > 0 && count <= 8 && tail !== previous.tail &&
      (previous.tail ? messages[previous.length - 1]?.id === previous.tail :
        messages[0]?.direction === "outbound" && document.getElementById("replyForm").classList.contains("is-sending"));
    const opening = reveal === id;
    reveal = null;
    previous = { id, length: messages.length, tail };
    if ((!opening && !(appended && following)) || !tail || !enabled()) return;
    if (small.matches && !panel.parentElement.classList.contains("thread-open") &&
        !panel.closest(".ship-chat-open")) return;
    // At most four consecutive rows, including batches split by a date divider.
    const size = opening ? Math.min(3, messages.length) : Math.min(4, count);
    let bubble = container.lastElementChild;
    for (let i = size-1; i >= 0; i--) {
      while (bubble?.dataset.threadKey?.startsWith("day:")) bubble = bubble.previousElementSibling;
      const message = messages[messages.length-size+i];
      if (bubble?.dataset.threadKey !== "msg:" + message.id) break;
      if (opening) enter(bubble, { transform: "translateY(5px)", opacity: .55 }, 245, ease, i*21);
      else arrive(bubble, message, i*34);
      bubble = bubble.previousElementSibling;
    }
  }

  // A receipt or a reaction replaces just its badge in an existing bubble.
  // Ignore annotation of freshly loaded history and re-created controls.
  new MutationObserver(changes => {
    if (!enabled() || changes.length > 80) return;
    const inserted = new Set(), removed = new Map(), badges = [];
    for (const { target, addedNodes, removedNodes } of changes) {
      if (target === threadNode) {
        for (const node of addedNodes) inserted.add(node);
        continue;
      }
      const receipt = target.classList.contains("message-meta");
      if (!receipt && !target.classList.contains("message-bubble")) continue;
      const css = receipt ? "message-receipt" : "message-reactions";
      for (const node of removedNodes) if (node.classList?.contains(css)) removed.set(target, node);
      for (const node of addedNodes) if (node.classList?.contains(css)) badges.push({target, receipt, node});
    }
    for (const { target, receipt, node } of badges.slice(-4)) {
      if (!node.isConnected || inserted.has(receipt ? target.parentElement : target)) continue;
      const old = removed.get(target);
      if (receipt) {
        if (old?.getAttribute("aria-label") !== node.getAttribute("aria-label")) {
          enter(node, { transform: "translateY(1px) scale(.66)", opacity: .48 }, 255, spring);
        }
      } else if (old?.textContent !== node.textContent) {
        play(node, [
          { transform: "translateY(-4px) scale(.56)", opacity: .35, easing: ease },
          { transform: "scale(1.13)", opacity: 1, offset: .51, easing: settle },
          { transform: "scale(.97)", opacity: 1, offset: .81, easing: ease },
          { transform: "none", opacity: 1 }
        ], 395);
      }
    }
  }).observe(threadNode, { childList: true, subtree: true });

  // The shipping dialog is mounted on first use. Track its view rather than
  // individual form renders, which may occur as postal or SAT data arrives.
  function watchShipping(dialog) {
    const order = ["new", "quotes", "rates", "review", "history", "devices"];
    const narrow = window.matchMedia("(max-width: 900px)");
    let page = -1, chat = false;
    new MutationObserver(() => {
      const next = dialog.open ? order.indexOf(dialog.dataset.shipView) : -1;
      const showChat = dialog.classList.contains("ship-chat-open");
      if (next >= 0 && page >= 0) {
        if (narrow.matches && chat !== showChat) {
          slide(showChat ? panel : dialog.querySelector(".ship-body"), showChat ? -24 : 24);
        } else if (next !== page && !(narrow.matches && showChat)) {
          slide(dialog.querySelector(".ship-scroll"), next > page ? 16 : -16);
        }
      }
      page = next;
      chat = showChat;
    }).observe(dialog, { attributes: true, attributeFilter: ["open", "data-ship-view", "class"] });
  }
  const mount = new MutationObserver(() => {
    const dialog = document.getElementById("shippingDialog");
    if (!dialog) return;
    mount.disconnect();
    watchShipping(dialog);
  });
  mount.observe(inbox, { childList: true });

  // Use the media viewer already opened by thread-media.js. Animate its
  // viewport, not the zoomable image or its scroll coordinates.
  const gallery = document.getElementById("mediaGallery");
  const viewport = gallery.querySelector(".gallery-viewport");
  let source;
  threadNode.addEventListener("click", event => {
    if (!enabled() || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const thumb = event.target.closest(".message-media-link")?.querySelector("img") ||
      event.target.closest("[data-expand-video]")?.closest(".message-video-card")?.querySelector("video");
    source = thumb?.getBoundingClientRect();
  }, true);
  threadNode.addEventListener("click", () => {
    if (!gallery.open || !source?.width) return;
    const frame = viewport.getBoundingClientRect();
    if (!frame.width) return;
    const x = source.left - frame.left + (source.width - frame.width) / 2;
    const y = source.top - frame.top + (source.height - frame.height) / 2;
    const scale = Math.max(.18, Math.min(.9, source.width / (viewport.firstElementChild?.offsetWidth || frame.width)));
    enter(viewport, { transform: `translate(${x}px,${y}px) scale(${scale})`, opacity: .6 }, 345, spring);
    source = null;
  });
  gallery.addEventListener("click", event => {
    const shift = event.target.closest("[data-shift]");
    if (shift) slide(viewport, Number(shift.dataset.shift) * 26);
    if (event.target.closest("[data-zoom],.gallery-viewport img")) {
      const scale = viewport.classList.contains("zoomed") ? .87 : 1.1;
      enter(viewport, { transform: "scale(" + scale + ")" }, 235);
    }
  });
  gallery.addEventListener("keydown", event => {
    if (event.target.tagName === "VIDEO" || viewport.classList.contains("zoomed")) return;
    const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (direction && !gallery.querySelector('[data-shift="' + direction + '"]').hidden) {
      slide(viewport, direction * 26);
    }
  }, true);
  return { thread };
})();
