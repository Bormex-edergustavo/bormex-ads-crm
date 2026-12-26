// The main inbox search keeps conversations and individual message hits separate.
// The normal thread still owns recent history, read status, drafts and sending.
const inboxSearch = (() => {
  const list = document.getElementById("conversationList");
  const rows = document.getElementById("chatRows");
  const results = document.getElementById("messageSearchResults");
  const input = document.getElementById("crmSearch");
  const thread = document.getElementById("messageThread");
  const date = new Intl.DateTimeFormat("es-MX", {day:"numeric",month:"short",year:"2-digit",hour:"2-digit",minute:"2-digit"});
  let page, opening, target, selected, gapId, timer, lastHtml;
  const fold = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  function matchRange(text, query) {
    // Normalize one code point at a time so emojis before a match and
    // decomposed accents do not shift the highlighted range.
    let normalized = "", start = 0;
    const offsets = [];
    for (const ch of text) {
      const part = fold(ch);
      for (let i=0; i<part.length; i++) offsets.push(start);
      normalized += part;
      start += ch.length;
    }
    offsets.push(start);
    const needle = fold(query);
    const where = normalized.indexOf(needle);
    if (!needle || where < 0) return null;
    return {start:offsets[where], end:offsets[where + needle.length]};
  }

  function highlight(text, query) {
    const match = matchRange(text, query);
    if (!match) return escapeHtml(text);
    const {start:a, end:b} = match;
    return escapeHtml(text.slice(0,a)) + "<mark>" + escapeHtml(text.slice(a,b)) + "</mark>" + escapeHtml(text.slice(b));
  }

  function renderResults() {
    if (!page) return;
    const chats = new Map(state.conversations.map(c => [c.id,c]));
    const loaded = new Map(state.messages.map(m => [m.id,m]));
    const hits = page.matches.filter(hit => {
      const m = loaded.get(hit.id);
      const chat = chats.get(hit.conversationId) || hit.conversation;
      return !messageTools.isRemoved(hit.id) &&
        (!m || (!messageTools.isHidden(m) && fold(String(m.text || "")).includes(fold(page.query)))) &&
        (page.read==="all" || (page.read==="unread")===(Number(chat.unread)>0));
    });
    const controls = page.loading ? '<div class="stage-loading" role="status">Buscando mensajes…</div>'
      : page.error ? '<button type="button" data-message-more>No se pudo buscar · Reintentar</button>'
      : page.more ? (hits.length ? '<button type="button" data-message-more>Ver más mensajes</button>'
        : '<p class="search-info">Sin coincidencias en los mensajes revisados.</p><button type="button" data-message-more>Buscar en mensajes anteriores</button>')
      : hits.length ? "" : '<p class="search-info" role="status">No se encontraron mensajes.</p>';
    const html = '<h3>Mensajes</h3>' + hits.map(hit => {
      const chat = chats.get(hit.conversationId) || hit.conversation;
      const name = getConversationDisplayName(chat);
      const stamp = Number.isFinite(Date.parse(hit.at)) ? date.format(new Date(hit.at)) : "";
      const stage = window.crmStages?.stageNameFor(chat.id);
      const meta = [getChannelLabel(chat.channel),stage].filter(Boolean).join(" · ");
      return `<button type="button" class="message-search-hit" data-message-id="${escapeHtml(hit.id)}"
          aria-current="${target?.id===hit.id}" aria-busy="${opening?.id===hit.id}">
        <span class="hit-title"><strong dir="auto">${escapeHtml(name)}</strong><time>${escapeHtml(stamp)}</time></span>
        <span class="hit-snippet" dir="auto">${["out","outbound"].includes(hit.direction) ? "Tú · " : ""}${highlight(hit.text,page.query)}</span>
        <span class="hit-meta">${escapeHtml(meta)}</span>
      </button>`;
    }).join("") + controls;
    if (lastHtml !== html) {
      const focused = results.contains(document.activeElement) ? document.activeElement.dataset.messageId : null;
      lastHtml = html;
      results.innerHTML = html;
      if (focused) [...results.querySelectorAll("[data-message-id]")].find(b=>b.dataset.messageId===focused)?.focus({preventScroll:true});
    }
    results.hidden = false;
  }

  async function search(current) {
    if (current !== page || current.request) return;
    const request = current.request = new AbortController();
    current.loading = true;
    current.error = false;
    renderResults();
    try {
      const {query,channel,read} = current;
      const seen = new Set(current.matches.map(m=>m.id));
      // Short or very frequent terms can fill a block without matching the
      // current filters. Follow a few empty blocks without stalling the UI.
      for (let block=0; block<3; block++) {
        const cursor = current.cursor;
        const response = await api("/api/inbox/search", { method:"POST",signal:request.signal,
          body:JSON.stringify({query,channel,read,before:cursor?.at || "",beforeId:cursor?.id || ""}) });
        if (current !== page) return;
        if (!Array.isArray(response.matches) || response.matches.some(hit =>
          !hit?.id || !hit.conversationId || hit.conversationId!==hit.conversation?.id || typeof hit.text!=="string")) throw new Error();
        const additions = response.matches.filter(m=>!seen.has(m.id) && (!m.type || !messageTools.isProtocolEvent(m, m.conversation.channel)));
        const next = response.nextCursor || response.matches.at(-1);
        if (response.hasMore && (!next?.at || !next.id || next.id===cursor?.id)) throw new Error();
        current.matches.push(...additions);
        current.cursor = next;
        current.more = response.hasMore;
        if (!current.more || additions.length) break;
      }
    } catch {
      current.error = true;
    } finally {
      current.request = null;
      current.loading = false;
      if (current===page) renderResults();
    }
  }

  function sync(chatCount) {
    const query = input.value.trim();
    const channel = document.getElementById("crmChannelFilter").value || "all";
    const read = document.getElementById("crmUnreadFilter").value || "all";
    const key = JSON.stringify([query,channel,read]);
    if (!query || accessRole==="guest") {
      if (page) reset();
      return;
    }
    if (page?.key !== key) {
      reset();
      page = {key,query,channel,read,matches:[],loading:true};
      if (Array.from(fold(query)).length<2 || query.length>160) {
        results.hidden = false;
        results.innerHTML = '<p class="search-info">Escribe de 2 a 160 caracteres para buscar en los mensajes.</p>';
        return;
      }
      const current = page;
      timer = setTimeout(()=>search(current),400);
    }
    if (!timer) return;
    rows.classList.toggle("has-chat-matches",chatCount>0);
    if (chatCount>4) {
      rows.classList.toggle("limit-chat-matches",!page.expanded);
      const more = document.createElement("button");
      more.type = "button";
      more.dataset.expandChats = "";
      more.textContent = page.expanded ? "Mostrar menos chats" : "Ver todos los chats";
      rows.append(more);
    } else rows.classList.remove("limit-chat-matches");
    renderResults();
  }

  function clearMark() {
    if (!selected) return;
    selected.classList.remove("is-message-target");
    selected.removeAttribute("tabindex");
    for (const mark of selected.querySelectorAll("mark")) mark.replaceWith(mark.textContent);
    selected = null;
  }
  function leave() {
    opening?.controller.abort();
    opening = null;
    target?.controller?.abort();
    target = null;
    clearMark();
    gapId = "";
    if (page && timer) renderResults();
  }
  function reset() {
    clearTimeout(timer);
    timer = null;
    page?.request?.abort();
    page = null;
    leave();
    rows.classList.remove("has-chat-matches","limit-chat-matches");
    results.replaceChildren();
    results.hidden = true;
    lastHtml = null;
  }

  async function openHit(id) {
    const hit = page?.matches.find(m=>m.id===id);
    if (!hit || messageTools.isRemoved(id)) return;
    opening?.controller.abort();
    const action = opening = {id,controller:new AbortController()};
    renderResults();
    try {
      const conversationId = hit.conversationId;
      const context = await api("/api/inbox/context", {method:"POST",signal:action.controller.signal,
        body:JSON.stringify({conversationId,messageId:id})});
      if (opening!==action || getActiveView()!=="crm") return;
      if (context.conversationId!==conversationId || !Array.isArray(context.messages) ||
        context.messages.some(m=>m.conversationId!==conversationId)) throw new Error();
      const row = context.messages.find(m=>m.id===id);
      if (!row || messageTools.isHidden(row) || !fold(row.text || "").includes(fold(page.query))) {
        throw Object.assign(new Error(),{status:404});
      }
      clearMark();
      target?.controller?.abort();
      target = {id, conversationId, context, query:page.query, pending:true};
      if (!state.conversations.some(chat=>chat.id===conversationId)) {
        mergeRemoteState({partial:true,conversations:[hit.conversation]});
      }
      crmContactInfoOpen = false;
      document.getElementById("threadSearchBar").hidden = true;
      document.getElementById("threadSearch").value = "";
      openInboxConversation(conversationId,{searchHit:true});
    } catch (error) {
      if (opening!==action) return;
      if (error.status===404) page.matches = page.matches.filter(m=>m.id!==id);
      toast(error.status===404 ? "Este mensaje ya no está disponible." : "No se pudo abrir el mensaje. Inténtalo de nuevo.");
    } finally {
      if (opening===action) { opening=null; renderResults(); }
    }
  }

  // Keep search context separate from the continuous history cache and its cursor.
  // Nothing between the context and recent messages is silently skipped.
  function history(id, live, meta) {
    gapId = "";
    if (!target || target.conversationId!==id || !meta.loaded) return live;
    // A recent page may begin at the match itself. Retain the earlier
    // context in that case, even though the target is already cached.
    // Receipts and reactions can insert one old row into the live cache.
    // Only the part covered by the history cursor proves continuity.
    const recent = meta.hasMore && meta.nextBefore ? live.filter(m =>
      m.at>meta.nextBefore || (m.at===meta.nextBefore && (!meta.nextBeforeId || m.id>=meta.nextBeforeId))
    ) : live;
    const loaded = new Set(recent.map(m=>m.id));
    if (target.context.messages.every(m=>loaded.has(m.id))) return live;
    if (target.context.hasNewer && recent.length && !target.context.messages.some(m=>loaded.has(m.id))) {
      // If the entire recent page consists of control records, keep the
      // navigation after the search context instead of losing the gap.
      gapId = messageTools.threadRows(recent)[0]?.id ?? null;
    }
    return withContext(id, live);
  }
  function earlierControl() {
    return target?.context.hasMore ? '<div class="thread-history-action" data-thread-key="context-start"><button type="button" class="secondary-button compact" data-extend-context="older">Cargar mensajes anteriores</button></div>' : "";
  }
  function gap(id) {
    return gapId!=="" && gapId===id ? '<div class="thread-history-action search-gap" data-thread-key="context-gap"><button type="button" class="secondary-button compact" data-extend-context="newer">Cargar mensajes intermedios</button><button type="button" class="secondary-button compact" data-return-recent>Ir al más reciente</button></div>' : "";
  }
  async function extend(older) {
    const current = target;
    if (!current || current.controller) return;
    const context = current.context;
    const edge = older ? context.messages[0] : context.messages.at(-1);
    // Deleted bubbles remain in history but cannot be opened as a target.
    const available = m => !messageTools.isDeleted(m) && !messageTools.isProtocolEvent(m) && m.type!=="reaction";
    const pivot = older ? context.messages.find(available) : [...context.messages].reverse().find(available);
    if (!pivot) return;
    current.controller = new AbortController();
    try {
      const response = await api("/api/inbox/context", {method:"POST",signal:current.controller.signal,
        body:JSON.stringify({conversationId:current.conversationId,messageId:pivot.id})});
      if (current!==target || current.conversationId!==activeConversationId) return;
      if (response.conversationId!==current.conversationId || response.messages.some(m=>m.conversationId!==current.conversationId)) throw new Error();
      const idx = response.messages.findIndex(m=>m.id===edge.id);
      if (idx<0) throw new Error();
      const anchor = [...thread.children].find(node=>node.dataset.threadKey==="msg:"+pivot.id);
      const top = anchor?.getBoundingClientRect().top;
      if (older) {
        context.messages.unshift(...response.messages.slice(0,idx));
        context.hasMore=response.hasMore;
      } else {
        context.messages.push(...response.messages.slice(idx+1));
        context.hasNewer=response.hasNewer;
      }
      renderCrm();
      if (anchor?.isConnected) thread.scrollTop += anchor.getBoundingClientRect().top-top;
    } catch {
      if (current===target) toast("No se pudo ampliar el historial. Inténtalo de nuevo.");
    } finally { current.controller=null; }
  }

  function position() {
    if (!target || activeConversationId!==target.conversationId) return;
    const node = [...thread.children].find(n=>n.dataset.threadKey==="msg:"+target.id);
    if (!node) { leave(); return; }
    // Keep the placeholder in the thread so "Deshacer" can still find it.
    if (node.classList.contains("message-hidden")) { clearMark(); target.pending=false; return; }
    if (selected!==node) {
      clearMark();
      selected=node;
      node.classList.add("is-message-target");
      const text = node.querySelector(":scope > p:not([class])");
      if (text) text.innerHTML = renderMessageText(text.textContent, matchRange(text.textContent, target.query));
    }
    if (!target.pending) return;
    target.pending=false;
    thread.dataset.followBottom="false";
    node.tabIndex=-1;
    node.focus({preventScroll:true});
    const align = () => {
      if (selected!==node || !node.isConnected) return;
      thread.dataset.followBottom="false";
      const rect = (node.querySelector("mark") || node).getBoundingClientRect();
      thread.scrollTop += rect.top - thread.getBoundingClientRect().top - (thread.clientHeight-rect.height)/2;
    };
    align();
    requestAnimationFrame(align);
    target.realign = align;
    setTimeout(()=>{ if (target?.realign===align) target.realign=null; },2500);
  }
  for (const event of ["load","loadedmetadata"]) thread.addEventListener(event,()=>target?.realign?.(),true);
  for (const event of ["wheel","touchstart","pointerdown","keydown"]) thread.addEventListener(event,()=>{
    if (target) target.realign=null;
  },{passive:true});
  list.addEventListener("click",event=>{
    const hit = event.target.closest("[data-message-id].message-search-hit");
    if (hit) openHit(hit.dataset.messageId);
    else if (page && event.target.closest("[data-message-more]")) search(page);
    else if (page && event.target.closest("[data-expand-chats]")) {
      page.expanded=!page.expanded;
      if (!page.expanded) list.scrollTop=0;
      renderCrm({listOnly:true});
    }
  });
  thread.addEventListener("click",event=>{
    const more = event.target.closest("[data-extend-context]");
    if (more) extend(more.dataset.extendContext==="older");
    if (event.target.closest("[data-return-recent]")) {
      leave();
      renderCrm();
      thread.scrollTop=thread.scrollHeight;
    }
  });
  function contextRows(chatId) {
    return target && target.conversationId===chatId ? target.context.messages : [];
  }
  function withContext(chatId,live) {
    const rows = contextRows(chatId);
    if (!rows.length) return live;
    if (target.live!==live || target.windowSize!==rows.length) {
      target.live=live;
      target.windowSize=rows.length;
      target.merged=mergeRemoteRows(rows,live,["at"]);
    }
    return target.merged;
  }
  return {sync,history,contextRows,withContext,earlierControl,gap,position,reset,leave};
})();
