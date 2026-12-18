// Shared sales stages belong to the inbox, independently of WhatsApp labels and sales.
window.crmStages = (() => {
  const bar = document.getElementById("stageBar");
  const filters = document.getElementById("stageFilters");
  const list = document.getElementById("conversationList");
  const dialog = document.getElementById("stageDialog");
  const none = { id: "", name: "Sin asignar", color: "#82919A" };
  const all = { id: "*", name: "Todos" };
  const channel = () => document.getElementById("crmChannelFilter").value || "all";
  const query = () => document.getElementById("crmSearch").value.trim();
  const format = new Intl.NumberFormat("es-MX");
  const colors = ["#CE496E", "#925438", "#475569", "#A154AF", "#CF3C37", "#779322"];
  let data = null;
  let selected = all.id;
  let page = null;
  let version = 0;
  let saving = false;
  let reading = false;
  let unavailable = false;
  let editing = null;
  let moving = null;
  let dragging = null;
  let lastFilters = "";

  function current(id) {
    return data?.stages.find(s => s.id === data.assignments[id]) || none;
  }

  function matches(chat) {
    return selected === all.id || current(chat.id).id === selected;
  }

  function count(id, scope = channel()) {
    const counts = scope === "all" ? data.counts : data.countsByChannel?.[scope];
    if (id === all.id) return [...data.stages, none].reduce((n, stage) => n + Number(counts?.[stage.id] || 0), 0);
    return Number(counts?.[id] || 0);
  }

  function dot(stage) {
    const color = /^#[0-9a-f]{6}$/i.test(stage.color) ? stage.color : none.color;
    return `<i class="stage-dot" style="--stage-color:${color}" aria-hidden="true"></i>`;
  }

  function label(chat) {
    const stage = current(chat.id);
    if (!stage.id || selected === stage.id) return "";
    return `<span class="stage-label">${dot(stage)}<span>${escapeHtml(stage.name)}</span></span>`;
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

  function renderFilters() {
    bar.hidden = !data && !unavailable;
    bar.querySelector("[data-stage-edit]").hidden = !data;
    const retry = unavailable ? '<button type="button" data-stage-retry>Actualizar estatus ↻</button>' : "";
    const html = retry + (data ? [all, ...data.stages, none].map(stage => {
      const total = format.format(count(stage.id));
      const label = escapeHtml(stage.name);
      const title = stage.id === all.id ? "Todos los chats" : `Filtrar por ${label} o arrastrar un chat aquí`;
      return `<button type="button" data-stage-filter="${escapeHtml(stage.id)}" aria-pressed="${stage.id === selected}" title="${title}">
        ${stage.id === all.id ? "" : dot(stage)}<span>${label}</span><small>${total}</small>
      </button>`;
    }).join("") : "");
    if (html === lastFilters) return;
    lastFilters = html;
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
    const key = JSON.stringify([selected, scope, q]);
    const loaded = state.conversations.filter(chat => matches(chat) && (scope === "all" || chat.channel === scope)).length;
    const complete = loaded >= count(selected, scope);
    if (page?.key !== key) {
      clearTimeout(page?.timer);
      page = { key, offset: 0, hasMore: !complete, loading: false };
      if (!complete && (q.length >= 2 || (!q && (selected !== all.id || scope !== "all")))) {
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
    const params = new URLSearchParams({ channel: channel(), limit: "200" });
    if (selected !== all.id) params.set("stageId", selected);
    if (query().length >= 2) params.set("q", query());
    const before = state.conversations.length;
    try {
      do {
        params.set("offset", String(target.offset));
        const result = await api(`/api/stages/chats?${params}`);
        if (target !== page) return;
        mergeRemoteState({ partial: true, conversations: result.conversations });
        target.offset += result.conversations.length;
        target.hasMore = Boolean(result.hasMore && result.conversations.length && target.offset < result.total);
      } while (target.hasMore && target.manual && state.conversations.length === before);
    } catch {
      target.error = true;
    } finally {
      target.loading = false;
      if (target === page && getActiveView() === "crm") renderCrm();
    }
  }

  function clearPage() {
    clearTimeout(page?.timer);
    page = null;
  }

  function apply(next) {
    if (!Array.isArray(next?.stages) || !next.assignments || !next.counts) throw new Error("Los estatus no están disponibles.");
    if (selected !== all.id && selected && !next.stages.some(s => s.id === selected)) selected = all.id;
    const changed = data?.revision !== next.revision || data?.counts[selected] !== next.counts[selected];
    if (changed || (selected !== all.id && JSON.stringify(data?.assignments) !== JSON.stringify(next.assignments))) clearPage();
    data = next;
    unavailable = false;
  }

  async function refresh() {
    if (saving || reading || accessRole === "guest") return;
    reading = true;
    const ticket = ++version;
    try {
      const result = await api("/api/stages");
      if (ticket !== version) return;
      if (!unavailable && data && JSON.stringify(data) === JSON.stringify(result)) {
        reading = false;
        return;
      }
      apply(result);
    } catch {
      if (ticket !== version) return;
      unavailable = true;
    }
    reading = false;
    if (getActiveView() === "crm") renderCrm();
  }

  function reset() {
    version++;
    data = editing = moving = dragging = null;
    reading = saving = unavailable = false;
    selected = all.id;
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
      if (ticket === version) saving = false;
      if (form) form.disabled = false;
    }
    if (getActiveView() === "crm") renderCrm();
  }

  function changeFor(id) {
    return { conversationId: id, previousStageId: current(id).id, revision: data.revision };
  }

  function move(change, stageId) {
    const stage = stageId ? data.stages.find(s => s.id === stageId) : none;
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
      ${[...data.stages, none].map(stage => {
        const active = moving.previousStageId === stage.id;
        return `<button type="button" data-stage-target="${escapeHtml(stage.id)}" aria-pressed="${active}" ${active ? "disabled" : ""}>
          ${dot(stage)}<span>${escapeHtml(stage.name)}</span>${active ? crmIcon("check") : ""}
        </button>`;
      }).join("")}
      </div><footer><button type="button" data-stage-edit>Editar estatus</button></footer>`);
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
      <button type="button" data-stage-action="remove" aria-label="Quitar estatus ${i+1}" title="Quitar estatus"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M9 6V3h6v3m-9 0 1 15h10l1-15M10 10v7m4-7v7"/></svg></button>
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
    const first = stages.find(s => s.id === "new");
    const note = dialog.querySelector(".stage-note");
    const hasRemoved = removed.some(({ stage }) => data.stages.some(s => s.id === stage.id));
    const affected = removed.reduce((n, { stage }) => n + count(stage.id, "all"), 0);
    const message = hasRemoved ? `Al guardar, los chats de los estatus eliminados (${format.format(affected)}) pasarán a «Sin asignar». Se conserva todo su historial. ` : "";
    note.classList.toggle("is-warning", hasRemoved);
    note.textContent = message + (first ? `Los chats nuevos entran en «${first.name.trim() || "…"}».` : "Los chats nuevos quedan sin asignar.");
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

  filters.addEventListener("scroll", updateArrows, { passive: true });
  new ResizeObserver(updateArrows).observe(filters);
  bar.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-stage-edit")) return openEditor();
    if (button.hasAttribute("data-stage-retry")) return refresh();
    if (button.dataset.stageScroll) {
      filters.scrollBy({ left: Number(button.dataset.stageScroll) * Math.max(120, filters.clientWidth - 60) });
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
    const target = button && button.dataset.stageFilter !== all.id && dragging.previousStageId !== button.dataset.stageFilter;
    event.dataTransfer.dropEffect = target ? "move" : "none";
    bar.querySelector(".is-over")?.classList.remove("is-over");
    if (target) button.classList.add("is-over");
    const bounds = filters.getBoundingClientRect();
    if (event.clientX > bounds.right - 32) filters.scrollLeft += 24;
    if (event.clientX < bounds.left + 32) filters.scrollLeft -= 24;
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
    matches, button, label, render, refresh, reset,
    get ready() { return Boolean(data); },
    get filtered() { return selected !== all.id; },
  };
})();
