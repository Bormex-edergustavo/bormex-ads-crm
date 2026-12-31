const STORAGE_KEY = "ventas_ads_ui_state_v2";
const LEGACY_STORAGE_KEY = "ventas_ads_state_v1";
const AUTH_STORAGE_KEY = "ventas_ads_panel_code_v1";
const GUEST_VIEW_KEY = "bormex_guest_view_v1";
const API_BASE = getApiBase();
const ADS_CONTROL_API_BASE = getAdsControlApiBase();
const initialGuestView = sessionStorage.getItem(GUEST_VIEW_KEY);
let panelCode = initialGuestView ? "" : localStorage.getItem(AUTH_STORAGE_KEY) || "";
// The authenticated server sets the role. Never embed panel codes in the site.
let accessRole = initialGuestView ? "guest" : "";
const MEDIA_TYPES = new Set(["image", "video", "audio", "document"]);
const MEDIA_UPLOAD_LIMITS = {
  image: 5 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: 100 * 1024 * 1024,
};
const SAFE_SCALE_RATE = 0.15;

const defaultState = {
  conversations: [],
  messages: [],
  sales: [],
  leads: [],
  spend: [],
  ads: [],
  crmTags: [],
  campaignPeriods: [],
  rangeAds: [],
  rangeSpend: [],
  rangeMetaRange: null,
  rangeMetaStatus: "",
  rangeLoadError: "",
  rangeNotice: "",
  lastAdsSync: null,
  lastAdsRange: null,
  filters: {
    startDate: "",
    endDate: "",
  },
  rules: {
    targetCpa: 600,
    minRoas: 2,
    minLeads: 8,
  },
};

let state = loadState();
let serverAvailable = false;
let activeConversationId = "";
let remoteConfig = {};
let remoteRequestVersion = 0;
let pendientes65=new Set(),temporizador65=0,cargando65=false;
let remoteSession = 0;
let syncInFlight = null;
let syncQueued = false;
let saleSaveInFlight = false;
let lastCompactSyncAt = "";
let remoteCoexistenceSetup = null;
let crmSearchTimer = null;
let crmContactInfoOpen = false;
const nameDrafts = new Map();
const savingNames = new Set();
const markingRead = new Set();
let crmMobileThreadOpen = false;
let crmSearchRequestVersion = 0;
const conversationMessageState = new Map();
const socialInboxCursors = new Map();
let socialInboxSyncing = false;

const money = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  maximumFractionDigits: 0,
});

const numberFormat = new Intl.NumberFormat("es-MX", {
  maximumFractionDigits: 2,
});

const today = () => {
  const date = new Date();
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
};

// A modal keeps the inbox at its full width and restores focus to the
// opener without making the controls beneath the menu clickable.
function bindSidebar() {
  const drawer = document.getElementById("sidebarDrawer");
  const buttons = document.querySelectorAll("[data-open-sidebar]");
  let timeout, pointerMode = false;
  function setExpanded(open) {
    for (const button of buttons) button.setAttribute("aria-expanded", String(open));
    document.documentElement.classList.toggle("sidebar-visible", open);
  }
  function close() {
    clearTimeout(timeout);
    if (drawer.open) drawer.close();
    setExpanded(false);
  }
  function scheduleClose() {
    clearTimeout(timeout);
    if (drawer.open && pointerMode) timeout = setTimeout(close, 6000);
  }
  for (const button of buttons) {
    button.addEventListener("click", event => {
      if (drawer.open) return close();
      window.crmStages?.closePreview();
      pointerMode = event.detail > 0;
      drawer.showModal();
      setExpanded(true);
      scheduleClose();
    });
  }
  drawer.addEventListener("click", event => {
    if (event.target === drawer || event.target.closest("[data-close-sidebar]")) close();
  });
  drawer.addEventListener("cancel", event => {
    event.preventDefault();
    close();
  });
  drawer.addEventListener("keydown", event => {
    // Do not time out keyboard navigation or pass Escape to the open chat.
    pointerMode = false;
    clearTimeout(timeout);
    event.stopPropagation();
  });
  drawer.addEventListener("pointerdown", () => {
    pointerMode = true;
    clearTimeout(timeout);
  });
  for (const type of ["pointermove", "pointerup", "pointercancel", "scroll"]) {
    drawer.addEventListener(type, scheduleClose, {passive:true});
  }
  window.addEventListener("pagehide", close);
  document.addEventListener("visibilitychange", () => { if (document.hidden) close(); });
  return { close };
}

function isSalesRole() {
  return accessRole === "sales";
}

function isViewAllowed(view) {
  if (accessRole === "guest") return view === "reviews" || view === "crm";
  return !isSalesRole() || ["crm", "sales", "reviews"].includes(view);
}

function isSalesViewActive() {
  return document.getElementById("salesView")?.classList.contains("active");
}

function addDays(dateValue, days) {
  const date = new Date(`${dateValue}T12:00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function uid(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function loadState() {
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return structuredClone(defaultState);
    const preferences = JSON.parse(saved);
    return {
      ...structuredClone(defaultState),
      filters: { ...structuredClone(defaultState.filters), ...(preferences.filters || {}) },
      rules: { ...structuredClone(defaultState.rules), ...(preferences.rules || {}) },
    };
  } catch {
    return structuredClone(defaultState);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ filters: state.filters, rules: state.rules }));
  } catch {
    // Las preferencias son prescindibles; los datos reales permanecen en Supabase.
  }
  const status = document.getElementById("storageStatus");
  if (!status) return;
  status.textContent = `Actualizado ${new Date().toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
  })}`;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resetRemoteSessionState({ clearData = false } = {}) {
  if (typeof cerrar65 === "function") cerrar65();
  window.crmFicha59?.reset();
  remoteSession++;
  remoteRequestVersion++;
  // A login must never wait on the previous user's state request.
  syncInFlight = null;
  syncQueued = false;
  serverAvailable = false;
  inboxSync.reset();
  inboxSearch.reset();
  leadIndex = null;
  paymentReviews.lock();
  shippingPanel?.clear();
  shippingScope = null;
  window.crmStages?.reset();
  window.crmTeam?.reset();
  window.crmSeguimiento?.reset();
  resetConversationAvatars();
  clearTimeout(crmSearchTimer);
  crmSearchRequestVersion++;
  threadMedia.leave();
  messageTools.close();
  messageActions.reset();
  chatComposer.reset();
  remoteConfig = {};
  remoteCoexistenceSetup = null;
  lastCompactSyncAt = "";
  conversationMessageState.clear();
  nameDrafts.clear();
  savingNames.clear();
  markingRead.clear();
  activeConversationId = "";
  if (clearData) {
    const saleForm = document.getElementById("saleForm");
    if (saleForm) {
      saleForm.reset();
      saleForm.elements.date.value = today();
      const submit = saleForm.querySelector('button[type="submit"]');
      if (submit && saleSaveInFlight) {
        submit.disabled = false;
        submit.textContent = "Guardar venta";
      }
    }
    saleSaveInFlight = false;
    const csvInput = document.getElementById("csvInput");
    if (csvInput) csvInput.value = "";
    const importButton = document.getElementById("importCsv");
    if (importButton) importButton.disabled = false;
    const filters = structuredClone(state.filters || defaultState.filters);
    state = { ...structuredClone(defaultState), filters };
  } else {
    state.messages = [];
  }
}

async function api(path, options = {}) {
  const session = remoteSession;
  const headers = {
    "content-type": "application/json",
    ...(options.headers || {}),
  };
  if (panelCode) {
    headers.Authorization = `Basic ${btoa(`panel:${panelCode}`)}`;
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : { error: await response.text() };
  if (session !== remoteSession) throw new Error("La sesión cambió.");
  if (response.status === 401) {
    panelCode = "";
    localStorage.removeItem(AUTH_STORAGE_KEY);
    resetRemoteSessionState({ clearData: true });
    showAuthGate();
    throw new Error("Ingresa el código del panel");
  }
  if (!response.ok) {
    const error = new Error(payload.error || "No se pudo conectar");
    error.status = response.status;
    error.uncertain = payload.uncertain;
    if (path === "/api/shipping" && payload.beforePurchase === true) error.beforePurchase = true;
    error.code = payload.code;
    throw error;
  }
  hideAuthGate();
  return payload;
}

async function adsControlApi(path, options = {}) {
  const headers = {
    "content-type": "application/json",
    ...(options.headers || {}),
  };
  if (panelCode) {
    headers.Authorization = `Basic ${btoa(`panel:${panelCode}`)}`;
  }

  const response = await fetch(`${ADS_CONTROL_API_BASE}${path}`, {
    ...options,
    headers,
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : { error: await response.text() };
  if (response.status === 401) throw new Error("Ingresa con el código Ads para modificar Meta");
  if (!response.ok) throw new Error(payload.error || "No se pudo modificar Meta Ads");
  return payload;
}

async function apiForm(path, formData, options = {}) {
  const session = remoteSession;
  const headers = { ...options.headers };
  if (panelCode) {
    headers.Authorization = `Basic ${btoa(`panel:${panelCode}`)}`;
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    signal: options.signal,
    headers,
    body: formData,
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : { error: await response.text() };
  if (session !== remoteSession) throw new Error("La sesión cambió.");
  if (response.status === 401) {
    panelCode = "";
    localStorage.removeItem(AUTH_STORAGE_KEY);
    resetRemoteSessionState({ clearData: true });
    showAuthGate();
    throw new Error("Ingresa el código del panel");
  }
  if (!response.ok) { const error = new Error(payload.error || "No se pudo conectar"); error.status = response.status; throw error; }
  hideAuthGate();
  return payload;
}

async function apiBlob(path, { signal, headers: extra } = {}) {
  const session = remoteSession;
  const headers = { ...extra };
  if (panelCode) {
    headers.Authorization = `Basic ${btoa(`panel:${panelCode}`)}`;
  }

  const response = await fetch(`${API_BASE}${path}`, { headers, signal });
  if (session !== remoteSession) throw new Error("La sesión cambió.");
  if (response.status === 401) {
    panelCode = "";
    localStorage.removeItem(AUTH_STORAGE_KEY);
    resetRemoteSessionState({ clearData: true });
    showAuthGate();
    throw new Error("Ingresa el código del panel");
  }
  if (!response.ok) {
    const error = new Error((await response.text()) || "No se pudo descargar el archivo");
    error.status = response.status;
    throw error;
  }
  const blob = await response.blob();
  if (session !== remoteSession) throw new Error("La sesión cambió.");
  hideAuthGate();
  return blob;
}

function getApiBase() {
  const configured = document.querySelector('meta[name="bormex-api-base"]')?.content?.trim() || window.BORMEX_API_BASE || "";
  if (configured) return configured.replace(/\/$/, "");
  const firstPathPart = window.location.pathname.split("/").filter(Boolean)[0];
  return firstPathPart === "bormex-crm" ? "/bormex-crm" : "";
}

function getAdsControlApiBase() {
  if (API_BASE.includes("/bormex-crm")) return API_BASE.replace(/\/bormex-crm\/?$/, "/bormex-ads-control");
  return "https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-ads-control";
}

function showAuthGate() {
  window.crmFicha59?.reset();
  sidebar.close();
  if (document.getElementById("authGate")) return;
  const gate = document.createElement("div");
  gate.className = "auth-gate";
  gate.id = "authGate";
  gate.innerHTML = `
    <form class="auth-card" id="authForm">
      <span class="brand-mark" aria-hidden="true">BX</span>
      <h2>Bormex CRM</h2>
      <label>
        Código
        <input name="code" type="password" inputmode="numeric" autocomplete="current-password" required autofocus />
      </label>
      <button class="primary-button" type="submit">Entrar con código</button>
      <button class="secondary-button" type="button" id="enterGuest">Entrar como usuario normal</button>
    </form>
  `;
  document.body.appendChild(gate);
  document.getElementById("appShell").inert = true;
  document.getElementById("enterGuest").addEventListener("click", () => {
    if (accessRole === "guest") {
      hideAuthGate();
      return;
    }
    sessionStorage.setItem(GUEST_VIEW_KEY, location.hash === "#crm" ? "crm" : "reviews");
    location.reload();
  });
  document.getElementById("authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    resetRemoteSessionState({ clearData: true });
    const requestedView = sessionStorage.getItem(GUEST_VIEW_KEY);
    sessionStorage.removeItem(GUEST_VIEW_KEY);
    panelCode = event.currentTarget.elements.code.value.trim();
    accessRole = "";
    localStorage.setItem(AUTH_STORAGE_KEY, panelCode);
    hideAuthGate();
    await syncFromServer();
    if (requestedView && serverAvailable) setView(requestedView);
    render();
  });
}

function hideAuthGate() {
  document.getElementById("authGate")?.remove();
  document.getElementById("appShell").inert = false;
}

// Runs independently of the slower state refresh. Only the visible inbox polls.
// Each request has a fixed chat and session. A skipped result never moves the cursor.
function createInboxSync({ fetchChanges, active, visible, apply, recover }) {
  let cursor = "", timer, current, queued = false, failures = 0, lastSuccess = 0;
  const seen = new Map();
  function schedule(delay) {
    clearTimeout(timer);
    if (cursor && visible()) timer = setTimeout(poll, delay);
  }
  function wake() {
    if (current) queued = true;
    else schedule(0);
  }
  function reset() {
    clearTimeout(timer);
    cursor = "";
    lastSuccess = failures = 0;
    queued = false;
    seen.clear();
    current?.abort();
    current = null;
  }
  async function poll() {
    if (current || !cursor || !visible()) return;
    const conversationId = active() || "";
    const started = Date.now();
    const request = new AbortController();
    current = request;
    const timeout = setTimeout(() => request.abort(), 8000);
    try {
      const result = await fetchChanges({ since: cursor, conversationId }, request.signal);
      if (current !== request || !visible()) return;
      if ((active() || "") !== conversationId) { queued = true; return; }
      if (!Number.isFinite(Date.parse(result?.serverTime)) ||
          (result.conversationId !== undefined && result.conversationId !== conversationId)) {
        throw new Error("Respuesta de bandeja incompleta");
      }
      const versions = [];
      const fresh = (type, id, stamp) => {
        if (!stamp) return true;
        const key = type + ":" + id;
        if (seen.get(key) === stamp) return false;
        versions.push([key, stamp]);
        return true;
      };
      const conversations = (result.conversations || []).filter(row =>
        fresh("chat", row.id, result.versions?.conversations?.[row.id]));
      const messages = (result.messages || []).filter(row => row.conversationId === conversationId &&
        fresh("message", row.id, result.versions?.messages?.[row.id]));
      const reactionsByMessage = Object.fromEntries(Object.entries(result.reactionsByMessage || {})
        .filter(([id, value]) => fresh("reaction", id, value.reactionVersion)));
      if (conversations.length || messages.length || Object.keys(reactionsByMessage).length) {
        apply({ partial: true, conversationId, conversations, messages, reactionsByMessage });
      }
      if (result.overflow) recover();
      for (const [key, version] of versions) seen.set(key, version);
      while (seen.size > 2500) seen.delete(seen.keys().next().value);
      cursor = result.serverTime;
      lastSuccess = Date.now();
      failures = 0;
    } catch {
      if (current !== request) return;
      failures++;
      if (failures === 1 && visible()) recover();
    } finally {
      clearTimeout(timeout);
      if (current === request) {
        current = null;
        const delay = failures ? Math.min(15000, 2000 * 2 ** (failures - 1)) : Math.max(300, 2000 - (Date.now() - started));
        schedule(queued ? 0 : delay);
        queued = false;
      }
    }
  }
  return {
    start(since) {
      if (cursor || !since) return;
      cursor = since;
      wake();
    },
    wake, reset,
    healthy() { return Boolean(lastSuccess && !failures && Date.now() - lastSuccess < 10000); },
  };
}

const inboxSync = createInboxSync({
  active: () => activeConversationId,
  visible: () => !document.hidden && getActiveView() === "crm" && accessRole !== "guest" && Boolean(panelCode),
  fetchChanges: (body, signal) => api("/api/inbox/changes", {
    method: "POST", body: JSON.stringify(body), signal,
  }),
  apply(delta) {
    mergeRemoteState(delta);
    if (delta.conversations.length || delta.messages.length) window.crmStages?.requestTotals?.();
    for (const message of state.messages) {
      if (message.conversationId !== delta.conversationId || messageTools.isDeleted(message) || messageTools.isProtocolEvent(message)) continue;
      const update = delta.reactionsByMessage[message.id];
      if (update?.reactionVersion > (message.reactionVersion || 0)) Object.assign(message, update);
    }
    const listOnly = !delta.messages.length && !Object.keys(delta.reactionsByMessage).length &&
      !delta.conversations.some(row => row.id === activeConversationId);
    renderCrm({ listOnly });
  },
  recover() {
    if (activeConversationId) loadConversationMessages(activeConversationId, { force:true, silent:true });
    // The regular state refresh remains available even if the fast route is down.
    if (!syncInFlight) scheduleFreshSync(0);
  },
});


async function syncFromServer() {
  if (accessRole === "guest") return false;
  // The hosted panel requires a code. A same-origin local server can allow anonymous sync.
  if (!panelCode && new URL(API_BASE || "/", location.href).origin !== location.origin) return false;
  if (syncInFlight) {
    syncQueued = true;
    return syncInFlight.catch(() => false);
  }
  const requestVersion = ++remoteRequestVersion;
  const request = syncInFlight = (async () => {
    const statePath = `/api/state?compact=1${lastCompactSyncAt ? `&since=${encodeURIComponent(lastCompactSyncAt)}` : ""}`;
    const needsSetup = !Object.keys(remoteConfig || {}).length;
    const [config, remoteState] = await Promise.all([
      needsSetup ? api("/api/config") : Promise.resolve(remoteConfig),
      api(statePath),
    ]);
    if (requestVersion !== remoteRequestVersion) return;
    serverAvailable = true;
    remoteConfig = config || {};
    accessRole = config.role || accessRole;
    mergeRemoteState(remoteState);
    lastCompactSyncAt = remoteState.serverTime || lastCompactSyncAt;
    inboxSync.start(lastCompactSyncAt);
    if (getActiveView() === "crm" && accessRole !== "guest") { window.crmStages?.refresh(); startTeam(); }
    renderConnectionStatus(config, remoteState, remoteCoexistenceSetup);
    saveState();
    const activeConversationChanged = Array.isArray(remoteState.conversations)
      && remoteState.conversations.some((conversation) => conversation.id === activeConversationId);
    if (getActiveView() === "crm" && activeConversationId && activeConversationChanged && !inboxSync.healthy()) {
      loadConversationMessages(activeConversationId, { force: true, silent: true }).catch(() => {});
    }
    if (needsSetup && config.role === "ads") {
      api("/api/meta/coexistence").catch(() => null).then((setup) => {
        if (requestVersion !== remoteRequestVersion) return;
        remoteCoexistenceSetup = setup;
        renderConnectionStatus(remoteConfig, remoteState, setup);
      });
    }
    return remoteState.partial !== true
      || ["conversations", "messages", "sales", "leads", "spend", "ads"]
        .some((collection) => Array.isArray(remoteState[collection]) && remoteState[collection].length > 0)
      || Boolean(remoteState.deleted);
  })();
  let changed = false;
  try {
    changed = Boolean(await request);
  } catch {
    if (requestVersion !== remoteRequestVersion || inboxSync.healthy()) return;
    serverAvailable = false;
    remoteConfig = {};
    remoteCoexistenceSetup = null;
    renderConnectionStatus(null, null);
  } finally {
    if (syncInFlight === request) {
      syncInFlight = null;
      if (syncQueued) {
        syncQueued = false;
        changed = Boolean(await syncFromServer()) || changed;
      }
    }
  }
  return changed;
}

function scheduleFreshSync(delay = 1200) {
  window.setTimeout(() => {
    syncFromServer().then((changed) => {
      if (changed) render();
    }).catch(() => {});
  }, delay);
}

async function refreshCachedState() {
  try {
    const remoteState = await api("/api/state?compact=1");
    mergeRemoteState(remoteState);
    lastCompactSyncAt = remoteState.serverTime || lastCompactSyncAt;
    return true;
  } catch {
    return false;
  }
}

function renderConnectionStatus(config, remoteState, coexistenceSetup = null) {
  const dots = document.querySelectorAll(".connection-dot");
  const inboxDot = document.getElementById("inboxConnectionDot");
  const whatsappDot = document.getElementById("whatsappConnectionDot");
  const adsDot = document.getElementById("adsConnectionDot");
  const inboxText = document.getElementById("inboxConnectionText");
  const whatsappTitle = document.getElementById("whatsappConnectionTitle");
  const whatsappText = document.getElementById("whatsappConnectionText");
  const coexistenceLink = document.getElementById("whatsappCoexistenceLink");
  const coexistenceText = document.getElementById("whatsappCoexistenceText");
  const adsText = document.getElementById("adsConnectionText");
  const syncButton = document.getElementById("syncAds");
  const setConnected = (dot, connected) => {
    if (!dot) return;
    dot.classList.toggle("connected", connected);
    dot.classList.toggle("pending", !connected);
  };

  dots.forEach((dot) => dot.classList.remove("connected"));
  if (!serverAvailable) {
    if (inboxText) inboxText.textContent = "No pude conectar con el backend del inbox.";
    if (whatsappTitle) whatsappTitle.textContent = "Reintentando conexión";
    if (whatsappText) whatsappText.textContent = "El backend no respondió en esta carga. El panel reintenta solo; si acabas de entrar, espera unos segundos o recarga.";
    if (coexistenceLink) setCoexistenceLink(coexistenceLink, "");
    if (coexistenceText) coexistenceText.textContent = "Coexistence se revisará cuando vuelva la conexión del panel.";
    if (adsText) adsText.textContent = "No pude conectar con el backend para sincronizar anuncios activos desde Meta Ads API.";
    if (syncButton) syncButton.disabled = true;
    return;
  }

  const inboxReady = Boolean(config.whatsappWebhookConfigured || config.messengerWebhookConfigured || config.instagramWebhookConfigured);
  setConnected(inboxDot, inboxReady);
  if (inboxText) {
    const inbound = [
      config.whatsappWebhookConfigured ? "WhatsApp" : "",
      config.messengerWebhookConfigured ? "Messenger" : "",
      config.instagramWebhookConfigured ? "Instagram" : "",
    ].filter(Boolean);
    const outbound = [
      config.whatsappApiConfigured ? "WhatsApp" : "",
      config.messengerApiConfigured ? "Messenger" : "",
      config.instagramApiConfigured ? "Instagram" : "",
    ].filter(Boolean);
    const signature = config.webhookSignatureConfigured ? "Firma: activa" : "Firma: pendiente";
    inboxText.textContent = `Entrada: ${inbound.join(", ") || "pendiente"}. Respuesta CRM: ${outbound.join(", ") || "pendiente"}. ${signature}. Último evento: ${remoteState.lastWebhookAt || "todavía ninguno"}.`;
  }

  if (syncButton) syncButton.disabled = !config.metaAdsConfigured;
  if (config.whatsappWebhookConfigured) {
    setConnected(whatsappDot, true);
    if (whatsappTitle) whatsappTitle.textContent = "WhatsApp conectado";
    const phoneStatus = config.whatsappPhoneConfigured ? "Número real configurado." : "Falta WHATSAPP_PHONE_NUMBER_ID para responder desde el CRM.";
    const coexistenceStatus = config.whatsappCoexistenceReady
      ? "Preparado para coexistencia; no requiere desregistrar la app."
      : "Faltan datos para operar coexistencia completa.";
    const sendStatus = config.whatsappSendApiConfigured ? "Envío API Meta activo." : "Envío API Meta pendiente; usa Abrir WhatsApp.";
    if (whatsappText) whatsappText.textContent = `Webhook guardado. ${phoneStatus} ${coexistenceStatus} ${sendStatus} Último evento recibido: ${remoteState.lastWebhookAt || "todavía ninguno"}.`;
  } else {
    setConnected(whatsappDot, false);
    if (whatsappTitle) whatsappTitle.textContent = "Configuración pendiente";
    if (whatsappText) whatsappText.textContent = "Falta META_WEBHOOK_VERIFY_TOKEN o WHATSAPP_VERIFY_TOKEN para verificar el webhook de Meta.";
  }
  renderCoexistenceSetup(coexistenceSetup, coexistenceLink, coexistenceText);

  if (config.metaAdsConfigured) {
    setConnected(adsDot, true);
    const rangeText = remoteState.lastAdsRange
      ? ` Rango: ${remoteState.lastAdsRange.since} a ${remoteState.lastAdsRange.until}.`
      : "";
    if (adsText) adsText.textContent = `Meta Ads configurado. Última sincronización: ${remoteState.lastAdsSync || "todavía ninguna"}.${rangeText} Auto-sync cada ${config.adsSyncIntervalMinutes || 15} minutos.`;
  } else {
    setConnected(adsDot, false);
    if (adsText) adsText.textContent = "Faltan META_ACCESS_TOKEN y META_AD_ACCOUNT_ID en .env para leer anuncios activos.";
  }
}

function renderCoexistenceSetup(setup, link, text) {
  if (!link && !text) return;
  if (!setup) {
    if (link) setCoexistenceLink(link, "");
    if (text) {
      text.textContent = isSalesRole()
        ? "Coexistence solo se revisa con el código Ads; tu acceso de ventas sigue pudiendo atender CRM y registrar ventas."
        : "No pude revisar la configuración de Coexistence en este momento.";
    }
    return;
  }
  if (setup.connectable && setup.onboardingUrl) {
    if (link) setCoexistenceLink(link, setup.onboardingUrl);
    if (text) {
      const callback = setup.lastMetaOAuthCallback?.hasCode
        ? ` Último regreso de Meta: ${setup.lastMetaOAuthCallback.at || "recibido"}.`
        : "";
      text.textContent = `Listo para abrir el flujo oficial de WhatsApp Business App Coexistence. No migra ni desregistra el número.${callback}`;
    }
    return;
  }
  if (link) setCoexistenceLink(link, "");
  if (text) {
    text.textContent = `Falta configurar ${setup.missing?.join(", ") || "Embedded Signup"} en los secretos de Supabase antes de abrir Coexistence.`;
  }
}

function setCoexistenceLink(link, href) {
  if (!link) return;
  if (href) {
    link.href = href;
    link.setAttribute("aria-disabled", "false");
  } else {
    link.href = "#";
    link.setAttribute("aria-disabled", "true");
  }
}

async function syncAdsFromMeta() {
  const button = document.getElementById("syncAds");
  const rangeButton = document.querySelector("#dashboardRangeForm .primary-button");
  const range = getSelectedRange();
  if (hasRecentLoadedSelectedRange()) {
    render();
    toast("Estoy usando el dato real ya cargado para no gastar más cuota de Meta.");
    return true;
  }
  if (button) {
    button.disabled = true;
    button.textContent = "Sincronizando...";
  }
  if (rangeButton) {
    rangeButton.disabled = true;
    rangeButton.textContent = "Actualizando...";
  }
  try {
    const remoteState = await api("/api/ads-range", {
      method: "POST",
      body: JSON.stringify({ since: range.startDate, until: range.endDate }),
    });
    state.rangeSpend = remoteState.spend || [];
    state.rangeAds = remoteState.ads || [];
    state.rangeMetaRange = remoteState.range || { since: range.startDate, until: range.endDate };
    state.rangeMetaStatus = remoteState.cacheStatus || "fresh";
    state.rangeLoadError = "";
    state.lastAdsRange = state.rangeMetaRange;
    state.lastAdsSync = remoteState.syncedAt || state.lastAdsSync || new Date().toISOString();
    saveState();
    render();
    toast(remoteState.warning || `Panel actualizado del ${range.startDate} al ${range.endDate}`);
    return true;
  } catch (error) {
    state.rangeLoadError = formatRangeLoadError(error);
    if (!hasLoadedSelectedRange()) {
      state.rangeAds = [];
      state.rangeSpend = [];
      state.rangeMetaRange = null;
      state.rangeMetaStatus = "";
    } else {
      state.rangeMetaStatus = state.rangeMetaStatus || "cached";
    }
    await refreshCachedState();
    saveState();
    render();
    if (!isSalesViewActive() && !saleSaveInFlight) toast(state.rangeLoadError);
    return false;
  } finally {
    if (button) {
      button.textContent = "Sincronizar anuncios activos";
      button.disabled = false;
    }
    if (rangeButton) {
      rangeButton.textContent = "Actualizar rango";
      rangeButton.disabled = false;
    }
  }
}

function formatRangeLoadError(error) {
  const message = String(error?.message || "No se pudo actualizar el rango");
  if (/quota|cuota|limit|rate/i.test(message)) {
    return "Meta Ads no permitió actualizar este rango porque la cuota del API se agotó. Estoy mostrando el gasto real ya guardado para estas fechas cuando existe.";
  }
  return message;
}

async function refreshMetaSetup() {
  const button = document.getElementById("refreshMetaSetup");
  if (button) {
    button.disabled = true;
    button.textContent = "Revisando...";
  }
  try {
    await api("/api/meta/subscribe", { method: "POST" });
    await api("/api/meta/coexistence/sync", { method: "POST", body: JSON.stringify({}) });
    remoteConfig = {};
    remoteCoexistenceSetup = null;
    await syncFromServer();
    render();
    toast("Meta revisado, webhooks suscritos y COEX sincronizado");
  } catch (error) {
    toast(error.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "Revisar Meta";
    }
  }
}

function normalizePhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `52${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `52${digits.slice(1)}`;
  if (digits.length >= 13 && digits.startsWith("521")) return `52${digits.slice(3)}`;
  return digits;
}

