// Stable containers survive polling. Only animate a changed selection or one
// appended message, never the entire list of contacts or a page of history.
window.crmMotion = (() => {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const small = window.matchMedia("(max-width: 760px)");
  const running = new Map();
  const inbox = document.getElementById("crmView");
  const list = document.getElementById("conversationList");
  const filters = document.getElementById("stageFilters");
  const panel = inbox.querySelector(".crm-thread-panel");
  const ease = "cubic-bezier(.22, 1, .36, 1)";

  function cancel() {
    for (const motion of running.values()) motion.cancel();
    running.clear();
  }
  reduced.addEventListener("change", cancel);
  document.addEventListener("visibilitychange", cancel);

  function enter(element, from, duration) {
    if (reduced.matches || document.hidden || !inbox.classList.contains("active") || !element?.animate) return;
    running.get(element)?.cancel();
    const motion = element.animate([from, { transform: "none", opacity: 1 }], { duration, easing: ease });
    running.set(element, motion);
    motion.onfinish = motion.oncancel = () => {
      if (running.get(element) === motion) running.delete(element);
    };
  }

  // The highlight belongs to the scrollable strip, not to a replaceable
  // button. Its offset stays aligned while the strip scrolls on phones.
  let stage = "";
  function alignStage() {
    const button = filters.querySelector('[data-stage-filter][aria-pressed="true"]');
    const next = button?.dataset.stageFilter || "";
    const changed = stage && next && stage !== next;
    stage = next;
    if (!button?.offsetWidth || reduced.matches) {
      filters.classList.remove("has-stage-highlight");
      return;
    }
    // Realign immediately on resize or count updates; move only on selection.
    filters.style.setProperty("--crm-stage-duration", changed ? "230ms" : "0ms");
    filters.style.setProperty("--crm-stage-x", button.offsetLeft + "px");
    filters.style.setProperty("--crm-stage-y", button.offsetTop + "px");
    filters.style.setProperty("--crm-stage-width", button.offsetWidth + "px");
    filters.style.setProperty("--crm-stage-height", button.offsetHeight + "px");
    filters.classList.add("has-stage-highlight");
    if (changed) enter(list, { transform: "translateY(5px)", opacity: .68 }, 200);
  }
  const selection = new MutationObserver(alignStage);
  selection.observe(filters, { childList: true });
  new ResizeObserver(alignStage).observe(filters);
  reduced.addEventListener("change", alignStage);

  inbox.querySelector(".inbox-read-filters").addEventListener("click", event => {
    if (event.target.closest('[data-read-filter][aria-pressed="false"]')) {
      enter(list, { transform: "translateY(4px)", opacity: .72 }, 180);
    }
  });
  document.getElementById("crmChannelFilter").addEventListener("change", () => {
    enter(list, { transform: "translateY(4px)", opacity: .72 }, 180);
  });

  // Animate a chat switch immediately, even if its first page takes time to
  // arrive. The mobile layout handles its own forward/back panel transition.
  let conversation = "";
  const threadNode = document.getElementById("messageThread");
  const switched = new MutationObserver(() => {
    const next = threadNode.dataset.conversationId;
    if (next === conversation) return;
    if (conversation && next && !small.matches) {
      enter(panel, { transform: "translateX(8px)", opacity: .72 }, 220);
    }
    conversation = next;
  });
  switched.observe(threadNode, { attributes: true, attributeFilter: ["data-conversation-id"] });

  let previous;
  function thread(container, id, messages, following) {
    const tail = messages.at(-1)?.id;
    const appended = previous?.id === id && messages.length === previous.length + 1 &&
      messages.at(-2)?.id === previous.tail && tail !== previous.tail;
    previous = { id, length: messages.length, tail };
    if (!appended || !following || !tail || reduced.matches || document.hidden) return;
    if (small.matches && !panel.parentElement.classList.contains("thread-open")) return;
    const bubble = container.lastElementChild;
    if (bubble?.dataset.threadKey !== "msg:" + tail) return;
    enter(bubble, { transform: "translateY(6px) scale(.986)", opacity: .6 }, 200);
  }
  return { thread };
})();
