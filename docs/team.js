// Private requests have a separate form, history, and in-memory drafts.
// Only an explicit action can open a chat or prepare a photo draft.
window.crmTeam = (() => {
  const dialog = document.createElement("dialog");
  dialog.id = "teamDialog";
  dialog.setAttribute("aria-labelledby", "teamHeading");
  const viewer = document.createElement("dialog");
  viewer.id = "teamViewer";
  viewer.setAttribute("aria-label", "Archivo del equipo");
  document.body.append(dialog, viewer);

  const kinds = { preview: "Previas", purchase: "Compras" };
  const statuses = { open: "Pendiente", working: "En proceso", ready: "Previa lista", paid: "Pagado", closed: "Cerrada" };
  const paths = {
    lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2",
    preview: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5q0-2 2-2M3 17l5-5 4 4 5-6 4 4M9 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2",
    purchase: "M4 7h16l1 14H3L4 7m4 3V7a4 4 0 0 1 8 0v3",
    x: "M6 6l12 12M18 6 6 18",
    pencil: "m4 16 12-12a3 3 0 0 1 4 4L8 20l-5 1 1-5Zm10-10 4 4",
    back: "M20 12H4l8-8m-8 8 8 8",
    next: "M4 12h16l-8-8m8 8-8 8",
    forward: "m15 4 7 7-7 7v-4.4c-5.6 0-9.1 1-12.7 6C4 12.4 7 8.4 15 8.4z",
    add: "M12 5v14M5 12h14",
    check: "m4 12 5 5L20 6",
    archive: "M3 4h18v5H3zM5 9v11h14V9m-9 4h4",
    reopen: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
    user: "M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2M12 3a4 4 0 1 0 .01 8A4 4 0 0 0 12 3",
    chat: "M7 18H6l-4 4V7a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4H7ZM7 9h10M7 13h6",
    attach: "m21 11-9 9A6 6 0 0 1 3.5 11.5l9-9a4.1 4.1 0 0 1 6 6l-9 9a2.1 2.1 0 0 1-3-3L15 6",
    file: "M5 3h9l5 5v13H5zm9 0v6h5M9 13h6m-6 4h4",
    download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
    expand: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5",
    send: "M12 20V4m-7 7 7-7 7 7",
  };
  const icon = key => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
  const iconButton = (attr, symbol, label) => `<button type="button" class="team-icon" ${attr} aria-label="${label}" title="${label}">${icon(symbol)}</button>`;
  const $ = selector => dialog.querySelector(selector);
  const mobile = matchMedia("(max-width: 740px)");
  const number = new Intl.NumberFormat("es-MX");
  const date = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });
  const time = new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit" });
  const types = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
  const drafts = new Map();
  const resources = new Map();
  const pdfThumbnails = new WeakMap();
  let fileObserver;
  const pageSize = 50;
  let lastList = "";
  let started = false;
  let timer, reading, sending;
  let author = "";
  let kind = "preview";
  let closed = false;
  let offset = 0;
  let page = null;
  let counts = null;
  let selectedId = "";
  let detail = null;
  let creating = false;
  let client = null;
  let transition = "";
  let localUrl = "";
  let viewUrl = "";
  let viewLoad;
  let composeKey = "";

  // A display name signs notes in both groups. Access still comes from the
  // CRM session. Never use a signature to grant privileges or identify a login.
  const signatureKey = "bormex.crm.team.signature";
  function signature(value) {
    const name = value.trim();
    return name && [...name].length <= 60 && !/[\x00-\x1f\x7f]/.test(name) ? name : "";
  }

  function rememberAuthor(value) {
    author = signature(value);
    try {
      if (author) sessionStorage.setItem(signatureKey, author);
      else sessionStorage.removeItem(signatureKey);
    } catch { /* In-memory signature still works when tab storage is blocked. */ }
  }

  function timestamp(value, compact = false) {
    const d = new Date(value);
    if (!Number.isFinite(d.getTime())) return "";
    const today = d.toDateString() === new Date().toDateString();
    const label = today ? time.format(d) : compact ? date.format(d) : `${date.format(d)} · ${time.format(d)}`;
    return `<time datetime="${d.toISOString()}" title="${escapeHtml(d.toLocaleString("es-MX"))}">${label}</time>`;
  }

  function badge(status) {
    if (!Object.hasOwn(statuses, status)) return "";
    return `<span class="team-badge" data-state="${status}">${statuses[status]}</span>`;
  }

  function showCount(next) {
    counts = next;
    for (const button of document.querySelectorAll("[data-team-open]")) {
      const target = button.dataset.teamOpen;
      const indicator = button.querySelector("[data-team-count]");
      const n = next ? Number(next[target] || 0) : null;
      indicator.hidden = n === null;
      indicator.textContent = n === null ? "" : number.format(n);
      const active = n === null ? "" : ` · ${number.format(n)} ${n === 1 ? "solicitud activa" : "solicitudes activas"}`;
      button.title = `Abrir ${kinds[target]}${active}`;
      button.setAttribute("aria-label", button.title);
    }
  }

  function groupButtons(attr) {
    return Object.keys(kinds).map(key => `<button type="button" ${attr}="${key}" aria-pressed="${key === kind}">
      ${icon(key)}${kinds[key]}${attr === "data-team-kind" ? `<b data-team-total="${key}"></b>` : ""}
    </button>`).join("");
  }

  function shell() {
    lastList = "";
    dialog.innerHTML = `<header class="team-top">
      <div class="team-symbol"></div>
      <div class="team-heading"><h2 id="teamHeading"></h2><span>${icon("lock")}Uso interno</span></div>
      <div class="team-signature">
        <input data-team-author name="author" value="${escapeHtml(author)}" required maxlength="60" autocomplete="off" aria-label="Tu nombre en el equipo" placeholder="Tu nombre" title="Firma de tus notas y solicitudes" />
        ${iconButton("data-team-change-author", "pencil", "Editar tu nombre en el equipo")}
      </div>
      ${iconButton("data-team-close autofocus", "x", "Cerrar solicitudes")}
    </header>
    <div class="team-notice" role="alert" hidden></div>
    <div class="team-layout">
      <aside aria-label="Solicitudes del equipo">
        <nav class="team-groups" aria-label="Grupos de trabajo">${groupButtons("data-team-kind")}</nav>
        <div class="team-tools">
          <div class="team-filters" role="group" aria-label="Ver solicitudes">
            <button type="button" data-team-filter="active">Activas</button><button type="button" data-team-filter="closed">Cerradas</button>
          </div>
          <button type="button" data-team-new class="team-primary" title="Nueva solicitud" aria-label="Nueva solicitud">${icon("add")}Nueva</button>
        </div>
        <div class="team-list"></div>
        <div class="team-pager" hidden>
          ${iconButton("data-team-prev", "back", "Solicitudes anteriores")}<span></span>
          ${iconButton("data-team-more", "next", "Más solicitudes")}
        </div>
      </aside>
      <section class="team-main" aria-label="Detalle de la solicitud"></section>
    </div>`;
    renderList();
    renderMain();
  }

  function notice(message = "", retry = false) {
    if (!dialog.open) return;
    const el = $(".team-notice");
    el.hidden = !message;
    el.innerHTML = `<span>${escapeHtml(message)}</span>${retry ? '<button type="button" data-team-retry>Actualizar</button>' : ""}
      ${iconButton("data-team-dismiss", "x", "Ocultar aviso")}`;
    el.toggleAttribute("data-refresh", retry);
  }

  function renderList() {
    dialog.dataset.pane = creating || selectedId ? "detail" : "list";
    if ($("#teamHeading").textContent !== kinds[kind]) {
      dialog.dataset.kind = kind;
      $("#teamHeading").textContent = kinds[kind];
      $(".team-symbol").innerHTML = icon(kind);
    }
    dialog.querySelectorAll("[data-team-kind]").forEach(el => el.setAttribute("aria-pressed", String(el.dataset.teamKind === kind)));
    dialog.querySelectorAll("[data-team-filter]").forEach(el => el.setAttribute("aria-pressed", String(el.dataset.teamFilter === (closed ? "closed" : "active"))));
    dialog.querySelectorAll("[data-team-total]").forEach(el => {
      const total = counts ? Number(counts[el.dataset.teamTotal] || 0) : null;
      el.textContent = total === null ? "—" : number.format(total);
      el.title = total === null ? "Consultando solicitudes" : `${el.textContent} ${total === 1 ? "solicitud activa" : "solicitudes activas"}`;
    });
    const list = $(".team-list");
    const pager = $(".team-pager");
    pager.hidden = !(page && (offset || page.hasMore));
    if (!pager.hidden) {
      $("[data-team-prev]").disabled = !offset;
      $("[data-team-more]").disabled = !page.hasMore;
      $(".team-pager span").textContent = `${offset + 1} – ${offset + page.items.length}`;
    }
    const focused = document.activeElement?.dataset?.teamItem;
    const html = !page ? '<p class="team-empty">Buscando solicitudes…</p>'
      : !page.items.length ? `<div class="team-empty">${icon(closed ? "archive" : kind)}<strong>Sin solicitudes ${closed ? "cerradas" : "activas"}</strong><p>${closed ? "Aquí podrás consultar el historial de este grupo." : `Crea una solicitud para ${kinds[kind]}.`}</p></div>`
      : page.items.map(item => {
        const last = item.lastBody || (item.status === "open" ? "Solicitud creada" : statuses[item.status]);
        return `<button type="button" data-team-item="${escapeHtml(item.id)}" aria-current="${selectedId === item.id}">
          <span class="team-row-head">${badge(item.status)}${timestamp(item.updatedAt, true)}</span>
          <strong>${escapeHtml(item.title)}</strong>
          ${item.contactName ? `<span class="team-contact">${icon("user")}${escapeHtml(item.contactName)}</span>` : ""}
          <span class="team-snippet">${escapeHtml(item.lastAuthor || item.author)} · ${escapeHtml(last)}</span>
        </button>`;
      }).join("");
    if (lastList === html) return;
    lastList = html;
    list.innerHTML = html;
    if (focused) [...list.children].find(el => el.dataset.teamItem === focused)?.focus({ preventScroll: true });
  }

  function draftKey(status = transition) {
    return creating ? JSON.stringify(["new", kind, client?.id || ""]) : JSON.stringify(["note", selectedId, status]);
  }

  function draftFor(key) {
    if (!drafts.has(key)) drafts.set(key, { title: "", body: "", file: null });
    return drafts.get(key);
  }

  function clearLocal() {
    if (localUrl) URL.revokeObjectURL(localUrl);
    localUrl = "";
    composeKey = "";
  }

  function fileLabel(file) {
    const size = file.size < 1048576 ? `${Math.ceil(file.size / 1024)} KB` : `${(file.size / 1048576).toFixed(1)} MB`;
    const type = file.type === "application/pdf" ? 'PDF<span data-team-pages></span>' : "Imagen";
    return `<span class="team-file-info"><strong>${escapeHtml(file.name)}</strong><span>${type} · ${size}</span></span>`;
  }

  function fileField() {
    return `<input type="file" name="file" accept="${types.join(",")}" hidden />
      <div class="team-file-picked" hidden></div>`;
  }

  function renderFile() {
    const holder = $(".team-file-picked");
    if (!holder || !composeKey) return;
    const log = $(".team-history");
    const follow = log && log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    if (localUrl) URL.revokeObjectURL(localUrl);
    const { file } = draftFor(composeKey);
    holder.hidden = !file;
    const pdf = file?.type === "application/pdf";
    localUrl = file && !pdf ? URL.createObjectURL(file) : "";
    holder.innerHTML = file ? `<button type="button" class="team-file" data-team-local>
      ${pdf ? `<span class="team-pdf-frame">${icon("file")}</span>` : `<img src="${localUrl}" alt="">`}${fileLabel(file)}
    </button>${iconButton("data-team-remove", "x", "Quitar archivo")}` : "";
    if (pdf) loadPdf(holder.querySelector("[data-team-local]"), file);
    if (follow) log.scrollTop = log.scrollHeight;
  }

  const back = () => iconButton("data-team-back", "back", "Volver a las solicitudes");

  function renderRequest() {
    composeKey = draftKey();
    const draft = draftFor(composeKey);
    const link = client ? `<span class="team-client">${icon("chat")}${escapeHtml(client.name)}</span>` : "";
    return `<form data-team-request autocomplete="off">
      <div class="team-section-title">${back()}<h3>${kind === "preview" ? "Solicitar previa" : "Solicitar compra"}</h3></div>
      <div class="team-form-body">
        ${link}
        <div class="team-field">Grupo<div class="team-target" role="group" aria-label="Grupo de la solicitud">${groupButtons("data-team-target")}</div></div>
        <label>Asunto<input name="title" required maxlength="120" value="${escapeHtml(draft.title)}" placeholder="${kind === "preview" ? "Ej. Previa de bordado para gorras" : "Ej. Compra de tela para el pedido"}" /></label>
        <label>Instrucciones<textarea name="body" maxlength="4000" rows="5" placeholder="Incluye medidas, cantidades o fechas para el equipo.">${escapeHtml(draft.body)}</textarea></label>
        <div class="team-attachment">${fileField()}<button type="button" data-team-pick>${icon("attach")}Adjuntar archivo</button><small>JPG, PNG, WebP o PDF · hasta 8 MB</small></div>
      </div>
      <footer><span>${icon("lock")}Solo lo verá el equipo</span><button type="submit" class="team-primary">${icon("add")}Crear solicitud</button></footer>
    </form>`;
  }

  function controls(item) {
    const action = (status, symbol, label, style = "") => `<button type="button" class="${style}" data-team-status="${status}">${icon(symbol)}${label}</button>`;
    if (item.status === "closed") return action("open", "reopen", "Reabrir solicitud", "team-primary");
    const target = item.kind === "preview" ? "ready" : "paid";
    return [
      item.status === "working" ? "" : action("working", "user", item.status === "open" ? "Tomar trabajo" : "Retomar"),
      item.status === target ? "" : action(target, "check", target === "ready" ? "Previa lista" : "Avisar de pago", "team-primary"),
      action("closed", "archive", "Cerrar"),
    ].join("");
  }

  function renderComposer(item) {
    if (item.status === "closed") return "";
    composeKey = draftKey();
    const draft = draftFor(composeKey);
    const proof = transition === "paid";
    const placeholder = proof ? "Monto o referencia del pago (opcional)" : transition ? "Agrega una nota para el equipo (opcional)" : "Escribe una nota interna";
    return `<form ${transition ? "data-team-transition" : "data-team-note"} autocomplete="off">
      ${transition ? `<div class="team-action-heading"><h4>${proof ? "Avisar de un pago" : "Marcar previa lista"}</h4>${iconButton("data-team-cancel", "x", "Cancelar cambio de estado")}</div>
      <p>${proof ? "Adjunta el comprobante si lo tienes. Este aviso no mueve dinero." : "Puedes adjuntar la previa para que el equipo la revise."}</p>` : ""}
      ${fileField()}
      <div class="team-note-field">
        ${iconButton("data-team-pick", "attach", proof ? "Adjuntar comprobante" : "Adjuntar imagen o PDF")}
        <textarea name="body" rows="1" maxlength="4000" aria-label="${placeholder}" placeholder="${placeholder}">${escapeHtml(draft.body)}</textarea>
        ${transition ? "" : '<button type="submit" class="team-primary team-icon" title="Publicar nota interna" aria-label="Publicar nota interna">' + icon("send") + "</button>"}
      </div>
      ${transition ? `<footer><button type="button" data-team-cancel>Cancelar</button><button type="submit" class="team-primary">${icon("check")}${proof ? "Marcar pagado" : "Confirmar previa"}</button></footer>` : ""}
    </form>`;
  }

  // Team entries are immutable. Only keep their private blobs while the
  // corresponding notes are near the viewport of the selected request.
  function releaseFile(id) {
    const resource = resources.get(id);
    if (!resource) return;
    resources.delete(id);
    resource.controller.abort();
    if (resource.url) URL.revokeObjectURL(resource.url);
  }

  function clearFiles() {
    fileObserver?.disconnect();
    fileObserver = null;
    for (const id of resources.keys()) releaseFile(id);
  }

  function fileResource(id, pdf = false) {
    if (resources.has(id)) return resources.get(id);
    const controller = new AbortController();
    const resource = { controller, url: "" };
    resources.set(id, resource);
    resource.promise = apiBlob(`/api/team/files/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(blob => {
        if (!pdf && !controller.signal.aborted) resource.url = URL.createObjectURL(blob);
        return blob;
      }).catch(error => {
        if (resources.get(id) === resource) releaseFile(id);
        throw error;
      });
    return resource;
  }

  async function loadImage(button) {
    const id = button.dataset.teamFile;
    const img = button.querySelector("img");
    const status = button.querySelector(".team-image-status");
    const resource = fileResource(id);
    const current = () => dialog.open && button.isConnected && resources.get(id) === resource;
    const failed = () => {
      if (!dialog.open || !button.isConnected || (resources.has(id) && resources.get(id) !== resource)) return;
      releaseFile(id);
      img.hidden = true;
      img.removeAttribute("src");
      status.hidden = false;
      status.textContent = "No se pudo cargar. Toca para reintentar.";
      button.dataset.retryImage = "";
      button.title = "Volver a cargar la imagen";
    };
    delete button.dataset.retryImage;
    button.title = "Ampliar imagen";
    status.textContent = "Cargando imagen…";
    img.onload = () => {
      if (!current()) return;
      status.hidden = true;
      img.hidden = false;
    };
    img.onerror = () => { if (current()) failed(); };
    try {
      await resource.promise;
      if (current()) img.src = resource.url;
    } catch (error) {
      if (error.name !== "AbortError") failed();
    }
  }

  function loadPdf(button, localFile) {
    if (typeof pdfPreviews === "undefined") return;
    const id = button.dataset.teamFile;
    const frame = button.querySelector(".team-pdf-frame");
    delete button.dataset.retryPdf;
    button.title = "Ver o descargar PDF";
    if (!localFile) frame.textContent = "Cargando PDF…";
    const source = localFile || (() => fileResource(id, true).promise);
    pdfThumbnails.set(button, pdfPreviews.thumbnail(frame, source, {
      onReady(pages) {
        button.querySelector("[data-team-pages]").textContent = pages === 1 ? " · 1 página" : ` · ${pages} páginas`;
      },
      onError() {
        if (localFile) return;
        // A protected or unsupported PDF can still be opened and downloaded.
        if (resources.has(id)) {
          frame.textContent = "Abre el PDF para verlo.";
          return;
        }
        frame.textContent = "No se pudo cargar. Toca para reintentar.";
        button.dataset.retryPdf = "";
        button.title = "Volver a cargar el PDF";
      },
    }));
  }

  function syncFiles(log) {
    fileObserver?.disconnect();
    const buttons = log.querySelectorAll(".team-image, .team-pdf");
    const forward = $("[data-team-forward-photos]");
    if (!log.querySelector(".team-image")) forward?.remove();
    else if (!forward) $(".team-details .team-section-title").insertAdjacentHTML("beforeend",
      `<button type="button" data-team-forward-photos aria-haspopup="dialog" title="Elegir fotos para un chat">${icon("forward")}Reenviar fotos</button>`);
    if (!buttons.length) return;
    const load = button => button.matches(".team-pdf") ? loadPdf(button) : loadImage(button);
    if (!("IntersectionObserver" in window)) return buttons.forEach(load);
    fileObserver = new IntersectionObserver((entries, observer) => {
      if (observer !== fileObserver) return;
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) {
          load(target);
        } else if (target.matches(".team-pdf")) {
          pdfThumbnails.get(target)?.();
          pdfThumbnails.delete(target);
          releaseFile(target.dataset.teamFile);
          target.querySelector(".team-pdf-frame").textContent = "PDF";
        } else if (resources.has(target.dataset.teamFile)) {
          releaseFile(target.dataset.teamFile);
          const img = target.querySelector("img");
          img.hidden = true;
          img.removeAttribute("src");
          target.querySelector(".team-image-status").hidden = false;
        }
      }
    }, { root: log, rootMargin: "480px 0px" });
    buttons.forEach(button => fileObserver.observe(button));
  }

  const isPhoto = file => types.includes(file?.type) && file.type.startsWith("image/");

  function forwardPhotos() {
    const id = selectedId, session = remoteSession, role = accessRole;
    const valid = () => started && dialog.open && !sending && !creating && selectedId === id &&
      detail?.item.id === id && role && role !== "guest" && role === accessRole && remoteSession === session &&
      getActiveView() === "crm" && remoteConfig.teamEnabled !== false;
    if (!valid()) return;
    // Whitelist only saved photo metadata. Never pass notes, drafts or author names.
    const entries = detail.entries.filter(e => isPhoto(e.file)).map(({ id, createdAt, file }) => ({
      id, createdAt, file: { name: file.name, type: file.type, size: file.size },
    }));
    if (!entries.length) return;
    messageTools.teamPhotos({ entries, valid, finish() {
      if (!valid()) return false;
      close();
      return true;
    } });
  }

  function attachment(entry) {
    const { file } = entry;
    if (!file) return "";
    const id = escapeHtml(entry.id);
    if (isPhoto(file)) {
      return `<button type="button" class="team-file team-image" data-team-file="${id}" title="Ampliar imagen">
        <span class="team-image-frame">
          <img alt="${escapeHtml(file.name)}" decoding="async" hidden>
          <span class="team-image-status">Cargando imagen…</span>
        </span>
        ${fileLabel(file)}${icon("expand")}
      </button>`;
    }
    if (file.type === "application/pdf") {
      return `<button type="button" class="team-file team-pdf" data-team-file="${id}" title="Ver o descargar PDF">
        <span class="team-pdf-frame">PDF</span>
        ${fileLabel(file)}${icon("expand")}
      </button>`;
    }
    return `<button type="button" class="team-file" data-team-file="${id}" title="Ver o descargar archivo">
      ${icon("file")}${fileLabel(file)}${icon("next")}</button>`;
  }

  function history(entries) {
    return entries.map((entry, index) => {
      const changed = entry.status === "open" ? "Reabierta" : statuses[entry.status];
      const title = index === 0 ? "Solicitud creada" : entry.status ? changed : "";
      return `<article class="team-entry${entry.author === author.trim() ? " team-mine" : ""}">
        <header><strong>${escapeHtml(entry.author)}</strong>${timestamp(entry.createdAt)}</header>
        ${title ? `<div class="team-entry-state">${icon(index ? "check" : "add")}${escapeHtml(title)}</div>` : ""}
        ${entry.body ? `<p>${renderMessageText(entry.body)}</p>` : ""}
        ${attachment(entry)}
      </article>`;
    }).join("");
  }

  function renderMain(follow = true) {
    clearLocal();
    const main = $(".team-main");
    if (creating) {
      main.innerHTML = renderRequest();
    } else if (!selectedId) {
      main.innerHTML = `<div class="team-empty">${icon(kind)}<h3>${kinds[kind]}</h3><p>${page?.items.length ? "Abre una solicitud para ver sus notas." : "Organiza el trabajo con tu equipo en un espacio privado."}</p>
        <button type="button" data-team-new class="team-primary">${icon("add")}Nueva solicitud</button></div>`;
    } else if (!detail) {
      main.innerHTML = `<div class="team-loading">${back()}<p>Abriendo solicitud…</p></div>`;
    } else {
      const { item, entries, conversation } = detail;
      const original = $(".team-history");
      const previousTop = original?.scrollTop || 0;
      const atBottom = !original || original.scrollHeight - original.scrollTop - original.clientHeight < 60;
      const linked = conversation && conversation.id === item.conversationId;
      main.innerHTML = `<div class="team-details">
        <header class="team-section-title">${back()}<div><span class="team-detail-kind">${kinds[item.kind]} ${badge(item.status)}</span>
          <h3>${escapeHtml(item.title)}</h3></div>
        </header>
        ${linked ? `<button type="button" data-team-client title="Abrir conversación en el CRM">${icon("chat")}<span>${escapeHtml(getConversationDisplayName(conversation))}</span>Abrir chat${icon("next")}</button>`
          : item.contactName ? `<small>${escapeHtml(item.contactName)}</small>` : ""}
        <div class="team-actions">${controls(item)}</div>
      </div>
      <div class="team-history" role="log" tabindex="0" aria-label="Historial interno">${history(entries)}</div>
      ${renderComposer(item)}`;
      const log = $(".team-history");
      log.scrollTop = follow || atBottom ? log.scrollHeight : previousTop;
      syncFiles(log);
    }
    renderFile();
    setBusy();
    sizeNote();
  }

  function sizeNote() {
    const field = $(".team-note-field textarea");
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }

  function refreshDetail(next, force = false) {
    const previous = detail;
    detail = next;
    if (force || !previous || previous.item.status !== next.item.status) {
      transition = "";
      renderMain(force || !previous);
      if (!force && previous && next.item.status === "closed") notice("El equipo cerró esta solicitud. Puedes reabrirla para continuar.");
      return;
    }
    if (JSON.stringify(previous.entries) !== JSON.stringify(next.entries)) {
      const log = $(".team-history");
      const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
      log.innerHTML = history(next.entries);
      if (atBottom) log.scrollTop = log.scrollHeight;
      syncFiles(log);
    }
    if (next.conversation && $("[data-team-client] span")) {
      $("[data-team-client] span").textContent = getConversationDisplayName(next.conversation);
    }
  }

  function clearSelection() {
    clearFiles();
    selectedId = transition = "";
    detail = client = null;
    creating = false;
    clearLocal();
  }

  function choose(id) {
    clearSelection();
    selectedId = id;
    renderList();
    renderMain();
    refresh();
  }

  function create(chat, target = kind) {
    if (!started || !Object.hasOwn(kinds, target)) return;
    if (sending) return toast("Espera a que se guarde la solicitud.");
    clearSelection();
    kind = target;
    closed = false;
    offset = 0;
    page = null;
    creating = true;
    if (chat?.id) client = { id: chat.id, name: getConversationDisplayName(chat) };
    show();
    if (!mobile.matches) (author.trim() ? $('[name="title"]') : $("[data-team-author]")).focus();
  }

  function cancelRead() {
    clearTimeout(timer);
    reading?.abort();
    reading = null;
  }

  // The closed dialog reads just the count with one sample. Refresh only the
  // current page and thread while visible, without rebuilding the editor.
  async function refresh() {
    cancelRead();
    if (!started || sending || document.hidden) return;
    const request = reading = new AbortController();
    const get = path => api(path, { signal: request.signal });
    const visible = dialog.open;
    const query = new URLSearchParams({ kind, closed: visible && closed ? 1 : 0, offset: visible ? offset : 0, limit: visible ? pageSize : 1 });
    try {
      const [listResult, detailResult] = await Promise.allSettled([
        get(`/api/team?${query}`),
        visible && selectedId ? get(`/api/team/${encodeURIComponent(selectedId)}`) : null,
      ]);
      if (request !== reading) return;
      if (listResult.status === "fulfilled") {
        showCount(listResult.value.counts);
        if (!visible) return;
        page = listResult.value;
        if (!page.items.length && offset) {
          offset = Math.max(0, offset - pageSize);
          return refresh();
        }
        renderList();
        if (!creating && !selectedId && page.items.length && !mobile.matches) {
          selectedId = page.items[0].id;
          renderList();
          renderMain();
          const result = await get(`/api/team/${encodeURIComponent(selectedId)}`);
          if (request !== reading) return;
          refreshDetail(result);
        }
      }
      if (!visible) return;
      if (detailResult.status === "fulfilled" && detailResult.value?.item?.id === selectedId) refreshDetail(detailResult.value);
      if (listResult.status === "rejected" || detailResult.status === "rejected") throw new Error();
      if ($(".team-notice").hasAttribute("data-refresh")) notice();
    } catch {
      if (reading === request && visible) notice("No se pudo actualizar el equipo.", true);
    } finally {
      if (reading === request) {
        reading = null;
        timer = setTimeout(refresh, dialog.open ? 6000 : 30000);
      }
    }
  }

  function setBusy() {
    if (!dialog.open) return;
    dialog.setAttribute("aria-busy", String(Boolean(sending)));
    for (const control of dialog.querySelectorAll("form input, form button, form textarea, [data-team-status], [data-team-author], [data-team-forward-photos]")) {
      control.disabled = Boolean(sending);
    }
  }

  async function submit(status = transition) {
    if (!started || sending || !dialog.open) return;
    const input = $("[data-team-author]");
    rememberAuthor(input.value);
    if (!author) {
      notice("Escribe tu nombre para que el equipo reconozca tus notas.");
      return input.focus();
    }
    input.value = author;
    const action = creating ? "create" : status ? "status" : "comment";
    const key = draftKey(status);
    const draft = draftFor(key);
    const fields = { action, author, body: draft.body.trim() };
    if (creating) {
      if (!draft.title.trim()) {
        notice("Escribe el asunto de la solicitud.");
        return $('[name="title"]').focus();
      }
      Object.assign(fields, { title: draft.title.trim(), kind });
      if (client) fields.conversationId = client.id;
    } else {
      if (!detail || selectedId !== detail.item.id) return;
      fields.itemId = selectedId;
      if (status) Object.assign(fields, { status, previousStatus: detail.item.status });
      else if (!fields.body && !draft.file) {
        notice("Escribe una nota o adjunta un archivo.");
        return $('[name="body"]').focus();
      }
    }
    // Retrying the same submission reuses its key, including after a network
    // timeout. Editing its payload or replacing the file starts a new attempt.
    const fingerprint = JSON.stringify(fields);
    if (fingerprint !== draft.fingerprint) {
      draft.requestId = crypto.randomUUID();
      draft.fingerprint = fingerprint;
    }
    const form = new FormData();
    form.set("requestId", draft.requestId);
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    if (draft.file) form.set("file", draft.file);
    cancelRead();
    const request = sending = new AbortController();
    setBusy();
    notice();
    try {
      const next = await apiForm("/api/team", form, { signal: request.signal });
      if (sending !== request) return;
      drafts.delete(key);
      if (!next?.item?.id) throw new Error("Actualiza para consultar la solicitud.");
      const { item } = next;
      if (creating || closed !== (item.status === "closed")) {
        offset = 0;
        closed = item.status === "closed";
        page = null;
      }
      creating = false;
      client = null;
      selectedId = item.id;
      kind = item.kind;
      if (dialog.open) {
        renderList();
        refreshDetail(next, true);
      } else {
        detail = next;
        transition = "";
      }
    } catch (error) {
      if (sending !== request) return;
      notice(error.status === 409 ? "El equipo cambió la solicitud. Revisa su estado e inténtalo de nuevo." :
        error.status ? error.message : "No se pudo confirmar el guardado. Revisa el historial antes de reintentar.");
    } finally {
      if (sending === request) {
        sending = null;
        setBusy();
        refresh();
      }
    }
  }

  function pick(files) {
    if (!composeKey || !files.length || sending) return;
    const [file] = files;
    if (files.length > 1) return notice("Adjunta un archivo por nota.");
    if (!types.includes(file.type) || !file.size || file.size > 8 * 1024 * 1024) {
      return notice("Selecciona un JPG, PNG, WebP o PDF de hasta 8 MB.");
    }
    const draft = draftFor(composeKey);
    draft.file = file;
    draft.fingerprint = "";
    notice();
    renderFile();
  }

  function closeViewer() {
    viewLoad?.abort();
    viewLoad = null;
    if (viewer.open) viewer.close();
    viewer.replaceChildren();
    if (viewUrl) URL.revokeObjectURL(viewUrl);
    viewUrl = "";
  }

  // WebKit can advertise a PDF viewer yet leave an embedded blob blank.
  // Render one bounded page at a time from the same private download.
  async function displayPdf(blob, content, signal) {
    let pager;
    const fail = () => {
      if (signal.aborted) return;
      pager?.remove();
      content.innerHTML = "<p>Usa «Abrir PDF» o descarga el archivo para verlo.</p>";
    };
    try {
      const doc = await pdfPreviews.readPdf(blob, signal);
      if (signal.aborted) return;
      pager = document.createElement("header");
      pager.style.justifyContent = "center";
      pager.innerHTML = iconButton("data-team-prev-page","back","Página anterior") +
        '<span aria-live="polite"></span>' + iconButton("data-team-next-page","next","Página siguiente");
      const [prev,next] = pager.querySelectorAll("button");
      if (doc.numPages > 1) content.after(pager);
      async function draw(number) {
        prev.disabled = next.disabled = true;
        const canvas = await pdfPreviews.draw(doc, number, 1950, signal);
        if (signal.aborted) return;
        canvas.style.cssText = "width:100%;height:100%;object-fit:contain";
        content.replaceChildren(canvas);
        pager.querySelector("span").textContent = number + " / " + doc.numPages;
        prev.disabled = number <= 1;
        next.disabled = number >= doc.numPages;
        prev.onclick = () => draw(number-1).catch(fail);
        next.onclick = () => draw(number+1).catch(fail);
      }
      await draw(1);
    } catch { fail(); }
  }

  async function viewFile(entryId) {
    const entry = detail?.entries.find(e => e.id === entryId);
    const file = entryId ? entry?.file : draftFor(composeKey).file;
    if (!file || !types.includes(file.type)) return;
    closeViewer();
    const request = viewLoad = new AbortController();
    viewer.innerHTML = `<header>${fileLabel(file)}
      <a class="team-icon" download="${escapeHtml(file.name)}" hidden aria-label="Descargar archivo" title="Descargar archivo">${icon("download")}</a>
      ${iconButton("data-team-close-file", "x", "Cerrar archivo")}</header>
      <div class="team-view-content"><p role="status">Abriendo archivo…</p></div>`;
    viewer.showModal();
    const content = viewer.querySelector(".team-view-content");
    try {
      const blob = !entryId ? file : await fileResource(entryId, file.type === "application/pdf").promise;
      if (request !== viewLoad) return;
      // Never embed arbitrary server content as a same-origin HTML document.
      viewUrl = URL.createObjectURL(blob.slice(0, blob.size, file.type));
      const save = viewer.querySelector("a");
      save.href = viewUrl;
      save.hidden = false;
      if (file.type === "application/pdf") {
        const link = document.createElement("a");
        link.dataset.teamOpenPdf = "";
        link.href = viewUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Abrir PDF";
        save.before(link);
        if (!navigator.pdfViewerEnabled || navigator.vendor === "Apple Computer, Inc.") {
          return displayPdf(blob,content,request.signal);
        }
      }
      content.innerHTML = file.type === "application/pdf"
        ? `<object data="${viewUrl}" type="application/pdf" aria-label="Vista previa del PDF"><p>Descarga el PDF para abrirlo en tu dispositivo.</p></object>`
        : `<img src="${viewUrl}" alt="${escapeHtml(file.name)}">`;
    } catch {
      if (request === viewLoad) content.textContent = "No se pudo abrir el archivo. Ciérralo e inténtalo de nuevo.";
    }
  }

  function close() {
    closeViewer();
    clearFiles();
    if (!dialog.open) return;
    cancelRead();
    dialog.close();
    dialog.replaceChildren();
    clearLocal();
    // A client-specific draft can only be resumed from that same client.
    if (creating && client && !sending) clearSelection();
    if (started && !sending) timer = setTimeout(refresh, 30000);
  }

  function open(target = kind) {
    if (!started || !Object.hasOwn(kinds, target)) return;
    if (sending) return toast("Espera a que se guarde la solicitud.");
    // Keep all keyed drafts but never show the other group's thread or page.
    clearSelection();
    kind = target;
    closed = false;
    offset = 0;
    page = null;
    show();
  }

  function show() {
    window.crmStages?.closePreview();
    shell();
    if (!dialog.open) dialog.showModal();
    setBusy();
    sizeNote();
    const log = $(".team-history");
    if (log) log.scrollTop = log.scrollHeight;
    refresh();
  }

  function start() {
    if (started) return;
    started = true;
    if (!author) {
      try { author = signature(sessionStorage.getItem(signatureKey) || ""); } catch {}
    }
    refresh();
  }

  function leave() {
    started = false;
    cancelRead();
    close();
  }

  function reset() {
    leave();
    sending?.abort();
    sending = null;
    drafts.clear();
    lastList = "";
    clearSelection();
    showCount(null);
    rememberAuthor("");
    page = null;
    kind = "preview";
    closed = false;
    offset = 0;
  }

  dialog.addEventListener("click", event => {
    event.stopPropagation();
    const target = event.target.closest("button");
    if (event.target === dialog || target?.hasAttribute("data-team-close")) return close();
    if (!target || sending) return;
    const d = target.dataset;
    if (d.teamDismiss !== undefined) return notice();
    if (d.teamRetry !== undefined) return refresh();
    if (d.teamChangeAuthor !== undefined) {
      $("[data-team-author]").focus();
      return $("[data-team-author]").select();
    }
    if (d.teamNew !== undefined) return create();
    if (d.teamForwardPhotos !== undefined) return forwardPhotos();
    if (d.retryImage !== undefined) return loadImage(target);
    if (d.retryPdf !== undefined) return loadPdf(target);
    if (d.teamFile || d.teamLocal !== undefined) return viewFile(d.teamFile);
    if (d.teamClient !== undefined) {
      const conversation = detail?.conversation;
      if (conversation && detail.item.conversationId === conversation.id) {
        close();
        openTeamConversation(conversation);
      }
      return;
    }
    if (d.teamBack !== undefined) return choose("");
    if (d.teamItem) return choose(d.teamItem);
    if (d.teamKind || d.teamTarget || d.teamFilter || d.teamPrev !== undefined || d.teamMore !== undefined) {
      const targetKind = d.teamTarget || d.teamKind;
      if (targetKind) kind = targetKind;
      if (d.teamTarget) closed = false;
      else clearSelection();
      if (d.teamFilter) closed = d.teamFilter === "closed";
      offset = d.teamMore !== undefined ? offset + pageSize : d.teamPrev !== undefined ? Math.max(0, offset - pageSize) : 0;
      page = null;
      renderList();
      renderMain();
      refresh();
      return;
    }
    if (d.teamPick !== undefined) return $('[name="file"]').click();
    if (d.teamRemove !== undefined) {
      const draft = draftFor(composeKey);
      draft.file = null;
      draft.fingerprint = "";
      renderFile();
      return;
    }
    if (d.teamStatus || d.teamCancel !== undefined) {
      if (d.teamStatus && !["ready", "paid"].includes(d.teamStatus)) return submit(d.teamStatus);
      transition = d.teamStatus || "";
      renderMain(false);
      if (!mobile.matches) $('[name="body"]')?.focus();
    }
  });

  dialog.addEventListener("input", event => {
    const { name, value } = event.target;
    if (name === "author") rememberAuthor(value);
    if (composeKey && (name === "body" || name === "title")) draftFor(composeKey)[name] = value;
    sizeNote();
  });

  dialog.addEventListener("change", event => {
    if (event.target.name === "author") {
      rememberAuthor(event.target.value);
      event.target.value = author;
      // Recolor the current thread without rebuilding the editor or losing drafts.
      dialog.querySelectorAll(".team-entry").forEach(entry => {
        entry.classList.toggle("team-mine", entry.querySelector("header strong").textContent === author);
      });
      return;
    }
    if (event.target.name !== "file") return;
    pick([...event.target.files]);
    event.target.value = "";
  });

  dialog.addEventListener("submit", event => {
    event.stopPropagation();
    event.preventDefault();
    submit();
  });

  dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Enter" && !event.isComposing && event.target.name === "author") {
      event.preventDefault();
      if (!event.repeat && signature(event.target.value)) {
        const field = $('[name="title"]') || $('[name="body"]');
        if (field) field.focus();
        else event.target.blur();
      }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.target.closest("[data-team-note] textarea")) {
      event.preventDefault();
      if (!event.repeat) submit();
    }
  });

  dialog.addEventListener("paste", event => {
    event.stopPropagation();
    if (!composeKey || !event.clipboardData?.files.length || event.target.name === "author") return;
    event.preventDefault();
    pick([...event.clipboardData.files]);
  });
  // Browser paste can target body after an editor is disabled for upload.
  document.addEventListener("paste", event => {
    if (dialog.open && !dialog.contains(event.target)) event.stopImmediatePropagation();
  }, true);
  for (const name of ["dragover", "drop"]) dialog.addEventListener(name, event => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (name === "drop") pick([...event.dataTransfer.files]);
  });
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    close();
  });
  viewer.addEventListener("keydown", event => event.stopPropagation());
  viewer.addEventListener("click", event => {
    event.stopPropagation();
    if (event.target === viewer || event.target.closest("[data-team-close-file]")) closeViewer();
    if (event.target.matches("img")) event.target.classList.toggle("team-zoomed");
  });
  viewer.addEventListener("cancel", event => {
    event.preventDefault();
    closeViewer();
  });
  document.addEventListener("visibilitychange", () => {
    if (started && !document.hidden) refresh();
  });

  return { start, reset, leave, open, create };
})();