function parseMoney(value) {
  const cleaned = String(value || "").replace(/[$,\s]/g, "");
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeAdId(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const numeric = text.match(/(?:ad[_\s-]?id|source[_\s-]?id)?\D*(\d{8,})/i);
  if (numeric) return numeric[1];
  return text.replace(/^ad[_\s-]?id[:\s-]*/i, "").trim();
}

function isPhoneUsedAsAdId(adIdValue, phoneValue) {
  const adId = normalizeAdId(adIdValue);
  const phone = normalizePhone(phoneValue);
  if (!adId || !phone) return false;
  return adId === phone || normalizePhone(adId) === phone;
}

function getSaleProducts(sale) {
  if (Array.isArray(sale.products) && sale.products.length) return sale.products;
  if (sale.product) return [sale.product];
  return [];
}

function adKey(record) {
  return record.adId?.trim() || `${record.campaign || "Sin campaña"}::${record.ad || "Sin anuncio"}`;
}

function findLeadForSale(sale) {
  return findLeadForPhone(sale.phone);
}

function findAdById(adIdValue) {
  const adId = normalizeAdId(adIdValue);
  if (!adId) return null;
  return (
    (state.rangeAds || []).find((ad) => normalizeAdId(ad.id) === adId || normalizeAdId(ad.adId) === adId) ||
    (state.rangeSpend || []).find((spend) => normalizeAdId(spend.adId) === adId) ||
    (state.ads || []).find((ad) => normalizeAdId(ad.id) === adId || normalizeAdId(ad.adId) === adId) ||
    (state.spend || []).find((spend) => normalizeAdId(spend.adId) === adId) ||
    null
  );
}

function findMetaAdById(adIdValue) {
  const adId = normalizeAdId(adIdValue);
  if (!adId) return null;
  return (
    (state.rangeAds || []).find((ad) => normalizeAdId(ad.id) === adId || normalizeAdId(ad.adId) === adId) ||
    (state.ads || []).find((ad) => normalizeAdId(ad.id) === adId || normalizeAdId(ad.adId) === adId) ||
    null
  );
}

function adName(record) {
  return record?.name || record?.ad || "";
}

function performanceIdentity(row) {
  const metaAd = findMetaAdById(row.adId);
  const ad = metaAd?.name || row.name || row.ad || row.adId || "Sin anuncio";
  const campaign = metaAd?.campaign || row.campaign || "Sin campaña";
  return { ad, campaign };
}

function ensureDateFilters() {
  state.filters = state.filters || {};
  state.filters.startDate = state.filters.startDate || today();
  state.filters.endDate = state.filters.endDate || state.filters.startDate;
  try {
    const normalized = normalizeSelectedRange(state.filters.startDate, state.filters.endDate);
    state.filters.startDate = normalized.startDate;
    state.filters.endDate = normalized.endDate;
    if (normalized.clamped && !state.rangeNotice) {
      state.rangeNotice = "Ajusté el rango hasta hoy porque Meta Ads no entrega gasto futuro.";
    }
  } catch {
    state.filters.startDate = today();
    state.filters.endDate = today();
    state.rangeNotice = "Restablecí el rango a hoy porque las fechas guardadas no eran válidas.";
  }
}

function getSelectedRange() {
  ensureDateFilters();
  return {
    startDate: state.filters.startDate,
    endDate: state.filters.endDate,
  };
}

function normalizeSelectedRange(startDate, endDate) {
  const maxDate = today();
  let normalizedStart = String(startDate || "").slice(0, 10);
  let normalizedEnd = String(endDate || "").slice(0, 10);
  if (!normalizedStart || !normalizedEnd) throw new Error("Selecciona fecha de inicio y fecha fin");
  let clamped = false;
  if (normalizedStart > maxDate) {
    normalizedStart = maxDate;
    clamped = true;
  }
  if (normalizedEnd > maxDate) {
    normalizedEnd = maxDate;
    clamped = true;
  }
  if (normalizedStart > normalizedEnd) throw new Error("La fecha de inicio no puede ser mayor que la fecha fin");
  return { startDate: normalizedStart, endDate: normalizedEnd, clamped };
}

function setSelectedRange(startDate, endDate) {
  const normalized = normalizeSelectedRange(startDate, endDate);
  const previous = getSelectedRange();
  state.filters = { ...(state.filters || {}), startDate: normalized.startDate, endDate: normalized.endDate };
  state.rangeNotice = normalized.clamped
    ? "Ajusté el rango hasta hoy porque Meta Ads no entrega gasto futuro."
    : "";
  if (previous.startDate !== normalized.startDate || previous.endDate !== normalized.endDate) {
    state.rangeLoadError = "";
  }
  saveState();
  return normalized;
}

function isDateInSelectedRange(dateValue) {
  const date = String(dateValue || "");
  if (!date) return false;
  const { startDate, endDate } = getSelectedRange();
  return date >= startDate && date <= endDate;
}

function rangesOverlap(startDate, endDate) {
  const selected = getSelectedRange();
  const start = startDate || endDate || selected.startDate;
  const end = endDate || startDate || selected.endDate;
  return start <= selected.endDate && end >= selected.startDate;
}

function spendMatchesSelectedRange(spend) {
  if (spend.rangeStart || spend.rangeEnd) return rangesOverlap(spend.rangeStart, spend.rangeEnd);
  return isDateInSelectedRange(spend.date);
}

function getFilteredSales() {
  return (state.sales || []).filter((sale) => isDateInSelectedRange(sale.date));
}

function hasLoadedSelectedRange() {
  const range = getSelectedRange();
  return state.rangeMetaRange?.since === range.startDate && state.rangeMetaRange?.until === range.endDate;
}

function hasRecentLoadedSelectedRange(maxAgeMs = 2 * 60 * 1000) {
  if (!hasLoadedSelectedRange()) return false;
  const syncedAt = Date.parse(String(state.lastAdsSync || ""));
  return Number.isFinite(syncedAt) && Date.now() - syncedAt < maxAgeMs;
}

function hasSyncedSelectedRange() {
  const range = getSelectedRange();
  return state.lastAdsRange?.since === range.startDate && state.lastAdsRange?.until === range.endDate;
}

function dashboardAds() {
  if (hasLoadedSelectedRange()) return state.rangeAds || [];
  return hasSyncedSelectedRange() ? state.ads || [] : [];
}

function isDailyMetaSpend(spend) {
  if (spend.source !== "meta") return false;
  const start = String(spend.rangeStart || spend.date || "");
  const end = String(spend.rangeEnd || spend.date || start);
  return Boolean(start && end && start === end);
}

function cachedDailyMetaSpendForSelectedRange() {
  return (state.spend || []).filter(isDailyMetaSpend).filter(spendMatchesSelectedRange);
}

function shouldUseCachedSpendMessages() {
  return !hasLoadedSelectedRange() && !hasSyncedSelectedRange();
}

function dashboardSpend() {
  const manualSpend = (state.spend || []).filter((spend) => spend.source !== "meta");
  if (hasLoadedSelectedRange()) return [...(state.rangeSpend || []), ...manualSpend];
  if (hasSyncedSelectedRange()) return state.spend || [];
  return [...cachedDailyMetaSpendForSelectedRange(), ...manualSpend];
}

function getSaleAttribution(sale) {
  const saleAdIdInput = sale.adId || sale.ad_id || sale.metaAdId;
  const saleAdId = isPhoneUsedAsAdId(saleAdIdInput, sale.phone) ? "" : normalizeAdId(saleAdIdInput);
  if (saleAdId) {
    const matchedAd = findAdById(saleAdId);
    const metaAd = findMetaAdById(saleAdId) || matchedAd;
    return {
      source: sale.attributionSource || "manual_ad_id",
      campaign: metaAd?.campaign || sale.campaign || (String(sale.attributionSource || "").startsWith("manual") ? "ID manual" : "Sin campaña"),
      campaignId: metaAd?.campaignId || sale.campaignId || "",
      adset: metaAd?.adset || sale.adset || "",
      ad: adName(metaAd) || sale.ad || `Anuncio ${saleAdId}`,
      adId: saleAdId,
    };
  }
  return findKnownAttributionForSale(sale);
}

// Keep the full attribution rules without scanning every lead for each visible chat.
let leadIndex;
function findLeadForPhone(phoneValue) {
  if (leadIndex?.source !== state.leads || leadIndex.size !== state.leads.length) {
    const phones = new Map();
    for (const lead of state.leads) {
      const key = normalizePhone(lead.phone);
      if (!phones.has(key)) phones.set(key, []);
      phones.get(key).push(lead);
    }
    leadIndex = { source:state.leads, size:state.leads.length, phones };
  }
  return (leadIndex.phones.get(normalizePhone(phoneValue)) || [])
    .sort((a, b) => Number(Boolean(extractStoredAttribution(b, "lead")?.adId)) - Number(Boolean(extractStoredAttribution(a, "lead")?.adId)) || new Date(b.date) - new Date(a.date))[0];
}

function extractStoredAttribution(record, source = "stored") {
  if (!record) return null;
  const adIdInput = record.adId || record.ad_id || record.metaAdId;
  const recordPhone = record.phone || record.contactId || record.id || record.from || "";
  const adId = isPhoneUsedAsAdId(adIdInput, recordPhone) ? "" : normalizeAdId(adIdInput);
  const hasAttribution = Boolean(
    adId ||
      record.ad ||
      record.campaign ||
      record.adset ||
      record.campaignId ||
      record.ctwaClid ||
      record.sourceUrl,
  );
  if (!hasAttribution) return null;
  const matchedAd = findAdById(adId);
  const metaAd = findMetaAdById(adId) || matchedAd;
  return {
    source: record.attributionSource || source,
    campaign: metaAd?.campaign || record.campaign || "",
    campaignId: metaAd?.campaignId || record.campaignId || "",
    adset: metaAd?.adset || record.adset || "",
    ad: adName(metaAd) || record.ad || adId || "",
    adId,
    ctwaClid: record.ctwaClid || "",
    sourceUrl: record.sourceUrl || "",
  };
}

function findConversationBySale(sale) {
  const sourceConversationId = String(sale?.sourceConversationId || "");
  if (sourceConversationId) {
    const direct = (state.conversations || []).find((conversation) => conversation.id === sourceConversationId);
    if (direct) return direct;
  }
  const phone = normalizePhone(sale?.phone);
  if (!phone) return null;
  return [...(state.conversations || [])]
    .filter((conversation) => normalizePhone(conversation.phone || conversation.contactId) === phone)
    .sort((a, b) => new Date(b.lastAt || 0) - new Date(a.lastAt || 0))[0] || null;
}

function findMessageAttributionForConversation(conversation, phoneValue = "") {
  const phone = normalizePhone(phoneValue || conversation?.phone || conversation?.contactId);
  const conversationId = String(conversation?.id || "");
  return [...(state.messages || [])]
    .filter((message) => {
      if (conversationId) return message.conversationId === conversationId;
      return phone && [message.from, message.to].some((value) => normalizePhone(value) === phone);
    })
    .map((message) => extractStoredAttribution(message, "message_referral"))
    .filter(Boolean)
    .sort((a, b) => Number(Boolean(b.adId)) - Number(Boolean(a.adId)))[0] || null;
}

function findKnownAttributionForSale(sale) {
  const conversation = findConversationBySale(sale);
  const lead = findLeadForSale(sale);
  return preferredSaleAttribution(
    extractStoredAttribution(conversation, "conversation"),
    findMessageAttributionForConversation(conversation, sale?.phone),
    extractStoredAttribution(lead, "lead"),
  );
}

function applyKnownSaleAttribution(sale) {
  const attribution = findKnownAttributionForSale(sale);
  if (!attribution) {
    sale.attributionSource = sale.attributionSource || "missing_meta_referral";
    return sale;
  }
  sale.adId = attribution.adId || "";
  sale.ad = attribution.ad || "";
  sale.adset = attribution.adset || "";
  sale.campaign = attribution.campaign || "";
  sale.campaignId = attribution.campaignId || "";
  sale.ctwaClid = attribution.ctwaClid || "";
  sale.sourceUrl = attribution.sourceUrl || "";
  sale.attributionSource = attribution.attributionSource || attribution.source || "auto_sale_attribution";
  return sale;
}

function preferredSaleAttribution(...candidates) {
  return candidates.find(candidate => candidate?.adId) || candidates.find(Boolean) || null;
}

function getConversationAttribution(conversation) {
  return preferredSaleAttribution(
    extractStoredAttribution(conversation, "conversation"),
    findMessageAttributionForConversation(conversation),
    extractStoredAttribution(getConversationLead(conversation), "lead"),
  );
}

function conversationDueStatus(conversation) {
  if (!conversation?.followUpAt) return "";
  const due = String(conversation.followUpAt) <= today() && !conversation.followUpNotifiedAt;
  if (due) return "Vencido";
  return `Retro ${conversation.followUpAt}`;
}

function getPerformance() {
  const map = new Map();
  const liveAdKeys = new Set();
  const useCachedSpendMessages = shouldUseCachedSpendMessages();

  for (const ad of dashboardAds()) {
    const key = ad.id || `${ad.campaign || "Sin campaña"}::${ad.name || "Sin anuncio"}`;
    liveAdKeys.add(key);
    const metaMessages = Number(ad.messages || 0);
    map.set(key, {
      key,
      campaign: ad.campaign || "Sin campaña",
      campaignId: ad.campaignId || "",
      adset: ad.adset || "",
      adsetId: ad.adsetId || "",
      ad: ad.name || "Sin anuncio",
      adId: ad.id || "",
      status: ad.status || "",
      effectiveStatus: ad.effectiveStatus || ad.effective_status || "",
      leads: 0,
      trackedLeads: 0,
      messages: metaMessages,
      sales: 0,
      revenue: 0,
      spend: Number(ad.spend || 0),
      dailyBudget: Number(ad.dailyBudget || 0),
    });
  }

  for (const lead of (state.leads || []).filter((item) => isDateInSelectedRange(item.date))) {
    const key = adKey(lead);
    if (!map.has(key)) {
      map.set(key, {
        key,
        campaign: lead.campaign || "Sin campaña",
        campaignId: lead.campaignId || "",
        adset: lead.adset || "",
        adsetId: lead.adsetId || "",
        ad: lead.ad || "Sin anuncio",
        adId: lead.adId || "",
        status: lead.status || "",
        effectiveStatus: lead.effectiveStatus || "",
        leads: 0,
        trackedLeads: 0,
        messages: 0,
        sales: 0,
        revenue: 0,
        spend: 0,
        dailyBudget: 0,
      });
    }
    const row = map.get(key);
    row.leads += 1;
    row.trackedLeads += 1;
    row.messages = Math.max(Number(row.messages || 0), row.trackedLeads);
  }

  for (const spend of dashboardSpend().filter(spendMatchesSelectedRange)) {
    const key = adKey(spend);
    if (!map.has(key)) {
      map.set(key, {
        key,
        campaign: spend.campaign || "Sin campaña",
        campaignId: spend.campaignId || "",
        adset: spend.adset || "",
        adsetId: spend.adsetId || "",
        ad: spend.ad || "Sin anuncio",
        adId: spend.adId || "",
        status: spend.status || "",
        effectiveStatus: spend.effectiveStatus || "",
        leads: 0,
        trackedLeads: 0,
        messages: 0,
        sales: 0,
        revenue: 0,
        spend: 0,
        dailyBudget: 0,
      });
    }
    const row = map.get(key);
    row.spend = liveAdKeys.has(key)
      ? Math.max(Number(row.spend || 0), Number(spend.spend || 0))
      : Number(row.spend || 0) + Number(spend.spend || 0);
    if (useCachedSpendMessages && spend.source === "meta") {
      row.metaSpendMessages = Number(row.metaSpendMessages || 0) + Number(spend.messages || 0);
      row.messages = Math.max(Number(row.messages || 0), row.metaSpendMessages);
    }
    row.campaignId = row.campaignId || spend.campaignId || "";
    row.adset = row.adset || spend.adset || "";
    row.adsetId = row.adsetId || spend.adsetId || "";
    row.status = row.status || spend.status || "";
    row.effectiveStatus = row.effectiveStatus || spend.effectiveStatus || "";
    row.dailyBudget = Math.max(row.dailyBudget, Number(spend.dailyBudget || 0));
  }

  for (const sale of getFilteredSales()) {
    const attribution = getSaleAttribution(sale);
    if (!attribution) continue;
    const key = adKey(attribution);
    if (!map.has(key)) {
      map.set(key, {
        key,
        campaign: attribution.campaign || "Sin campaña",
        campaignId: attribution.campaignId || "",
        adset: attribution.adset || "",
        adsetId: attribution.adsetId || "",
        ad: attribution.ad || "Sin anuncio",
        adId: attribution.adId || "",
        status: attribution.status || "",
        effectiveStatus: attribution.effectiveStatus || "",
        leads: 0,
        trackedLeads: 0,
        messages: 0,
        sales: 0,
        revenue: 0,
        spend: 0,
        dailyBudget: 0,
      });
    }
    const row = map.get(key);
    row.sales += 1;
    row.revenue += Number(sale.amount || 0);
  }

  return [...map.values()].map((row) => {
    const cpa = row.sales > 0 ? row.spend / row.sales : 0;
    const roas = row.spend > 0 ? row.revenue / row.spend : 0;
    const costPerMessage = row.messages > 0 ? row.spend / row.messages : 0;
    const identity = performanceIdentity(row);
    return {
      ...row,
      ad: identity.ad,
      campaign: identity.campaign,
      cpa,
      roas,
      costPerMessage,
      recommendation: recommend(row, cpa, roas),
    };
  });
}

function recommend(row, cpa, roas) {
  const rules = state.rules;
  if (row.messages < Number(rules.minLeads)) return "hold";
  if (row.sales === 0 && row.spend > Number(rules.targetCpa)) return "pause";
  if (row.sales > 0 && (cpa > Number(rules.targetCpa) * 1.35 || roas < Number(rules.minRoas) * 0.65)) return "reduce";
  if (row.sales > 0 && cpa <= Number(rules.targetCpa) && roas >= Number(rules.minRoas)) return "scale";
  return "hold";
}

function recommendationLabel(value) {
  return {
    scale: "Subir",
    hold: "Mantener",
    reduce: "Bajar",
    pause: "Pausar",
  }[value];
}

function getScalePlan(row) {
  if (row.recommendation !== "scale") return null;
  return getBudgetPlan(row, "increase_budget");
}

function getBudgetPlan(row, action) {
  const currentBudget = Number(row.dailyBudget || 0);
  if (!currentBudget) {
    return {
      actionable: false,
      reason: row.campaignId ? "Revisa presupuesto de campaña en Meta" : "Sin presupuesto editable detectado",
    };
  }
  const step = Math.max(1, Math.round(currentBudget * SAFE_SCALE_RATE));
  const suggestedBudget = action === "decrease_budget" ? Math.max(1, currentBudget - step) : currentBudget + step;
  const difference = suggestedBudget - currentBudget;
  const percent = currentBudget ? Math.abs(difference / currentBudget) * 100 : 0;
  return {
    actionable: Boolean(row.adsetId),
    currentBudget,
    suggestedBudget,
    difference,
    percent,
    adsetId: row.adsetId || "",
    campaignId: row.campaignId || "",
  };
}

function adsManagerAdsetUrl(adsetId) {
  return `https://adsmanager.facebook.com/adsmanager/manage/adsets?selected_adset_ids=${encodeURIComponent(adsetId)}`;
}

function scalePlanCopy(row, plan) {
  return [
    `Escalar ${row.ad}`,
    `Conjunto: ${row.adset || "Sin conjunto"}`,
    `Presupuesto actual: ${money.format(plan.currentBudget)}/día`,
    `Siguiente paso seguro: ${money.format(plan.suggestedBudget)}/día (+${numberFormat.format(plan.percent)}%)`,
    "No cambiar audiencia ni creativo en este ajuste.",
  ].join("\n");
}

function renderRecommendationAction(row) {
  const badge = `<span class="badge ${row.recommendation}">${recommendationLabel(row.recommendation)}</span>`;
  const increasePlan = getBudgetPlan(row, "increase_budget");
  const decreasePlan = getBudgetPlan(row, "decrease_budget");
  const scalePlan = getScalePlan(row);
  if (!row.adsetId) {
    return `
      <div class="scale-action">
        ${badge}
        <small>Sin conjunto editable detectado</small>
      </div>
    `;
  }
  const isPaused = /paused/i.test(`${row.status} ${row.effectiveStatus}`);
  const statusAction = isPaused ? "activate" : "pause";
  const statusLabel = isPaused ? "Activar" : "Pausar";
  const statusClass = isPaused ? "secondary-button" : "danger-button";
  const copy = scalePlan ? scalePlanCopy(row, scalePlan) : "";
  return `
    <div class="scale-action">
      ${badge}
      ${increasePlan.actionable ? `<small>${money.format(increasePlan.currentBudget)}/día · paso ${numberFormat.format(increasePlan.percent)}%</small>` : `<small>${escapeHtml(increasePlan.reason)}</small>`}
      <details class="action-menu">
        <summary class="secondary-button compact action-menu-trigger">Acciones</summary>
        <div class="action-menu-panel">
          ${increasePlan.actionable ? `<button class="secondary-button compact" type="button" data-meta-adset-action="increase_budget" data-adset-id="${escapeHtml(row.adsetId)}" data-target-budget="${increasePlan.suggestedBudget}" data-current-budget="${increasePlan.currentBudget}" data-ad-name="${escapeHtml(row.ad)}">Subir</button>` : ""}
          ${decreasePlan.actionable ? `<button class="ghost-button compact" type="button" data-meta-adset-action="decrease_budget" data-adset-id="${escapeHtml(row.adsetId)}" data-target-budget="${decreasePlan.suggestedBudget}" data-current-budget="${decreasePlan.currentBudget}" data-ad-name="${escapeHtml(row.ad)}">Bajar</button>` : ""}
          <button class="${statusClass} compact" type="button" data-meta-adset-action="${statusAction}" data-adset-id="${escapeHtml(row.adsetId)}" data-ad-name="${escapeHtml(row.ad)}">${statusLabel}</button>
          <a class="secondary-button compact" href="${escapeHtml(adsManagerAdsetUrl(row.adsetId))}" target="_blank" rel="noopener noreferrer">Meta</a>
          ${copy ? `<button class="ghost-button compact" type="button" data-copy-scale-plan="${escapeHtml(copy)}">Copiar</button>` : ""}
        </div>
      </details>
    </div>
  `;
}

async function handleMetaAdsetAction(button) {
  const action = button.dataset.metaAdsetAction || "";
  const adsetId = button.dataset.adsetId || "";
  const adName = button.dataset.adName || "este conjunto";
  const targetBudget = Number(button.dataset.targetBudget || 0);
  const currentBudget = Number(button.dataset.currentBudget || 0);
  if (!adsetId) return;

  const prompt =
    action === "increase_budget"
      ? `¿Subir presupuesto de "${adName}" de ${money.format(currentBudget)} a ${money.format(targetBudget)}/día?`
      : action === "decrease_budget"
        ? `¿Bajar presupuesto de "${adName}" de ${money.format(currentBudget)} a ${money.format(targetBudget)}/día?`
        : action === "pause"
          ? `¿Pausar "${adName}"?`
          : `¿Activar "${adName}"?`;
  if (!confirm(`${prompt}\n\nEsto modifica Meta Ads en vivo.`)) return;

  const originalText = button.textContent;
  try {
    button.disabled = true;
    button.textContent = "Aplicando...";
    const result = await adsControlApi(`/api/adsets/${encodeURIComponent(adsetId)}`, {
      method: "POST",
      body: JSON.stringify({ action, targetBudget }),
    });
    applyMetaControlResult(result);
    saveState();
    render();
    toast(metaControlToast(result));
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

function applyMetaControlResult(result) {
  const adsetId = String(result?.adsetId || "");
  const after = result?.after || {};
  if (!adsetId) return;
  const patch = {
    adsetId,
    dailyBudget: Number(after.dailyBudget || 0),
    status: after.status || "",
    effectiveStatus: after.effectiveStatus || "",
  };
  const update = (row) => (row.adsetId === adsetId ? { ...row, ...patch } : row);
  state.rangeAds = (state.rangeAds || []).map(update);
  state.ads = (state.ads || []).map(update);
  state.rangeSpend = (state.rangeSpend || []).map(update);
  state.spend = (state.spend || []).map(update);
}

function metaControlToast(result) {
  const action = String(result?.action || "");
  const after = result?.after || {};
  if (action === "pause") return "Conjunto pausado en Meta";
  if (action === "activate") return "Conjunto activado en Meta";
  if (action === "increase_budget") return `Presupuesto subido a ${money.format(Number(after.dailyBudget || 0))}/día`;
  if (action === "decrease_budget") return `Presupuesto bajado a ${money.format(Number(after.dailyBudget || 0))}/día`;
  return "Cambio aplicado en Meta";
}

function getActiveView() {
  // A form opened directly from a chat may have no sidebar entry.
  const view = document.body.dataset.view;
  return view === "guestCrm" ? "crm" : view || "crm";
}

function renderActiveView(view = getActiveView()) {
  if (view === "dashboard") {
    renderRangeForm();
    renderMetrics();
    renderPerformance();
    renderRecentSales();
    return;
  }
  if (view === "crm") {
    if (accessRole !== "guest") renderCrm();
    return;
  }
  if (view === "sales") {
    renderAdIdOptions();
    renderSalesTable();
    return;
  }
  if (view === "leads") {
    renderLeadsTable();
    return;
  }
  if (view === "ads") {
    renderSpendTable();
    return;
  }
  if (view === "settings") { fillRules(); loadAdsFaqAdmin(); }
}



let faqEditorUploading = false;
const faqMediaPreviewCache = new Map();
function faqMediaMarkup(media, index, questionId, editable = false) {
  const path = escapeHtml(media.storagePath), caption = escapeHtml(media.caption || "");
  const player = media.type === "video"
    ? `<video controls preload="metadata" data-faq-media-path="${path}" aria-label="${escapeHtml(media.filename)}"></video>`
    : `<img data-faq-media-path="${path}" alt="${escapeHtml(media.filename)}">`;
  return `<div class="faq-media-card">${player}<small>${escapeHtml(media.filename)}</small>${editable ? `
    <label class="faq-field">Texto del archivo (opcional)<textarea rows="2" maxlength="1024" data-faq-entity="media" data-faq-id="${escapeHtml(questionId)}" data-faq-key="caption" data-faq-media-index="${index}">${caption}</textarea></label>
    <div class="faq-inline-actions">${faqAction("media-up","Subir archivo",questionId,index===0,index)}${faqAction("media-down","Bajar archivo",questionId,false,index)}${faqAction("media-remove","Quitar archivo",questionId,false,index)}</div>`
    : caption ? `<p>${caption}</p>` : ""}</div>`;
}
function hydrateFaqMedia() {
  document.querySelectorAll("[data-faq-media-path]").forEach(el => {
    const path = el.dataset.faqMediaPath;
    if (el.src) return;
    if (!faqMediaPreviewCache.has(path)) {
      faqMediaPreviewCache.set(path,apiBlob("/api/whatsapp/faq/media/file/"+encodeURIComponent(path)).then(blob=>URL.createObjectURL(blob)).catch(()=>null));
    }
    faqMediaPreviewCache.get(path).then(url => { if(url && el.isConnected) el.src=url; });
  });
}
async function uploadFaqFiles(questionId, files) {
  const question=faqEditorDraft?.questions.find(q=>q.id===questionId);
  if(!question || faqEditorUploading || faqEditorSaving)return;
  question.media ||= [];
  if(question.media.length+files.length>10){toast("Cada respuesta admite hasta 10 fotos o videos.");return;}
  faqRememberEdit();faqEditorUploading=true;updateFaqEditorStatus("Preparando archivos…");
  let completed=0,errorText="";
  try{
    for(const original of files){
      try{
        let file=original;
        const inferred=({jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",mp4:"video/mp4","3gp":"video/3gpp"})[file.name.split(".").pop().toLowerCase()];
        if(!file.type && inferred)file=new File([file],file.name,{type:inferred,lastModified:file.lastModified});
        if(!["image/jpeg","image/png","video/mp4","video/3gpp"].includes(file.type))throw new Error(file.name+": usa JPG, PNG, MP4 o 3GP.");
        const video=file.type.startsWith("video/");
        if(video && file.size>MEDIA_UPLOAD_LIMITS.video){
          const {prepareWhatsAppVideo}=await import("./video-tools.js?v=20261218-mute-1");
          file=await prepareWhatsAppVideo(file,{onProgress:text=>updateFaqEditorStatus(text)});
        }
        if(file.size>(video?MEDIA_UPLOAD_LIMITS.video:MEDIA_UPLOAD_LIMITS.image))throw new Error(file.name+": el archivo supera el tamaño permitido.");
        updateFaqEditorStatus("Subiendo "+(completed+1)+" de "+files.length+"…");
        let result;
        if(file.size>2*1024*1024){
          const {uploadInParts}=await import("./upload-tools.js?v=20261028-upload-1");
          const mapPath=path=>path.replace("/api/media/upload","/api/whatsapp/faq/media");
          result=await uploadInParts(file,{channel:"whatsapp",conversationId:"ads_faq_"+questionId,
            requestJson:(path,body)=>api(mapPath(path),{method:"POST",body:JSON.stringify({...body,questionId})}),
            requestForm:(path,form,options)=>apiForm(mapPath(path),form,options),onProgress:text=>updateFaqEditorStatus(text)});
        }else{
          const form=new FormData();form.set("questionId",questionId);form.set("file",file);
          result=await apiForm("/api/whatsapp/faq/media",form);
        }
        question.media.push({storagePath:result.storagePath,type:result.type,filename:result.filename,mimeType:result.mimeType,size:result.size,questionId,caption:""});
        completed++;
      }catch(error){errorText+=(errorText?" ":"")+error.message;}
    }
  }finally{
    faqEditorUploading=false;faqEditorEditKey="";
    if(completed)faqMarkDirty();
    renderFaqEditor();updateFaqEditorStatus((completed?completed+" archivo(s) listo(s). Guarda los cambios para usarlos. ":"")+errorText);
  }
}
document.addEventListener("change",event=>{
  const picker=event.target.closest?.("[data-faq-upload-question]");
  if(picker?.files?.length)uploadFaqFiles(picker.dataset.faqUploadQuestion,Array.from(picker.files));
});


let adsFaqAdminState = null;
let adsFaqAdminLoading = false;
let faqEditorDraft = null;
let faqEditorRevision = 0;
let faqEditorDirty = false;
let faqEditorSaving = false;
let faqEditorSelected = "";
let faqEditorUndo = [];
let faqEditorEditKey = "";
let faqClientPreview = "home";
let faqTreeQuestion = "";

function faqEditorCopy(value) { return structuredClone(value); }
function faqRememberEdit(key = "") {
  if (key && key === faqEditorEditKey) return;
  faqEditorUndo.push({ draft: faqEditorCopy(faqEditorDraft), selected: faqEditorSelected });
  if (faqEditorUndo.length > 30) faqEditorUndo.shift();
  faqEditorEditKey = key;
}
function faqMarkDirty() {
  faqEditorDirty = true;
  updateFaqEditorStatus();
  renderFaqClientPreview();
  renderFaqTree();
}
function updateFaqEditorStatus(message = "") {
  const el = document.getElementById("faqEditorStatus");
  if (el) el.textContent = message || (faqEditorDirty ? "Tienes cambios sin guardar. La vista previa ya muestra tu borrador." : "Estás viendo la versión guardada.");
  const save = document.getElementById("faqEditorSave");
  if (save) save.disabled = !faqEditorDirty || (faqEditorSaving || faqEditorUploading);
  const undo = document.getElementById("faqEditorUndo");
  if (undo) undo.disabled = !faqEditorUndo.length || (faqEditorSaving || faqEditorUploading);
  const fields = document.getElementById("faqEditorFields");
  if (fields) fields.disabled = (faqEditorSaving || faqEditorUploading);
}
function renderAdsFaqStatus() {
  if (!adsFaqAdminState) return;
  document.getElementById("adsFaqStatus").textContent = adsFaqAdminState.config.enabled
    ? "Activo: solo inicia con un mensaje nuevo que traiga una referencia de anuncio confirmada."
    : "Pausado: no inicia menús ni envía respuestas automáticas.";
  const button = document.getElementById("adsFaqToggle");
  button.textContent = adsFaqAdminState.config.enabled ? "Ⅱ Pausar menú automático" : "▶ Activar menú automático";
  button.disabled = false;
}
function receiveAdsFaqAdmin(result, replaceDraft = false) {
  adsFaqAdminState = result;
  renderAdsFaqStatus();
  if (!faqEditorDraft || replaceDraft) {
    faqEditorDraft = faqEditorCopy(result.content);
    faqEditorRevision = result.content.revision;
    faqEditorDirty = false;
    faqEditorUndo = [];
    faqEditorEditKey = "";
    if (!faqEditorDraft.categories.some(c => c.id === faqEditorSelected)) faqEditorSelected = faqEditorDraft.categories[0]?.id || "";
    faqClientPreview = "home";
    renderFaqEditor();
  }
}
async function loadAdsFaqAdmin(force = false) {
  if (accessRole !== "ads" || adsFaqAdminLoading || faqEditorUploading || faqEditorSaving || (adsFaqAdminState && !force)) return;
  if (faqEditorDirty) { toast("Guarda o descarta tu borrador antes de actualizar."); return; }
  const status = document.getElementById("adsFaqStatus");
  if (!serverAvailable || !status) return;
  adsFaqAdminLoading = true;
  try { receiveAdsFaqAdmin(await api("/api/whatsapp/faq"), true); }
  catch (error) { status.textContent = error.message || "No se pudo consultar el menú."; }
  finally { adsFaqAdminLoading = false; }
}
function faqField(label, value, max, entity, id, key, multiline = false) {
  const attrs = `data-faq-entity="${entity}" data-faq-id="${escapeHtml(id)}" data-faq-key="${key}" maxlength="${max}"`;
  return `<label class="faq-field">${escapeHtml(label)}${multiline
    ? `<textarea ${attrs} rows="${key === "answer" ? 4 : 3}">${escapeHtml(value)}</textarea>`
    : `<input ${attrs} value="${escapeHtml(value)}">`}<small>Hasta ${max} caracteres</small></label>`;
}
function faqAction(action, label, id = "", disabled = false, mediaIndex = -1) {
  return `<button class="secondary-button" type="button" data-faq-action="${action}" data-faq-id="${escapeHtml(id)}" data-faq-media-index="${mediaIndex}" ${disabled ? "disabled" : ""}>${escapeHtml(label)}</button>`;
}
function renderFaqEditor() {
  const root = document.getElementById("adsFaqEditor");
  if (!root || !faqEditorDraft || !adsFaqAdminState) return;
  const generalOpen = root.querySelector("[data-faq-general]")?.open;
  root.hidden = false;
  const draft = faqEditorDraft, category = draft.categories.find(c => c.id === faqEditorSelected);
  const sectionIndex = draft.categories.indexOf(category);
  const questions = draft.questions.filter(q => q.categoryId === faqEditorSelected);
  root.innerHTML = `
    <div class="faq-editor-toolbar">
      <button class="primary-button" type="button" id="faqEditorSave" data-faq-action="save">Guardar cambios</button>
      <button class="secondary-button" type="button" id="faqEditorUndo" data-faq-action="undo">Deshacer</button>
      ${faqAction("discard", "Descartar cambios")}
      ${adsFaqAdminState.previousContent ? faqAction("restore", "Recuperar versión anterior") : ""}
    </div>
    <p id="faqEditorStatus" class="faq-editor-status" role="status"></p>
    <fieldset id="faqEditorFields" class="faq-editor-fields">
      <details class="faq-general" data-faq-general ${generalOpen ? "open" : ""}>
        <summary>Editar bienvenida, botones y mensajes</summary>
        <div class="faq-general-grid">${adsFaqAdminState.messageFields.map(([key, label, max]) =>
          faqField(label, draft.messages[key], max, "message", "", key, max > 100)).join("")}</div>
      </details>
      <div class="faq-editor-layout">
        <nav class="faq-sections" aria-label="Árbol de preguntas automáticas" id="faqTree"></nav>
        <div class="faq-section-editor">
          ${category ? `
            <div class="faq-section-heading"><h3>Editar sección</h3><label class="faq-checkbox"><input type="checkbox" data-faq-entity="category" data-faq-id="${escapeHtml(category.id)}" data-faq-key="enabled" ${category.enabled ? "checked" : ""}>Mostrar sección</label></div>
            ${faqField("Nombre de la sección", category.title, 24, "category", category.id, "title")}
            ${faqField("Descripción de la sección", category.description, 72, "category", category.id, "description")}
            <div class="faq-inline-actions">
              ${faqAction("section-up", "Subir sección", category.id, sectionIndex <= 0)}
              ${faqAction("section-down", "Bajar sección", category.id, sectionIndex >= draft.categories.length - 1)}
              ${faqAction("delete-section", "Quitar sección", category.id)}
            </div>
            <div class="faq-section-heading"><h3>Preguntas (${questions.length})</h3>${faqAction("new-question", "+ Nueva pregunta", category.id, draft.questions.length >= 300)}</div>
            ${questions.map((q, index) => `<article class="faq-question-card ${q.id === faqTreeQuestion ? "is-selected" : ""}" tabindex="-1" data-faq-question-card="${escapeHtml(q.id)}">
              <div class="faq-section-heading"><strong>Pregunta ${index + 1}</strong><label class="faq-checkbox"><input type="checkbox" data-faq-entity="question" data-faq-id="${escapeHtml(q.id)}" data-faq-key="enabled" ${q.enabled ? "checked" : ""}>Mostrar pregunta</label></div>
              ${faqField("Texto de la pregunta en el menú", q.title, 24, "question", q.id, "title")}
              ${faqField("Pregunta completa", q.question, 120, "question", q.id, "question")}
              ${faqField("Respuesta automática", q.answer, 900, "question", q.id, "answer", true)}
              <div class="faq-media-section"><strong>Fotos y videos (${(q.media||[]).length}/10)</strong><p>Se enviarán después del texto, en este orden.</p>
                <label class="faq-field">Añadir fotos y videos<input type="file" multiple accept="image/jpeg,image/png,video/mp4,video/3gpp" data-faq-upload-question="${escapeHtml(q.id)}" ${(q.media||[]).length>=10?"disabled":""}></label>
                <div class="faq-media-grid">${(q.media||[]).map((m,i)=>faqMediaMarkup(m,i,q.id,true)).join("")}</div>
              </div>
              ${faqField("Descripción breve (opcional)", q.description, 72, "question", q.id, "description")}
              <label class="faq-field">Sección de la pregunta<select data-faq-entity="question" data-faq-id="${escapeHtml(q.id)}" data-faq-key="categoryId">${draft.categories.map(c => `<option value="${escapeHtml(c.id)}" ${c.id === q.categoryId ? "selected" : ""}>${escapeHtml(c.title)}</option>`).join("")}</select></label>
              <div class="faq-inline-actions">${faqAction("question-up", "Subir pregunta", q.id, index === 0)}${faqAction("question-down", "Bajar pregunta", q.id, index === questions.length - 1)}${faqAction("delete-question", "Quitar pregunta", q.id)}</div>
            </article>`).join("") || `<p class="faq-empty">Añade una pregunta para que esta sección aparezca en el menú del cliente.</p>`}
          ` : `<p class="faq-empty">Crea una sección para organizar tus preguntas.</p>`}
        </div>
        <aside class="faq-client-panel"><h3>Vista previa del cliente</h3><p>Prueba aquí tu borrador. No se envían mensajes.</p><div id="faqClientPreview"></div></aside>
      </div>
    </fieldset>`;
  updateFaqEditorStatus();
  renderFaqTree();
  renderFaqClientPreview();
  hydrateFaqMedia();
}
function renderFaqTree() {
  const el = document.getElementById("faqTree");
  if (!el || !faqEditorDraft) return;
  const open = new Set(Array.from(el.querySelectorAll("details[open]")).map(d => d.dataset.faqBranch));
  const d = faqEditorDraft;
  el.innerHTML = `<div class="faq-section-heading"><strong>Tu árbol de respuestas</strong>${faqAction("new-section", "+ Sección", "", d.categories.length >= 50)}</div>
    <p class="faq-tree-hint">Abre una rama y pulsa lo que quieras editar.</p>
    <button type="button" class="faq-tree-node faq-tree-root" data-faq-action="tree-welcome"><strong>Bienvenida</strong><small>Mensaje y botones iniciales</small></button>
    <ul class="faq-tree-branches">${d.categories.map(c => {
      const questions = d.questions.filter(q => q.categoryId === c.id);
      return `<li><details data-faq-branch="${escapeHtml(c.id)}" ${open.has(c.id) || c.id === faqEditorSelected ? "open" : ""}>
        <summary>${escapeHtml(c.title)}<small>${questions.length} preguntas${c.enabled ? "" : " · Oculta"}</small></summary>
        <button type="button" class="faq-tree-edit" data-faq-action="select-section" data-faq-id="${escapeHtml(c.id)}">Editar sección: ${escapeHtml(c.title)}</button>
        <ul>${questions.map(q => `<li><button type="button" class="faq-tree-node ${q.id === faqTreeQuestion ? "is-selected" : ""}" data-faq-action="tree-question" data-faq-id="${escapeHtml(q.id)}" aria-pressed="${q.id === faqTreeQuestion}"><strong>${escapeHtml(q.title)}</strong><small>${q.enabled ? "Respuesta escrita" : "Pregunta oculta"}${q.media?.length ? " · " + q.media.length + " archivos" : ""}</small><span class="faq-tree-answer">${escapeHtml(q.answer.slice(0,85))}${q.answer.length>85?"…":""}</span></button></li>`).join("")}</ul>
        ${faqAction("new-question", "+ Pregunta", c.id, d.questions.length >= 300)}
      </details></li>`;
    }).join("")}<li class="faq-tree-human"><button type="button" class="faq-tree-node" data-faq-action="tree-welcome"><strong>Hablar con un asesor</strong><small>Termina las respuestas de este chat</small></button></li></ul>`;
}
function renderFaqClientPreview() {
  const el = document.getElementById("faqClientPreview");
  if (!el || !faqEditorDraft) return;
  const d = faqEditorDraft, m = d.messages;
  const categories = d.categories.filter(c => c.enabled && d.questions.some(q => q.enabled && q.categoryId === c.id));
  const row = (text, action, description = "") => `<button type="button" class="faq-preview-option" data-faq-action="preview" data-faq-id="${escapeHtml(action)}"><strong>${escapeHtml(text)}</strong>${description ? `<small>${escapeHtml(description)}</small>` : ""}</button>`;
  let body = m.welcome, rows = "", label = m.rootButton, files = "";
  if (faqClientPreview === "human") { body = m.handoff; rows = row(m.backLabel, "home"); label = ""; }
  else if (faqClientPreview.startsWith("q:")) {
    const q = d.questions.find(q => "q:" + q.id === faqClientPreview && q.enabled && categories.some(c => c.id === q.categoryId));
    if (!q) { faqClientPreview = "home"; return renderFaqClientPreview(); }
    body = q.question + "\n\n" + q.answer; label = ""; files=(q.media||[]).map((media,index)=>faqMediaMarkup(media,index,q.id)).join("");
    rows = row(m.anotherLabel, "home") + row(m.humanLabel, "human");
  } else if (faqClientPreview.startsWith("cat:")) {
    const [, id, rawPage] = faqClientPreview.split(":");
    const c = categories.find(c => c.id === id);
    if (!c) { faqClientPreview = "home"; return renderFaqClientPreview(); }
    const questions = d.questions.filter(q => q.enabled && q.categoryId === id), size = questions.length <= 8 ? 8 : 6;
    const page = Math.max(0, Math.min(Math.ceil(questions.length / size) - 1, Number(rawPage) || 0));
    body = c.title + "\n" + m.questionPrompt; label = m.questionButton;
    rows = questions.slice(page * size, (page + 1) * size).map(q => row(q.title, "q:" + q.id, q.description)).join("");
    if (page > 0) rows += row(m.previousLabel, "cat:" + id + ":" + (page - 1));
    if ((page + 1) * size < questions.length) rows += row(m.moreLabel, "cat:" + id + ":" + (page + 1));
    rows += row(m.backLabel, "home") + row(m.humanLabel, "human");
  } else {
    const size = categories.length <= 9 ? 9 : 7, page = Math.max(0, Math.min(Math.ceil(categories.length / size) - 1, Number(faqClientPreview.split(":")[1]) || 0));
    rows = categories.slice(page * size, (page + 1) * size).map(c => row(c.title, "cat:" + c.id, c.description)).join("");
    if (page > 0) rows += row(m.previousLabel, "home:" + (page - 1));
    if ((page + 1) * size < categories.length) rows += row(m.moreLabel, "home:" + (page + 1));
    rows += row(m.humanLabel, "human");
  }
  el.innerHTML = `<div class="faq-chat-bubble">${escapeHtml(body)}</div>${files}${label ? `<div class="faq-preview-label">${escapeHtml(label)}</div>` : ""}<div class="faq-preview-options">${rows}</div>`;
  hydrateFaqMedia();
}
function faqMoveQuestion(id, direction) {
  const q = faqEditorDraft.questions.find(q => q.id === id);
  const siblings = faqEditorDraft.questions.filter(item => item.categoryId === q.categoryId);
  const index = siblings.indexOf(q), other = siblings[index + direction];
  if (!other) return false;
  const a = faqEditorDraft.questions.indexOf(q), b = faqEditorDraft.questions.indexOf(other);
  [faqEditorDraft.questions[a], faqEditorDraft.questions[b]] = [faqEditorDraft.questions[b], faqEditorDraft.questions[a]];
  return true;
}
async function saveFaqEditor() {
  if (!faqEditorDirty || faqEditorSaving || faqEditorUploading) return;
  faqEditorSaving = true; faqEditorEditKey = ""; updateFaqEditorStatus("Guardando cambios…");
  try {
    const result = await api("/api/whatsapp/faq", { method: "POST", body: JSON.stringify({ content: faqEditorDraft, expectedRevision: faqEditorRevision }) });
    receiveAdsFaqAdmin(result, true);
    updateFaqEditorStatus(result.config.enabled ? "Cambios guardados. Se usarán en las próximas respuestas automáticas." : "Cambios guardados. El menú sigue pausado hasta que pulses Activar.");
    toast("Menú guardado");
  } catch (error) { updateFaqEditorStatus(error.message || "No se pudo guardar. Tu borrador sigue en pantalla."); toast(error.message || "No se pudo guardar"); }
  finally { faqEditorSaving = false; updateFaqEditorStatus(document.getElementById("faqEditorStatus")?.textContent || ""); }
}
document.addEventListener("input", event => {
  const f = event.target.closest?.("[data-faq-entity]");
  if (!f || !faqEditorDraft || faqEditorSaving || faqEditorUploading || f.tagName === "SELECT" || f.type === "checkbox") return;
  const key = [f.dataset.faqEntity, f.dataset.faqId, f.dataset.faqKey, f.dataset.faqMediaIndex || ""].join(":");
  faqRememberEdit(key);
  const entity = f.dataset.faqEntity === "media" ? faqEditorDraft.questions.find(q=>q.id===f.dataset.faqId)?.media?.[Number(f.dataset.faqMediaIndex)] : f.dataset.faqEntity === "message" ? faqEditorDraft.messages
    : (f.dataset.faqEntity === "category" ? faqEditorDraft.categories : faqEditorDraft.questions).find(q => q.id === f.dataset.faqId);
  if (!entity) return;
  entity[f.dataset.faqKey] = f.value;
  faqMarkDirty();
});
document.addEventListener("focusout", event => { if (event.target.matches?.("[data-faq-entity]")) faqEditorEditKey = ""; });
document.addEventListener("change", event => {
  const f = event.target.closest?.("[data-faq-entity]");
  if (!f || !faqEditorDraft || faqEditorSaving || faqEditorUploading || (f.tagName !== "SELECT" && f.type !== "checkbox")) return;
  faqRememberEdit();
  const entity = (f.dataset.faqEntity === "category" ? faqEditorDraft.categories : faqEditorDraft.questions).find(q => q.id === f.dataset.faqId);
  if (!entity) return;
  entity[f.dataset.faqKey] = f.type === "checkbox" ? f.checked : f.value;
  if (f.dataset.faqKey === "categoryId") faqEditorSelected = f.value;
  faqMarkDirty(); renderFaqEditor();
});
document.addEventListener("click", async event => {
  const button = event.target.closest?.("[data-faq-action]");
  if (!button || !faqEditorDraft || faqEditorSaving || faqEditorUploading) return;
  const action = button.dataset.faqAction, id = button.dataset.faqId || "";
  if (action === "preview") { faqClientPreview = id; renderFaqClientPreview(); return; }
  if (action === "tree-welcome") {
    const general = document.querySelector("[data-faq-general]"); general.open = true;
    general.scrollIntoView({block:"start"}); general.querySelector("textarea,input")?.focus(); return;
  }
  if (action === "tree-question") {
    const q = faqEditorDraft.questions.find(q => q.id === id); if (!q) return;
    faqEditorSelected = q.categoryId; faqTreeQuestion = id; faqClientPreview = "q:" + id;
    renderFaqEditor();
    const card = document.querySelector('[data-faq-question-card="' + id + '"]');
    card?.scrollIntoView({block:"start"}); card?.focus({preventScroll:true}); return;
  }
  if (action === "select-section") { faqEditorSelected = id; faqTreeQuestion = ""; renderFaqEditor(); document.querySelector(".faq-section-editor")?.scrollIntoView({block:"start"}); return; }
  if (action === "save") return saveFaqEditor();
  if (action === "undo") {
    const old = faqEditorUndo.pop(); if (!old) return;
    faqEditorDraft = old.draft; faqEditorSelected = old.selected; faqEditorEditKey = ""; faqMarkDirty(); renderFaqEditor(); return;
  }
  if (action === "discard") {
    try {
      const result = await api("/api/whatsapp/faq");
      const previousDraft = { draft: faqEditorCopy(faqEditorDraft), selected: faqEditorSelected };
      receiveAdsFaqAdmin(result, true);
      faqEditorUndo.push(previousDraft); updateFaqEditorStatus("Cargamos la versión guardada. Puedes deshacer para recuperar tu borrador.");
    } catch (error) { toast(error.message || "No se pudo cargar"); }
    return;
  }
  faqRememberEdit();
  if (action.startsWith("media-")) {
    const q=faqEditorDraft.questions.find(q=>q.id===id),index=Number(button.dataset.faqMediaIndex);
    if(!q?.media?.[index])return;
    if(action==="media-remove")q.media.splice(index,1);
    else {const next=index+(action==="media-up"?-1:1);if(next<0||next>=q.media.length)return;[q.media[index],q.media[next]]=[q.media[next],q.media[index]];}
  } else if (action === "restore") {
    if (!adsFaqAdminState.previousContent) return;
    faqEditorDraft = faqEditorCopy(adsFaqAdminState.previousContent);
    faqEditorSelected = faqEditorDraft.categories[0]?.id || "";
  } else if (action === "new-section") {
    if (faqEditorDraft.categories.length >= 50) return;
    const c = { id: "sec_" + crypto.randomUUID().replaceAll("-", ""), title: "Nueva sección", description: "", enabled: true };
    faqEditorDraft.categories.push(c); faqEditorSelected = c.id;
  } else if (action === "delete-section") {
    faqEditorDraft.categories = faqEditorDraft.categories.filter(c => c.id !== id);
    faqEditorDraft.questions = faqEditorDraft.questions.filter(q => q.categoryId !== id);
    faqEditorSelected = faqEditorDraft.categories[0]?.id || "";
  } else if (action === "section-up" || action === "section-down") {
    const i = faqEditorDraft.categories.findIndex(c => c.id === id), j = i + (action === "section-up" ? -1 : 1);
    if (j < 0 || j >= faqEditorDraft.categories.length) return;
    [faqEditorDraft.categories[i], faqEditorDraft.categories[j]] = [faqEditorDraft.categories[j], faqEditorDraft.categories[i]];
  } else if (action === "new-question") {
    if (faqEditorDraft.questions.length >= 300) return;
    faqEditorDraft.questions.push({ id: "q_" + crypto.randomUUID().replaceAll("-", ""), categoryId: id, title: "Nueva pregunta", question: "Nueva pregunta", description: "", answer: "", enabled: true, media: [] });
  } else if (action === "delete-question") faqEditorDraft.questions = faqEditorDraft.questions.filter(q => q.id !== id);
  else if (action === "question-up" || action === "question-down") faqMoveQuestion(id, action === "question-up" ? -1 : 1);
  else return;
  faqEditorEditKey = ""; faqMarkDirty(); renderFaqEditor();
});
document.getElementById("adsFaqRefresh").addEventListener("click", () => loadAdsFaqAdmin(true));
document.getElementById("adsFaqToggle").addEventListener("click", async event => {
  if (!adsFaqAdminState || adsFaqAdminLoading || faqEditorSaving || faqEditorUploading) return;
  event.target.disabled = true;
  try {
    const result = await api("/api/whatsapp/faq", { method: "POST", body: JSON.stringify({ enabled: !adsFaqAdminState.config.enabled }) });
    receiveAdsFaqAdmin(result, !faqEditorDirty); toast("Estado del menú actualizado");
  } catch (error) { toast(error.message || "No se pudo cambiar el menú"); event.target.disabled = false; }
});


function render() {
  applyRoleAccess();
  renderActiveView();
  applyRoleAccess();
}

function renderRangeForm() {
  const form = document.getElementById("dashboardRangeForm");
  if (!form) return;
  const range = getSelectedRange();
  const maxDate = today();
  form.elements.startDate.max = maxDate;
  form.elements.endDate.max = maxDate;
  if (document.activeElement !== form.elements.startDate) form.elements.startDate.value = range.startDate;
  if (document.activeElement !== form.elements.endDate) form.elements.endDate.value = range.endDate;
  const status = document.getElementById("dashboardRangeStatus");
  if (status) {
    const loaded = hasLoadedSelectedRange();
    const cachedRows = cachedDailyMetaSpendForSelectedRange();
    const rangeText = `${range.startDate} a ${range.endDate}`;
    const notice = state.rangeNotice ? `${state.rangeNotice} ` : "";
    if (loaded) {
      const source = state.rangeMetaStatus && state.rangeMetaStatus !== "fresh" ? "guardados previamente" : "actualizados";
      status.textContent = `${notice}Mostrando datos de Meta Ads ${source} del ${rangeText}.`;
    } else if (state.rangeLoadError) {
      const fallback = cachedRows.length
        ? ` Mostrando ${cachedRows.length} registros diarios guardados en Supabase para las fechas disponibles.`
        : " No hay gasto guardado para ese rango todavía.";
      status.textContent = `${notice}${state.rangeLoadError}${fallback} Rango seleccionado: ${rangeText}.`;
    } else if (cachedRows.length) {
      status.textContent = `${notice}Mostrando gasto de Meta Ads guardado en Supabase para ${rangeText}. Presiona Actualizar rango para refrescar desde Meta.`;
    } else {
      status.textContent = `${notice}Rango seleccionado: ${rangeText}. Presiona Actualizar rango para traer gasto y mensajes de Meta Ads.`;
    }
  }
}

function renderAdIdOptions() {
  const datalist = document.getElementById("adIdOptions");
  if (!datalist) return;
  const seen = new Set();
  const rows = [];
  for (const ad of [...(state.rangeAds || []), ...(state.ads || [])]) {
    const id = normalizeAdId(ad.id || ad.adId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, label: `${ad.name || ad.ad || "Sin anuncio"} / ${ad.campaign || "Sin campaña"}` });
  }
  datalist.innerHTML = rows.map((row) => `<option value="${escapeHtml(row.id)}">${escapeHtml(row.label)}</option>`).join("");
}

function renderMetrics() {
  const performance = getPerformance();
  const filteredSales = getFilteredSales();
  const spend = performance.reduce((sum, item) => sum + item.spend, 0);
  const messages = performance.reduce((sum, item) => sum + Number(item.messages || 0), 0);
  const revenue = filteredSales.reduce((sum, sale) => sum + Number(sale.amount || 0), 0);
  const sales = filteredSales.length;
  const cpa = sales ? spend / sales : 0;
  const roas = spend ? revenue / spend : 0;
  const costPerMessage = messages ? spend / messages : 0;
  document.getElementById("metricSpend").textContent = money.format(spend);
  document.getElementById("metricRevenue").textContent = money.format(revenue);
  document.getElementById("metricMessages").textContent = numberFormat.format(messages);
  document.getElementById("metricCostPerMessage").textContent = money.format(costPerMessage);
  document.getElementById("metricRoas").textContent = `${numberFormat.format(roas)}x`;
  document.getElementById("metricCpa").textContent = money.format(cpa);
}

function renderPerformance() {
  const tbody = document.getElementById("adsPerformanceTable");
  const filter = document.getElementById("statusFilter").value;
  const rows = getPerformance()
    .filter((row) => filter === "all" || row.recommendation === filter)
    .sort((a, b) => b.revenue - a.revenue || b.spend - a.spend);

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty">Todavía no hay datos suficientes.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td class="identity-cell" title="${escapeHtml(row.ad)}"><span class="identity-text">${escapeHtml(row.ad)}</span></td>
          <td class="identity-cell" title="${escapeHtml(row.campaign)}"><span class="identity-text">${escapeHtml(row.campaign)}</span></td>
          <td>${money.format(row.spend)}</td>
          <td>${numberFormat.format(row.messages || 0)}</td>
          <td>${row.sales}</td>
          <td>${money.format(row.revenue)}</td>
          <td>${row.messages ? money.format(row.costPerMessage) : "Sin mensajes"}</td>
          <td>${row.sales ? money.format(row.cpa) : "Sin ventas"}</td>
          <td>${row.spend ? `${numberFormat.format(row.roas)}x` : "0.00x"}</td>
          <td>${renderRecommendationAction(row)}</td>
        </tr>
      `,
    )
    .join("");
}

function renderRecentSales() {
  const container = document.getElementById("recentSales");
  const rows = [...getFilteredSales()].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 6);
  if (!rows.length) {
    container.innerHTML = `<div class="empty">No hay ventas registradas en este rango.</div>`;
    return;
  }

  container.innerHTML = rows
    .map((sale) => {
      const attribution = getSaleAttribution(sale);
      return `
        <div class="activity-item">
          <strong>${escapeHtml(getSaleProducts(sale).join(", "))} · ${money.format(Number(sale.amount || 0))}</strong>
          <span>${escapeHtml(sale.phone)} · ${attribution ? escapeHtml(attribution.ad) : "Sin atribución"}</span>
        </div>
      `;
    })
    .join("");
}

function renderSalesTable() {
  const tbody = document.getElementById("salesTable");
  if (!state.sales.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty">Registra la primera venta para empezar.</td></tr>`;
    return;
  }

  tbody.innerHTML = [...state.sales]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .map((sale) => {
      const attribution = getSaleAttribution(sale);
      const saleAdId = normalizeAdId(sale.adId);
      const attributionText = attribution
        ? `${escapeHtml(attribution.ad)} / ${escapeHtml(attribution.campaign)}`
        : sale.attributionSource === "missing_meta_referral"
          ? "Meta no envió origen"
          : "Sin coincidencia";
      return `
        <tr>
          <td>${escapeHtml(sale.date)}</td>
          <td>${escapeHtml(sale.phone)}</td>
          <td>${escapeHtml(getSaleProducts(sale).join(", "))}</td>
          <td>${money.format(Number(sale.amount || 0))}</td>
          <td>${saleAdId ? escapeHtml(saleAdId) : "Sin ID"}</td>
          <td>${attributionText}</td>
          <td>
            <div class="table-actions">
              <button class="secondary-button compact" data-edit-sale-ad="${escapeHtml(sale.id)}" type="button">Editar ID</button>
              <button class="danger-button compact" data-delete="sales" data-id="${escapeHtml(sale.id)}" type="button">Eliminar</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderLeadsTable() {
  const tbody = document.getElementById("leadsTable");
  if (!state.leads.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty">Aquí aparecerán contactos con número cuando el webhook de WhatsApp entregue mensajes reales con referencia del anuncio.</td></tr>`;
    return;
  }

  const sortedLeads = [...state.leads].sort((a, b) => new Date(b.date) - new Date(a.date));
  const visibleLeads = sortedLeads.slice(0, 500);
  tbody.innerHTML = visibleLeads
    .map(
      (lead) => `
        <tr>
          <td>${escapeHtml(lead.date)}</td>
          <td>${escapeHtml(lead.phone)}</td>
          <td>${escapeHtml(lead.campaign)}</td>
          <td>${escapeHtml(lead.ad)}</td>
          <td>${escapeHtml(lead.adId || "")}</td>
          <td><button class="danger-button" data-delete="leads" data-id="${escapeHtml(lead.id)}" type="button">Eliminar</button></td>
        </tr>
      `,
    )
    .join("") + (sortedLeads.length > visibleLeads.length
      ? `<tr><td colspan="6" class="empty">Mostrando los 500 contactos más recientes de ${numberFormat.format(sortedLeads.length)}.</td></tr>`
      : "");
}

function renderSpendTable() {
  const tbody = document.getElementById("spendTable");
  if (!state.spend.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty">Los anuncios activos aparecerán aquí cuando conectemos Meta Ads API.</td></tr>`;
    return;
  }

  tbody.innerHTML = [...state.spend]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .map(
      (spend) => `
        <tr>
          <td>${escapeHtml(spend.date)}</td>
          <td>${escapeHtml(spend.campaign)}</td>
          <td>${escapeHtml(spend.ad)}</td>
          <td>${escapeHtml(spend.adId || "")}</td>
          <td>${money.format(Number(spend.spend || 0))}</td>
          <td>${spend.dailyBudget ? money.format(Number(spend.dailyBudget || 0)) : ""}</td>
          <td>${spend.source === "meta" ? '<span title="Historial protegido de Meta Ads">Meta Ads</span>' :
            `<button class="danger-button" data-delete="spend" data-id="${escapeHtml(spend.id)}" type="button">Eliminar</button>`}</td>
        </tr>
      `,
    )
    .join("");
}

function fillRules() {
  const form = document.getElementById("rulesForm");
  form.elements.targetCpa.value = state.rules.targetCpa;
  form.elements.minRoas.value = state.rules.minRoas;
  form.elements.minLeads.value = state.rules.minLeads;
}

function setView(view, reviewChat) {
  if (view !== "crm") inboxSearch.leave();
  if (view !== "crm") shippingPanel?.close();
  if (view !== "crm" || accessRole === "guest") {
    window.crmSeguimiento?.reset();
    window.crmFicha59?.reset();
  }
  sidebar.close();
  const guest = accessRole === "guest";
  if (!isViewAllowed(view)) view = guest ? "reviews" : "crm";
  if (view !== "crm" || guest) { window.crmStages?.closePreview(); window.crmTeam?.leave(); chatComposer.leave(); threadMedia.leave(); messageTools.close(); messageActions.leave(); }
  const screen = guest && view === "crm" ? "guestCrm" : view;
  document.body.dataset.view = screen;
  if (guest) sessionStorage.setItem(GUEST_VIEW_KEY, view);
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  document.querySelectorAll(".view").forEach((section) => {
    section.classList.toggle("active", section.id === `${screen}View`);
  });
  document.getElementById("viewTitle").textContent = {
    dashboard: "Panel",
    crm: "CRM",
    sales: "Ventas",
    reviews: "Confirmaciones",
    leads: "Leads",
    ads: "Anuncios",
    settings: "Datos",
  }[view];
  if (view !== "reviews") paymentReviews.leave();
  else if (reviewChat) paymentReviews.fromChat(reviewChat);
  else paymentReviews.open();
  if (!guest && view === "crm" && serverAvailable) {
    window.crmStages?.refresh();
    startTeam();
    inboxSync.wake();
    if (activeConversationId) loadConversationMessages(activeConversationId, { force:true, silent:true });
  }
  renderActiveView(view);
}

function applyRoleAccess() {
  const guest = accessRole === "guest";
  const limited = guest || isSalesRole();
  document.body.dataset.role = accessRole || "unknown";
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.hidden = !isViewAllowed(button.dataset.view);
  });
  document.getElementById("exportJson").hidden = limited;
  document.querySelector("[data-crm-export]").hidden = limited;
  document.getElementById("clearDemoData").hidden = limited;
  document.querySelector(".topbar [data-open-sale]").hidden = guest;
  document.querySelector(".sidebar .sync-chip").hidden = guest;
  document.getElementById("roleBadge").textContent = guest ? "Usuario normal" : isSalesRole() ? "Ventas + CRM" : "Ads";
  if (!isViewAllowed(getActiveView())) setView(guest ? "reviews" : "crm");
}

function getChannelLabel(channel) {
  return {
    whatsapp: "WhatsApp",
    messenger: "Messenger",
    instagram: "Instagram",
  }[channel] || channel;
}


function crmIcon(name) {
  const paths = {
    shipping: '<path d="M2 17V5a1 1 0 0 1 1-1h11v13H8M2 17h2m10-9h4l4 5v4h-2m-4 0h-2M18 8v5h4"/><circle cx="6" cy="17" r="2.3"/><circle cx="18" cy="17" r="2.3"/>',
    ficha: '<path d="M7 4H4v17h16V4h-3M9 2h6v5H9zM8 11h8m-8 4h6"/>',
    team: '<circle cx="9" cy="8" r="4"/><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M16 4a4 4 0 0 1 0 8m2 2a5 5 0 0 1 4 5v2"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.4"/>',
    preview: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4-4L7 21"/>',
    purchase: '<path d="m3 6 3-3h12l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6h18M8 10a4 4 0 0 0 8 0"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
    more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
    sale: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 7h6M9 11h6M9 15h3"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 22v-2a8 8 0 0 1 16 0v2"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    checks: '<path d="m2 12 5 5L18 6M12 16l2 2L24 7"/>',
    channel: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2v-8.5A8.5 8.5 0 0 1 10.5 5H13a8 8 0 0 1 8 6.5Z"/><path d="M7 10h9M7 14h6"/>',
  };
  return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.channel}</svg>`;
}

function formatChatListTime(value) {
  const date = new Date(value || "");
  if (!Number.isFinite(date.getTime())) return "";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? "Ayer" : date.toLocaleDateString("es-MX", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

function chatPreviewText(value) {
  return String(value || "").replace(/\[(image|video|audio|document|sticker|archivo)\]/gi, (_,type) => ({image:"Foto",video:"Video",audio:"Audio",document:"Documento",sticker:"Sticker",archivo:"Archivo"})[type.toLowerCase()]);
}

function updateCrmPanels() {
  const shell = document.querySelector(".crm-shell");
  shell.classList.toggle("contact-info-open", crmContactInfoOpen);
  shell.classList.toggle("thread-open", crmMobileThreadOpen);
  document.getElementById("crmContactPanel").hidden = !crmContactInfoOpen;
  document.querySelectorAll("[data-toggle-contact-info]").forEach(button => button.setAttribute("aria-expanded", String(crmContactInfoOpen)));
}

function highlightThreadSearch(scrollToMatch = true) {
  const query = document.getElementById("threadSearch").value.trim().toLocaleLowerCase("es-MX");
  const bubbles = [...document.querySelectorAll("#messageThread .message-bubble")];
  const matches = bubbles.filter(bubble => {
    const match = Boolean(query && bubble.textContent.toLocaleLowerCase("es-MX").includes(query));
    bubble.classList.toggle("is-search-match", match);
    return match;
  });
  document.getElementById("threadSearchCount").textContent = query ? `${matches.length} coincidencias` : "";
  if (scrollToMatch && matches.length) {
    document.getElementById("messageThread").dataset.followBottom = "false";
    matches[0].scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
}

function getConversationDisplayName(conversation) {
  return conversation?.customName || conversation?.whatsappContactName || conversation?.name || conversation?.phone || conversation?.contactId || "";
}

const avatarPath = /^\/api\/media\/avatar\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const profilePath = /^\/api\/media\/profile\/[^/]+$/;
const avatarColors = [
  ["#cdeee5", "#016452"], ["#d9e9ff", "#27579c"], ["#f9e2cd", "#924816"],
  ["#e9dffc", "#694198"], ["#f8dfe8", "#9c395b"], ["#dfeac9", "#4c641c"],
];

function avatarPhone(value) {
  const raw = String(value ?? "").trim();
  if (!/^\+?[\d() .-]+$/.test(raw)) return "";
  const digits = raw.replace(/\D/g, "");
  return /^521\d{10}$/.test(digits) || digits.length === 10 ? normalizePhone(digits) : digits;
}

// Use only this contact's profile. Never infer a portrait from messages or ads.
function conversationAvatarSources(chat) {
  if (avatarPath.test(chat.crmAvatarUrl)) return [chat.crmAvatarUrl];
  const sources = new Set();
  const profiles = [chat, chat.profile];
  for (const contact of [chat.contact, chat.whatsappContact]) {
    if (!contact) continue;
    const id = contact.wa_id || contact.phone_number || contact.contact_phone_number || contact.phone || contact.id;
    if (chat.channel === "whatsapp") {
      const expected = avatarPhone(chat.contactId || chat.phone);
      if (!expected || avatarPhone(id) !== expected) continue;
    } else if (!id || ![chat.contactId, chat.phone].some(value => value && String(value) === String(id))) continue;
    profiles.push(contact, contact.profile);
  }
  for (const profile of profiles) {
    if (!profile || typeof profile !== "object") continue;
    const fields = [
      profile.avatarUrl, profile.avatar_url, profile.avatar, profile.profilePic, profile.profile_pic,
      profile.profilePicUrl, profile.profile_pic_url, profile.profilePictureUrl, profile.profile_picture_url,
      profile.profilePicture, profile.profile_picture, profile.picture,
    ];
    if (profile !== chat) fields.push(profile.photo, profile.image);
    for (const entry of fields) {
      if (entry?.data?.is_silhouette || entry?.is_silhouette) continue;
      const raw = entry?.data?.url || entry?.url || entry;
      if (typeof raw !== "string" || !raw.trim()) continue;
      if (avatarPath.test(raw)) { sources.add(raw); continue; }
      try {
        const url = new URL(raw);
        if (url.protocol !== "https:" || url.username || url.password ||
            url.searchParams.has("access_token") || url.searchParams.has("media_token")) continue;
        sources.add(url.href);
      } catch { /* Missing or malformed profile field. */ }
    }
  }
  if (chat.id && ["instagram", "messenger"].includes(chat.channel)) {
    sources.add(`/api/media/profile/${encodeURIComponent(chat.id)}`);
  }
  return [...sources];
}

function getConversationInitial(chat) {
  const name = String(getConversationDisplayName(chat));
  const words = name.match(/\p{L}[\p{L}\p{M}]*/gu) || [];
  if (words.length) {
    const first = Array.from(words[0])[0];
    const last = words.length > 1 ? Array.from(words.at(-1))[0] : "";
    return (first + last).toLocaleUpperCase("es-MX");
  }
  return name.replace(/\D/g, "").slice(-2) || ({ whatsapp: "WA", messenger: "M", instagram: "IG" }[chat.channel] || "?");
}

function renderConversationAvatar(chat) {
  let seed = 0;
  for (const char of String(chat.id || chat.contactId || chat.phone || "")) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  const [bg, fg] = avatarColors[seed % avatarColors.length];
  const sources = conversationAvatarSources(chat);
  return `<crm-avatar class="conversation-avatar ${escapeHtml(chat.channel)}" aria-hidden="true"
    style="background:${bg};color:${fg}"${sources.length ? ` data-photos="${escapeHtml(JSON.stringify(sources))}"` : ""}>${escapeHtml(getConversationInitial(chat))}</crm-avatar>`;
}

function avatarAction(chat) {
  const label = conversationAvatarSources(chat).some(path => !(failedAvatars.get(path) > Date.now()))
    ? "Ver o cambiar foto del contacto" : "Agregar foto del contacto";
  return `<button type="button" data-open-avatar aria-label="${label}" title="${label}" aria-haspopup="dialog">
    ${renderConversationAvatar(chat)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h3l2-3h6l2 3h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/></svg>
  </button>`;
}

// A list row, header, profile and stage dialog share one authenticated fetch.
// Neither the authorization header nor a public storage URL goes into the DOM.
const privateAvatars = new Map();
const failedAvatars = new Map();

function releaseAvatar(path) {
  const entry = privateAvatars.get(path);
  if (!entry) return;
  privateAvatars.delete(path);
  entry.controller.abort();
  if (entry.url) URL.revokeObjectURL(entry.url);
}

function resetConversationAvatars() {
  document.getElementById("contactPhotoDialog")?.close();
  for (const path of privateAvatars.keys()) releaseAvatar(path);
  failedAvatars.clear();
}

function privateAvatarUrl(path) {
  const cached = privateAvatars.get(path);
  if (cached) {
    privateAvatars.delete(path);
    privateAvatars.set(path, cached);
    return cached.request;
  }
  const entry = { controller: new AbortController() };
  const headers = panelCode ? { Authorization: `Basic ${btoa(`panel:${panelCode}`)}` } : {};
  entry.request = fetch(API_BASE + path, {
    headers, cache: "no-store", redirect: "error", signal: entry.controller.signal,
  }).then(async response => {
    if (response.status === 204 && !entry.controller.signal.aborted) {
      // Don't ask the provider again on every inbox refresh when no photo is available.
      failedAvatars.set(path, Date.now() + 60 * 60 * 1000);
    }
    if (!response.ok || response.status === 204) throw new Error("No se pudo cargar la foto.");
    const blob = await response.blob();
    const social = profilePath.test(path);
    const types = social ? ["image/jpeg", "image/png", "image/webp"] : ["image/jpeg"];
    if (entry.controller.signal.aborted || !types.includes(blob.type.split(";")[0]) || blob.size > (social ? 5 * 1024 * 1024 : 65536)) throw new Error("Foto no disponible.");
    entry.url = URL.createObjectURL(blob);
    return entry.url;
  }).catch(error => {
    if (privateAvatars.get(path) === entry) privateAvatars.delete(path);
    throw error;
  });
  privateAvatars.set(path, entry);
  if (privateAvatars.size > 200) releaseAvatar(privateAvatars.keys().next().value);
  return entry.request;
}

const visibleAvatars = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    visibleAvatars.unobserve(target);
    if (target.isConnected) target.loadPhoto();
  }
}, { rootMargin: "100px" });

customElements.define("crm-avatar", class extends HTMLElement {
  connectedCallback() {
    if (this.dataset.photos && !this.querySelector("img")) visibleAvatars.observe(this);
  }
  disconnectedCallback() { visibleAvatars.unobserve(this); }

  async loadPhoto() {
    for (const path of JSON.parse(this.dataset.photos)) {
      if (!this.isConnected) return;
      if (failedAvatars.get(path) > Date.now()) continue;
      try {
        const image = new Image();
        image.alt = "";
        image.referrerPolicy = "no-referrer";
        image.draggable = false;
        image.src = avatarPath.test(path) || profilePath.test(path) ? await privateAvatarUrl(path) : path;
        await image.decode();
        if (this.isConnected) this.replaceChildren(image);
        return;
      } catch {
        if (this.isConnected && !(failedAvatars.get(path) > Date.now())) failedAvatars.set(path, Date.now() + 60000);
      }
    }
    const editor = this.closest("#contactPhotoDialog");
    if (editor && !editor.querySelector("[data-photo-preview]").hidden && editor.querySelector("[data-save-photo]").hidden) {
      editor.querySelector("[data-photo-note]").textContent = "No hay una foto disponible para este contacto.";
      editor.querySelector("[data-pick-photo]").textContent = "Agregar foto";
    }
  }
});

async function readContactPhoto(file) {
  if (!file.size || !/^(image\/(jpeg|png|webp|gif|heic|heif|avif)|application\/octet-stream|)$/i.test(file.type)) {
    throw new Error("Selecciona una foto en JPG, PNG, WebP o HEIC.");
  }
  try {
    return await createImageBitmap(file);
  } catch {
    if (/\.hei[cf]$/i.test(file.name) || /^image\/hei[cf]/i.test(file.type)) {
      const { heicTo } = await import("./vendor/heic-to/heic-to.min.js");
      return heicTo({ blob: file, type: "bitmap" });
    }
    throw new Error("No se pudo abrir la foto. Prueba otro archivo.");
  }
}

function openContactPhoto(chat) {
  if (!chat || document.getElementById("contactPhotoDialog")) return;
  const previous = chat.crmAvatarUrl || "";
  const hasPhoto = conversationAvatarSources(chat).length > 0;
  const dialog = document.createElement("dialog");
  dialog.id = "contactPhotoDialog";
  dialog.setAttribute("aria-labelledby", "contactPhotoTitle");
  dialog.innerHTML = `<header><h2 id="contactPhotoTitle">Foto del contacto</h2>
    <button type="button" data-close-photo aria-label="Cerrar">${crmIcon("close")}</button></header>
    <div data-photo-preview>${renderConversationAvatar(chat)}</div>
    <canvas width="256" height="256" tabindex="0" aria-label="Mueve la foto arrastrando o con las flechas" hidden></canvas>
    <div data-photo-crop hidden><label>Zoom <input type="range" min="1" max="4" value="1" step="0.05"></label>Arrastra la foto para encuadrarla.</div>
    <strong>${escapeHtml(getConversationDisplayName(chat))}</strong>
    <p data-photo-note>${hasPhoto ? "" : escapeHtml(getChannelLabel(chat.channel)) + " no proporcionó una foto."}</p>
    <p>Los cambios solo se verán en el CRM del equipo. El contacto no recibirá ningún mensaje.</p>
    <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif,.heic,.heif" hidden>
    <p role="alert"></p>
    <footer><button type="button" data-pick-photo>${hasPhoto ? "Cambiar foto" : "Agregar foto"}</button>
      <button type="button" data-remove-photo ${previous ? "" : "hidden"}>Quitar foto</button>
      <button type="button" data-save-photo hidden>Guardar foto</button>
    </footer>`;
  document.getElementById("crmView").append(dialog);
  const find = selector => dialog.querySelector(selector);
  const picker = find("input[type=file]"), canvas = find("canvas"), zoom = find("input[type=range]");
  const preview = find("[data-photo-preview]"), note = find("[data-photo-note]"), error = find("[role=alert]");
  const save = find("[data-save-photo]"), choose = find("[data-pick-photo]"), remove = find("[data-remove-photo]");
  let photo, removing = false, saving = false, dx = 0, dy = 0, drag = null;
  function draw() {
    if (!photo || saving) return;
    const scale = canvas.width * Number(zoom.value) / Math.min(photo.width, photo.height);
    const w = photo.width * scale, h = photo.height * scale;
    const bound = (offset, size) => Math.min((size - canvas.width) / 2, Math.max((canvas.width - size) / 2, offset));
    dx = bound(dx, w);
    dy = bound(dy, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(photo, (canvas.width - w) / 2 + dx, (canvas.height - h) / 2 + dy, w, h);
  }
  zoom.oninput = draw;
  canvas.onpointerdown = event => {
    canvas.setPointerCapture(event.pointerId);
    drag = { x: event.clientX - dx * canvas.clientWidth / canvas.width, y: event.clientY - dy * canvas.clientWidth / canvas.width };
  };
  canvas.onlostpointercapture = () => { drag = null; };
  canvas.onpointermove = event => {
    if (!drag) return;
    dx = (event.clientX - drag.x) * canvas.width / canvas.clientWidth;
    dy = (event.clientY - drag.y) * canvas.width / canvas.clientWidth;
    draw();
  };
  canvas.onkeydown = event => {
    const delta = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, -6], ArrowDown: [0, 6] }[event.key];
    if (!delta) return;
    event.preventDefault();
    dx += delta[0];
    dy += delta[1];
    draw();
  };
  const controls = [choose, remove, save, zoom];
  choose.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files[0];
    picker.value = "";
    if (!file) return;
    controls.forEach(control => { control.disabled = true; });
    error.textContent = "";
    try {
      const bitmap = await readContactPhoto(file);
      if (!dialog.open) { bitmap.close(); return; }
      photo?.close();
      photo = bitmap;
      removing = false;
      dx = dy = 0;
      zoom.value = 1;
      draw();
      canvas.hidden = find("[data-photo-crop]").hidden = save.hidden = false;
      preview.hidden = remove.hidden = true;
      save.textContent = "Guardar foto";
      choose.textContent = "Elegir otra";
      note.textContent = "";
    } catch {
      error.textContent = "No se pudo abrir la foto. Prueba con un archivo JPG, PNG o HEIC.";
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  };
  remove.onclick = () => {
    removing = true;
    remove.hidden = true;
    preview.innerHTML = renderConversationAvatar({ ...chat, crmAvatarUrl: "" });
    note.textContent = "Al guardar, se quitará la foto que añadió el equipo.";
    save.textContent = "Confirmar eliminación";
    save.hidden = false;
  };
  save.onclick = async () => {
    if (saving || (!photo && !removing)) return;
    let dataUrl = "";
    if (!removing) {
      dataUrl = canvas.toDataURL("image/jpeg", .86);
      if (dataUrl.length > 87000) dataUrl = canvas.toDataURL("image/jpeg", .68);
      if (!dataUrl.startsWith("data:image/jpeg;base64,") || dataUrl.length > 87000) {
        error.textContent = "No se pudo preparar esta foto. Prueba otra.";
        return;
      }
    }
    saving = true;
    error.textContent = "";
    controls.forEach(control => { control.disabled = true; });
    find("[data-close-photo]").disabled = true;
    save.textContent = "Guardando…";
    try {
      const { conversation } = await api(`/api/conversations/${encodeURIComponent(chat.id)}/avatar`, {
        method: "PUT", body: JSON.stringify({ dataUrl, previous }),
      });
      if (!dialog.open) return;
      if (conversation?.id !== chat.id || (removing ? conversation.crmAvatarUrl !== "" : !avatarPath.test(conversation.crmAvatarUrl))) {
        throw new Error("El servidor no confirmó la foto.");
      }
      releaseAvatar(previous);
      applyRemoteState({ partial: true, conversations: [conversation] });
      renderCrm();
      dialog.close();
      toast(removing ? "Foto del CRM eliminada" : "Foto guardada en el CRM");
    } catch (err) {
      error.textContent = err.status === 409 ? "Otro equipo cambió la foto. Cierra y abre de nuevo el contacto." : "No se guardó el cambio. Vuelve a intentarlo.";
      if (err.status === 409) scheduleFreshSync(0);
      save.textContent = removing ? "Confirmar eliminación" : "Guardar foto";
      controls.forEach(control => { control.disabled = false; });
      find("[data-close-photo]").disabled = false;
      saving = false;
    }
  };
  dialog.addEventListener("keydown", event => event.stopPropagation());
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => { photo?.close(); dialog.remove(); };
  find("[data-close-photo]").onclick = () => dialog.close();
  dialog.showModal();
}

function normalizeInboxSearch(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function getConversationSearchText(conversation) {
  const attribution = getConversationAttribution(conversation);
  return normalizeInboxSearch([
    conversation.customName,
    conversation.name,
    conversation.whatsappContactName,
    conversation.whatsappProfileName,
    conversation.ad,
    conversation.adset,
    conversation.campaign,
    conversation.phone,
    conversation.contactId,
    messageTools.lastText(conversation),
    attribution?.ad,
    attribution?.campaign,
  ]
    .filter(Boolean)
    .join(" "));
}

function getConversationRows() {
  const channelFilter = document.getElementById("crmChannelFilter")?.value || "all";
  const unreadFilter = document.getElementById("crmUnreadFilter")?.value || "all";
  const query = normalizeInboxSearch(document.getElementById("crmSearch")?.value);
  return [...(state.conversations || [])]
    .filter((conversation) => query || !window.crmStages || window.crmStages.matches(conversation))
    .filter((conversation) => channelFilter === "all" || conversation.channel === channelFilter)
    .filter((conversation) => {
      const unreadCount = Math.max(0, Number(conversation.unread || 0));
      if (unreadFilter === "unread") return unreadCount > 0;
      if (unreadFilter === "read") return unreadCount === 0;
      return true;
    })
    .filter((conversation) => !query || getConversationSearchText(conversation).includes(query))
    .sort((a, b) => new Date(b.lastAt || 0) - new Date(a.lastAt || 0));
}

function getConversationLead(conversation) {
  if (conversation.channel !== "whatsapp" || !conversation.phone) return null;
  return findLeadForPhone(conversation.phone);
}

function getConversationMessageState(conversationId) {
  if (!conversationMessageState.has(conversationId)) {
    conversationMessageState.set(conversationId, {
      loaded: false,
      loading: false,
      hasMore: false,
      nextBefore: "",
      nextBeforeId: "",
      failedOlder: false,
      error: "",
      lastAccess: 0,
    });
  }
  return conversationMessageState.get(conversationId);
}

// While another chat is active, its sync cursor advances independently of
// the messages cached here. Recheck only those already loaded, without
// moving pagination, importing search results or crossing an unloaded gap.
async function refreshCachedHistory(id, meta, visit, latest) {
  const current = () => activeConversationId === id && conversationMessageState.get(id) === meta && meta.visit === visit;
  if (!current()) return;
  const seen = new Set(latest.messages.map(m => m.id));
  const older = messageTools.history(id).filter(m => !seen.has(m.id) && !messageTools.isDeleted(m) &&
    Date.parse(m.at) <= Date.parse(latest.nextBefore)).sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
  const remaining = new Set(older.map(m => m.id));
  // A long thread usually needs one read-only delta, not a full download.
  // Use the last known server clock from before leaving, never the clock
  // advanced in another chat. Overflow or offline recovery uses history.
  if (remaining.size > 200 && meta.leftAt) {
    const delta = await api("/api/inbox/changes", {method:"POST", body:JSON.stringify({conversationId:id, since:meta.leftAt})})
      .catch(() => null);
    if (!current()) return;
    if (delta?.overflow === false && delta.conversationId === id && Array.isArray(delta.messages) &&
        delta.messages.every(m => m.conversationId === id)) {
      state.messages = mergeRemoteRows(state.messages, delta.messages.filter(m => remaining.has(m.id)), ["at"]);
      remaining.clear();
    }
  }
  let page = latest;
  for (const anchor of older) {
    if (!remaining.size || !page.hasMore) break;
    if (!remaining.has(anchor.id)) continue;
    // Use the normal compound cursor for ties. Seek straight to the next
    // cached segment if the latest page no longer overlaps this one.
    const before = Date.parse(page.nextBefore) > Date.parse(anchor.at) + 1
      ? new Date(Date.parse(anchor.at) + 1).toISOString() : page.nextBefore;
    const params = new URLSearchParams({ limit:meta.gapAnchor ? "200" : String(Math.min(200,remaining.size)), before });
    if (before === page.nextBefore && page.nextBeforeId) params.set("beforeId", page.nextBeforeId);
    page = await api(`/api/conversations/${encodeURIComponent(id)}/messages?${params}`);
    if (!current()) return;
    if (page.conversationId !== id || !Array.isArray(page.messages) || page.messages.some(m => m.conversationId !== id)) {
      throw new Error("No se pudo actualizar el historial.");
    }
    const refreshed = page.messages.filter(m => remaining.delete(m.id));
    state.messages = mergeRemoteRows(state.messages, refreshed, ["at"]);
  }
  // A draft can quote a search result outside the paginated history, or
  // survive eviction of that chat's history from the five-chat cache.
  const messageId = chatComposer.replyId(id);
  if (messageId && (remaining.has(messageId) || !messageTools.history(id).some(m => m.id === messageId))) {
    try {
      const result = await api("/api/inbox/context", {method:"POST", body:JSON.stringify({conversationId:id,messageId})});
      if (!current()) return;
      const row = result.messages?.find(m => m.conversationId === id && m.id === messageId);
      if (row && messageTools.isHidden(row)) chatComposer.clearRemovedReply(messageId);
    } catch (error) {
      if (error.status !== 404) throw error;
      if (current()) chatComposer.clearRemovedReply(messageId);
    }
  }
  if (current()) {
    meta.visit = null;
    meta.leftAt = "";
  }
}

async function loadConversationMessages(conversationId, options = {}) {
  if (!conversationId) return;
  const meta = getConversationMessageState(conversationId);
  const older = options.retry ? meta.failedOlder : Boolean(options.older);
  const force = options.retry ? !older : Boolean(options.force);
  if (meta.loading) {
    if (force) meta.refreshPending = true;
    return;
  }
  if ((!older && meta.loaded && !force) || (older && (!meta.loaded || !meta.hasMore))) return;

  meta.loading = true;
  meta.refreshPending = false;
  const visit = !older && meta.visit;
  meta.error = "";
  meta.lastAccess = Date.now();
  try {
    const params = new URLSearchParams({ limit: "200" });
    if (older && meta.nextBefore) {
      params.set("before", meta.nextBefore);
      if (meta.nextBeforeId) params.set("beforeId", meta.nextBeforeId);
    }
    const remoteState = await api(`/api/conversations/${encodeURIComponent(conversationId)}/messages?${params.toString()}`);
    if (conversationMessageState.get(conversationId) !== meta) return;
    state.messages = mergeRemoteRows(state.messages, remoteState.messages, ["at"]);
    // A reaction may target a message earlier than the most recent history page.
    if (remoteState.reactionsByMessage) {
      for (const message of state.messages) {
        if (message.conversationId !== conversationId || messageTools.isDeleted(message) || messageTools.isProtocolEvent(message)) continue;
        const update = remoteState.reactionsByMessage[message.id];
        if (update?.reactionVersion > (message.reactionVersion || 0)) Object.assign(message, update);
      }
    }
    // If an entire page arrived in the meantime, the old cursor would
    // silently skip everything between the two sets of messages.
    const page = remoteState.messages || [];
    const disjoint = !older && meta.loaded && remoteState.hasMore && meta.latestPageId &&
      !page.some(m => m.id === meta.latestPageId);
    if (disjoint) meta.gapAnchor = meta.latestPageId;
    if (!older) meta.latestPageId = page.at(-1)?.id;
    if (older || !meta.loaded || !meta.nextBefore || disjoint) {
      meta.hasMore = Boolean(remoteState.hasMore);
      meta.nextBefore = remoteState.nextBefore || "";
      meta.nextBeforeId = remoteState.nextBeforeId || "";
      if (!meta.hasMore || page.some(m => m.id === meta.gapAnchor)) meta.gapAnchor = "";
      meta.gapBeforeId = meta.gapAnchor ? page.find(m => !messageTools.isProtocolEvent(m))?.id : "";
    }
    meta.loaded = true;
    meta.failedOlder = false;
    pruneConversationMessageCache(conversationId);
    if (visit) await refreshCachedHistory(conversationId, meta, visit, remoteState);
  } catch (error) {
    meta.failedOlder = older;
    meta.error = String(error?.message || "No se pudo cargar el historial");
    console.error("No se pudo cargar el historial de la conversación", error);
  } finally {
    meta.loading = false;
    window.reviewChatPicker?.sync();
    if (conversationMessageState.get(conversationId) === meta && activeConversationId === conversationId && getActiveView() === "crm") {
      renderCrm();
      if (meta.refreshPending) {
        meta.refreshPending = false;
        await loadConversationMessages(conversationId, { force:true, silent:true });
      }
    }
  }
}

function pruneConversationMessageCache(activeId) {
  const loaded = [...conversationMessageState.entries()]
    .filter(([, meta]) => meta.loaded)
    .sort((a, b) => Number(b[1].lastAccess || 0) - Number(a[1].lastAccess || 0));
  const keep = new Set([activeId, ...loaded.slice(0, 5).map(([id]) => id)]);
  const removed = new Set();
  for (const [id] of loaded) {
    if (keep.has(id)) continue;
    conversationMessageState.delete(id);
    removed.add(id);
  }
  if (removed.size) {
    state.messages = (state.messages || []).filter((message) => !removed.has(String(message.conversationId || "")));
  }
}

// The inbox cursor can advance while history is still loading. Recheck
// only the unresolved ID, outside the history cursor and the composer.
// A linked ad record is a separate read-only reference, never a message.
function waitingWhatsApp(m) {
  return m?.channel==="whatsapp" && m.direction==="inbound" && m.status==="received" &&
    m.sourceField==="messages" && m.unsupportedInfo?.code===131060 && !m.attachments?.length &&
    /^wamid\.\S{1,506}$/.test(m.id) && m.conversationId==="whatsapp_"+m.from &&
    /^[1-9]\d{10,14}$/.test(m.from) && /^[1-9]\d{10,14}$/.test(m.to) && m.to!==m.from &&
    !messageTools.isHidden(m) && !!messageTools.whatsAppNotice(m);
}

function checkedWhatsAppCopy(original,page) {
  if (!waitingWhatsApp(original) || page?.conversationId!==original.conversationId ||
      !Array.isArray(page.messages) || page.messages.some(m=>m?.conversationId!==original.conversationId)) return;
  const matched=page.messages.filter(m=>m.id===original.id);
  if (matched.length!==1) return;
  const [row]=matched;
  if (["id","conversationId","from","to","direction","channel","sourceField","status","at"].some(k=>row[k]!==original[k]) ||
      (original.replyToId && row.replyToId!==original.replyToId) ||
      messageTools.isHidden(row) || row.revoked || row.hidden) return;
  if (waitingWhatsApp(row)) {
    const copy=page.whatsappLeadCopy;
    if (copy?.id===row.id && typeof copy.text==="string" && copy.text.trim() && copy.text.length<=4096) {
      return {lead:copy.text};
    }
    return;
  }
  const readable=["text","button","interactive"].includes(row.type) && typeof row.text==="string" && row.text.trim();
  const media=["image","video","audio","sticker","document"].includes(row.type) && row.attachments?.[0]?.type===row.type;
  if (!row.unsupportedInfo && (readable || media)) return {message:row};
}

function recheckWhatsApp(chat,meta,rows) {
  if (chat.channel!=="whatsapp" || document.hidden || !meta.loaded || meta.waChecking) return;
  const attempts=meta.waChecks ??= new Map();
  const pending=rows.findLast(row=>waitingWhatsApp(row) && !row.waLeadCopy && !attempts.get(row.id)?.done);
  if (!pending) return;
  const {id,conversationId}=pending;
  const session=remoteSession;
  const current=()=>session===remoteSession && activeConversationId===conversationId &&
    conversationMessageState.get(conversationId)===meta && getActiveView()==="crm" && !document.hidden &&
    messageTools.history(conversationId).find(row=>row.id===id);
  const attempt=attempts.get(id) || {count:0};
  attempts.set(id,attempt);
  meta.waChecking=true;
  setTimeout(async()=>{
    try {
      const row=current();
      if (!waitingWhatsApp(row)) return;
      attempt.count++;
      const page=await api("/api/inbox/context",{method:"POST",cache:"no-store",redirect:"error",
        body:JSON.stringify({conversationId,messageId:id}),signal:AbortSignal.timeout(8000)});
      const live=current();
      if (!waitingWhatsApp(live)) return;
      const found=checkedWhatsAppCopy(live,page);
      attempt.done=!!found || attempt.count>=3 || Date.now()-Date.parse(row.at)>120000;
      if (!found) return;
      const update=found.message || {...live,waLeadCopy:found.lead};
      state.messages=mergeRemoteRows(state.messages,[update],["at"]);
      renderCrm();
    } catch {
      // A temporary read failure does not consume a message or mark it read.
      attempt.done=attempt.count>=3;
    } finally {
      meta.waChecking=false;
      if (current()) recheckWhatsApp(chat,meta,messageTools.history(conversationId));
    }
  },[2200,9000,30000][Math.min(attempt.count,2)]);
}

function scheduleConversationSearch() {
  clearTimeout(crmSearchTimer);
  const requestVersion = ++crmSearchRequestVersion;
  const query = String(document.getElementById("crmSearch")?.value || "").trim();
  if (query.length < 2 || window.crmStages?.ready) return;
  crmSearchTimer = window.setTimeout(async () => {
    try {
      const result = await api(`/api/conversations/search?query=${encodeURIComponent(query)}&limit=100`);
      if (requestVersion !== crmSearchRequestVersion) return;
      const currentQuery = String(document.getElementById("crmSearch")?.value || "").trim();
      if (currentQuery !== query) return;
      mergeRemoteState(result);
      renderCrm();
    } catch (error) {
      if (requestVersion === crmSearchRequestVersion) toast(error.message);
    }
  }, 350);
}

function redrawAfterDrag() {
  requestAnimationFrame(() => {
    if (accessRole !== "guest" && getActiveView() === "crm") renderCrm();
  });
}

// Share the CRM session only with its sibling Edge function.
async function seguimientoApi(suffix, update, signal) {
  const session = remoteSession;
  if (!panelCode || !["ads","sales"].includes(accessRole)) throw new Error("Sesión no disponible.");
  const headers = { Authorization: `Basic ${btoa(`panel:${panelCode}`)}` };
  if (update) headers["Content-Type"] = "application/json";
  const response = await fetch(API_BASE.replace(/\/bormex-crm$/, "") + "/bormex-seguimientos" + suffix, {
    method:update ? "POST" : "GET", headers, signal, cache:"no-store", redirect:"error",
    credentials:"omit", body:update ? JSON.stringify(update) : undefined,
  });
  if (!response.ok) throw Object.assign(new Error("Seguimiento no disponible."), {status:response.status});
  const data = await response.json();
  if (session !== remoteSession) throw new Error("La sesión cambió.");
  return data;
}

// Misma sesión y roles de Seguimiento. Nunca se envía el identificador en la URL.
window.crmFicha59?.start(seguimientoApi, () => {
  if (!panelCode || !["ads","sales"].includes(accessRole) || getActiveView() !== "crm" ||
      document.getElementById("authGate") || !activeConversationId ||
      pendientes65.has(activeConversationId) || window.crmStages?.stageIdFor?.(activeConversationId) !== "interested") return;
  const chat=getActiveConversation();
  if (chat && ["whatsapp","instagram","messenger"].includes(chat.channel)) {
    return {chatId:chat.id,canal:chat.channel,lastAt:chat.lastAt,session:remoteSession};
  }
});

async function resolveSeguimientoChat({chatId,phone,consulta66}) {
  if(consulta66===true){
    if(!/^(whatsapp|messenger|instagram)_\d{5,30}$/.test(chatId))return;
    const [canal,id]=chatId.split("_"),coincide=x=>x.id===chatId&&x.channel===canal;
    return state.conversations.find(coincide)||
      (await api("/api/conversations/search?channel="+canal+"&query="+id+"&limit=100",{cache:"no-store",redirect:"error"})).conversations?.find(coincide);
  }
  // Some notes contain two Mexican numbers. The alert is linked to the first.
  const digits = String(phone ?? "").replace(/\D/g,"");
  const tel = avatarPhone(digits.length === 20 ? digits.slice(0,10) : digits);
  if (!chatId || !tel) return;
  const valid = c => c.id === chatId && c.channel === "whatsapp" && avatarPhone(c.phone || c.contactId) === tel;
  const chat = state.conversations.find(valid);
  if (chat) return chat;
  const page = await api(`/api/conversations/search?channel=whatsapp&query=${encodeURIComponent(tel)}&limit=100`,
    {cache:"no-store",redirect:"error"});
  return page.conversations?.find(valid);
}

// La sesión permanece dentro del CRM. Las claves nunca se adjuntan a URLs ni a la caché.

function cerrar65(){
  clearInterval(temporizador65);temporizador65=0;
  pendientes65.clear();
  const btn=document.getElementById("cierreOpen");if(btn)btn.hidden=true;
  window.BormexRevisar65?.cerrar();
  window.BormexCierre65?.cerrar();
}
const mensajesCierre65={
  sesion:"Vuelve a entrar al CRM.",acceso:"Tu sesión no permite gestionar estos pedidos.",
  deshabilitado:"La automatización está detenida.",fuera_etapa:"Cambió la etapa o el equipo tomó el chat. Revisa la conversación.",
  version:"El pedido cambió. Actualiza la lista y revisa la nueva versión.",hay_entrada:"Hay mensajes nuevos. Revisa el chat y actualiza el pedido.",
  ventana_cerrada:"Terminó la ventana de respuesta. Espera a que el cliente retome el chat.",
  revisor:"Ingresa la clave de quien confirma pagos.",importe_pago:"Revisa el monto real del depósito.",
  comprobante:"El adjunto requiere revisión manual.",comprobante_cambio:"Cambió el archivo. Vuelve a revisar el comprobante.",
  comprobante_repetido:"Este comprobante ya está ligado a otra orden. Verifica en Confirmaciones.",
  entrega_pendiente:"Falta comprobar la entrega de un mensaje.",pago_cambio:"El pedido o la selección cambiaron. Actualiza antes de continuar.",
  pago_en_curso:"Ya hay una confirmación en curso. Revisa el estado en un momento.",
  pago_incierto:"Actualiza el estado. Si sigue pendiente, usa la misma selección y monto. Evita crear otro registro.",
  cotejo_manual:"Revisa la nota y Confirmaciones antes de seguir.",pago_privado:"No se pudo consultar el archivo privado.",
  nota_cambio:"La nota cambió en el sistema administrativo. Revisa el folio antes de seguir.",
  otra_nota:"Ya hay otra nota para este cliente. Revisa el chat y los folios.",otro_pago:"Ya hay un pago en Confirmaciones. Revísalo antes de continuar.",
  revisar_datos:"Revisa los datos pendientes y la cotización.",motivo:"Describe el ajuste en 3 a 300 caracteres, sin datos de pago.",
  folio_manual:"Revisa el folio. Debe corresponder a una nota vigente de este pedido.",
  pdf_version:"La versión del PDF no corresponde a esta aprobación. Recupera el pedido.",
  tamano:"Los archivos exceden el tamaño admitido.",paginas:"Faltan páginas o hay páginas repetidas. Regenera la nota."
};
async function consulta65(accion,cuerpo={},opciones={}){
  const session=remoteSession;
  if(!panelCode||!["ads","sales"].includes(accessRole)||!/^https:\/\/tnajelbyzkrifukfgnxv\.functions\.supabase\.co\/bormex-crm$/.test(API_BASE))
    throw new Error("Se requiere una sesión del equipo en el CRM.");
  const headers={Authorization:`Basic ${btoa(`panel:${panelCode}`)}`};
  if(opciones.reviewKey&&["pago","comprobante"].includes(accion))headers["x-review-key"]=opciones.reviewKey;
  const archivo=cuerpo instanceof FormData;
  if(!archivo)headers["Content-Type"]="application/json";
  const sensible=["aprobar","archivo","detener","pago","registrada","cerrar_manual","vincular"].includes(accion);
  let dato,res;
  try{
    res=await fetch(API_BASE.replace(/\/bormex-crm$/,"")+"/bormex-prospectos?cierre65="+encodeURIComponent(accion),{
      method:"POST",headers,body:archivo?cuerpo:JSON.stringify(cuerpo),cache:"no-store",redirect:"error",
      credentials:"omit",signal:opciones.signal||AbortSignal.timeout(sensible?90000:25000)});
    dato=res.ok&&accion==="comprobante"?await res.blob():await res.json();
  }catch{
    throw Object.assign(new Error(sensible?"Se interrumpió la conexión. Recupera el estado antes de repetir la acción.":"No hubo conexión con el servicio de pedidos."),{incierto:sensible});
  }
  if(session!==remoteSession)throw Object.assign(new Error("La sesión cambió."),{incierto:sensible});
  if(!res.ok)throw Object.assign(new Error(mensajesCierre65[dato?.error]||"Revisa el estado del pedido y el chat antes de continuar."),{status:res.status,incierto:sensible&&res.status>=500});
  return dato;
}
async function contar65(){
  if(cargando65||document.hidden||!panelCode||!["sales","ads"].includes(accessRole)||getActiveView()!=="crm")return;
  cargando65=true;
  try{
    const r=await consulta65("contador");
    pendientes65=new Set(r.activos);
    const n=document.getElementById("cierreCount"),btn=document.getElementById("cierreOpen");
    n.textContent=r.urgentes>99?"99+":String(r.urgentes);n.hidden=!r.urgentes;
    btn.title=btn.ariaLabel=`Notas y anticipos · ${r.urgentes} por revisar`;
  }catch{
    const n=document.getElementById("cierreCount");
    if(n){n.textContent="!";n.hidden=false}
  }finally{cargando65=false}
}
function iniciar65(){
  if(!window.BormexCierre65||!panelCode||!["sales","ads"].includes(accessRole))return cerrar65();
  const boton=document.getElementById("cierreOpen");if(!boton)return;
  boton.hidden=false;
  if(!temporizador65){temporizador65=setInterval(contar65,45000);contar65()}
  boton.onclick=async()=>{
    try{
      await window.BormexCierre65.abrir({
        api:consulta65,actualizar:contar65,
        imagen:(mid,{signal}={})=>apiBlob("/api/media/message/"+encodeURIComponent(mid)+"/0/referencia.jpg",{signal}),
        abrirChat:async cid=>{
          const chat=state.conversations.find(x=>x.id===cid)||
            (await api("/api/conversations/search?channel="+encodeURIComponent(cid.split("_")[0])+"&query="+encodeURIComponent(cid.split("_")[1])+"&limit=100",{cache:"no-store",redirect:"error"})).conversations?.find(x=>x.id===cid);
          if(!chat)throw Error("No se pudo ubicar el chat. Vuelve a sincronizar.");
          openTeamConversation(chat);
        }
      });
    }catch(e){toast(e.message)}
    finally{contar65()}
  };
}


function startTeam() {
  iniciar65();
  if (panelCode && ["ads","sales"].includes(accessRole)) {
    window.crmSeguimiento?.start(seguimientoApi,resolveSeguimientoChat,openTeamConversation,escapeHtml);
  }
  const enabled = remoteConfig?.teamEnabled !== false && accessRole !== "guest";
  document.body.classList.toggle("team-disabled", !enabled);
  if (enabled) window.crmTeam?.start();
  else window.crmTeam?.reset();
}

function teamRequestButtons() {
  return `<button type="button" data-team-create="preview" aria-haspopup="dialog">${crmIcon("preview")}Solicitar previa</button>
    <button type="button" data-team-create="purchase" aria-haspopup="dialog">${crmIcon("purchase")}Solicitar compra</button>`;
}

function openTeamConversation(conversation) {
  if (!conversation?.id || accessRole === "guest" || getActiveView() !== "crm") return;
  crmContactInfoOpen = false;
  mergeRemoteState({ partial: true, conversations: [conversation] });
  window.crmStages?.reveal?.(conversation.id);
  openInboxConversation(conversation.id);
}

document.addEventListener("click", event => {
  const button = event.target.closest("[data-team-open], [data-team-create]");
  if (!button || accessRole === "guest" || getActiveView() !== "crm" || remoteConfig?.teamEnabled === false) return;
  if (!serverAvailable || !window.crmTeam) return toast("Conecta el CRM para abrir las solicitudes.");
  window.crmStages?.closePreview();
  if (button.dataset.teamOpen) return window.crmTeam.open(button.dataset.teamOpen);
  const menu = button.closest(".team-menu");
  if (menu) menu.open = false;
  const chat = getActiveConversation();
  if (chat) window.crmTeam.create(chat, button.dataset.teamCreate);
});

function chatReadSnapshot(id, reactedId = "", quiet = false) {
  const chat = getActiveConversation();
  if (!id || id !== chat?.id || accessRole === "guest") return;
  if (!getConversationMessageState(id).loaded) {
    if (!reactedId && !quiet) toast("Espera a que cargue el historial.");
    return;
  }
  const history = messageTools.history(id);
  if (reactedId) {
    // Reacting to an older bubble (including a search hit) must not dismiss
    // a later question. For equal timestamps keep the displayed thread order.
    let latest;
    for (const row of history) {
      if (!["inbound","in"].includes(row.direction) || row.type === "reaction" || row.reaction ||
          messageTools.isDeleted(row) || messageTools.isProtocolEvent(row)) continue;
      if (!latest || Date.parse(row.at) >= Date.parse(latest.at)) latest = row;
    }
    if (latest?.id !== reactedId) return;
  }
  // Include the recent page, including equal-time albums. The server checks
  // it against the stored messages before clearing either counter.
  const messageIds = history.slice()
    .sort((a,b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, 200).map(m => m.id);
  return { conversationId:id, lastAt:chat.lastAt || "", unread:Number(chat.unread || 0), messageIds };
}

async function markChatRead(id, reactionSnapshot) {
  const snapshot = reactionSnapshot || chatReadSnapshot(id);
  if (!snapshot || snapshot.conversationId !== id || accessRole === "guest") return;
  const session = remoteSession;
  // Coalesce double clicks, but allow a different snapshot for a new arrival.
  const body = JSON.stringify(snapshot);
  if (markingRead.has(body)) return;
  markingRead.add(body);
  try {
    const result = await api("/api/inbox/mark-read", { method:"POST", body });
    if (session !== remoteSession) return;
    const saved = result.conversations?.find(row => row.id === id);
    if (!result.markedRead || saved?.unread !== 0 || saved.unansweredCount !== 0) throw new Error();
    applyRemoteState({ partial:true, conversations:[saved] });
    window.crmStages?.requestTotals();
    if (getActiveView() === "crm") renderCrm({ listOnly:true });
    if (!reactionSnapshot) toast("Chat marcado como leído para el equipo", { aboveComposer:true });
  } catch (error) {
    if (session !== remoteSession) return;
    if (error.status === 409) {
      if (activeConversationId === id) loadConversationMessages(id, { force:true });
      if (!reactionSnapshot || activeConversationId === id)
        toast("El chat cambió. Revisa los mensajes antes de marcarlo como leído.", { aboveComposer:true });
    } else {
      toast(reactionSnapshot ? "Reacción guardada. No se confirmó la lectura del chat." :
        "No se confirmó la lectura. Revisa tu conexión e inténtalo de nuevo.", { aboveComposer:true });
    }
    inboxSync.wake();
    scheduleFreshSync(0);
  } finally {
    if (session === remoteSession) markingRead.delete(body);
  }
}

function rememberThreadPosition() {
  const thread = document.getElementById("messageThread");
  const meta = conversationMessageState.get(activeConversationId);
  if (!meta || !thread.clientHeight || thread.dataset.conversationId !== activeConversationId) return;
  meta.leftAt ||= lastCompactSyncAt;
  meta.restore = meta.anchor = null;
  if (thread.scrollTop + thread.clientHeight >= thread.scrollHeight - 80 ||
      inboxSearch.contextRows(activeConversationId).length) return;
  const top = thread.getBoundingClientRect().top;
  const node = [...thread.children].find(n => n.dataset.threadKey?.startsWith("msg:") && n.getBoundingClientRect().bottom > top);
  if (node) meta.anchor = { key:node.dataset.threadKey, offset:node.getBoundingClientRect().top - top };
}

function restoreThreadPosition(thread, meta) {
  const anchor = meta?.restore;
  if (!anchor || anchor.until < Date.now() || !thread.clientHeight) return false;
  const node = [...thread.children].find(n => n.dataset.threadKey === anchor.key);
  if (!node) return false;
  thread.scrollTop += node.getBoundingClientRect().top - thread.getBoundingClientRect().top - anchor.offset;
  return true;
}

function openInboxConversation(id, { searchHit = false } = {}) {
  const changed = activeConversationId !== id;
  if (changed) rememberThreadPosition();
  if (!searchHit) inboxSearch.leave();
  if (changed) { messageTools.close(); shippingPanel?.close(); }
  const meta = getConversationMessageState(id);
  const refresh = changed && (meta.loaded || meta.loading);
  if (changed && (refresh || chatComposer.replyId(id))) meta.visit = {};
  if (changed || searchHit || !crmMobileThreadOpen) {
    meta.restore = !searchHit && meta.anchor ? {...meta.anchor, until:Date.now()+3000} : null;
  }
  activeConversationId = id;
  crmMobileThreadOpen = true;
  renderCrm();
  if (changed) inboxSync.wake();
  if (refresh) loadConversationMessages(id, { force:true, silent:true }).catch(() => {});
  if (!searchHit) focusReplyComposer();
}

const messageDayFormat = new Intl.DateTimeFormat("es-MX", { year:"numeric", month:"long", day:"numeric" });
const messageTimeFormat = new Intl.DateTimeFormat("es-MX", { hour:"2-digit", minute:"2-digit" });

function renderCrm({ listOnly = false } = {}) {
  document.querySelectorAll("[data-read-filter]").forEach(button => {
    const selected = button.dataset.readFilter === document.getElementById("crmUnreadFilter").value;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  renderSocialInboxStatus();
  const list = document.getElementById("chatRows");
  const thread = document.getElementById("messageThread");
  const header = document.getElementById("threadHeader");
  if (!list || !thread || !header) return;
  const previousThreadConversationId = thread.dataset.conversationId || "";
  const threadWasNearBottom = thread.scrollTop + thread.clientHeight >= thread.scrollHeight - 80;

  const conversations = getConversationRows();
  const searching = Boolean(document.getElementById("crmSearch").value.trim());
  // Filtering changes the list, never the recipient of an open chat or its draft.
  if (!activeConversationId && conversations.length && (!window.crmStages || window.crmStages.autoSelect)) activeConversationId = conversations[0].id;
  const footer = window.crmStages?.render() || "";
  if (document.getElementById("stageBar")?.classList.contains("is-dragging")) {
    document.addEventListener("dragend", redrawAfterDrag, { once:true });
  } else if (!conversations.length) {
    const empty = state.conversations.length || window.crmStages?.filtered ? "No hay chats que coincidan con estos filtros." : "Aquí aparecerán las conversaciones de WhatsApp, Messenger e Instagram.";
    list.innerHTML = footer || (searching ? "" : `<div class="empty">${empty}</div>`);
  } else {
    list.innerHTML = conversations
      .map((conversation) => {
        const attribution = getConversationAttribution(conversation);
        const due = conversationDueStatus(conversation);
        const stageName = searching && window.crmStages?.stageNameFor(conversation.id);
        const unreadCount = Math.max(0, Number(conversation.unread || 0));
        return `
          <div class="stage-row">
          <button draggable="${Boolean(window.crmStages?.ready)}" class="conversation-item ${conversation.id === activeConversationId ? "active" : ""} ${unreadCount ? "has-unread" : ""}" data-conversation-id="${escapeHtml(conversation.id)}" type="button" aria-current="${conversation.id === activeConversationId ? "true" : "false"}" ${attribution ? `title="${escapeHtml(attribution.ad || attribution.campaign || "Anuncio atribuido")}"` : ""}>
            ${renderConversationAvatar(conversation)}
            <span class="conversation-content">
              <span class="conversation-name-row"><strong>${escapeHtml(getConversationDisplayName(conversation))}</strong><time class="conversation-time">${escapeHtml(formatChatListTime(conversation.lastAt))}</time></span>
              <span class="conversation-preview-row"><span class="channel-indicator ${escapeHtml(conversation.channel)}" title="${getChannelLabel(conversation.channel)}" aria-label="${getChannelLabel(conversation.channel)}">${crmIcon("channel")}</span><small class="conversation-preview">${escapeHtml(chatPreviewText(messageTools.lastText(conversation)))}</small>${unreadCount ? `<span class="unread-badge" aria-label="${unreadCount} mensajes por contestar">${unreadCount > 99 ? "99+" : unreadCount}</span>` : ""}</span>
              ${hasShippingForm(conversation) ? '<span class="shipping-arrival">Datos de envío recibidos</span>' : ""}
              ${stageName ? `<span class="search-result-stage">${escapeHtml(stageName)}</span>` : ""}
              ${due ? `<span class="tag-mini-row"><span class="conversation-due ${due === "Vencido" ? "is-due" : ""}">${escapeHtml(due)}</span></span>` : ""}
            </span>
          </button>
          ${window.crmStages?.button(conversation) || ""}
          </div>`;
      })
      .join("") + footer;
  }

  inboxSearch.sync(conversations.length);
  if (shippingPanel && document.querySelector("#shippingDialog[open]")) {
    try { shippingGuard(activeConversationId); }
    catch { shippingPanel.close(); }
  }
  window.crmFicha59?.sync();
  if (listOnly && activeConversationId && previousThreadConversationId === activeConversationId) return;
  const active = getActiveConversation();
  if (!active) {
    if (thread.classList.contains("is-forwarding")) messageTools.close();
    messageActions.leave();
    crmMobileThreadOpen = false;
    header.innerHTML = `<div class="thread-empty-heading">Bormex CRM</div>`;
    thread.innerHTML = `<div class="chat-welcome">${crmIcon("channel")}<h2>Tus conversaciones, en un solo lugar</h2><p>Selecciona un chat para ver los mensajes de WhatsApp, Messenger o Instagram.</p></div>`;
    crmContactInfoOpen = false;
    updateCrmPanels();
    document.getElementById("replyForm").classList.add("disabled");
    updateReplyActions(null);
    return;
  }

  document.getElementById("replyForm").classList.remove("disabled");
  updateReplyActions(active);
  const activeAttribution = getConversationAttribution(active);
  const messageLoad = getConversationMessageState(activeConversationId);
  messageLoad.lastAccess = Date.now();
  const liveHistory = messageTools.history(activeConversationId);
  const history = inboxSearch.history(activeConversationId, liveHistory, messageLoad);
  const messages = messageTools.threadRows(history);
  chatComposer.observeWindow(messages.filter(m => !messageTools.isDeleted(m)));
  const displayName = getConversationDisplayName(active);
  const nameChanged = header.querySelector(".thread-contact-button strong")?.textContent !== displayName;
  const menuOpen = header.querySelector(".chat-popover[open]");
  if (nameChanged || (!menuOpen && !header.contains(document.activeElement)) || previousThreadConversationId !== activeConversationId) {
    header.innerHTML = `
      <button class="chat-icon-button mobile-chat-back" data-back-to-chats type="button" aria-label="Volver a chats">${crmIcon("back")}</button>
      ${avatarAction(active)}
      <button class="thread-contact-button" data-toggle-contact-info type="button" title="Información del contacto">
        <span><strong>${escapeHtml(getConversationDisplayName(active))}</strong><small>${active.phone ? `<span class="contact-channel">${escapeHtml(getChannelLabel(active.channel))} · </span>${escapeHtml(active.phone)}` : escapeHtml(getChannelLabel(active.channel))}</small></span>
      </button>
      <div class="stage-current"></div>
      <div class="thread-header-actions">
        <button type="button" class="ficha-atajo" hidden data-ver-nota59 aria-haspopup="dialog" title="Datos para la nota">${crmIcon("ficha")}Datos para nota</button>
        <details class="chat-popover team-menu">
          <summary class="chat-icon-button" title="Solicitar previa o compra" aria-label="Solicitar previa o compra">${crmIcon("team")}</summary>
          <div class="chat-popover-content">${teamRequestButtons()}</div>
        </details>
        <button id="chatShipping" class="chat-icon-button" data-open-shipping type="button" ${hasShippingForm(active) ? 'data-received title="Datos de envío recibidos" aria-label="Guías de envío con Skydropx. Formulario recibido"' : 'title="Guías de envío con Skydropx" aria-label="Guías de envío con Skydropx"'} aria-haspopup="dialog">${crmIcon("shipping")}<span>Guías</span></button>
        <button class="chat-icon-button" data-open-sale-from-conversation type="button" title="Registrar venta o complemento en Confirmaciones" aria-label="Registrar venta o complemento en Confirmaciones" aria-haspopup="dialog">${crmIcon("sale")}</button>
        <button class="chat-icon-button" data-toggle-thread-search type="button" title="Buscar en la conversación" aria-label="Buscar en la conversación">${crmIcon("search")}</button>
        <details class="chat-popover thread-menu">
          <summary class="chat-icon-button" title="Opciones del chat" aria-label="Opciones del chat">${crmIcon("more")}</summary>
          <div class="chat-popover-content">
            <button type="button" hidden data-ver-nota59 aria-haspopup="dialog">${crmIcon("ficha")}Datos para nota</button>
            <button type="button" data-mark-read="${escapeHtml(active.id)}">${crmIcon("checks")}<span>Marcar como leído<small>Quita el pendiente para el equipo sin enviar un mensaje.</small></span></button>
            <button type="button" data-toggle-contact-info>${crmIcon("user")}Información del contacto</button>
            <button type="button" data-toggle-thread-search>${crmIcon("search")}Buscar en la conversación</button>
          </div>
        </details>
      </div>`;
  }
  header.querySelector("[data-mark-read]").disabled = !messageLoad.loaded;
  const stage = header.querySelector(".stage-current");
  if (stage) stage.innerHTML = window.crmStages?.button(active, true) || "";
  const contactContent = document.getElementById("crmContactContent");
  const saving = savingNames.has(active.id);
  const draftName = nameDrafts.get(active.id) ?? displayName;
  if (nameChanged || !contactContent.contains(document.activeElement) || contactContent.dataset.conversationId !== activeConversationId) {
    contactContent.innerHTML = `
      <div class="contact-profile">${avatarAction(active)}<h3>${escapeHtml(getConversationDisplayName(active))}</h3><p>${getChannelLabel(active.channel)}${active.phone ? ` · ${escapeHtml(active.phone)}` : ""}</p>
        <form class="contact-name-form" data-contact-name-form data-chat-id="${escapeHtml(active.id)}">
          <label for="crmContactName">Nombre en el CRM</label>
          <input id="crmContactName" name="name" aria-label="Nombre del contacto" placeholder="Nombre del contacto"
            autocomplete="off" maxlength="120" required value="${escapeHtml(draftName)}" ${saving ? "readonly" : ""} />
          <button class="secondary-button compact" type="submit" ${saving ? "disabled" : ""}>${saving ? "Guardando…" : "Guardar nombre"}</button>
        </form>
      </div>
      <div class="contact-commercial-section"><h3>Herramientas del CRM</h3>
        ${teamRequestButtons()}
        <button type="button" class="contact-sale-button" hidden data-ver-nota59 aria-haspopup="dialog">${crmIcon("ficha")} Datos para nota</button>
        <button id="contactShipping" class="contact-sale-button" data-open-shipping type="button" aria-haspopup="dialog">${crmIcon("shipping")} Guías de envío con Skydropx</button>
        <button class="contact-sale-button" data-open-sale-from-conversation type="button">${crmIcon("sale")} Registrar venta o complemento</button>
      ${activeAttribution ? `<div class="contact-attribution"><small>Anuncio de origen</small><p>${escapeHtml(activeAttribution.ad || activeAttribution.campaign)}</p></div>` : ""}
      <p class="contact-history-count">${messageLoad.loaded ? `${messages.length} mensajes cargados` : "Cargando historial"}</p>
      </div>`;
    contactContent.dataset.conversationId = activeConversationId;
  }
  window.crmFicha59?.sync();
  updateCrmPanels();

  if (!messageLoad.loaded) {
    messageActions.leave();
    thread.innerHTML = messageLoad.error
      ? `<div class="empty">${escapeHtml(messageLoad.error)}<br /><button class="secondary-button compact" data-retry-message-history type="button">Reintentar</button></div>`
      : `<div class="empty">Cargando mensajes...</div>`;
    thread.dataset.conversationId = activeConversationId;
    if (!messageLoad.loading && !messageLoad.error) loadConversationMessages(activeConversationId).catch(() => {});
    return;
  }

  recheckWhatsApp(active,messageLoad,liveHistory);
  const historyControl = messageLoad.error
    ? `<div class="thread-history-action" data-thread-key="history"><span>${escapeHtml(messageLoad.error)}</span><button class="secondary-button compact" data-retry-message-history type="button">Reintentar</button></div>`
    : history !== liveHistory ? inboxSearch.earlierControl()
    : messageLoad.hasMore
      ? `<div class="thread-history-action" data-thread-key="history"><button class="secondary-button compact" data-load-older-messages type="button" ${messageLoad.loading ? "disabled" : ""}>${messageLoad.loading ? "Cargando..." : "Cargar mensajes anteriores"}</button></div>`
      : "";
  let previousDay = "";
  const gapBefore = history === liveHistory && messageLoad.gapBeforeId && messages.some(m=>m.id===messageLoad.gapBeforeId)
    ? messageLoad.gapBeforeId : "";
  const threadHtml = (gapBefore ? "" : historyControl) + (messages.length
    ? messages.map(message => {
      const date = new Date(message.at || Date.now());
      const day = Number.isFinite(date.getTime()) ? messageDayFormat.format(date) : "";
      const divider = (gapBefore===message.id ? historyControl : "") + inboxSearch.gap(message.id) + (day !== previousDay ? `<div class="message-date-divider" data-thread-key="day:${escapeHtml(day)}"><span>${escapeHtml(day)}</span></div>` : "");
      previousDay = day;
      if (messageTools.isHidden(message)) return divider + messageTools.placeholder(message);
      const outbound = message.direction === "outbound";
      const notice = messageTools.whatsAppNotice(message);
      const showNotice = notice && !message.attachments?.length;
      const detail=showNotice && waitingWhatsApp(message)
        ? message.waLeadCopy ? "Copia del registro del anuncio · "+message.waLeadCopy
          : "WhatsApp no compartió el contenido con el CRM. Revísalo en el teléfono de WhatsApp Business."
        : notice;
      const receipt = outbound && !showNotice && ["sent", "delivered", "read"].includes(message.status)
        ? `<span class="message-receipt ${message.status === "read" ? "is-read" : ""}" aria-label="${{sent:"Enviado",delivered:"Entregado",read:"Leído"}[message.status]}">${crmIcon(message.status === "sent" ? "check" : "checks")}</span>` : "";
      const shippingFlow = outbound && message.channel === "whatsapp" && message.shippingFlow === true;
      const contentKey = escapeHtml(JSON.stringify([message.text, detail, message.attachments?.map(({ ticket, ...a }) => a), message.direction, message.deliveryError, shippingFlow]));
      return `${divider}<div class="message-bubble ${outbound ? "outbound" : "inbound"}${showNotice ? " is-wa-notice" : ""}" data-thread-key="msg:${escapeHtml(message.id)}" data-content-key="${contentKey}">
        ${renderMessageAttachments(message.attachments, message)}
        ${showNotice ? `<div class="wa-notice" role="note">${crmIcon("info")}<span dir="auto">${escapeHtml(detail)}</span></div>` : ""}
        ${notice ? "" : renderMessageBody(message)}
        ${shippingFlow ? '<span class="shipping-flow-cta">Completar datos</span>' : ""}
        ${outbound && message.status === "failed" ? `<p class="message-delivery-error" role="status">${escapeHtml(message.deliveryError?.message || "Meta no entregó este mensaje. El contenido se conserva.")}</p>` : ""}
        ${chatComposer.recoveryActions(message)}
        <div class="message-meta"><time title="${escapeHtml(date.toLocaleString("es-MX"))}">${escapeHtml(Number.isFinite(date.getTime()) ? messageTimeFormat.format(date) : "")}</time>${receipt}</div>
      </div>`;
    }).join("") + inboxSearch.gap(null)
    : `<div class="empty" data-thread-key="empty">Todavía no hay mensajes guardados.</div>`);
  updateMessageThread(thread, threadHtml, activeConversationId);
  thread.dataset.conversationId = activeConversationId;
  messageActions.sync(active, history);
  messageTools.syncForward();
  if (document.querySelector("#shippingDialog[open]")) shippingPanel?.sync?.(shippingMessages(active.id,active.channel));
  window.crmMotion?.thread(thread, active.id, messages, previousThreadConversationId === active.id && threadWasNearBottom);
  const follow = !restoreThreadPosition(thread, messageLoad) &&
    (previousThreadConversationId !== activeConversationId || threadWasNearBottom);
  if (follow) thread.scrollTop = thread.scrollHeight;
  thread.dataset.followBottom = String(follow);
  hydrateMediaAttachments(thread);
  threadMedia.observe();
  if (thread.dataset.followBottom === "true") requestAnimationFrame(() => {
    if (thread.dataset.followBottom === "true") thread.scrollTop = thread.scrollHeight;
  });
  highlightThreadSearch(false);
  inboxSearch.position(thread);
}

function updateMessageThread(thread, html, conversationId) {
  if (thread.dataset.conversationId !== conversationId) {
    thread.innerHTML = html;
    return;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = [...template.content.children];
  const existing = new Map([...thread.children].map(node => [node.dataset.threadKey, node]));
  next.forEach((candidate, index) => {
    const previous = existing.get(candidate.dataset.threadKey);
    let node = candidate;
    if (candidate.dataset.contentKey === "deleted" && previous?.querySelector(".attachment-list")) {
      // The gallery may still hold a copy of the media that was just withdrawn.
      threadMedia.leave();
    }
    if (previous && candidate.dataset.contentKey !== undefined && previous.dataset.contentKey === candidate.dataset.contentKey) {
      // Keep the live video/audio element; receipts can change independently.
      const meta = previous.querySelector(".message-meta");
      const nextMeta = candidate.querySelector(".message-meta");
      if (meta && nextMeta && meta.innerHTML !== nextMeta.innerHTML) meta.innerHTML = nextMeta.innerHTML;
      node = previous;
    } else if (previous && previous.outerHTML === candidate.outerHTML) {
      node = previous;
    }
    if (thread.children[index] !== node) thread.insertBefore(node, thread.children[index] || null);
  });
  while (thread.children.length > next.length) thread.lastElementChild.remove();
}

function updateReplyActions(conversation) {
  chatComposer.select(conversation, Boolean(remoteConfig.whatsappSendApiConfigured));
}

function focusReplyComposer() {
  const target = activeConversationId;
  const focused = document.activeElement;
  requestAnimationFrame(() => {
    if (activeConversationId !== target || getActiveView() !== "crm" ||
        (document.activeElement !== focused && document.activeElement !== document.body)) return;
    const form = document.getElementById("replyForm");
    if (!form || form.classList.contains("disabled")) return;
    form.elements.text?.focus({ preventScroll: true });
  });
}

function renderMessageBody(message) {
  let text = message.text || "";
  const files = message.attachments || [];
  if (!text || /^\[(image|video|audio|document|sticker)\]$/i.test(text.trim())) {
    text = files[0]?.caption || "";
  }
  if (/^\[(?:link|share)\]$/i.test(text.trim()) && files.length === 1 && sharedWebLink(files[0])) return "";
  return text ? `<p>${renderMessageText(text)}</p>` : "";
}

function renderMessageAttachments(attachments = [], message = {}) {
  if (!attachments?.length) return "";
  // A provider may deliver the same link as both the body and the only share.
  if (attachments.length === 1 && message.text && message.text.trim() === attachments[0].url &&
      sharedWebLink(attachments[0])) return "";
  return `
    <div class="attachment-list">
      ${attachments
        .map((attachment, index) => {
          if (["link", "share"].includes(attachment.type) && !attachment.storagePath) {
            const link = sharedWebLink(attachment);
            if (link) return `<p>${link}</p>`;
            // Only the authenticated media handler may open a private share.
            if (!message.id || !["messenger", "instagram"].includes(message.channel)) {
              return "<small>Enlace no disponible</small>";
            }
          }
          const label = getAttachmentLabel(attachment);
          const type = getAttachmentType(attachment);
          if (message.id && (attachment.storagePath || ["messenger", "instagram"].includes(message.channel))) {
            return renderMediaPreview(authenticatedMessageMediaUrl(message.id, index, label, type, attachment.ticket), type, label, attachment);
          }
          // WhatsApp images have a private copy keyed by media ID in either direction.
          // A temporary URL must not hide it. Uploads keep their message-specific route above.
          const whatsappPhoto = message.channel === "whatsapp" && type === "image" &&
            String(attachment.type).toLowerCase() !== "sticker" && /^\d{1,40}$/.test(attachment.id);
          if (attachment.url && !whatsappPhoto && !(attachment.id && type === "document" && typeof pdfPreviews !== "undefined" && pdfPreviews.isPdf(label, attachment.mimeType))) {
            return renderMediaPreview(attachment.url, type, label, attachment);
          }
          if (attachment.id) {
            return `
              <div class="message-media-frame is-loading"
                data-whatsapp-media-id="${escapeHtml(attachment.id)}" data-ticket="${escapeHtml(attachment.ticket || "")}"
                data-whatsapp-photo="${whatsappPhoto ? escapeHtml(message.at || "unknown") : ""}"
                data-media-type="${escapeHtml(type)}" data-media-mime="${escapeHtml(attachment.mimeType)}"
                data-media-size="${Number(attachment.size) || 0}" data-voice="${attachment.voice === true}"
                data-media-label="${escapeHtml(label)}">
                <span>Cargando ${escapeHtml(label)}</span>
              </div>
            `;
          }
          return `<small>${escapeHtml(label)}</small>`;
        })
        .map((html, index) => attachments.length > 1 ? `<div class="album-item" data-album-index="${index}">${html}</div>` : html)
        .join("")}
    </div>
  `;
}

function getAttachmentLabel(attachment = {}) {
  // The caption is message text. Never put it in a request URL or a download name.
  const explicitLabel = attachment.filename || attachment.title;
  if (explicitLabel) return explicitLabel;
  const type = String(attachment.type || "").toLowerCase();
  const mimeType = String(attachment.mimeType || "").toLowerCase();
  if (type === "audio" || mimeType.startsWith("audio/")) return "Audio de WhatsApp";
  if (type === "video" || mimeType.startsWith("video/")) return "Video";
  if (type === "image" || mimeType.startsWith("image/")) return "Foto";
  if (type === "document" || mimeType) return "Documento";
  return "archivo";
}

function getAttachmentType(attachment = {}) {
  const type = String(attachment.type || "").toLowerCase();
  if (["image", "photo", "sticker"].includes(type)) return "image";
  if (["video", "audio", "document", "file"].includes(type)) return type === "file" ? "document" : type;
  const mimeType = String(attachment.mimeType || "").toLowerCase();
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return inferAttachmentTypeFromName(getAttachmentLabel(attachment));
}

function normalizeMediaType(type) {
  const normalized = String(type || "").trim().toLowerCase();
  return MEDIA_TYPES.has(normalized) ? normalized : "";
}

function inferAttachmentTypeFromName(name, fallbackType = "document") {
  const value = String(name || "").trim().toLowerCase();
  if (value.startsWith("image/") || /\.(jpe?g|png|gif|webp|heic|heif|bmp|tiff?|avif)([?#].*)?$/i.test(value)) return "image";
  if (value.startsWith("video/") || /\.(mp4|mov|webm|m4v|3gp|3gpp|mkv|avi)([?#].*)?$/i.test(value)) return "video";
  if (value.startsWith("audio/") || /\.(mp3|ogg|oga|opus|wav|m4a|aac|amr|flac|weba)([?#].*)?$/i.test(value)) return "audio";
  if (
    value.startsWith("application/") ||
    value.startsWith("text/") ||
    /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|csv|txt|zip|rar)([?#].*)?$/i.test(value)
  ) {
    return "document";
  }
  if (fallbackType === "") return "";
  return normalizeMediaType(fallbackType) || "document";
}

function getMediaFileType(file, fallbackType = "") {
  if (!file) return normalizeMediaType(fallbackType) || "document";
  return (
    (!/^application\/(octet-stream|ogg)(;|$)/i.test(file.type) && inferAttachmentTypeFromName(file.type, "")) ||
    inferAttachmentTypeFromName(file.name, "") ||
    normalizeMediaType(fallbackType) ||
    "document"
  );
}

function validateMediaUpload(file, type, channel = "whatsapp") {
  if (!file) return "";
  if (channel === "instagram" && type === "document") return "Instagram permite fotos, videos y audio en este formulario.";
  const limit = channel === "whatsapp" ? MEDIA_UPLOAD_LIMITS[type] || MEDIA_UPLOAD_LIMITS.document : (type === "image" ? 8 : 25) * 1024 * 1024;
  if (file.size <= limit) return "";
  return `El archivo pesa ${formatBytes(file.size)}. Para ${getChannelLabel(channel)} el límite de ${getMediaTypeLabel(type)} es ${formatBytes(limit)}.`;
}

function getMediaTypeLabel(type) {
  return { image: "foto", video: "video", audio: "audio", document: "documento" }[type] || "archivo";
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  const mb = bytes / 1024 / 1024;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

function mediaUrlFilename(label = "", type = "") {
  const base =
    String(label || "")
      .split(/[\\/]/)
      .pop()
      ?.replace(/[?#]/g, "-")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120)
      // With /u, only unmatched surrogates (including a cut emoji) are replaced.
      .replace(/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/gu, "_") || "archivo";
  if (/\.[a-z0-9]{2,8}$/i.test(base)) return base;
  const extension = {
    image: "jpg",
    video: "mp4",
    audio: "ogg",
    document: "pdf",
  }[type] || "bin";
  return `${base}.${extension}`;
}

function mediaTicketQuery(ticket) {
  return ticket ? `?ticket=${encodeURIComponent(ticket)}` : "";
}

function authenticatedMediaUrl(mediaId, label = "archivo", type = "document", ticket = "") {
  const filename = mediaUrlFilename(label, type);
  return `${API_BASE}/api/media/whatsapp/${encodeURIComponent(mediaId)}/${encodeURIComponent(filename)}${mediaTicketQuery(ticket)}`;
}

function authenticatedMessageMediaUrl(messageId, index, label, type, ticket) {
  return `${API_BASE}/api/media/message/${encodeURIComponent(messageId)}/${index}/${encodeURIComponent(mediaUrlFilename(label, type))}${mediaTicketQuery(ticket)}`;
}

function renderSocialInboxStatus() {
  const status = document.getElementById("socialInboxStatus");
  if (!status || socialInboxSyncing || status.dataset.result) return;
  const pending = [];
  if (!remoteConfig.messengerPageConfigured) pending.push("Messenger");
  if (!remoteConfig.instagramAccountConfigured) pending.push("Instagram");
  status.textContent = pending.length
    ? `${pending.join(" e ")}: conexión pendiente con Meta. Usa Cargar para comprobar el acceso e importar conversaciones.`
    : "Carga conversaciones de Messenger e Instagram. Los mensajes nuevos llegan por la conexión de Meta.";
}

async function syncSocialInboxFromPanel() {
  if (socialInboxSyncing) return;
  const selected = document.getElementById("crmChannelFilter").value;
  const channels = ["messenger", "instagram"].includes(selected) ? [selected] : ["messenger", "instagram"];
  const button = document.getElementById("syncSocialInbox");
  const status = document.getElementById("socialInboxStatus");
  socialInboxSyncing = true;
  button.disabled = true;
  button.textContent = "Cargando conversaciones…";
  status.textContent = "Consultando mensajes en Meta…";
  const results = [];
  try {
    for (const channel of channels) {
      try {
        const result = await api("/api/meta/inbox/sync", { method: "POST", body: JSON.stringify({ channel, after: socialInboxCursors.get(channel) || "" }) });
        socialInboxCursors.set(channel, result.nextAfter || "");
        applyRemoteState(result);
        results.push(`${getChannelLabel(channel)}: ${result.conversations.length} conversaciones; ${result.imported} mensajes nuevos${result.nextAfter ? ". Hay más conversaciones por cargar" : ""}${result.messagesHaveMore ? ". Algunas conversaciones tienen más historial en Meta" : ""}.`);
      } catch (error) { results.push(`${getChannelLabel(channel)}: ${error.message}`); }
    }
    status.dataset.result = "true";
    status.textContent = results.join(" ");
    renderCrm();
  } finally {
    socialInboxSyncing = false;
    button.disabled = false;
    button.textContent = [...socialInboxCursors.values()].some(Boolean) ? "Cargar más conversaciones" : "Cargar Messenger e Instagram";
  }
}

function renderMediaPreview(url, type, label, attachment) {
  if (!/^https?:\/\//i.test(url) && !url.startsWith("blob:") && !url.startsWith("/")) return `<span>Archivo sin dirección válida</span>`;
  return threadMedia.preview(url, type, label, attachment);
}

async function hydrateMediaAttachments(root) {
  const frames = [...root.querySelectorAll("[data-whatsapp-media-id]")];
  await Promise.all(
    frames.map(async (frame) => {
      const mediaId = frame.dataset.whatsappMediaId || "";
      const label = frame.dataset.mediaLabel || "archivo";
      const fallbackType = frame.dataset.mediaType || "document";
      if (!mediaId || frame.classList.contains("is-ready")) return;
      try {
        let url = authenticatedMediaUrl(mediaId, label, fallbackType, frame.dataset.ticket);
        const photoAt = frame.dataset.whatsappPhoto;
        if (photoAt) url += (url.includes("?") ? "&" : "?") + "photo=1";
        frame.classList.remove("is-loading", "is-error");
        frame.classList.add("is-ready");
        frame.innerHTML = renderMediaPreview(url, fallbackType, label, { voice: frame.dataset.voice === "true",
          mimeType: frame.dataset.mediaMime, size: Number(frame.dataset.mediaSize),
          oldPhoto: photoAt && Date.now() - Date.parse(photoAt) > 7 * 86400000 });
      } catch {
        frame.classList.remove("is-loading");
        frame.classList.add("is-error");
        frame.innerHTML = `<span>No se pudo cargar ${escapeHtml(label)}</span>`;
      }
    }),
  );
}

async function handleSaleSubmit(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (saleSaveInFlight) return;
  const session = remoteSession;
  const data = Object.fromEntries(new FormData(form));
  const products = new FormData(form).getAll("products");
  if (!products.length) {
    toast("Selecciona al menos un producto");
    return;
  }
  const sale = {
    id: uid("sale"),
    phone: normalizePhone(data.phone),
    products,
    product: products.join(", "),
    amount: parseMoney(data.amount),
    date: data.date || today(),
    sourceConversationId: data.sourceConversationId || "",
  };

  if (!sale.phone || !(sale.amount > 0)) {
    toast("Revisa el número de WhatsApp y escribe un monto mayor que cero.");
    return;
  }
  const manualAdId = normalizeAdId(data.adId);
  let saveMessage = "Venta registrada";
  if (manualAdId && isPhoneUsedAsAdId(manualAdId, sale.phone)) {
    applyKnownSaleAttribution(sale);
    saveMessage = "Venta registrada. Ignoré ese número porque es el WhatsApp del cliente.";
  } else if (manualAdId) {
    applyManualAdAttribution(sale, data.adId);
  } else {
    applyKnownSaleAttribution(sale);
  }
  if (saleExistsInState(sale)) {
    render();
    toast("Venta registrada. Ya estaba guardada en el historial.");
    form.reset();
    form.elements.date.value = today();
    return;
  }
  const submitButton = form.querySelector('button[type="submit"]');
  const originalButtonText = submitButton?.textContent || "Guardar venta";
  try {
    saleSaveInFlight = true;
    if (submitButton) {
      submitButton.disabled = true;
      submitButton.textContent = "Guardando...";
    }
    const saved = await saveSale(sale, saveMessage);
    if (session === remoteSession && saved) {
      form.reset();
      form.elements.date.value = today();
    }
  } finally {
    if (session === remoteSession) saleSaveInFlight = false;
    if (session === remoteSession && submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = originalButtonText;
    }
  }
}

function applyManualAdAttribution(sale, adIdInput, options = {}) {
  const adId = normalizeAdId(adIdInput);
  if (!adId) {
    if (options.clearWhenEmpty) {
      sale.adId = "";
      sale.campaign = "";
      sale.campaignId = "";
      sale.adset = "";
      sale.ad = "";
      sale.attributionSource = "";
    }
    return sale;
  }
  if (isPhoneUsedAsAdId(adId, sale.phone)) {
    return applyKnownSaleAttribution(sale);
  }
  const matchedAd = findAdById(adId);
  sale.adId = adId;
  sale.campaign = matchedAd?.campaign || sale.campaign || "";
  sale.campaignId = matchedAd?.campaignId || sale.campaignId || "";
  sale.adset = matchedAd?.adset || sale.adset || "";
  sale.ad = adName(matchedAd) || sale.ad || "";
  sale.attributionSource = "manual_ad_id";
  return sale;
}

async function saveSale(sale, message) {
  const session = remoteSession;
  try {
    // Only preferences are stored locally. An in-memory edit would disappear on reload.
    const remoteState = await api("/api/sales", { method: "POST", body: JSON.stringify(sale) });
    if (session !== remoteSession) return false;
    if (!remoteState.sales?.some(row => row.id === sale.id)) {
      throw new Error("El servidor no confirmó esta venta. Revisa el historial antes de repetirla.");
    }
    applyRemoteState(remoteState);
    render();
    toast(message);
    return true;
  } catch (error) {
    if (session !== remoteSession) return false;
    if (isMetaQuotaError(error) && (await recoverSaleSaveAfterMetaQuota(sale))) {
      if (session !== remoteSession) return false;
      render();
      toast("Venta registrada. Meta Ads sigue sin cuota, pero no bloqueó la venta.");
      return true;
    }
    if (session === remoteSession) toast("No se confirmó la venta. " + formatActionError(error));
    return false;
  }
}

function formatActionError(error) {
  if (isMetaQuotaError(error)) {
    return "Meta Ads agotó su cuota. Revisa el historial antes de capturar la venta otra vez.";
  }
  return String(error?.message || "Intenta de nuevo.");
}

// A provider error can arrive after the sale was committed. Check only the
// exact row on the server. A second POST can repeat the Meta conversion.
async function recoverSaleSaveAfterMetaQuota(sale) {
  return confirmRemoteSaleSaved(sale, { attempts: 5, delayMs: 350 });
}

async function confirmRemoteSaleSaved(sale, options = {}) {
  if (!sale?.id) return false;
  const session = remoteSession;
  const attempts = Math.max(1, Number(options.attempts || 3));
  const delayMs = Math.max(0, Number(options.delayMs || 400));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await wait(delayMs * attempt);
    if (session !== remoteSession) return false;
    try {
      const remoteState = await api("/api/state?compact=1");
      if (session !== remoteSession) return false;
      const saved = remoteState.sales?.find(row => row.id === sale.id);
      if (!saved || (sale.adId != null && String(saved.adId || "") !== sale.adId)) continue;
      serverAvailable = true;
      mergeRemoteState({ partial:true, sales:[saved] });
      saveState();
      return true;
    } catch {
      if (session !== remoteSession) return false;
    }
  }
  return false;
}

function saleExistsInState(sale) {
  return Boolean(findMatchingSale(sale));
}

function findMatchingSale(sale) {
  return (state.sales || []).find((item) => saleMatches(item, sale));
}

function saleMatches(item, sale) {
  if (sale.id && item.id === sale.id) return true;
  const samePhone = normalizePhone(item.phone) === normalizePhone(sale.phone);
  const sameDate = String(item.date || "") === String(sale.date || "");
  const sameAmount = Number(item.amount || 0) === Number(sale.amount || 0);
  const sameProducts = getSaleProducts(item).join("|") === getSaleProducts(sale).join("|");
  const itemAd = normalizeAdId(item.adId);
  const saleAd = normalizeAdId(sale.adId);
  const sameAd = !itemAd || !saleAd || itemAd === saleAd;
  return samePhone && sameDate && sameAmount && sameProducts && sameAd;
}

function isMetaQuotaError(error) {
  return /quota|cuota|limit|rate/i.test(String(error?.message || error || ""));
}

async function editSaleAdId(saleId) {
  const sale = state.sales.find((item) => item.id === saleId);
  if (!sale) return;
  const current = normalizeAdId(sale.adId);
  const next = prompt("Pega el ID del anuncio que aparece en Business Suite. Déjalo vacío para quitarlo.", current);
  if (next === null) return;
  if (isPhoneUsedAsAdId(next, sale.phone)) {
    toast("Ese número es el WhatsApp del cliente, no el ID del anuncio.");
    return;
  }
  const updated = applyManualAdAttribution({ ...sale }, next, { clearWhenEmpty: true });
  await saveSale(updated, updated.adId ? "ID de anuncio guardado" : "ID de anuncio quitado");
}

function getActiveConversation() {
  return (state.conversations || []).find((item) => item.id === activeConversationId);
}

async function saveConversationPatch(patch, message) {
  const conversation = getActiveConversation();
  if (!conversation) return;
  const updated = { ...conversation, ...patch };
  try {
    const { crmAvatarUrl: _avatar, unread: _count, unansweredCount: _pending, crmRawUnread: _raw, ...details } = updated;
    const remoteState = await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, {
      method: "POST",
      body: JSON.stringify(details),
    });
    applyRemoteState(remoteState);
    renderCrm();
    toast(message);
  } catch (error) {
    toast(error.message);
  }
}

function showSaleAttribution(attribution, manual = false) {
  const status = document.getElementById("saleAttributionStatus");
  status.textContent = attribution?.adId
    ? `${manual ? "ID indicado manualmente" : "Anuncio detectado"}: ${attribution.adId}${attribution.ad ? ` · ${attribution.ad}` : ""}`
    : "Meta no entregó un ID de anuncio para esta conversación. Puedes guardar la venta sin atribución o indicar un ID verificado.";
}

let shippingPanel, shippingScope;

// Only for protected shipping operations. The visible matching code is
// never accepted as a credential. Browser approval survives a CRM sign-out.
function shippingBrowser() {
  if (accessRole !== "sales") return {};
  const key = "bormex_shipping_browser_v1";
  try {
    let token = localStorage.getItem(key);
    if (!/^[a-f0-9]{64}$/.test(token || "")) {
      token = Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
      localStorage.setItem(key,token);
    }
    return {deviceToken:token};
  } catch {
    throw new Error("Permite el almacenamiento de este sitio para que Guías recuerde el equipo.");
  }
}

// A new dialog, even for the same contact, invalidates outstanding work.
function shippingGuard(conversationId, valid = () => true) {
  const scope = shippingScope;
  function check() {
    const chat = getActiveConversation();
    if (!scope || scope !== shippingScope || scope.session !== remoteSession || !panelCode ||
        scope.role !== accessRole || getActiveView() !== "crm" || scope.id !== conversationId ||
        chat?.id !== conversationId || scope.channel !== chat.channel || scope.phone !== chat.phone ||
        scope.contactId !== chat.contactId || scope.account !== chat.businessAccountId ||
        !document.querySelector("#shippingDialog[open]") || !valid()) {
      throw new Error("El chat o la sesión cambió. Vuelve a abrir Guías desde el contacto.");
    }
  }
  check();
  return check;
}

function shippingMessages(id, channel, older = []) {
  const rows = new Map(), hidden = new Set();
  // A search hit can be years away from the current order. Let the seller
  // choose it explicitly. Continuous history overrides any duplicate hit.
  const context = inboxSearch.contextRows(id).map(row => ({ ...row, manualOnly:true }));
  for (const message of [...context, ...older, ...messageTools.history(id)]) {
    if (!message?.id || message.conversationId !== id || message.direction !== "inbound" ||
        (message.channel && message.channel !== channel)) continue;
    if (message.hidden || message.revoked || messageTools.isHidden(message)) {
      hidden.add(message.id);
      rows.delete(message.id);
      continue;
    }
    if (message.type === "unsupported" && messageTools.whatsAppNotice(message)) continue;
    if (hidden.has(message.id) || typeof message.text !== "string" || !message.text.trim()) continue;
    const {id:messageId, conversationId, direction, text, at, type} = message;
    rows.set(messageId, {id:messageId, conversationId, direction, text, at, type, manualOnly:message.manualOnly===true});
  }
  return [...rows.values()].sort((a,b) => Date.parse(a.at) - Date.parse(b.at) || String(a.id).localeCompare(String(b.id)));
}

// Read only on demand. Do not move the thread, mark messages as read or
// change its pagination. Each new search can retrieve three earlier pages.
function shippingHistory(id, channel) {
  let cursor, older = [];
  return async valid => {
    const check = shippingGuard(id, valid);
    const meta = conversationMessageState.get(id);
    let next = cursor ?? (meta?.loaded ? meta : {hasMore:true});
    const batch = [];
    for (let page = 0; next.hasMore && page < 3; page++) {
      const params = new URLSearchParams({limit:"200"});
      if (next.nextBefore) {
        params.set("before", next.nextBefore);
        if (next.nextBeforeId) params.set("beforeId", next.nextBeforeId);
      }
      const result = await api("/api/conversations/" + encodeURIComponent(id) + "/messages?" + params,
        {cache:"no-store", redirect:"error"});
      check();
      if (result.conversationId !== id || !Array.isArray(result.messages)) throw new Error("No se pudo verificar el historial de este chat.");
      batch.push(...result.messages);
      const {hasMore, nextBefore, nextBeforeId} = result;
      if (hasMore && (!nextBefore || (nextBefore === next.nextBefore && nextBeforeId === next.nextBeforeId))) {
        throw new Error("No se pudo avanzar en el historial del chat.");
      }
      next = {hasMore, nextBefore, nextBeforeId};
    }
    cursor = next;
    older = shippingMessages(id, channel, [...older, ...batch]);
    return older;
  };
}

function hasShippingForm(chat) {
  return Boolean(chat.shippingFormAt && Date.parse(chat.shippingFormAt)>Date.now()-30*86400000);
}

function openShipping() {
  const chat = getActiveConversation();
  if (!chat || getActiveView() !== "crm" || !["ads", "sales"].includes(accessRole)) return;
  if (!panelCode || !window.BormexShipping) return toast("Actualiza el CRM para volver a cargar Guías.");
  window.crmStages?.closePreview();
  document.querySelectorAll("#crmView .chat-popover[open]").forEach(menu => menu.open = false);
  const {id,channel} = chat;
  shippingScope = {id, channel, phone:chat.phone, contactId:chat.contactId, account:chat.businessAccountId,
    session:remoteSession, role:accessRole};
  shippingPanel ??= window.BormexShipping.create({
    api: (action, body) => {
      shippingGuard(body.conversationId);
      return api("/api/shipping", {method:"POST", body:JSON.stringify({...body,action,...shippingBrowser()}), redirect:"error"});
    },
    download: downloadShippingLabel,
    share: shareShippingDraft,
    syncRequest: (chat,id) => chatComposer.syncShippingFlow?.(chat,id),
    print: printShippingLabel,
  });
  const name = getConversationDisplayName(chat);
  const phone = chat.channel === "whatsapp" ? chat.phone || chat.contactId :
    (chat.phone === chat.contactId ? "" : chat.phone);
  shippingPanel.open({
    server:API_BASE, conversationId:id, name:name !== chat.contactId && /\p{L}/u.test(name) ? name : "", role:accessRole,
    phone:phone || "", channel, identity:[channel,chat.businessAccountId,chat.contactId,chat.phone],
    messages:shippingMessages(id,channel),
    history:shippingHistory(id,channel),
  });
}

// Fetch the private PDF with the existing session. No login or provider URL in a link.
async function shippingDocument(conversationId, id, check, trackingOnly = false) {
  check();
  if (!id) throw new Error("Selecciona una guía de este chat.");
  const res = await fetch(API_BASE + "/api/shipping", {
    method:"POST", cache:"no-store", redirect:"error",
    headers:{"content-type":"application/json", authorization:"Basic " + btoa("panel:" + panelCode)},
    body:JSON.stringify({action:"label",conversationId,id,...(trackingOnly ? {trackingOnly:true} : {}),...shippingBrowser()}),
  });
  check();
  if (res.status === 403) throw Object.assign(new Error("Vuelve a comprobar el acceso de este equipo a Guías."),{status:403});
  if (res.status === 409) {
    const detail = await res.json().catch(() => null);
    check();
    const error = new Error(detail?.error || "Revisa el estado de la guía en Historial.");
    if (detail?.unavailable === true) error.unavailableLabel = id;
    throw error;
  }
  if (trackingOnly) {
    const detail = res.ok && await res.json().catch(() => null);
    check();
    if (!detail?.tracking) throw new Error("No se pudo comprobar el rastreo con Skydropx. Actualiza la guía.");
    return detail.tracking;
  }
  if (!res.ok || !/^application\/pdf(?:;|$)/i.test(res.headers.get("content-type") || "")) {
    throw new Error("No se pudo descargar la guía. Revisa la sesión y actualiza el envío.");
  }
  const pdf = await res.blob();
  if (pdf.size > 16 * 1024 * 1024 || await pdf.slice(0,5).text() !== "%PDF-") throw new Error("El PDF de la guía no es válido.");
  check();
  return pdf;
}

function shippingFileName(value) {
  return "Guia-" + String(value).replace(/[^a-z0-9_-]+/ig, "-").slice(0,80) + ".pdf";
}

async function downloadShippingLabel(conversationId, id, valid) {
  const check = shippingGuard(conversationId,valid);
  const pdf = await shippingDocument(conversationId,id,check);
  check();
  const url = URL.createObjectURL(pdf);
  const link = document.createElement("a");
  link.href = url;
  link.download = shippingFileName(id);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function shareShippingDraft(conversationId, {text = "", labelId, tracking = "", shippingFlow}, valid) {
  const check = shippingGuard(conversationId,valid);
  const scope = shippingScope;
  const busy = "Ya hay un borrador, una cita o un envío en curso. Termínalo o retíralo antes de preparar otro.";
  const ready = () => {
    if (document.querySelector("#messageThread.is-forwarding")) throw new Error("Termina la selección de mensajes antes de preparar otro.");
    if (!chatComposer.canForwardTo(conversationId)) throw new Error(busy);
  };
  ready();
  const files = [];
  const textOnly = labelId && scope.channel === "instagram";
  const number = String(tracking || "").trim();
  if (textOnly) {
    if (!number) throw new Error("Instagram no admite PDF en el CRM. Actualiza la guía para obtener el rastreo.");
    const verified = await shippingDocument(conversationId,labelId,check,true);
    check();
    if (verified !== number) throw new Error("Cambió el número de rastreo. Actualiza la guía antes de enviarla.");
    text = "Tu número de rastreo es " + number + ".";
  } else if (labelId) {
    const pdf = await shippingDocument(conversationId,labelId,check);
    check();
    const file = new File([pdf], shippingFileName(number || labelId), {type:"application/pdf"});
    const error = validateMediaUpload(file,"document",scope.channel);
    if (error) throw new Error(error);
    files.push(file);
    if (number && !text.includes(number)) text = [text,"Tu número de rastreo es " + number + "."].filter(Boolean).join("\n");
  }
  if (!shippingFlow && !files.length && !text.trim()) throw new Error("Falta el texto para revisar en el chat.");
  check();
  // The composer owns all draft, reply, recording and send locks. It only
  // stages the text and local file here, including when a service window expired.
  ready();
  if (shippingFlow) {
    if (scope.channel !== "whatsapp" || labelId || text || !chatComposer.prepareShippingFlow?.(conversationId,shippingFlow)) {
      throw new Error("No se pudo preparar el formulario de WhatsApp. Actualiza Guías y vuelve a intentarlo.");
    }
  } else if (!chatComposer.prepareForward(conversationId,{text,files})) {
    throw new Error(busy);
  }
  requestAnimationFrame(() => {
    if (scope !== shippingScope || scope.session !== remoteSession || getActiveView() !== "crm" ||
        getActiveConversation()?.id !== conversationId || document.querySelector("dialog[open]:not(#shippingDialog)")) return;
    document.getElementById("replyForm")?.elements.text?.focus({preventScroll:true});
    if (shippingFlow) return; // The preview already describes the next step, even if the window closed.
    toast(textOnly ? "Instagram no admite PDF en el CRM. Revisa el rastreo y pulsa Enviar." :
      "Borrador listo. Revísalo y pulsa Enviar en el chat.");
  });
}

// The native PDF frame can be blank in WebKit. Print a separate local HTML
// document containing only the rendered pages, at the size of the source PDF.
async function printShippingLabel(conversationId,id,valid) {
  const check = shippingGuard(conversationId,valid);
  const pdf = await shippingDocument(conversationId,id,check);
  check();
  const dialog = document.querySelector("#shippingDialog[open]");
  const frame = document.createElement("iframe");
  frame.title = "Impresión de la guía";
  frame.setAttribute("aria-hidden","true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;left:-12000px;top:0;width:1000px;height:1200px;border:0;pointer-events:none";
  let task, cleanup;
  function dispose() {
    clearTimeout(cleanup);
    dialog.removeEventListener("close",dispose);
    frame.remove();
  }
  try {
    const [lib, bytes] = await Promise.all([import("./vendor/pdfjs-6.5.438/pdf.min.mjs"), pdf.arrayBuffer()]);
    check();
    lib.GlobalWorkerOptions.workerSrc = new URL("vendor/pdfjs-6.5.438/pdf.worker.min.mjs",document.baseURI).href;
    task = lib.getDocument({data:new Uint8Array(bytes), isEvalSupported:false, useWasm:false, useSystemFonts:true});
    const doc = await task.promise;
    check();
    if (!doc.numPages) throw new Error();
    // Bound total canvas memory when a carrier includes additional pages.
    const maxSide = Math.min(2400, Math.sqrt(32_000_000 / doc.numPages));
    document.body.append(frame);
    dialog.addEventListener("close",dispose,{once:true});
    const pageDoc = frame.contentDocument, style = pageDoc.createElement("style");
    pageDoc.title = "Guía de envío";
    pageDoc.head.append(style);
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      check();
      const base = page.getViewport({scale:1});
      if (i === 1) style.textContent = "@page{size:" + base.width + "pt " + base.height + "pt;margin:0}" +
        "body{margin:0}canvas{display:block;max-width:100%}canvas+canvas{break-before:page;page-break-before:always}";
      const viewport = page.getViewport({scale:Math.min(4,maxSide / Math.max(base.width,base.height))});
      const canvas = pageDoc.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = base.width + "pt";
      canvas.style.height = base.height + "pt";
      await page.render({canvas,viewport,intent:"print",background:"white"}).promise;
      check();
      pageDoc.body.append(canvas);
      page.cleanup();
    }
    await new Promise(resolve => requestAnimationFrame(resolve));
    check();
    frame.contentWindow.addEventListener("afterprint",dispose,{once:true});
    cleanup = setTimeout(dispose,120000);
    frame.contentWindow.print();
  } catch {
    dispose();
    check();
    throw new Error("No se pudo abrir la impresión. Usa Descargar PDF e imprime el archivo.");
  } finally {
    task?.destroy().catch(() => {});
  }
}

function reviewFromConversation() {
  const chat = getActiveConversation();
  if (!accessRole || accessRole === "guest" || getActiveView() !== "crm") return;
  const session = remoteSession, role = accessRole;
  if (!chat) {
    // The ticket beside the chat list is available before a chat is selected.
    setView("reviews", { name:"Adjunta los archivos desde tu dispositivo.",
      valid:() => remoteSession === session && accessRole === role, back:() => setView("crm") });
    return;
  }
  const { id, channel, phone, contactId } = chat;
  const valid = () => {
    const current = state.conversations.find(row => row.id === id);
    return remoteSession === session && accessRole === role && !!current && current.channel === channel &&
      current.phone === phone && current.contactId === contactId;
  };
  setView("reviews", {
    chatId: id, name: getConversationDisplayName(chat), valid,
    back() {
      if (!valid()) return;
      setView("crm");
      window.crmStages?.reveal?.(id);
      openInboxConversation(id);
    },
    async attribution() {
      let found = getConversationAttribution(chat);
      if (serverAvailable) {
        try {
          const data = await api("/api/sales/attribution?conversationId=" + encodeURIComponent(id));
          found = data.attribution;
        } catch { /* Fall back to a known reference from this conversation. */ }
      }
      const adId = normalizeAdId(found?.adId);
      return valid() && /^\d{8,32}$/.test(adId) && !isPhoneUsedAsAdId(adId, phone || contactId) ? adId : "";
    },
  });
}

async function saveConversationAd(event) {
  event.preventDefault();
  const conversation = getActiveConversation();
  if (!conversation) return;
  const data = Object.fromEntries(new FormData(event.target));
  const adId = normalizeAdId(data.adId);
  if (isPhoneUsedAsAdId(adId, conversation.phone || conversation.contactId || conversation.id)) {
    toast("Ese número es el WhatsApp del cliente, no el ID del anuncio.");
    return;
  }
  const matchedAd = findAdById(adId);
  await saveConversationPatch(
    {
      adId,
      ad: data.adName || adName(matchedAd) || "",
      adset: matchedAd?.adset || conversation.adset || "",
      campaign: matchedAd?.campaign || conversation.campaign || "",
      campaignId: matchedAd?.campaignId || conversation.campaignId || "",
      attributionSource: adId ? "manual_conversation_ad_id" : conversation.attributionSource || "",
    },
    "Anuncio guardado",
  );
}

async function saveConversationFollowUp(event) {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target));
  await saveConversationPatch(
    {
      followUpAt: data.followUpAt || "",
      followUpContact: normalizePhone(data.followUpContact),
      followUpNote: data.followUpNote || "",
      followUpNotifiedAt: "",
    },
    "Seguimiento guardado",
  );
}

document.getElementById("crmContactContent").addEventListener("input", event => {
  const form = event.target.closest("[data-contact-name-form]");
  if (form && event.target.name === "name") nameDrafts.set(form.dataset.chatId, event.target.value);
});

async function saveContactName(event) {
  event.preventDefault();
  // Submit is delegated to document. Read the form that submitted and pin its chat.
  const form = event.target;
  const id = form.dataset.chatId;
  const conversation = getActiveConversation();
  if (conversation?.id !== id || savingNames.has(id)) return;
  const input = form.elements.namedItem("name");
  const button = form.querySelector("button");
  const name = input.value.trim();
  if (!name) return toast("Escribe un nombre");
  const session = remoteSession;
  savingNames.add(id);
  nameDrafts.set(id, name);
  input.readOnly = button.disabled = true;
  button.textContent = "Guardando…";
  try {
    const delta = await api("/api/conversations/" + encodeURIComponent(id), {
      method: "POST", body: JSON.stringify({ customName:name, previousName:conversation.customName || "" }),
    });
    if (session !== remoteSession) return;
    const saved = delta.conversations?.find(row => row.id === id);
    if (saved?.customName !== name) throw new Error("El servidor no confirmó el cambio.");
    nameDrafts.delete(id);
    applyRemoteState({ partial:true, conversations:[saved] });
    toast("Nombre guardado en el CRM");
  } catch (error) {
    if (session !== remoteSession) return;
    if (error.status === 409) inboxSync.wake();
    toast("No se guardó el nombre. " + error.message);
  } finally {
    if (session === remoteSession) {
      savingNames.delete(id);
      if (form.isConnected) {
        input.readOnly = button.disabled = false;
        button.textContent = "Guardar nombre";
        input.value = nameDrafts.get(id) ?? name;
      }
      if (getActiveView() === "crm") renderCrm();
    }
  }
}

async function runFollowups() {
  try {
    const result = await api("/api/followups/run", { method: "POST", body: JSON.stringify({}) });
    await syncFromServer();
    render();
    toast(result.notified ? `Avisos enviados: ${result.notified}` : "No hay avisos vencidos");
  } catch (error) {
    toast(error.message);
  }
}

function openWhatsAppDraft() {
  const conversation = getActiveConversation();
  const form = document.getElementById("replyForm");
  if (!conversation || conversation.channel !== "whatsapp") {
    toast("Este acceso directo solo aplica para WhatsApp");
    return;
  }
  const text = form.elements.text.value.trim();
  const mediaFile = chatComposer.hasFiles();
  if (!text && !mediaFile) {
    toast("Escribe un mensaje o selecciona un archivo");
    return;
  }
  const phone = avatarPhone(conversation.phone || conversation.contactId);
  if (!/^\d{7,15}$/.test(phone)) return toast("Revisa el número del contacto.");
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text || "")}`, "_blank", "noopener,noreferrer");
  if (mediaFile) {
    toast("WhatsApp se abrió con el texto. Adjunta los archivos en esa ventana.");
    return;
  }
  toast("Se abrió WhatsApp con el texto listo");
}

function applyRemoteState(remoteState) {
  remoteRequestVersion += 1;
  mergeRemoteState(remoteState);
  saveState();
}

function mergeRemoteState(remoteState = {}) {
  const deletedCollection = String(remoteState.deleted?.collection || "");
  const deletedId = String(remoteState.deleted?.id || "");
  if (deletedCollection && deletedId && Array.isArray(state[deletedCollection])) {
    state[deletedCollection] = state[deletedCollection].filter((item) => String(item?.id || "") !== deletedId);
  }
  const partial = remoteState.partial === true;
  state.conversations = mergeRemoteRows(state.conversations, remoteState.conversations, ["updatedAt", "lastAt"]);
  state.messages = mergeRemoteRows(state.messages, remoteState.messages, ["at"]);
  for (const collection of ["sales", "leads", "spend", "ads"]) {
    if (!Array.isArray(remoteState[collection])) continue;
    state[collection] = partial
      ? mergeRemoteRows(state[collection], remoteState[collection], ["updatedAt", "date"])
      : remoteState[collection];
  }
  state.crmTags = Array.isArray(remoteState.crmTags) ? remoteState.crmTags : state.crmTags;
  state.campaignPeriods = Array.isArray(remoteState.campaignPeriods) ? remoteState.campaignPeriods : state.campaignPeriods;
  state.rules = remoteState.rules || state.rules;
  state.lastAdsSync = remoteState.lastAdsSync || state.lastAdsSync;
  state.lastAdsRange = remoteState.lastAdsRange || state.lastAdsRange;
}

function mergeRemoteRows(localRows = [], remoteRows, dateFields = []) {
  if (!Array.isArray(remoteRows)) return localRows || [];
  if (!remoteRows.length && (localRows || []).length) return localRows;
  const rows = new Map();
  for (const row of localRows || []) {
    const id = String(row?.id || "");
    if (id) rows.set(id, row);
  }
  for (const row of remoteRows) {
    const id = String(row?.id || "");
    if (!id) continue;
    const existing = rows.get(id);
    rows.set(id, mergeRemoteRow(existing, row, dateFields));
  }
  return [...rows.values()];
}

function mergeRemoteRow(existing, incoming, dateFields = []) {
  // A late history page, reaction or receipt must never restore withdrawn
  // content. A deletion delta may contain only the ID and the new status.
  if ((existing?.conversationId || incoming.conversationId) &&
      (incoming.deleted || incoming.status === "deleted" || existing?.deleted || existing?.status === "deleted")) {
    const { id, conversationId, channel, direction, at, deletedAt } = { ...existing, ...incoming };
    return { id, conversationId, channel, direction, at, deletedAt, deleted:true, status:"deleted",
      type:"deleted", text:"", attachments:[], windowEligible:false };
  }
  if (!existing) return incoming;
  const existingTime = newestRecordTime(existing, dateFields);
  const incomingTime = newestRecordTime(incoming, dateFields);
  const merged = incomingTime < existingTime ? { ...incoming, ...existing } : { ...existing, ...incoming };
  // A slow history page can carry the old placeholder even after the
  // live inbox supplied the original message. Keep the verified content
  // in both arrival orders, while still merging receipts and reactions.
  if ((existing.type === "unsupported" || incoming.type === "unsupported") &&
      existing.channel === "whatsapp" && incoming.channel === "whatsapp" &&
      existing.conversationId === incoming.conversationId && existing.direction === incoming.direction) {
    const empty = row => messageTools.whatsAppNotice(row) && !row.attachments?.length;
    const original = empty(existing) ? incoming : empty(incoming) ? existing : null;
    if (original && !empty(original) && (original.text || original.attachments?.length)) {
      merged.text = original.text || "";
      merged.attachments = original.attachments || [];
      merged.type = original.type;
      if (!original.unsupportedInfo) delete merged.unsupportedInfo;
      delete merged.waLeadCopy;
    }
  }
  // The form indicator is removed from the complete chat row when seen.
  // Never resurrect it from an older page merged after that update.
  if (dateFields.includes("lastAt") && (existing.shippingFormAt || incoming.shippingFormAt)) {
    const current = incomingTime < existingTime ? existing : incoming;
    if (!current.shippingFormAt && current.updatedAt) delete merged.shippingFormAt;
  }
  if (existing.replyTo?.deleted && existing.replyTo.id === (incoming.replyToId || incoming.replyTo?.id)) {
    merged.replyTo = existing.replyTo;
  }
  // An in-flight history refresh may finish after the user changes an emoji.
  if (existing.direction === "outbound" && incoming.direction === "outbound") {
    // A late POST response or old history page cannot undo a newer WhatsApp receipt.
    const rank = { sent: 1, failed: 2, delivered: 3, read: 4 };
    const best = rank[existing.status] > rank[incoming.status] ? existing : incoming;
    if (best.status) merged.status = best.status;
    if (["read","delivered"].includes(merged.status)) delete merged.deliveryError;
  }
  if (existing.reactionVersion || incoming.reactionVersion) {
    const newest = (existing.reactionVersion || 0) > (incoming.reactionVersion || 0) ? existing : incoming;
    for (const field of ["reactionVersion", "reactions", "reactionError"]) merged[field] = newest[field];
  }
  // A contact rename and a new message can cross in flight. Compare alias
  // versions separately so neither operation erases the other.
  const alias = (Date.parse(incoming.customNameUpdatedAt) || 0) > (Date.parse(existing.customNameUpdatedAt) || 0)
    ? incoming : existing;
  if (alias.customNameUpdatedAt && alias.customName) {
    merged.name = merged.customName = alias.customName;
    merged.customNameUpdatedAt = alias.customNameUpdatedAt;
  }
  if (incomingTime < existingTime) return merged;
  for (const field of ["customName", "avatarUrl", "profilePic", "picture", "tags"]) {
    if ((incoming[field] === "" || incoming[field] === undefined || incoming[field] === null) && existing[field] !== undefined) {
      merged[field] = existing[field];
    }
  }
  return merged;
}

function newestRecordTime(row, dateFields = []) {
  const values = [...dateFields, "updatedAt", "lastAt", "at"]
    .map((field) => Date.parse(String(row?.[field] || "")))
    .filter(Number.isFinite);
  return values.length ? Math.max(...values) : 0;
}

function persistAndRender(message) {
  saveState();
  render();
  toast(message);
}

function toast(message, { aboveComposer = false } = {}) {
  const element = document.getElementById("toast");
  element.style.bottom = aboveComposer ? (document.getElementById("replyForm").offsetHeight + 12) + "px" : "";
  element.textContent = normalizeToastMessage(message);
  element.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove("show"), 2200);
}

