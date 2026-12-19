// Follow actual state changes. Guías replaces its navigation with every render,
// and the team panel writes aria-pressed even on a background refresh.
(() => {
  const motion = matchMedia("(prefers-reduced-motion: no-preference)");
  const enabled = () => motion.matches && !document.hidden;

  function clearEffect(event) {
    if (event.animationName === "panel-select") {
      event.target.classList.remove("panel-glide");
      event.target.style.removeProperty("--panel-from");
    } else if (event.animationName === "panel-confirm") event.target.classList.remove("panel-confirm");
    else if (event.animationName === "panel-note") event.target.classList.remove("panel-arrival");
  }

  function moveSelection(group, previous) {
    if (!group) return -1;
    const buttons = Array.from(group.children);
    const next = buttons.findIndex(button => button.getAttribute("aria-pressed") === "true");
    const from = buttons[previous], to = buttons[next];
    if (next === previous || !from || !to || !enabled()) return next;
    // Both measurements use the new layout, including the two-row mobile grid.
    if (!from.offsetWidth || !to.offsetWidth || !to.offsetHeight) return next;
    const x = from.offsetLeft - to.offsetLeft, y = from.offsetTop - to.offsetTop;
    const sx = from.offsetWidth / to.offsetWidth, sy = from.offsetHeight / to.offsetHeight;
    to.style.setProperty("--panel-from", "translate(" + x + "px," + y + "px) scale(" + sx + "," + sy + ")");
    to.classList.add("panel-glide");
    return next;
  }

  function watchShipping(dialog) {
    const pane = dialog.querySelector("#shippingPane");
    pane.addEventListener("animationend", clearEffect);
    pane.addEventListener("animationcancel", clearEffect);
    let tab = dialog.open ? moveSelection(pane.querySelector(".ship-nav"), -1) : -1;
    const observer = new MutationObserver(() => {
      tab = dialog.open ? moveSelection(pane.querySelector(".ship-nav"), tab) : -1;
      // Guías restores focus to the option after saving the proposal.
      const option = document.activeElement;
      if (dialog.open && enabled() && option?.matches("#shippingPane [data-ship=option][aria-pressed=true]")) {
        option.classList.add("panel-confirm");
      }
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
    observer.observe(pane, { childList: true });
  }

  function watchTeam(dialog) {
    dialog.addEventListener("animationend", clearEffect);
    dialog.addEventListener("animationcancel", clearEffect);
    let group = -1, filter = -1, count = 0, status;
    new MutationObserver(records => {
      if (!dialog.open) {
        group = filter = -1;
        count = 0;
        status = undefined;
        return;
      }
      if (records.some(record => record.type === "attributes")) {
        group = moveSelection(dialog.querySelector(".team-groups"), group);
        filter = moveSelection(dialog.querySelector(".team-filters"), filter);
      }
      if (!records.some(record => record.target.matches(".team-main, .team-history, #teamDialog"))) return;
      const log = dialog.querySelector(".team-history");
      const badge = dialog.querySelector(".team-details .team-badge");
      const next = log?.childElementCount || 0;
      // Changing requests clears the log while the detail loads. Never animate
      // the old history on entry or when the reader has scrolled up.
      if (count && next && enabled()) {
        if (next > count && log.scrollHeight - log.scrollTop - log.clientHeight < 60) {
          log.lastElementChild.classList.add("panel-arrival");
        }
        if (status && badge && badge.dataset.state !== status) badge.classList.add("panel-confirm");
      }
      count = next;
      status = badge?.dataset.state;
    }).observe(dialog, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "aria-pressed"] });
  }

  // Animate the team's existing viewer in place. The final image dimensions
  // and scroll area are still controlled by team.js, even on a second tap.
  const viewer = document.getElementById("teamViewer");
  let zoom;
  function stopZoom() {
    zoom?.cancel();
    zoom = undefined;
  }
  viewer?.addEventListener("click", event => {
    const image = event.target;
    if (!enabled() || !image.matches(".team-view-content img") || !image.animate) return;
    const before = image.getBoundingClientRect();
    stopZoom();
    requestAnimationFrame(() => {
      if (!enabled() || !viewer.open || !image.isConnected) return;
      const after = image.getBoundingClientRect();
      if (!before.width || !after.width || before.width === after.width) return;
      const x = before.left - after.left, y = before.top - after.top;
      const scale = before.width / after.width;
      zoom = image.animate([
        { transformOrigin: "0 0", transform: "translate(" + x + "px," + y + "px) scale(" + scale + ")" },
        { transformOrigin: "0 0", transform: "none" }
      ], { duration: 235, easing: "cubic-bezier(.18,.82,.21,1)" });
    });
  }, true);
  viewer?.addEventListener("close", stopZoom);
  motion.addEventListener?.("change", stopZoom);

  const team = document.getElementById("teamDialog");
  if (team) watchTeam(team);
  const crm = document.getElementById("crmView");
  if (!crm) return;
  // Guías is mounted on first use. Do not observe the chat or its messages.
  const mount = new MutationObserver(() => {
    const dialog = document.getElementById("shippingDialog");
    if (!dialog) return;
    mount.disconnect();
    watchShipping(dialog);
  });
  const shipping = document.getElementById("shippingDialog");
  if (shipping) watchShipping(shipping);
  else mount.observe(crm, { childList: true });
})();
