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

  function enabled() {
    return !reduced.matches && !document.hidden && inbox.classList.contains("active");
  }
  function cancel() {
    for (const motion of running.values()) motion.cancel();
    running.clear();
  }
  reduced.addEventListener("change", cancel);
  document.addEventListener("visibilitychange", cancel);

  function enter(element, from, duration, easing = ease, delay = 0) {
    if (!enabled() || !element?.animate) return;
    running.get(element)?.cancel();
    const motion = element.animate([from, { transform: "none", opacity: 1 }],
      { duration, easing, delay, fill: "backwards" });
    running.set(element, motion);
    motion.onfinish = motion.oncancel = () => {
      if (running.get(element) === motion) running.delete(element);
    };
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

  let previous;
  function thread(container, id, messages, following) {
    const tail = messages.at(-1)?.id;
    const appended = previous?.id === id && previous.tail && messages.length === previous.length + 1 &&
      messages.at(-2)?.id === previous.tail && tail !== previous.tail;
    previous = { id, length: messages.length, tail };
    if (!appended || !following || !tail || !enabled()) return;
    if (small.matches && !panel.parentElement.classList.contains("thread-open") &&
        !panel.closest(".ship-chat-open")) return;
    const bubble = container.lastElementChild;
    if (bubble?.dataset.threadKey !== "msg:" + tail) return;
    enter(bubble, { transform: "translateY(7px) scale(.964)", opacity: .55 }, 305, spring);
  }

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