function normalizeToastMessage(message) {
  const text = String(message || "");
  if (/^the quota has been exceeded\.?$/i.test(text.trim())) {
    return "Meta Ads agotó su cuota. Esto no bloquea registrar ventas; guarda la venta otra vez si no viste “Venta registrada”.";
  }
  return text;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toCsv(rows, columns) {
  const header = columns.join(",");
  const body = rows
    .map((row) =>
      columns
        .map((column) => {
          const value = row[column] ?? "";
          return `"${String(value).replaceAll('"', '""')}"`;
        })
        .join(","),
    )
    .join("\n");
  return `${header}\n${body}`;
}

function download(filename, text, type = "text/plain") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function parseCsv(text) {
  const rows = [];
  let current = "";
  let row = [];
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '"' && quoted && next === '"') {
      current += '"';
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(current);
      current = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(current);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      current = "";
      row = [];
    } else {
      current += char;
    }
  }
  row.push(current);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);

  if (quoted) throw new Error("Faltan comillas de cierre en el CSV.");
  const [headers = [], ...records] = rows;
  const shifted = records.findIndex(row => row.length !== headers.length);
  if (shifted !== -1) throw new Error(`El registro ${shifted + 1} tiene un número de columnas distinto al encabezado.`);
  return records.map((record) =>
    headers.reduce((item, header, index) => {
      item[header.trim()] = record[index] ?? "";
      return item;
    }, {}),
  );
}

