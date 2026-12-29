// Shared sales stages belong to the inbox, independently of WhatsApp labels and sales.
window.crmStages = (() => {
  const bar = document.getElementById("stageBar");
  const filters = document.getElementById("stageFilters");
  const list = document.getElementById("conversationList");
  const dialog = document.getElementById("stageDialog");
  const preview = document.getElementById("stagePreview");
  const previewSearch = document.getElementById("stagePreviewSearch");
  const previewList = document.getElementById("stagePreviewList");
  const previewPages = document.getElementById("stagePreviewPages");
  const previewStatus = document.getElementById("stagePreviewStatus");
  const previewCount = document.getElementById("stagePreviewCount");
  const previewRetry = preview.querySelector("[data-preview-retry]");
  let peek = null;
  let hoverTimer, leaveTimer, searchTimer;
  const channel = () => document.getElementById("crmChannelFilter").value || "all";
  const query = () => document.getElementById("crmSearch").value.trim();
  const format = new Intl.NumberFormat("es-MX");
  const colors = ["#CE496E", "#925438", "#475569", "#A154AF", "#CF3C37", "#779322"];
  let data = null;
  let selected = "";
  let page = null;
  let version = 0;
  let saving = false;
  let reading = false;
  let refreshTimer, dirty = false;
  let unavailable = false;
  let editing = null;
  let moving = null;
  let dragging = null;
  let lastFilters = "";

  function current(id) {
    const stageId = data.assignments[id] || data.defaultStageId;
    return data.stages.find(s => s.id === stageId) || data.stages[0];
  }

  function matches(chat) {
    return !data || current(chat.id).id === selected;
  }

  function count(id, scope = channel()) {
    const counts = scope === "all" ? data.counts : data.countsByChannel?.[scope];
    return Number(counts?.[id] || 0);
  }

  const contactsIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M16 4a4 4 0 0 1 0 8m2 2a5 5 0 0 1 4 5v2"/></svg>';
  const messageIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18H6l-4 4V7a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4H7ZM7 9h10M7 13h6"/></svg>';
  const figure = n => n === null ? "—" : format.format(n);
  const pendingMessagesLabel = n => `${figure(n)} ${n === 1 ? "mensaje" : "mensajes"} sin contestar`;

  // Both the bar and the preview cover all channels, even when the inbox is filtered.
  function stageTotals(id) {
    function value(map) {
      if (unavailable || !map || typeof map !== "object" || Array.isArray(map)) return null;
      if (!Object.hasOwn(map, id)) return 0;
      return Number.isSafeInteger(map[id]) && map[id] >= 0 ? map[id] : null;
    }
    const contacts = value(data.counts);
    // The board counts each pending conversation once. Rows retain their message counts.
    const pendingContacts = value(data.unanswered);
    return [
      { key: "contacts", icon: contactsIcon, count: contacts, label: `${figure(contacts)} ${contacts === 1 ? "contacto" : "contactos"}` },
      { key: "unanswered", icon: messageIcon, count: pendingContacts,
        label: `${figure(pendingContacts)} ${pendingContacts === 1 ? "contacto" : "contactos"} por atender` },
    ];
  }

  function describeTotal({ key, count, label }) {
    if (count !== null) return label;
    return key === "contacts" ? "Total de contactos no disponible" : "Total de contactos por atender no disponible";
  }

  function counter(total) {
    const { key, icon, count } = total;
    const title = `${describeTotal(total)} · todos los canales`;
    const highlight = key === "unanswered" && count > 0 ? " has-pending" : "";
    return `<small class="stage-${key}${highlight}" data-stage-count="${key}" title="${title}" aria-label="${title}">${icon}${figure(count)}</small>`;
  }

  function dot(stage) {
    const color = /^#[0-9a-f]{6}$/i.test(stage.color) ? stage.color : "#82919a";
    return `<i class="stage-dot" style="--stage-color:${color}" aria-hidden="true"></i>`;
  }

  function button(chat, header = false) {
    if (!data) return "";
    const stage = current(chat.id);
    const title = `Cambiar estatus de ${getConversationDisplayName(chat)} · ${stage.name}`;
    return `<button type="button" data-stage-move="${escapeHtml(chat.id)}" aria-label="${escapeHtml(title)}" aria-haspopup="dialog" title="${escapeHtml(title)}">
      ${dot(stage)}${header ? `<span>${escapeHtml(stage.name)}</span>` : ""}
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>`;
  }

  function updateArrows() {
    const left = filters.scrollLeft;
    bar.querySelector('[data-stage-scroll="-1"]').hidden = left <= 2;
    bar.querySelector('[data-stage-scroll="1"]').hidden = filters.scrollWidth - filters.clientWidth - left <= 2;
  }

  // Reveal the first clipped stage without hiding its counters behind the arrows.
  function scrollStages(direction) {
    const bounds = filters.getBoundingClientRect();
    const tabs = [...filters.children];
    const forward = direction > 0;
    if (!forward) tabs.reverse();
    const left = bounds.left + 29;
    const right = bounds.right - 29;
    const next = tabs.find(tab => {
      const rect = tab.getBoundingClientRect();
      return forward ? rect.right > right && rect.left > left : rect.left < left && rect.right < right;
    });
    if (next) next.scrollIntoView({ inline: forward ? "start" : "end", block: "nearest" });
    else filters.scrollBy({ left: direction * Math.max(120, right - left) });
  }

  function renderFilters() {
    bar.hidden = !data && !unavailable;
    bar.querySelector("[data-stage-edit]").hidden = !data;
    const retry = unavailable ? '<button type="button" data-stage-retry>Actualizar estatus ↻</button>' : "";
    const html = retry + (data ? data.stages.map(stage => {
      const totals = stageTotals(stage.id);
      const label = escapeHtml(stage.name);
      const summary = `${label} · ${totals.map(describeTotal).join(" · ")} · todos los canales`;
      return `<button type="button" data-stage-filter="${escapeHtml(stage.id)}" aria-pressed="${stage.id === selected}"
          style="--stage-length:${stage.name.length}"
          title="${summary}" aria-label="${summary}"
          aria-haspopup="dialog" aria-controls="stagePreview" aria-expanded="${peek?.id === stage.id}"
          aria-description="Pulsa para filtrar o usa la flecha hacia abajo para ver los chats. También puedes arrastrar un chat aquí.">
        <span class="stage-label">${dot(stage)}<span>${label}</span></span>
        <span class="stage-totals">${totals.map(counter).join("")}</span>
      </button>`;
    }).join("") : "");
    if (html === lastFilters) return;
    lastFilters = html;
    renderPreviewTotals();
    const focused = document.activeElement?.dataset.stageFilter;
    filters.innerHTML = html;
    if (focused !== undefined) [...filters.children].find(el => el.dataset.stageFilter === focused)?.focus({ preventScroll: true });
    updateArrows();
  }

  // The compact sync only includes recent chats. Fetch older records on demand,
  // always from page zero first since the local cache can contain arbitrary IDs.
  function render() {
    renderFilters();
    if (!data) return "";
    const scope = channel();
    const q = query();
    // The main search spans the entire inbox. A fully cached stage says
    // nothing about older matches elsewhere. Keep selected for clearing.
    const read = document.getElementById("crmUnreadFilter")?.value || "all";
    const key = JSON.stringify([q ? null : selected, scope, q, read]);
    const loaded = q ? 0 : state.conversations.filter(chat => matches(chat) && (scope === "all" || chat.channel === scope)).length;
    const complete = !q && read === "all" && loaded >= count(selected, scope);
    if (page?.key !== key) {
      clearPage();
      page = { key, scope, q, read, offset: 0, hasMore: !complete, loading: false };
      if (!complete && (read !== "all" || q || selected !== data.defaultStageId || scope !== "all" || loaded < 100)) {
        page.loading = true;
        const target = page;
        page.timer = setTimeout(() => loadPage(target), q ? 300 : 0);
      }
    }
    if (page.loading) return '<div class="stage-loading" role="status">Buscando chats…</div>';
    if (page.error) return '<button type="button" data-stage-more>No se pudo cargar · Reintentar</button>';
    return !complete && page.hasMore ? '<button type="button" data-stage-more>Cargar más chats</button>' : "";
  }

  async function loadPage(target) {
    if (target !== page || !data) return;
    target.loading = true;
    target.error = false;
    target.controller = new AbortController();
    const params = new URLSearchParams({ channel: target.scope, limit: "200" });
    if (target.read !== "all") params.set("read", target.read);
    if (target.q) params.set("q", target.q);
    else params.set("stageId", selected);
    const before = state.conversations.length;
    try {
      do {
        params.set("offset", String(target.offset));
        const result = await api(`/api/stages/chats?${params}`, { signal: target.controller.signal });
        if (target !== page) return;
        mergeRemoteState({ partial: true, conversations: result.conversations });
        target.offset += result.conversations.length;
        target.hasMore = Boolean(result.hasMore && result.conversations.length && target.offset < result.total);
      } while (target.hasMore && ((target.read === "unread" && target.offset < 1000) || (target.manual && state.conversations.length === before)));
    } catch {
      target.error = true;
    } finally {
      target.loading = false;
      if (target === page && getActiveView() === "crm") renderCrm();
    }
  }

  function clearPage() {
    clearTimeout(page?.timer);
    page?.controller?.abort();
    page = null;
  }

  function apply(next, refreshPreview = false) {
    if (!Array.isArray(next?.stages) || !next.stages.length || !next.assignments || !next.counts) throw new Error("Los estatus no están disponibles.");
    if (!next.stages.some(s => s.id === next.defaultStageId)) next.defaultStageId = (next.stages.find(s => s.id === "new") || next.stages[0]).id;
    if (!selected || !next.stages.some(s => s.id === selected)) selected = next.defaultStageId;
    const changed = data?.revision !== next.revision || data?.counts[selected] !== next.counts[selected];
    const moved = JSON.stringify(data?.assignments) !== JSON.stringify(next.assignments);
    // Moving chats across stages does not change a global search or its offset.
    if ((changed || moved) && !page?.q) clearPage();
    if (peek && data?.revision !== next.revision) closePreview();
    const reload = peek && !peek.waiting && (refreshPreview || moved || data?.counts[peek.id] !== next.counts[peek.id]
      || data?.unanswered?.[peek.id] !== next.unanswered?.[peek.id]);
    data = next;
    unavailable = false;
    if (reload) {
      // Replace just the visible pages, without losing the search or scroll position.
      const top = previewList.scrollTop;
      stopPreviewRequests();
      if (!previewSearch.value.trim()) peek.total = count(peek.id, "all");
      peek.index = Math.max(0, Math.min(peek.index, peek.total - 1));
      previewPages.style.height = (peek.total * rowHeight) + "px";
      previewList.scrollTop = top;
      renderPreviewWindow();
    }
  }

  // Collapse a burst of new messages into one board read. A change arriving
  // while another read or a move is pending must still get a fresh snapshot.
  function requestTotals() {
    if (accessRole === "guest" || getActiveView() !== "crm") return;
    dirty = true;
    if (saving || reading || refreshTimer !== undefined) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      if (dirty && getActiveView() === "crm" && !document.hidden) return refresh();
    }, 200);
  }

  async function refresh() {
    if (saving || reading || accessRole === "guest") return;
    // Sending another answer can change the last message without changing
    // any count. Refresh only a preview that was open for this inbox update.
    const changedPreview = dirty ? peek : null;
    dirty = false;
    reading = true;
    const ticket = ++version;
    try {
      const result = await api("/api/stages");
      if (ticket !== version) return;
      const refreshPreview = changedPreview && changedPreview === peek;
      if (!refreshPreview && !unavailable && data && JSON.stringify(data) === JSON.stringify(result)) return;
      const totalsOnly = !unavailable && data && data.revision === result.revision &&
        JSON.stringify(data.assignments) === JSON.stringify(result.assignments) &&
        JSON.stringify(data.counts) === JSON.stringify(result.counts) &&
        JSON.stringify(data.countsByChannel) === JSON.stringify(result.countsByChannel);
      apply(result, refreshPreview);
      if (totalsOnly) {
        renderFilters();
        return;
      }
    } catch {
      if (ticket !== version) return;
      unavailable = true;
    } finally {
      if (ticket === version) {
        reading = false;
        if (dirty) requestTotals();
      }
    }
    if (getActiveView() === "crm") renderCrm();
  }

  function reset() {
    version++;
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    dirty = false;
    data = editing = moving = dragging = null;
    reading = saving = unavailable = false;
    selected = "";
    closePreview();
    clearPage();
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    renderFilters();
  }

  async function save(payload, message) {
    if (saving || !data) return;
    const ticket = ++version;
    reading = false;
    saving = true;
    const form = dialog.querySelector("fieldset");
    if (form) form.disabled = true;
    try {
      const result = await api("/api/stages", { method: "POST", body: JSON.stringify(payload) });
      if (ticket !== version) return;
      apply(result);
      if (dialog.open) dialog.close();
      toast(message);
    } catch (error) {
      if (ticket !== version) return;
      const explanation = error.message || "No se pudo guardar. Actualiza los estatus e inténtalo de nuevo.";
      if (dialog.open) dialog.querySelector("[role=alert]").textContent = explanation;
      else toast(explanation);
      saving = false;
      await refresh();
      if (error.status === 409 && dialog.open && dialog.querySelector("fieldset") === form) {
        dialog.querySelector("[role=alert]").textContent = explanation + " Cierra y vuelve a abrir este panel para ver los cambios.";
      }
      return;
    } finally {
      if (ticket === version) {
        saving = false;
        if (dirty) requestTotals();
      }
      if (form) form.disabled = false;
    }
    if (getActiveView() === "crm") renderCrm();
  }

  function changeFor(id) {
    return { conversationId: id, previousStageId: current(id).id, revision: data.revision };
  }

  function move(change, stageId) {
    const stage = data.stages.find(s => s.id === stageId);
    if (!stage || change.previousStageId === stageId) return;
    return save({ ...change, stageId }, `Chat en «${stage.name}»`);
  }

  function openDialog(title, subtitle, content) {
    dialog.innerHTML = `<form><fieldset>
      <header><h2 id="stageTitle">${title}</h2><button data-stage-close type="button" aria-label="Cerrar">${crmIcon("close")}</button></header>
      <p class="stage-subtitle">${escapeHtml(subtitle)}</p>
      ${content}
      <p role="alert"></p>
    </fieldset></form>`;
    if (!dialog.open) dialog.showModal();
  }

  function openMove(id) {
    const chat = state.conversations.find(c => c.id === id);
    if (!chat || !data || saving) return;
    editing = null;
    moving = changeFor(id);
    const label = [getConversationDisplayName(chat), getChannelLabel(chat.channel)].join(" · ");
    openDialog("Mover a estatus", label, `<div class="stage-choices">
      ${data.stages.map(stage => {
        const active = moving.previousStageId === stage.id;
        return `<button type="button" data-stage-target="${escapeHtml(stage.id)}" aria-pressed="${active}" ${active ? "disabled" : ""}>
          ${dot(stage)}<span>${escapeHtml(stage.name)}</span>${active ? crmIcon("check") : ""}
        </button>`;
      }).join("")}
      </div><footer><button type="button" data-stage-edit>Editar estatus</button></footer>`);
    dialog.querySelector(".stage-subtitle").insertAdjacentHTML("afterbegin", renderConversationAvatar(chat));
  }

  function openEditor() {
    if (!data || saving) return;
    moving = null;
    editing = { revision: data.revision, stages: data.stages.map(s => ({ ...s })), removed: [] };
    openDialog("Editar estatus", "Los cambios se aplican a todo el equipo.", `
      <div class="stage-fields"></div>
      <div class="stage-tools">
        <button type="button" data-stage-add>＋ Agregar estatus</button>
        <button type="button" data-stage-undo>Deshacer eliminación</button>
      </div>
      <p class="stage-note" role="status"></p>
      <footer>
        <button type="button" data-stage-close>Cancelar</button>
        <button type="submit">Guardar cambios</button>
      </footer>`);
    renderEditor();
  }

  function renderEditor(focus = -1) {
    const { stages, removed } = editing;
    const fields = dialog.querySelector(".stage-fields");
    fields.innerHTML = stages.map((stage, i) => `<div data-stage-index="${i}">
      <input type="color" value="${escapeHtml(stage.color)}" aria-label="Color del estatus ${i+1}" title="Elegir color" />
      <input type="text" value="${escapeHtml(stage.name)}" required maxlength="40" aria-label="Nombre del estatus ${i+1}" placeholder="Nuevo estatus" />
      <button type="button" data-stage-action="up" aria-label="Subir estatus ${i+1}" title="Subir" ${i === 0 ? "disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg></button>
      <button type="button" data-stage-action="down" aria-label="Bajar estatus ${i+1}" title="Bajar" ${i === stages.length-1 ? "disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
      <button type="button" data-stage-action="remove" aria-label="Quitar estatus ${i+1}" title="Quitar estatus" ${stages.length === 1 ? "disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7"/></svg></button>
    </div>`).join("");
    dialog.querySelector("[data-stage-add]").disabled = stages.length >= 30;
    dialog.querySelector("[data-stage-undo]").hidden = !removed.length;
    dialog.querySelector("[data-stage-undo]").disabled = stages.length >= 30;
    dialog.querySelector("[role=alert]").textContent = "";
    updateNote();
    if (focus >= 0) fields.children[focus]?.querySelector('input[type="text"]').focus();
  }

  function updateNote() {
    const { stages, removed } = editing;
    const first = stages.find(s => s.id === data.defaultStageId) || stages[0];
    const name = first.name.trim() || "…";
    const note = dialog.querySelector(".stage-note");
    const hasRemoved = removed.some(({ stage }) => data.stages.some(s => s.id === stage.id));
    const affected = removed.reduce((n, { stage }) => n + count(stage.id, "all"), 0);
    const message = hasRemoved ? `Al guardar, los chats de los estatus eliminados (${format.format(affected)}) pasarán a «${name}» con su historial. ` : "";
    note.classList.toggle("is-warning", hasRemoved);
    note.textContent = message + `Los chats nuevos entran en «${name}» hasta que los muevas.`;
  }

  function editStages(event) {
    const { stages, removed } = editing;
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-stage-add") && stages.length < 30) {
      stages.push({ id: uid("stage"), name: "", color: colors[stages.length % colors.length] });
      renderEditor(stages.length - 1);
    } else if (button.hasAttribute("data-stage-undo") && removed.length && stages.length < 30) {
      const { i, stage } = removed.pop();
      stages.splice(i, 0, stage);
      renderEditor(Math.min(i, stages.length - 1));
    } else if (button.dataset.stageAction) {
      const i = Number(button.closest("[data-stage-index]").dataset.stageIndex);
      if (button.dataset.stageAction === "remove") {
        if (stages.length === 1) return;
        removed.push({ i, stage: stages.splice(i, 1)[0] });
        renderEditor();
      } else {
        const j = i + (button.dataset.stageAction === "up" ? -1 : 1);
        if (!stages[j]) return;
        [stages[i], stages[j]] = [stages[j], stages[i]];
        renderEditor();
        const destination = dialog.querySelector(".stage-fields").children[j];
        const direction = button.dataset.stageAction;
        const next = destination.querySelector(`[data-stage-action="${direction}"]`);
        (next.disabled ? destination.querySelector("[data-stage-action]:not(:disabled)") : next)?.focus();
      }
    }
  }

  dialog.addEventListener("input", event => {
    if (!editing) return;
    const row = event.target.closest("[data-stage-index]");
    if (!row) return;
    const key = event.target.type === "color" ? "color" : "name";
    editing.stages[row.dataset.stageIndex][key] = event.target.value;
    dialog.querySelectorAll("input:invalid").forEach(input => input.setCustomValidity(""));
    updateNote();
  });

  dialog.addEventListener("submit", event => {
    event.preventDefault();
    if (!editing) return;
    const stages = editing.stages.map(s => ({ ...s, name: s.name.trim().replace(/\s+/g, " ") }));
    const seen = new Set(["todos", "sin asignar"]);
    for (const [i, stage] of stages.entries()) {
      const key = normalizeInboxSearch(stage.name);
      if (!key || seen.has(key)) {
        const input = dialog.querySelectorAll('input[type="text"]')[i];
        input.setCustomValidity(key ? "Este nombre ya está en uso." : "Escribe un nombre.");
        input.reportValidity();
        return;
      }
      seen.add(key);
    }
    save({ revision: editing.revision, stages }, "Estatus actualizados");
  });

  dialog.addEventListener("keydown", event => event.stopPropagation());
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("click", event => {
    if (saving) return;
    if (event.target === dialog || event.target.closest("[data-stage-close]")) dialog.close();
    else if (event.target.closest("[data-stage-edit]")) openEditor();
    else if (moving && event.target.closest("[data-stage-target]")) move(moving, event.target.closest("[data-stage-target]").dataset.stageTarget);
    else if (editing) editStages(event);
  });

  // The preview has its own search and paging. Moving the pointer must never
  // mutate the conversation cache, change the recipient or move keyboard focus.
  const pageSize = 40;
  const rowHeight = 68;
  const pageStart = index => Math.floor(index / pageSize) * pageSize;
  const triggerFor = id => [...filters.children].find(b => b.dataset.stageFilter === id);

  function stopPreviewRequests() {
    clearTimeout(searchTimer);
    peek?.pages.forEach(part => part.controller.abort());
    peek?.pages.clear();
    previewPages.replaceChildren();
    previewPages.style.height = "0";
    previewList.removeAttribute("aria-activedescendant");
  }

  function closePreview(returnFocus = false) {
    clearTimeout(hoverTimer);
    clearTimeout(leaveTimer);
    if (!peek) return;
    const trigger = triggerFor(peek.id);
    stopPreviewRequests();
    peek = null;
    preview.hidden = true;
    previewSearch.value = "";
    trigger?.setAttribute("aria-expanded", "false");
    if (returnFocus) trigger?.focus({ preventScroll: true });
  }

  function renderPreviewTotals() {
    if (!peek || !data) return;
    const totals = stageTotals(peek.id);
    previewCount.innerHTML = totals.map(t => `<span title="${describeTotal(t)}">${t.icon}${t.label}</span>`).join(" ");
  }

  function previewRow(chat, index) {
    const sent = ["out", "outbound"].includes(chat.lastDirection);
    const text = chatPreviewText(messageTools.lastText(chat)) || "Sin mensajes";
    const label = getConversationDisplayName(chat) || "Contacto";
    const pending = chat.unansweredCount;
    const badge = Number.isSafeInteger(pending) && pending > 0
      ? `<span class="stage-preview-unanswered" title="${pendingMessagesLabel(pending)}" role="img" aria-label="${pendingMessagesLabel(pending)}">${messageIcon}${figure(pending)}</span>` : "";
    return `<div role="option" id="stageChat${index}" data-preview-index="${index}"
        aria-posinset="${index + 1}" aria-setsize="${peek.total}" aria-selected="false">
      ${renderConversationAvatar(chat)}
      <span class="stage-preview-content">
        <span><strong>${escapeHtml(label)}</strong><time>${escapeHtml(formatChatListTime(chat.lastAt))}</time></span>
        <span>
          <small title="${escapeHtml(text)}">${sent ? "<b>Tú: </b>" : ""}${escapeHtml(text)}</small>
          ${badge}
        </span>
      </span>
    </div>`;
  }

  function markPreviewRow() {
    const prior = previewPages.querySelector('[aria-selected="true"]');
    prior?.setAttribute("aria-selected", "false");
    const row = document.getElementById(`stageChat${peek.index}`);
    if (row) {
      row.setAttribute("aria-selected", "true");
      previewList.setAttribute("aria-activedescendant", row.id);
    } else previewList.removeAttribute("aria-activedescendant");
  }

  async function fetchPreviewPage(offset) {
    const currentPeek = peek;
    const part = { controller: new AbortController() };
    peek.pages.set(offset, part);
    const params = new URLSearchParams({ stageId: peek.id, channel: "all", offset, limit: pageSize });
    if (previewSearch.value.trim()) params.set("q", previewSearch.value.trim());
    try {
      const result = await api(`/api/stages/chats?${params}`, { signal: part.controller.signal });
      if (peek !== currentPeek || peek.pages.get(offset) !== part) return;
      peek.total = Number(result.total);
      part.rows = result.conversations;
      if (previewSearch.value.trim()) {
        preview.querySelector(".stage-scope").textContent = `${format.format(peek.total)} ${peek.total === 1 ? "coincidencia" : "coincidencias"}`;
      }
      previewPages.style.height = `${peek.total * rowHeight}px`;
      part.element = document.createElement("div");
      part.element.style.top = `${offset * rowHeight}px`;
      part.element.setAttribute("role", "presentation");
      part.element.innerHTML = part.rows.map((chat, i) => previewRow(chat, offset + i)).join("");
      previewPages.append(part.element);
    } catch {
      if (peek !== currentPeek || peek.pages.get(offset) !== part) return;
      part.failed = true;
    }
    renderPreviewWindow();
  }

  function renderPreviewWindow() {
    if (!peek || peek.waiting) return;
    const first = pageStart(Math.max(0, Math.floor(previewList.scrollTop / rowHeight) - 4));
    const bottom = Math.ceil((previewList.scrollTop + previewList.clientHeight) / rowHeight) + 4;
    const last = pageStart(Math.min(bottom, Math.max(0, peek.total - 1)));
    // Keep just the visible pages, even for a stage containing thousands of chats.
    for (const [offset, part] of peek.pages) {
      if (offset < first || offset > last) {
        part.controller.abort();
        part.element?.remove();
        peek.pages.delete(offset);
      }
    }
    for (let offset = first; offset <= last; offset += pageSize) {
      if (!peek.pages.has(offset)) fetchPreviewPage(offset);
    }
    const failed = [...peek.pages.values()].some(part => part.failed);
    const loading = [...peek.pages.values()].some(part => !part.rows && !part.failed);
    previewRetry.hidden = !failed;
    previewList.setAttribute("aria-busy", String(loading));
    previewStatus.textContent = failed ? "No se pudieron cargar los chats." : loading ? "Buscando chats…"
      : peek.total ? "" : previewSearch.value.trim() ? "Sin coincidencias." : "Todavía no hay chats en este estatus.";
    markPreviewRow();
  }

  function restartPreview(delay = 0) {
    stopPreviewRequests();
    peek.index = 0;
    previewList.scrollTop = 0;
    peek.total = count(peek.id, "all");
    previewStatus.textContent = "Buscando chats…";
    preview.querySelector(".stage-scope").textContent = "Todos los canales";
    renderPreviewTotals();
    previewRetry.hidden = true;
    peek.waiting = Boolean(delay);
    if (!delay) return renderPreviewWindow();
    searchTimer = setTimeout(() => {
      peek.waiting = false;
      renderPreviewWindow();
    }, delay);
  }

  function openPreview(id, keyboard = false) {
    const stage = data?.stages.find(s => s.id === id);
    const button = triggerFor(id);
    if (!stage || !button || dragging || dialog.open || getActiveView() !== "crm") return;
    clearTimeout(leaveTimer);
    if (peek?.id !== id) {
      closePreview();
      peek = { id, pages: new Map() };
      document.getElementById("stagePreviewTitle").innerHTML = `<span class="stage-label">${dot(stage)}${escapeHtml(stage.name)}</span> <span class="stage-scope"></span>`;
      preview.setAttribute("aria-describedby", "stagePreviewCount");
      button.setAttribute("aria-expanded", "true");
      preview.hidden = false;
      const rect = button.getBoundingClientRect();
      const bounds = document.getElementById("crmView").getBoundingClientRect();
      preview.style.left = `${Math.max(8, Math.min(rect.left - bounds.left, bounds.width - preview.offsetWidth - 8))}px`;
      preview.style.top = `${rect.bottom - bounds.top + 4}px`;
      // A wrapped row can start much lower. Shrink the contact list to fit below it.
      preview.style.maxHeight = `calc(100dvh - ${rect.bottom + 12}px)`;
      restartPreview();
    }
    if (keyboard) previewList.focus({ preventScroll: true });
  }

  function openPreviewChat(index) {
    const chat = peek?.pages.get(pageStart(index))?.rows?.[index % pageSize];
    if (!chat?.id) return;
    selected = peek.id;
    closePreview();
    mergeRemoteState({ partial: true, conversations: [chat] });
    crmContactInfoOpen = false;
    list.scrollTop = 0;
    openInboxConversation(chat.id);
  }

  function schedulePreviewClose() {
    clearTimeout(hoverTimer);
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      if (!preview.contains(document.activeElement)) closePreview();
    }, 220);
  }

  filters.addEventListener("pointerover", event => {
    const tab = event.target.closest("[data-stage-filter]");
    if (!tab || tab.contains(event.relatedTarget) || event.pointerType === "touch" || dragging) return;
    clearTimeout(hoverTimer);
    clearTimeout(leaveTimer);
    hoverTimer = setTimeout(() => openPreview(tab.dataset.stageFilter), 160);
  });
  filters.addEventListener("pointerout", event => {
    const tab = event.target.closest("[data-stage-filter]");
    if (tab && !tab.contains(event.relatedTarget)) schedulePreviewClose();
  });
  filters.addEventListener("keydown", event => {
    const tab = event.target.closest("[data-stage-filter]");
    if (!tab || event.key !== "ArrowDown") return;
    event.preventDefault();
    openPreview(tab.dataset.stageFilter, true);
  });
  preview.addEventListener("pointerenter", () => clearTimeout(leaveTimer));
  preview.addEventListener("pointerleave", schedulePreviewClose);
  document.addEventListener("pointerdown", event => {
    if (!preview.contains(event.target)) closePreview();
  }, true);
  document.addEventListener("focusin", event => {
    if (peek && !preview.contains(event.target) && event.target !== triggerFor(peek.id)) closePreview();
  });
  document.addEventListener("keydown", event => {
    if (peek && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePreview(preview.contains(document.activeElement));
    }
  }, true);
  preview.addEventListener("click", event => {
    if (!peek) return;
    const row = event.target.closest("[data-preview-index]");
    if (row) openPreviewChat(Number(row.dataset.previewIndex));
    else if (event.target.closest("[data-preview-close]")) closePreview(true);
    else if (event.target.closest("[data-preview-retry]")) restartPreview();
  });
  previewSearch.addEventListener("input", () => restartPreview(250));
  previewList.addEventListener("scroll", () => {
    if (!peek) return;
    const first = Math.floor(previewList.scrollTop / rowHeight);
    const last = Math.ceil((previewList.scrollTop + previewList.clientHeight) / rowHeight);
    if (peek.index < first || peek.index >= last) peek.index = Math.min(first, Math.max(0, peek.total - 1));
    renderPreviewWindow();
  }, { passive: true });
  preview.addEventListener("keydown", event => {
    if (!peek || ![previewList, previewSearch].includes(event.target)) return;
    const search = event.target === previewSearch;
    if (event.key === "Enter" || (!search && event.key === " ")) {
      event.preventDefault();
      return openPreviewChat(peek.index);
    }
    if (search && event.key !== "ArrowDown") return;
    const step = Math.max(1, Math.floor(previewList.clientHeight / rowHeight));
    const next = { ArrowDown: search ? 0 : peek.index + 1, ArrowUp: peek.index - 1,
      PageDown: peek.index + step, PageUp: peek.index - step, Home: 0, End: peek.total - 1 }[event.key];
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    if (next < 0) return previewSearch.focus();
    peek.index = Math.max(0, Math.min(next, peek.total - 1));
    previewList.focus({ preventScroll: true });
    const top = peek.index * rowHeight;
    if (top < previewList.scrollTop) previewList.scrollTop = top;
    if (top + rowHeight > previewList.scrollTop + previewList.clientHeight) previewList.scrollTop = top + rowHeight - previewList.clientHeight;
    renderPreviewWindow();
  });

  filters.addEventListener("scroll", () => { updateArrows(); closePreview(); }, { passive: true });
  new ResizeObserver(() => { updateArrows(); closePreview(); }).observe(filters);
  bar.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    closePreview();
    if (button.hasAttribute("data-stage-edit")) return openEditor();
    if (button.hasAttribute("data-stage-retry")) return refresh();
    if (button.dataset.stageScroll) {
      scrollStages(Number(button.dataset.stageScroll));
    } else if (button.dataset.stageFilter !== undefined) {
      selected = button.dataset.stageFilter;
      list.scrollTop = 0;
      if (crmMobileThreadOpen && window.matchMedia("(max-width: 760px)").matches) {
        crmMobileThreadOpen = crmContactInfoOpen = false;
        updateCrmPanels();
      }
      renderCrm();
      filters.querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  });

  document.getElementById("crmView").addEventListener("click", event => {
    const button = event.target.closest("[data-stage-move]");
    if (button) openMove(button.dataset.stageMove);
    if (page && !page.loading && event.target.closest("[data-stage-more]")) {
      page.manual = true;
      loadPage(page);
      renderCrm();
    }
  });

  // Only accept drags initiated inside this inbox. Never trust dropped text or files.
  list.addEventListener("dragstart", event => {
    const item = event.target.closest(".conversation-item");
    if (!item || !data || saving) return;
    closePreview();
    dragging = changeFor(item.dataset.conversationId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-bormex-chat", "move");
    bar.classList.add("is-dragging");
  });

  function finishDrag() {
    dragging = null;
    bar.classList.remove("is-dragging");
    bar.querySelector(".is-over")?.classList.remove("is-over");
  }

  document.addEventListener("dragend", finishDrag);
  bar.addEventListener("dragover", event => {
    if (!dragging) return;
    event.preventDefault();
    const button = event.target.closest("[data-stage-filter]");
    const target = button && dragging.previousStageId !== button.dataset.stageFilter;
    event.dataTransfer.dropEffect = target ? "move" : "none";
    bar.querySelector(".is-over")?.classList.remove("is-over");
    if (target) button.classList.add("is-over");
    const bounds = filters.getBoundingClientRect();
    if (event.clientX > bounds.right - 32) filters.scrollLeft += 24;
    if (event.clientX < bounds.left + 32) filters.scrollLeft -= 24;
    if (filters.scrollHeight > filters.clientHeight && event.clientX >= bounds.left && event.clientX <= bounds.right) {
      if (event.clientY > bounds.bottom - 16) filters.scrollTop += 16;
      if (event.clientY < bounds.top + 16) filters.scrollTop -= 16;
    }
  });
  bar.addEventListener("dragleave", event => {
    if (!bar.contains(event.relatedTarget)) bar.querySelector(".is-over")?.classList.remove("is-over");
  });
  bar.addEventListener("drop", event => {
    if (!dragging) return;
    event.preventDefault();
    const button = event.target.closest("[data-stage-filter]");
    if (button) move(dragging, button.dataset.stageFilter);
    finishDrag();
  });

  return {
    matches, button, render, refresh, requestTotals, reset, closePreview,
    options() { return data?.stages.map(({ id, name, color }) => ({ id, name, color })) ?? []; },
    stageIdFor(chatId) { return data ? current(chatId).id : ""; },
    stageNameFor(chatId) { return data ? current(chatId).name : ""; },
    reveal(id) {
      closePreview();
      if (data) selected = current(id).id;
      list.scrollTop = 0;
    },
    get ready() { return Boolean(data); },
    get autoSelect() { return unavailable || Boolean(data && selected === data.defaultStageId); },
    get filtered() { return Boolean(data && selected !== data.defaultStageId); },
  };
})();