function importCsv() {
  const input = document.getElementById("csvInput");
  const type = document.getElementById("importType").value;
  const file = input.files[0];
  if (!file) {
    toast("Selecciona un CSV primero");
    return;
  }
  const button = document.getElementById("importCsv");
  if (button.disabled) return;
  button.disabled = true;
  const session = remoteSession;
  const reader = new FileReader();
  reader.onerror = reader.onabort = () => {
    if (session !== remoteSession) return;
    button.disabled = false;
    toast("No se pudo leer el CSV. Revisa el archivo.");
  };
  reader.onload = async () => {
    try {
      if (session !== remoteSession || input.files[0] !== file ||
          document.getElementById("importType").value !== type) return;
      const rows = parseCsv(String(reader.result || ""));
      const normalized = rows.map((row) => normalizeImportedRow(type, row));
      if (!normalized.length) return toast("El CSV no contiene registros para importar.");
      if (type === "sales") {
        const invalid = normalized.findIndex(row => !row.phone || !(row.amount > 0));
        if (invalid >= 0) return toast(`Revisa el teléfono y el importe del registro ${invalid + 1}. No se importaron ventas.`);
      }
      const remoteState = await api("/api/import", {
        method: "POST",
        body: JSON.stringify({ type, rows: normalized }),
      });
      if (session !== remoteSession) return;
      if (!Array.isArray(remoteState[type])) throw new Error("El servidor no confirmó la importación.");
      applyRemoteState(remoteState);
      if (input.files[0] === file) input.value = "";
      render();
      toast(`Importados ${normalized.length} registros`);
    } catch (error) {
      if (session === remoteSession) toast("No se confirmó la importación. " + error.message);
    } finally {
      if (session === remoteSession) button.disabled = false;
    }
  };
  try { reader.readAsText(file); } catch { reader.onerror(); }
}

function normalizeImportedRow(type, row) {
  if (type === "sales") {
    const sale = {
      id: uid("sale"),
      phone: normalizePhone(row.phone),
      products: String(row.product || "")
        .split(/[|,]/)
        .map((product) => product.trim())
        .filter(Boolean),
      product: row.product || "",
      amount: parseMoney(row.amount),
      date: row.date || today(),
    };
    return applyManualAdAttribution(sale, row.adId || row.ad_id || row.metaAdId);
  }
  if (type === "leads") {
    return {
      id: uid("lead"),
      phone: normalizePhone(row.phone),
      campaign: row.campaign || "",
      adset: row.adset || "",
      ad: row.ad || "",
      adId: row.adId || "",
      date: row.date || today(),
      message: row.message || "",
    };
  }
  return {
    id: uid("spend"),
    campaign: row.campaign || "",
    ad: row.ad || "",
    adId: row.adId || "",
    spend: parseMoney(row.spend),
    dailyBudget: parseMoney(row.dailyBudget),
    date: row.date || today(),
  };
}

function seedDemoData() {
  const demoPhone = "529991234567";
  state.leads.push({
    id: uid("lead"),
    phone: demoPhone,
    campaign: "Mensajes Mayo",
    adset: "Lookalike compradores",
    ad: "Video testimonio 01",
    adId: "demo_ad_01",
    date: today(),
    message: "Hola, quiero informes",
  });
  state.sales.push({
    id: uid("sale"),
    phone: demoPhone,
    products: ["Imán", "Llavero"],
    product: "Imán, Llavero",
    amount: 2500,
    date: today(),
    adId: "demo_ad_01",
    ad: "Video testimonio 01",
    campaign: "Mensajes Mayo",
    attributionSource: "manual_ad_id",
  });
  state.spend.push({
    id: uid("spend"),
    campaign: "Mensajes Mayo",
    ad: "Video testimonio 01",
    adId: "demo_ad_01",
    spend: 430,
    dailyBudget: 300,
    date: today(),
  });
  persistAndRender("Datos demo agregados");
}

const sidebar = bindSidebar();
document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => setView(button.dataset.view));
});

document.querySelectorAll("[data-open-sale]").forEach((button) => {
  button.addEventListener("click", () => {
    if (getActiveView() === "crm") reviewFromConversation();
    else setView("sales");
  });
});

document.getElementById("saleForm").addEventListener("submit", handleSaleSubmit);
document.getElementById("saleForm").addEventListener("reset", event => {
  event.currentTarget.elements.sourceConversationId.value = "";
  document.getElementById("saleAttributionStatus").textContent = "Se comprobará el anuncio para este número al guardar.";
});
document.querySelector('#saleForm input[name="phone"]').addEventListener("input", () => {
  const form = document.getElementById("saleForm");
  form.elements.sourceConversationId.value = "";
  form.elements.adId.value = "";
  document.getElementById("saleAttributionStatus").textContent = "Se comprobará el anuncio para este número al guardar.";
});
document.querySelector('#saleForm input[name="adId"]').addEventListener("input", event => {
  const adId = normalizeAdId(event.target.value);
  showSaleAttribution(adId ? { adId } : null, true);
});
document.getElementById("runFollowups")?.addEventListener("click", runFollowups);
document.getElementById("openWhatsAppDraft").addEventListener("click", openWhatsAppDraft);

async function productGalleryTicket(signal) {
  const session = remoteSession;
  if (!panelCode) throw new Error("Inicia sesión en el CRM para ver los productos.");
  const response = await fetch(API_BASE.replace(/\/bormex-crm$/, "") + "/bormex-galeria", {
    headers: { Authorization: `Basic ${btoa(`panel:${panelCode}`)}` },
    cache: "no-store", credentials: "omit", redirect: "error", signal,
  });
  if (response.status === 401 || response.status === 403) throw new Error("Revisa tu acceso al CRM.");
  if (!response.ok) throw new Error("No se pudo abrir la galería.");
  const {token} = await response.json();
  if (session !== remoteSession || !/^\d{10}\.[a-f0-9]{64}$/.test(token)) throw new Error("El acceso cambió.");
  return token;
}

const chatComposer = createChatComposer({
  productGalleryTicket,
  apiBlob, normalizePhone:avatarPhone, toast, getShippingDevice:shippingBrowser,
  getConversationDisplayName, previewMessage: message => messageActions.preview(message),
  api, apiForm, getActiveConversation, getMediaFileType, validateMediaUpload, formatBytes, escapeHtml,
  onAccepted(delta) {
    applyRemoteState(delta);
    window.crmStages?.requestTotals?.();
    if (getActiveView() === "crm") renderCrm();
  },
  onFinished() {
    inboxSync.wake();
  },
});
document.getElementById("statusFilter").addEventListener("change", renderPerformance);
document.getElementById("syncAds").addEventListener("click", syncAdsFromMeta);
document.getElementById("refreshMetaSetup").addEventListener("click", refreshMetaSetup);

document.addEventListener(
  "toggle",
  (event) => {
    const menu = event.target.closest?.(".action-menu");
    if (!menu?.open) return;
    document.querySelectorAll(".action-menu[open]").forEach((item) => {
      if (item !== menu) item.open = false;
    });
  },
  true,
);

document.addEventListener("click", (event) => {
  const metaActionButton = event.target.closest("[data-meta-adset-action]");
  if (metaActionButton) {
    const menu = metaActionButton.closest(".action-menu");
    if (menu) menu.open = false;
    handleMetaAdsetAction(metaActionButton);
    return;
  }

  const copyScaleButton = event.target.closest("[data-copy-scale-plan]");
  if (copyScaleButton) {
    const menu = copyScaleButton.closest(".action-menu");
    if (menu) menu.open = false;
    if (!navigator.clipboard) {
      toast("Safari no permitió copiar automáticamente");
      return;
    }
    navigator.clipboard
      .writeText(copyScaleButton.dataset.copyScalePlan || "")
      .then(() => toast("Plan de escala copiado"))
      .catch(() => toast("No pude copiar el plan"));
    return;
  }

  const conversationButton = event.target.closest(".conversation-item[data-conversation-id]");
  if (conversationButton) {
    openInboxConversation(conversationButton.dataset.conversationId);
    return;
  }

  const loadOlderButton = event.target.closest("[data-load-older-messages]");
  if (loadOlderButton) {
    loadConversationMessages(activeConversationId, { older: true }).catch(() => {});
    renderCrm();
    return;
  }

  const retryHistoryButton = event.target.closest("[data-retry-message-history]");
  if (retryHistoryButton) {
    loadConversationMessages(activeConversationId, { retry:true }).catch(() => {});
    renderCrm();
    return;
  }

  if (event.target.closest("[data-open-shipping]")) {
    openShipping();
    return;
  }
  const openSaleButton = event.target.closest("[data-open-sale-from-conversation]");
  if (openSaleButton) {
    reviewFromConversation();
    return;
  }

  const editSaleButton = event.target.closest("[data-edit-sale-ad]");
  if (editSaleButton) {
    editSaleAdId(editSaleButton.dataset.editSaleAd);
    return;
  }

  const button = event.target.closest("[data-delete]");
  if (!button) return;
  const collection = button.dataset.delete;
  deleteRecord(collection, button.dataset.id);
});

document.addEventListener("submit", (event) => {
  if (event.target.matches("[data-contact-name-form]")) {
    saveContactName(event);
    return;
  }
  if (event.target.matches("[data-conversation-ad-form]")) {
    saveConversationAd(event);
    return;
  }
  if (event.target.matches("[data-followup-form]")) {
    saveConversationFollowUp(event);
  }
});

async function deleteRecord(collection, id) {
  try {
    const remoteState = await api(`/api/records/${collection}/${encodeURIComponent(id)}`, { method: "DELETE" });
    const deleted = remoteState.deleted;
    const confirmed = deleted?.collection === collection && deleted.id === id;
    const fullList = !remoteState.partial && Array.isArray(remoteState[collection]);
    if (!confirmed && !(fullList && !remoteState[collection].some(row => row.id === id))) {
      throw new Error("El servidor no confirmó la eliminación.");
    }
    applyRemoteState(remoteState);
    render();
    toast("Registro eliminado");
  } catch (error) {
    toast(error.message);
  }
}

document.getElementById("exportJson").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "Preparando...";
  try {
    const exportState = serverAvailable ? await api("/api/state") : state;
    download(`ventas-ads-${today()}.json`, JSON.stringify(exportState, null, 2), "application/json");
    toast(serverAvailable ? "Exportación completa lista" : "Exportación local lista");
  } catch (error) {
    toast(`No se pudo exportar: ${error.message}`);
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
});

document.getElementById("exportSalesCsv").addEventListener("click", () => {
  const rows = state.sales.map((sale) => ({ ...sale, product: getSaleProducts(sale).join("|") }));
  download(`ventas-${today()}.csv`, toCsv(rows, ["phone", "product", "amount", "date", "adId", "ad", "campaign", "campaignId"]), "text/csv");
});

document.getElementById("exportLeadsCsv").addEventListener("click", () => {
  download(`leads-${today()}.csv`, toCsv(state.leads, ["phone", "campaign", "adset", "ad", "adId", "date", "message"]), "text/csv");
});

document.getElementById("exportSpendCsv").addEventListener("click", () => {
  download(`gasto-${today()}.csv`, toCsv(state.spend, ["campaign", "ad", "adId", "spend", "dailyBudget", "date"]), "text/csv");
});

document.getElementById("importCsv").addEventListener("click", importCsv);

document.addEventListener("click", event => {
  const readFilter = event.target.closest("[data-read-filter]");
  if (readFilter) {
    document.getElementById("crmUnreadFilter").value = readFilter.dataset.readFilter;
    document.getElementById("crmUnreadFilter").dispatchEvent(new Event("change"));
  }
  if (event.target.closest("[data-open-avatar]")) {
    openContactPhoto(getActiveConversation());
    return;
  }
  const chatMenu = event.target.closest(".thread-menu button")?.closest(".thread-menu");
  if (chatMenu) {
    chatMenu.open = false;
    chatMenu.querySelector("summary").focus({ preventScroll:true });
  }
  const read = event.target.closest("[data-mark-read]");
  if (read) markChatRead(read.dataset.markRead);
  if (event.target.closest("[data-toggle-contact-info]")) {
    crmContactInfoOpen = !crmContactInfoOpen; updateCrmPanels();
  }
  if (event.target.closest("[data-close-contact-info]")) {
    crmContactInfoOpen = false; updateCrmPanels();
  }
  if (event.target.closest("[data-back-to-chats]")) {
    rememberThreadPosition();
    inboxSearch.leave();
    messageTools.close();
    chatComposer.leave();
    threadMedia.leave();
    messageActions.leave();
    crmMobileThreadOpen = false; crmContactInfoOpen = false; updateCrmPanels();
  }
  if (event.target.closest("[data-crm-export]")) document.getElementById("exportJson").click();
  if (event.target.closest("[data-crm-logout]")) document.getElementById("logoutPanel").click();
  if (event.target.closest("[data-toggle-thread-search]")) {
    const bar = document.getElementById("threadSearchBar");
    bar.hidden = !bar.hidden; if (!bar.hidden) document.getElementById("threadSearch").focus();
  }
  if (event.target.closest("[data-close-thread-search]")) {
    document.getElementById("threadSearchBar").hidden = true;
    document.getElementById("threadSearch").value = ""; highlightThreadSearch(false);
  }
  document.querySelectorAll("#crmView .chat-popover[open]").forEach(menu => { if (!menu.contains(event.target)) menu.open = false; });
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || getActiveView() !== "crm" || document.querySelector("#shippingDialog[open]")) return;
  document.querySelectorAll("#crmView .chat-popover[open]").forEach(menu => menu.open = false);
  crmContactInfoOpen = false; updateCrmPanels();
  document.getElementById("threadSearchBar").hidden = true;
  document.getElementById("threadSearch").value = "";
  highlightThreadSearch(false);
});
document.getElementById("threadSearch").addEventListener("input", () => highlightThreadSearch());

const crmMessageThread = document.getElementById("messageThread");
function keepLoadedMediaAtBottom() {
  if (crmMessageThread.dataset.followBottom !== "true") {
    restoreThreadPosition(crmMessageThread, conversationMessageState.get(crmMessageThread.dataset.conversationId));
    return;
  }
  requestAnimationFrame(() => {
    if (crmMessageThread.dataset.followBottom === "true") crmMessageThread.scrollTop = crmMessageThread.scrollHeight;
  });
}
crmMessageThread.addEventListener("load", keepLoadedMediaAtBottom, true);
crmMessageThread.addEventListener("loadedmetadata", keepLoadedMediaAtBottom, true);
for (const eventName of ["wheel", "touchstart", "pointerdown", "keydown"]) {
  crmMessageThread.addEventListener(eventName, () => {
    crmMessageThread.dataset.followBottom = "false";
    const meta = conversationMessageState.get(crmMessageThread.dataset.conversationId);
    if (meta) meta.restore = null;
  }, { passive: true });
}
crmMessageThread.addEventListener("scroll", () => {
  if (crmMessageThread.scrollTop + crmMessageThread.clientHeight >= crmMessageThread.scrollHeight - 80) crmMessageThread.dataset.followBottom = "true";
}, { passive: true });

document.getElementById("syncSocialInbox")?.addEventListener("click", syncSocialInboxFromPanel);
document.getElementById("crmChannelFilter").addEventListener("change", async () => {
  renderCrm();
  if (window.crmStages?.ready) return;
  const channel = document.getElementById("crmChannelFilter").value;
  try {
    const result = await api(`/api/conversations/search?channel=${encodeURIComponent(channel)}&limit=100`);
    applyRemoteState(result);
    renderCrm();
  } catch (error) { toast(error.message); }
});
document.getElementById("crmUnreadFilter").addEventListener("change", renderCrm);
document.getElementById("crmSearch").addEventListener("input", () => {
  document.getElementById("conversationList").scrollTop = 0;
  renderCrm();
  scheduleConversationSearch();
});

document.getElementById("dashboardRangeForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  try {
    setSelectedRange(data.startDate, data.endDate);
    render();
    await syncAdsFromMeta();
  } catch (error) {
    toast(error.message);
  }
});

document.querySelectorAll("[data-range-preset]").forEach((button) => {
  button.addEventListener("click", async () => {
    const now = today();
    const preset = button.dataset.rangePreset;
    const startDate =
      preset === "7d"
        ? addDays(now, -6)
        : preset === "30d"
          ? addDays(now, -29)
          : preset === "month"
            ? `${now.slice(0, 8)}01`
            : now;
    try {
      setSelectedRange(startDate, now);
      render();
      await syncAdsFromMeta();
    } catch (error) {
      toast(error.message);
    }
  });
});

document.getElementById("rulesForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  const rules = {
    targetCpa: parseMoney(data.targetCpa),
    minRoas: Number(data.minRoas || 0),
    minLeads: Number(data.minLeads || 0),
  };
  try {
    if (serverAvailable) {
      const remoteState = await api("/api/rules", { method: "POST", body: JSON.stringify(rules) });
      applyRemoteState(remoteState);
    } else {
      state.rules = rules;
      saveState();
    }
    render();
    toast("Reglas guardadas");
  } catch (error) {
    toast(error.message);
  }
});

document.getElementById("fillSaleExample").addEventListener("click", () => {
  const form = document.getElementById("saleForm");
  form.elements.phone.value = "+52 999 123 4567";
  form.querySelectorAll('input[name="products"]').forEach((input) => {
    input.checked = ["Imán", "Llavero"].includes(input.value);
  });
  form.elements.amount.value = "2500";
  form.elements.date.value = today();
  form.elements.adId.value = state.ads?.[0]?.id || "";
});

document.getElementById("clearDemoData").addEventListener("click", () => {
  sidebar.close();
  if (!confirm("Esto borrara ventas, leads, gastos y reglas guardadas en este navegador. ¿Quieres continuar?")) {
    return;
  }
  state = structuredClone(defaultState);
  persistAndRender("Datos limpiados");
});

document.getElementById("openCrmLogin").addEventListener("click", showAuthGate);
document.getElementById("logoutPanel").addEventListener("click", () => {
  if (accessRole === "guest") {
    paymentReviews.lock();
    sessionStorage.removeItem(GUEST_VIEW_KEY);
    location.reload();
    return;
  }
  panelCode = "";
  accessRole = "";
  localStorage.removeItem(AUTH_STORAGE_KEY);
  resetRemoteSessionState({ clearData: true });
  render();
  showAuthGate();
});

document.getElementById("saleForm").elements.date.value = today();
ensureDateFilters();

const reviewLink = ["#confirmaciones-complementos", "#confirmaciones-ventas"].includes(location.hash);
if (reviewLink) setView("reviews");
else if (initialGuestView) setView(initialGuestView);
else setView("crm");
render();
saveState();

if (!panelCode && accessRole !== "guest") showAuthGate();
syncFromServer().then((changed) => {
  if (changed) render();
});
document.addEventListener("visibilitychange", inboxSync.wake);
window.addEventListener("online", inboxSync.wake);
window.addEventListener("focus", inboxSync.wake);
window.addEventListener("pageshow", inboxSync.wake);
setInterval(() => {
  if (!document.hidden) syncFromServer().then((changed) => {
    if (changed) render();
  });
}, 30000);
