import { prepareShippingFlow, receiveShippingFlow, shippingRoute } from "./shipping.mjs";

type DbState = {
  conversations: any[];
  messages: any[];
  sales: any[];
  leads: any[];
  spend: any[];
  ads: any[];
  crmTags: any[];
  campaignPeriods: any[];
  rules: { targetCpa: number; minRoas: number; minLeads: number };
  webhookEvents: any[];
  lastCoexistenceSync: any;
  lastAdsSync: any;
  lastAdsRange: any;
  lastWebhookAt: any;
  [key: string]: any;
};

const defaultDb: DbState = {
  conversations: [],
  messages: [],
  sales: [],
  leads: [],
  spend: [],
  ads: [],
  crmTags: [
    { id: "tag_pago", name: "Pago pendiente", color: "#f97316", action: "sale", followUpDays: 0, notifyPhone: "" },
    { id: "tag_retro", name: "Necesita retro", color: "#2563eb", action: "followup", followUpDays: 3, notifyPhone: "" },
    { id: "tag_diseno", name: "Diseños", color: "#0ea5e9", action: "none", followUpDays: 0, notifyPhone: "" },
  ],
  campaignPeriods: [],
  rules: {
    targetCpa: 600,
    minRoas: 2,
    minLeads: 8,
  },
  webhookEvents: [],
  lastCoexistenceSync: null,
  lastAdsSync: null,
  lastAdsRange: null,
  lastWebhookAt: null,
};

const tableMap = {
  conversations: "bormex_conversations",
  messages: "bormex_messages",
  sales: "bormex_sales",
  leads: "bormex_leads",
  spend: "bormex_spend",
  ads: "bormex_ads",
} as const;

const ADS_RANGE_CACHE_LIMIT = 16;
const META_BUYER_AUDIENCE_NAME = "BORMEX | Compradores CRM verificados | Historico activos";
const META_BUYER_AUDIENCE_SETTING = "metaBuyerCustomerList";
const META_BUYER_SYNC_SETTING = "metaBuyerCustomerListSync";
const META_PURCHASE_SETTING_PREFIX = "metaPurchase:";
const META_SALE_EVIDENCE_PREFIX = "metaSaleEvidence:";
const META_SALES_SIGNAL_POLICY_SETTING = "metaSalesSignalPolicy";
const META_PURCHASE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const COMPACT_CONVERSATION_LIMIT = 300;
const CONVERSATION_MESSAGE_LIMIT = 200;
const CONVERSATION_SEARCH_LIMIT = 100;

type Collection = keyof typeof tableMap;

declare const EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => void };

const ADS_FAQ_SETTING = "whatsappAdsFaq";
const ADS_FAQ_PREFIX = "bormex:faq:v1:";
const ADS_FAQ_CATEGORIES = [
  { id: "precios", title: "Precios y paquetes", description: "Costos, mínimos y diseños incluidos" },
  { id: "personalizar", title: "Personalizar souvenirs", description: "Tu idea, materiales, tamaño y colores" },
  { id: "diseno", title: "Diseño y empaque", description: "Previas, cambios, empaques y exhibidores" },
  { id: "pagos", title: "Pedidos y pagos", description: "Anticipo, saldo, formas de pago y factura" },
  { id: "envios", title: "Tiempos y envíos", description: "Fechas, paqueterías, rastreo y seguro" },
];
const ADS_FAQ_QUESTIONS = [
  ["01", "precios", "¿Cuánto cuestan?", "Dinos qué producto quieres y cuántas piezas necesitas. Te compartimos el paquete que te corresponde y el total antes de comenzar."],
  ["02", "precios", "Pedido mínimo", "Nuestros paquetes de souvenirs empiezan desde 50 piezas. Te confirmamos las opciones del producto que elijas."],
  ["03", "precios", "Precio de mayoreo", "¡Sí! Manejamos mayoreo a partir de 100 piezas. Te mostramos las opciones para tu negocio."],
  ["04", "precios", "Diseños por paquete", "Puedes tener variedad. En los paquetes estándar de llaveros 3D, 50 piezas pueden incluir hasta 3 diseños y 100 piezas hasta 4. Te confirmamos lo incluido al cotizar."],
  ["05", "personalizar", "Mi negocio o destino", "¡Sí! Podemos adaptar tu negocio, un lugar representativo o una figura. Mándanos tu idea y revisamos cómo convertirla en souvenir."],
  ["06", "personalizar", "No tengo diseño listo", "No necesitas tenerlo listo. Puedes enviarnos una idea o imágenes de referencia y te ayudamos con la adaptación."],
  ["07", "personalizar", "¿Qué debo mandar?", "Mándanos fotos claras, tu logotipo si quieres incluirlo y los textos que llevará. Así podemos entender lo que buscas."],
  ["08", "personalizar", "Tamaño de llaveros 3D", "Los llaveros 3D del paquete estándar se realizan a 4 centímetros de altura. Si buscas otra medida, la revisamos y cotizamos por separado."],
  ["09", "personalizar", "Material de llaveros 3D", "Son de PLA, un plástico rígido que trabajamos mediante impresión 3D."],
  ["10", "personalizar", "Colores del llavero 3D", "Nuestros llaveros 3D estándar llevan hasta 4 colores sólidos. Te ayudamos a adaptar tu idea para que se vea clara."],
  ["11", "diseno", "Ver antes de fabricar", "¡Sí! Te enviamos una vista previa del diseño para que la revises y apruebes antes de comenzar la producción."],
  ["12", "diseno", "Cambios en el diseño", "Revisa la propuesta y dinos qué quieres ajustar antes de aprobarla. Si ya comenzó la producción, primero tenemos que revisar qué cambios son posibles."],
  ["13", "diseno", "Muestra física", "Normalmente trabajamos con vistas previas digitales de tu pedido. Una muestra física requiere confirmar disponibilidad, costo y tiempo con un asesor."],
  ["14", "diseno", "¿Incluye empaque?", "Los llaveros 3D incluyen su empaque individual y su placa personalizada. Definimos contigo qué texto llevarán."],
  ["15", "diseno", "Empaques diferentes", "Normalmente trabajamos un diseño general de empaque por paquete. Si quieres varios empaques distintos, lo revisamos desde la cotización."],
  ["16", "diseno", "¿Qué es un exhibidor?", "Es la base donde acomodas tus souvenirs para mostrarlos en tu negocio. Tenemos opciones planas y de mesa."],
  ["17", "diseno", "¿Incluye exhibidor?", "Depende del paquete. Antes de confirmar te explicamos qué exhibidor corresponde y cuánto cuesta."],
  ["18", "pagos", "¿Cómo hago mi pedido?", "Elegimos el producto, la cantidad y los diseños. Preparamos tu nota y, al confirmar el anticipo, comenzamos a trabajar en tus propuestas."],
  ["19", "pagos", "Anticipo para empezar", "Trabajamos con un 50% de anticipo para comenzar tu pedido."],
  ["20", "pagos", "¿Cuándo pago el resto?", "Cuando tu pedido esté terminado, antes de enviarlo. En ese momento liquidas el saldo pendiente y el costo de la guía."],
  ["21", "pagos", "Formas de pago", "Puedes hacer transferencia o depósito. Si prefieres pagar con tarjeta, solicita a un asesor un enlace de pago para tu pedido."],
  ["22", "pagos", "Enviar comprobante", "Envíanos tu comprobante para identificar el pago y actualizar tu nota."],
  ["23", "pagos", "¿Pueden facturar?", "Sí. Avísanos desde el principio y comparte tus datos fiscales. Te confirmamos el total con IVA antes de pagar."],
  ["24", "envios", "¿Cuánto tarda?", "La fecha depende del diseño y de nuestra agenda de producción. Un asesor te confirma la fecha de tu pedido; el tiempo de traslado se calcula por separado."],
  ["25", "envios", "¿Incluye envío?", "El envío se paga aparte. Te compartimos las opciones de guía para que conozcas el costo."],
  ["26", "envios", "Costo del envío", "Mándanos tu código postal y los datos de entrega. Con eso te cotizamos las opciones disponibles para tu pedido."],
  ["27", "envios", "¿Qué paquetería usan?", "Cotizamos opciones como DHL y FedEx, según la cobertura de tu destino. Te mostramos las alternativas disponibles."],
  ["28", "envios", "Rastrear mi pedido", "Te compartimos tu número de rastreo para que puedas consultar el recorrido con la paquetería."],
  ["29", "envios", "Seguro de envío", "Puedes solicitarlo. Antes de comprar la guía te explicamos el costo y las condiciones de cobertura."],
  ["30", "confianza", "Referencias de Bormex", "Puedes pedirnos referencias y ejemplos de trabajos realizados. Llevamos tu pedido con nota, aprobación del diseño, fotos finales y número de rastreo."],
];

async function readAdsFaqConfig() {
  const params = new URLSearchParams({ select: "value", key: "eq." + ADS_FAQ_SETTING, limit: "1" });
  const response = await supabaseFetch("/rest/v1/bormex_settings?" + params);
  const rows = await response.json();
  if (!response.ok) throw new HttpError(503, "No se pudo consultar el menú automático");
  return rows[0]?.value || { enabled: false };
}

const ADS_FAQ_CONTENT_SETTING = "whatsappAdsFaqContent";
const ADS_FAQ_MESSAGE_FIELDS = [
  ["welcome", "Mensaje de bienvenida", 1024],
  ["rootTitle", "Título de la lista de temas", 24],
  ["rootButton", "Botón para abrir los temas", 20],
  ["questionPrompt", "Mensaje al entrar a una sección", 999],
  ["questionButton", "Botón para elegir una pregunta", 20],
  ["backLabel", "Volver al menú", 24],
  ["moreLabel", "Página siguiente", 24],
  ["previousLabel", "Página anterior", 24],
  ["anotherLabel", "Botón para otra pregunta", 20],
  ["humanLabel", "Botón para hablar con un asesor", 20],
  ["handoff", "Respuesta al solicitar un asesor", 1024],
  ["updatedMenu", "Aviso cuando una opción cambió", 1024],
];

function defaultAdsFaqContent(): any {
  return { schemaVersion: 1, revision: 0, updatedAt: null, messages: {
    welcome: "¡Hola! 👋 Somos Bormex. ¿Qué te gustaría saber de nuestros souvenirs?\nElige un tema. También puedes escribir tu consulta o pedir un asesor.",
    rootTitle: "¿En qué te ayudamos?", rootButton: "Ver dudas",
    questionPrompt: "Selecciona tu duda para recibir la respuesta.", questionButton: "Elegir pregunta",
    backLabel: "Volver al menú", moreLabel: "Más opciones", previousLabel: "Opciones anteriores",
    anotherLabel: "Otra pregunta", humanLabel: "Hablar con un asesor",
    handoff: "De acuerdo. Dejamos tu consulta para un asesor de Bormex. Puedes escribir aquí lo que necesitas.",
    updatedMenu: "Este menú se actualizó. Elige nuevamente el tema que necesitas.",
  }, categories: [...ADS_FAQ_CATEGORIES, { id: "confianza", title: "Referencias de Bormex", description: "Ejemplos de nuestros trabajos" }].map(c => ({ ...c, enabled: true })),
    questions: ADS_FAQ_QUESTIONS.map(q => ({ id: q[0], categoryId: q[1], title: q[2], question: q[2], answer: q[3], description: "", enabled: true, media: [] })),
  };
}

function normalizeAdsFaqContent(value: any): any {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    !Array.isArray(value.categories) || !Array.isArray(value.questions) ||
    value.categories.length > 50 || value.questions.length > 300) {
    throw new HttpError(400, "El menú admite hasta 50 secciones y 300 preguntas.");
  }
  const stringField = (input: any, label: string, max: number, optional = false) => {
    if (typeof input !== "string") throw new HttpError(400, label + ": escribe un texto válido.");
    const text = input.trim();
    if ((!optional && !text) || Array.from(text).length > max) throw new HttpError(400, label + ": usa " + (optional ? "hasta " : "de 1 a ") + max + " caracteres.");
    return text;
  };
  const enabledField = (input: any) => {
    if (input !== undefined && typeof input !== "boolean") throw new HttpError(400, "El estado de una sección o pregunta debe ser válido.");
    return input !== false;
  };
  const ids = (items: any[], label: string) => {
    const seen = new Set<string>();
    for (const item of items) {
      if (!item || typeof item !== "object" || !/^[a-z0-9_-]{1,64}$/.test(String(item.id || "")) || seen.has(item.id)) throw new HttpError(400, label + ": hay identificadores repetidos o inválidos.");
      seen.add(item.id);
    }
    return seen;
  };
  const categoryIds = ids(value.categories, "Secciones");
  ids(value.questions, "Preguntas");
  const defaults = defaultAdsFaqContent().messages;
  const messages: any = {};
  for (const [key, label, max] of ADS_FAQ_MESSAGE_FIELDS) {
    messages[key] = stringField(value.messages?.[key] ?? defaults[key], String(label), Number(max));
  }
  const categories = value.categories.map((c: any) => ({
    id: c.id, title: stringField(c.title, "Nombre de sección", 24),
    description: stringField(c.description ?? "", "Descripción de sección", 72, true), enabled: enabledField(c.enabled),
  }));
  const questions = value.questions.map((q: any) => {
    if (!categoryIds.has(q.categoryId)) throw new HttpError(400, "Cada pregunta debe pertenecer a una sección existente.");
    const title = stringField(q.title, "Texto de pregunta en el menú", 24);
    const question = stringField(q.question || title, "Pregunta completa", 120);
    const answer = stringField(q.answer, "Respuesta", 900);
    if (q.media !== undefined && (!Array.isArray(q.media) || q.media.length > 10)) throw new HttpError(400, "Cada respuesta admite hasta 10 fotos o videos.");
    const paths = new Set<string>();
    const media = (q.media || []).map((m: any) => {
      if (!m || !validCrmStoragePath(m.storagePath) || paths.has(m.storagePath)) throw new HttpError(400, "Archivo de respuesta inválido o repetido.");
      paths.add(m.storagePath);
      return { storagePath: m.storagePath, questionId: q.id, type: m.type, filename: String(m.filename || "archivo"), mimeType: String(m.mimeType || ""), size: Number(m.size || 0), caption: stringField(m.caption || "", "Texto del archivo", 1024, true) };
    });
    return { id: q.id, categoryId: q.categoryId, title, question, answer, media,
      description: stringField(q.description ?? "", "Descripción de pregunta", 72, true), enabled: enabledField(q.enabled) };
  });
  return { schemaVersion: 1, revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null, messages, categories, questions };
}

async function readAdsFaqContent(previous = false) {
  const params = new URLSearchParams({ select: "value", key: "eq." + ADS_FAQ_CONTENT_SETTING + (previous ? ":previous" : ""), limit: "1" });
  const response = await supabaseFetch("/rest/v1/bormex_settings?" + params);
  const rows = await response.json();
  if (!response.ok) throw new HttpError(503, "No se pudo leer el contenido del menú.");
  if (!rows[0]?.value) return previous ? null : defaultAdsFaqContent();
  return normalizeAdsFaqContent(rows[0].value);
}

async function adsFaqAdmin(req: Request) {
  if (req.method === "POST") {
    const input = await readJson(req);
    const hasContent = Object.hasOwn(input, "content");
    const hasEnabled = Object.hasOwn(input, "enabled");
    if (hasContent === hasEnabled) throw new HttpError(400, "Guarda el contenido o cambia la activación en una operación separada.");
    if (hasContent) {
      if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw new HttpError(400, "Actualiza el menú antes de guardar.");
      const content = normalizeAdsFaqContent(input.content);
      await validateAdsFaqMedia(content);
      const saved = await faqRpc("bormex_save_ads_faq_content", { p_expected_revision: input.expectedRevision, p_content: content });
      if (saved.conflict) throw new HttpError(409, "Otra persona cambió el menú. Conservamos tus cambios en pantalla; actualiza antes de volver a guardar.");
    } else {
      if (typeof input.enabled !== "boolean") throw new HttpError(400, "Indica si el menú debe estar activo");
      const previous = await readAdsFaqConfig();
      if (input.enabled && (dualhookRuntimeEnabled() || !whatsappSendAccessToken() ||
        !Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || !Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") ||
        !(Deno.env.get("WHATSAPP_SEND_APP_SECRET") || Deno.env.get("WHATSAPP_MEDIA_APP_SECRET")))) {
        throw new HttpError(503, "Hace falta la conexión oficial y la firma de WhatsApp");
      }
      await setSetting(ADS_FAQ_SETTING, { enabled: input.enabled, version: 1,
        activatedAt: input.enabled && !previous.enabled ? new Date().toISOString() : previous.activatedAt || null,
        updatedAt: new Date().toISOString(), phoneNumberId: Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || "",
        wabaId: Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "",
      });
    }
  }
  const [config, content, previousContent] = await Promise.all([readAdsFaqConfig(), readAdsFaqContent(), readAdsFaqContent(true)]);
  return json({ config, content, previousContent, messageFields: ADS_FAQ_MESSAGE_FIELDS,
    categories: content.categories, questions: content.questions.map((q: any) => [q.id, q.categoryId, q.title, q.answer]),
    preview: buildAdsFaqReply("home", "", content) });
}

function buildAdsFaqReply(selection: string, to: string, content = defaultAdsFaqContent()): any {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  const m = content.messages;
  const human = { id: ADS_FAQ_PREFIX + "human", title: m.humanLabel };
  const categories = content.categories.filter((c: any) => c.enabled && content.questions.some((q: any) => q.enabled && q.categoryId === c.id));
  const activeCategoryIds = new Set(categories.map((c: any) => c.id));
  const pageRows = (items: any[], size: number, rawPage: string | undefined) => {
    const page = Math.max(0, Math.min(Math.ceil(items.length / size) - 1, Number(rawPage) || 0));
    return { page, rows: items.slice(page * size, (page + 1) * size), hasPrevious: page > 0, hasNext: (page + 1) * size < items.length };
  };
  if (selection === "human") return { ...base, type: "text", text: { preview_url: false, body: m.handoff } };
  if (/^home(?::\d+)?$/.test(selection)) {
    const p = pageRows(categories, categories.length <= 9 ? 9 : 7, selection.split(":")[1]);
    return { ...base, type: "interactive", interactive: { type: "list", body: { text: m.welcome },
      action: { button: m.rootButton, sections: [{ title: m.rootTitle, rows: [
        ...p.rows.map((c: any) => ({ id: ADS_FAQ_PREFIX + "cat:" + c.id, title: c.title, ...(c.description ? { description: c.description } : {}) })),
        ...(p.hasPrevious ? [{ id: ADS_FAQ_PREFIX + "home:" + (p.page - 1), title: m.previousLabel }] : []),
        ...(p.hasNext ? [{ id: ADS_FAQ_PREFIX + "home:" + (p.page + 1), title: m.moreLabel }] : []), human,
      ] }] } } };
  }
  if (selection.startsWith("cat:")) {
    const [, id, page] = selection.split(":");
    const category = categories.find((c: any) => c.id === id);
    if (!category) return null;
    const questions = content.questions.filter((q: any) => q.enabled && q.categoryId === id);
    const p = pageRows(questions, questions.length <= 8 ? 8 : 6, page);
    return { ...base, type: "interactive", interactive: { type: "list", body: { text: category.title + "\n" + m.questionPrompt },
      action: { button: m.questionButton, sections: [{ title: category.title, rows: [
        ...p.rows.map((q: any) => ({ id: ADS_FAQ_PREFIX + "q:" + q.id, title: q.title, ...(q.description ? { description: q.description } : {}) })),
        ...(p.hasPrevious ? [{ id: ADS_FAQ_PREFIX + "cat:" + id + ":" + (p.page - 1), title: m.previousLabel }] : []),
        ...(p.hasNext ? [{ id: ADS_FAQ_PREFIX + "cat:" + id + ":" + (p.page + 1), title: m.moreLabel }] : []),
        { id: ADS_FAQ_PREFIX + "home", title: m.backLabel }, human,
      ] }] } } };
  }
  const question = content.questions.find((q: any) => q.enabled && activeCategoryIds.has(q.categoryId) && "q:" + q.id === selection);
  if (!question) return null;
  return { ...base, ...(question.media?.length ? { faqMedia: question.media } : {}), type: "interactive", interactive: { type: "button", body: { text: question.question + "\n\n" + question.answer },
    action: { buttons: [
      { type: "reply", reply: { id: ADS_FAQ_PREFIX + "home", title: m.anotherLabel } },
      { type: "reply", reply: { id: human.id, title: human.title } },
    ] } } };
}



function adsFaqQuestionId(value: unknown) {
  const id = String(value || "");
  if (!/^[a-z0-9_-]{1,64}$/.test(id)) throw new HttpError(400, "Selecciona una pregunta válida.");
  return id;
}
function validateAdsFaqMediaKind(mimeType: string) {
  if (!["image/jpeg","image/png","video/mp4","video/3gpp"].includes(mimeType)) throw new HttpError(400, "Usa fotos JPG o PNG y videos MP4 o 3GP.");
}
async function validateAdsFaqMedia(content: any) {
  for (const q of content.questions) {
    for (let i = 0; i < q.media.length; i++) {
      const m = q.media[i], stored = await readCrmUpload(m.storagePath);
      if (stored.purpose !== "ads_faq" || stored.questionId !== q.id) throw new HttpError(400, "Un archivo no pertenece a esta pregunta.");
      validateAdsFaqMediaKind(stored.mimeType);
      q.media[i] = { storagePath: stored.storagePath, questionId: q.id, type: stored.type, filename: stored.filename,
        mimeType: stored.mimeType, size: stored.size, caption: m.caption };
    }
  }
}
async function downloadAdsFaqMedia(storagePath: string, req: Request) {
  const stored = await readCrmUpload(storagePath);
  if (stored.purpose !== "ads_faq") throw new HttpError(404, "Archivo de respuesta no encontrado.");
  const headers = new Headers();
  if (req.headers.get("range")) headers.set("range", req.headers.get("range")!);
  const response = await crmStorageFetch("/object/authenticated/" + CRM_MEDIA_BUCKET + "/" + storagePath, { headers });
  if (!response.ok) throw new HttpError(404, "No se pudo abrir el archivo.");
  const resultHeaders = new Headers({ "content-type": stored.mimeType, "cache-control": "private, max-age=300", "accept-ranges": "bytes" });
  for (const key of ["content-range", "content-length"]) if (response.headers.get(key)) resultHeaders.set(key,response.headers.get(key)!);
  return cors(new Response(response.body,{status:response.status,headers:resultHeaders}));
}
async function sendAdsFaqAttachments(input: any, token: string, results: any[]) {
  for (let index=0; ;index++) {
    const claim = await faqRpc("bormex_claim_ads_faq_media", { p_parent_id: input.id, p_index: index });
    if (!claim.claimed) break;
    let sentId = "", attempted = false;
    try {
      const permit = await faqRpc("bormex_authorize_ads_faq", { p_event_id: claim.eventId });
      if (!permit.allowed) break;
      const media = claim.media, stored = await readCrmUpload(media.storagePath);
      if (stored.purpose !== "ads_faq" || stored.questionId !== media.questionId) throw new Error("Invalid FAQ media owner");
      const url = await signedCrmMediaUrl(media.storagePath);
      const body = buildWhatsAppMessageBody(input.phone, media.caption || "", { type: stored.type, url, filename: stored.filename, mimeType: stored.mimeType });
      attempted = true;
      const response = await postWhatsAppMessage(input.phoneNumberId, token, body, AbortSignal.timeout(10000));
      const provider = await response.json();
      if (!response.ok) {
        await faqRpc("bormex_finish_ads_faq", { p_event_id: claim.eventId, p_status:"failed", p_message_id:null, p_reply_ids:[] });
        results.push({status:"media_failed",index,code:Number(provider.error?.code)||0});break;
      }
      sentId=String(provider.messages?.[0]?.id||"");
      if (!sentId) throw new Error("Unconfirmed FAQ media send");
      await upsertItems("messages", [{ id:sentId, conversationId:input.conversationId, channel:"whatsapp", direction:"outbound",
        from:channelSenderId("whatsapp"),to:input.phone,text:media.caption||"",at:new Date().toISOString(),status:"sent",
        attachments:[{type:stored.type,storagePath:stored.storagePath,filename:stored.filename,mimeType:stored.mimeType,url:""}],
        automation:{type:"ads_faq_media",version:1,eventId:input.id,index} }]);
      await faqRpc("bormex_finish_ads_faq", {p_event_id:claim.eventId,p_status:"sent",p_message_id:sentId,p_reply_ids:[]});
      results.push({status:"media_sent",index,messageId:sentId});
    } catch {
      try { await faqRpc("bormex_finish_ads_faq", {p_event_id:claim.eventId,p_status:attempted?"uncertain":"failed",p_message_id:sentId||null,p_reply_ids:[]}); } catch {}
      console.error("ads_faq_media_attention",JSON.stringify({eventId:claim.eventId,providerAccepted:Boolean(sentId)}));
      results.push({status:"media_attention_required",index});break;
    }
  }
}



function adsFaqReplyIds(body: any): string[] {
  if (body?.interactive?.type === "list") return body.interactive.action.sections.flatMap((s: any) => s.rows.map((r: any) => r.id));
  if (body?.interactive?.type === "button") return body.interactive.action.buttons.map((b: any) => b.reply.id);
  return [];
}

function normalizeWhatsAppEventPhone(value: unknown) {
  const digits = String(value || "").replace(/\D/g, "");
  if (/^521\d{10}$/.test(digits)) return "52" + digits.slice(3);
  return /^\d{11,15}$/.test(digits) ? digits : normalizePhone(value);
}

// A revoke is a protocol event. A customer can also type the literal "[revoke]".
function isWhatsAppRevoke(message: any) {
  return String(message?.type || "").toLowerCase() === "revoke";
}

function extractAdsFaqInputs(payload: any): any[] {
  const result: any[] = [];
  const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  const wabaId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID");
  if (!phoneId || !wabaId || payload.object !== "whatsapp_business_account") return result;
  for (const entry of payload.entry || []) {
    if (String(entry.id) !== wabaId) continue;
    for (const change of entry.changes || []) {
      if (change.field !== "messages" || String(change.value?.metadata?.phone_number_id) !== phoneId) continue;
      for (const message of change.value?.messages || []) {
        if (isWhatsAppSystemEvent(message) || isWhatsAppRevoke(message) || isWhatsAppForm(message)) continue;
        const from = String(message.from || "");
        // Preserve international numbers; only strip Mexico's historic mobile 1.
        const phone = /^521\d{10}$/.test(from) ? "52" + from.slice(3) : from;
        const seconds = Number(message.timestamp);
        if (!/^\d{11,15}$/.test(phone) || !String(message.id || "") ||
          !Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(new Date(seconds * 1000).getTime()) ||
          isWhatsAppEcho(message, "messages", phone, normalizePhone(Deno.env.get("WHATSAPP_DISPLAY_PHONE_NUMBER") || "")) ||
          message.reaction || ["reaction", "unsupported"].includes(String(message.type))) continue;
        const referral = message.referral || {};
        const adId = String(referral.source_id || "");
        const sourceIsAd = referral.source_type === "ad" && /^\d{14,20}$/.test(adId) && adId !== phone && adId !== from;
        const replyId = String(message.interactive?.list_reply?.id || message.interactive?.button_reply?.id || "");
        const text = String(message.text?.body || "").trim().toLocaleLowerCase("es");
        const selection = replyId.startsWith(ADS_FAQ_PREFIX) ? replyId.slice(ADS_FAQ_PREFIX.length)
          : /^(men[uú]|dudas|preguntas)$/.test(text) ? "home"
          : /^(asesor|persona|humano|hablar con (?:un )?asesor)$/.test(text) ? "human" : "";
        result.push({
          id: String(message.id), conversationId: "whatsapp_" + phone, phone,
          at: new Date(seconds * 1000).toISOString(), sourceIsAd, adId: sourceIsAd ? adId : "",
          clickId: sourceIsAd ? String(referral.ctwa_clid || "") : "",
          replyId, contextId: String(message.context?.id || ""), selection,
          kind: sourceIsAd ? "welcome" : selection ? (selection === "human" ? "human" : "reply") : "free_text",
          phoneNumberId: phoneId, wabaId,
        });
      }
    }
  }
  return result.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

async function faqRpc(name: string, body: any) {
  const response = await supabaseFetch("/rest/v1/rpc/" + name, { method: "POST", body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw new HttpError(503, "No se pudo guardar el estado del menú automático");
  return value;
}

async function pauseAdsFaq(conversationId: string) {
  if (!conversationId.startsWith("whatsapp_")) return;
  await faqRpc("bormex_pause_ads_faq", { p_conversation_id: conversationId });
}

async function handleAdsFaqWebhook(body: any, verified: boolean, revoked?: RevokedTargets) {
  if (!verified || dualhookRuntimeEnabled()) return { skipped: "unverified_or_unsupported" };
  const inputs = extractAdsFaqInputs(body).filter(input => !wasRevoked(revoked, input.id, input.conversationId, "inbound"));
  if (!inputs.length) return { skipped: "no_customer_messages" };
  const config = await readAdsFaqConfig();
  if (!config.enabled) return { skipped: "disabled" };
  const content = await readAdsFaqContent();
  const results: any[] = [];
  for (const input of inputs) {
    const selection = input.kind === "welcome" ? "home" : input.selection;
    let outgoing = selection ? buildAdsFaqReply(selection, input.phone, content) : null;
    if (selection && !outgoing) {
      outgoing = buildAdsFaqReply("home", input.phone, content);
      outgoing.interactive.body.text = content.messages.updatedMenu;
    }
    const claim = await faqRpc("bormex_claim_ads_faq", { p_event: input, p_payload: outgoing });
    if (!claim.claimed) { results.push({ status: "skipped", reason: claim.reason }); continue; }
    let sentId = "";
    let sendAttempted = false;
    try {
      const permit = await faqRpc("bormex_authorize_ads_faq", { p_event_id: input.id });
      if (!permit.allowed) { results.push({ status: "skipped", reason: "paused" }); continue; }
      const token = whatsappSendAccessToken();
      sendAttempted = true;
      // One attempt only. An uncertain response is never automatically retried.
      const { faqMedia, ...providerBody } = outgoing;
      const response = await postWhatsAppMessage(input.phoneNumberId, token, providerBody, AbortSignal.timeout(10000));
      const provider = await response.json();
      if (!response.ok) {
        await faqRpc("bormex_finish_ads_faq", { p_event_id: input.id, p_status: "failed", p_message_id: null, p_reply_ids: [] });
        results.push({ status: "failed", code: Number(provider.error?.code) || 0 });
        continue;
      }
      sentId = String(provider.messages?.[0]?.id || "");
      if (!sentId) throw new Error("Unconfirmed FAQ send");
      const now = new Date().toISOString();
      const textBody = outgoing.interactive?.body?.text || outgoing.text?.body || "";
      const record = {
        id: sentId, conversationId: input.conversationId, channel: "whatsapp", direction: "outbound",
        from: channelSenderId("whatsapp"), to: input.phone, text: textBody, at: now, status: "sent", attachments: [],
        automation: { type: "ads_faq", version: 1, eventId: input.id },
        ...(outgoing.interactive ? { interactive: outgoing.interactive } : {}),
      };
      // Preserve the customer's unread state; an automatic answer is not a human read.
      await upsertItems("messages", [record]);
      await faqRpc("bormex_finish_ads_faq", { p_event_id: input.id, p_status: "sent", p_message_id: sentId, p_reply_ids: adsFaqReplyIds(outgoing) });
      results.push({ status: "sent", messageId: sentId });
      if (outgoing.faqMedia?.length) await sendAdsFaqAttachments(input, token, results);
    } catch {
      try { await faqRpc("bormex_finish_ads_faq", { p_event_id: input.id, p_status: sendAttempted ? "uncertain" : "cancelled", p_message_id: sentId || null, p_reply_ids: [] }); } catch { /* The durable reservation still prevents replay. */ }
      console.error("ads_faq_dispatch_attention", JSON.stringify({ eventId: input.id, providerAccepted: Boolean(sentId) }));
      results.push({ status: "attention_required", providerAccepted: Boolean(sentId) });
    }
  }
  return { results };
}


function shippingServices() {
  return {
    flowFetch: fetch,
    flowUtility: async (flowId:string) => (await shippingFlowOptions(flowId, "UTILITY")).utilityStatus,
    flowMarketing: async (flowId:string) => (await shippingFlowOptions(flowId, "MARKETING")).marketingStatus,
    flowOptions: (flowId:string) => shippingFlowOptions(flowId),
    flowPreview: shippingUtilityPreview,
    flowAuth: async () => {
      if (dualhookRuntimeEnabled()) return null;
      const token = whatsappSendAccessToken();
      const secret = whatsappSendAppSecret();
      if (!token || !secret) return null;
      return {token, proof: await metaAppSecretProof(token, secret), version: graphVersion()};
    },
    db: supabaseFetch,
    findChat: (id: string) => readItemById("conversations", id),
    env: (key: string) => Deno.env.get(key) || (key === "SUPABASE_SERVICE_ROLE_KEY" ? readFirstSecretKey() : undefined),
  };
}

Deno.serve(async (req) => {
  try {
    if (req.method === "OPTIONS") return cors(new Response(null, { status: 204 }));

    const url = new URL(req.url);
    const pathname = normalizePath(url.pathname);
    // Link-only form. Never apply CRM roles or return history from this route.
    if (pathname === "/api/shipping/form") {
      return cors(await shippingRoute(req, "recipient", {db:supabaseFetch,env:(key:string) => Deno.env.get(key)}));
    }
    const scope = req.method === "GET" ? mediaScope(pathname) : "";
    const renew = Boolean(scope && url.searchParams.has("renew"));
    const accessRole = getAccessRole(req, renew ? "" : pathname) ||
      (!renew && scope && await permitsMediaRead(scope, url.searchParams.get("ticket") || "") ? "sales" : "");

    if (!isPublicPath(pathname) && !accessRole) return unauthorized();
    if (!isPublicPath(pathname) && !isPathAllowed(pathname, req.method, accessRole)) {
      if (pathname === "/api/team" || pathname.startsWith("/api/team/")) {
        return teamJson({ error: "Acceso no permitido para este usuario." }, 403);
      }
      return text("Acceso no permitido para este usuario", 403);
    }

    if (pathname === "/api/shipping") {
      return cors(await shippingRoute(req, accessRole, shippingServices()));
    }

    if (renew) return json({ ticket: await mediaTicket(scope) });

    if (pathname === "/api/team" || pathname.startsWith("/api/team/")) {
      return await teamRoute(req, url, pathname);
    }

    if ((pathname === "/" || pathname === "/index.html") && req.method === "GET") {
      return html(frontendRedirectHtml());
    }

    if (pathname === "/oauth/meta" && req.method === "GET") {
      return await handleMetaOAuthCallback(url);
    }

    if (pathname === "/health" && req.method === "GET") {
      return json({ ok: true, at: new Date().toISOString() });
    }

    if (pathname === "/api/config" && req.method === "GET") {
      return json(configPayload(accessRole));
    }

    if (pathname === "/api/inbox/search" && req.method === "POST") {
      // Keep names and message text out of URLs, referrers and HTTP caches.
      const { query, channel="all", read="all", before="", beforeId="" } = await readJson(req) ?? {};
      const needle = typeof query === "string" ? normalizeSearchValue(query) : "";
      if (Array.from(needle).length < 2 || needle.length > 160 || needle.includes("\0") ||
          !["all","whatsapp","messenger","instagram"].includes(channel) || !["all","read","unread"].includes(read) ||
          typeof before !== "string" || before.length > 64 ||
          (before !== "" ? !normalizeSyncCursor(before) || !validActionId(beforeId) : beforeId !== ""))
        throw new HttpError(400,"Revisa las palabras y los filtros de búsqueda.");
      const page = await inboxRpc("bormex_search_messages", {
        p_query:needle, p_channel:channel, p_read:read, p_before:before, p_before_id:beforeId,
      });
      if (!Array.isArray(page?.matches) || page.matches.some((m:any) => !validActionId(m.id) ||
          !validActionId(m.conversationId) || m.conversationId !== m.conversation?.id))
        throw new HttpError(502,"No se pudieron consultar los mensajes.");
      return teamJson(page);
    }

    if (pathname === "/api/inbox/context" && req.method === "POST") {
      const { conversationId, messageId } = await readJson(req) ?? {};
      if (!validActionId(conversationId) || !validActionId(messageId)) throw new HttpError(400,"Elige un mensaje válido.");
      const page = await inboxRpc("bormex_message_context", { p_chat:conversationId, p_id:messageId });
      if (page?.missing) throw new HttpError(404,"Este mensaje ya no está disponible.");
      if (page?.conversationId !== conversationId || !Array.isArray(page.messages) ||
          !page.messages.some((m:any) => m.id === messageId) ||
          page.messages.some((m:any) => m.conversationId !== conversationId))
        throw new HttpError(502,"No se pudo abrir este mensaje.");
      const [reactions] = await Promise.all([
        chatReactions(conversationId).catch(() => ({})), hydrateQuotes(page.messages, conversationId),
      ]);
      applyChatReactions(page.messages,reactions);
      return teamJson(await withMediaTickets({ ...page, reactionsByMessage:reactions }));
    }

    if (pathname === "/api/inbox/mark-read" && req.method === "POST") {
      const body = await readJson(req);
      const { conversationId, lastAt, unread, messageIds } = body ?? {};
      if (!validActionId(conversationId) || typeof lastAt !== "string" || lastAt.length > 64 ||
          !Number.isSafeInteger(unread) || unread < 0 || unread > 2147483647 ||
          !Array.isArray(messageIds) || messageIds.length > CONVERSATION_MESSAGE_LIMIT ||
          !messageIds.every(validActionId)) throw new HttpError(400, "Revisa el chat que quieres marcar como leído.");
      const result = await inboxRpc("bormex_mark_chat_read", {
        p_id:conversationId, p_last_at:lastAt, p_unread:unread, p_message_ids:messageIds,
      });
      if (result?.missing) throw new HttpError(404, "No se encontró el chat.");
      if (result?.conflict) throw new HttpError(409, "El chat cambió. Revisa los mensajes y vuelve a intentarlo.");
      if (result?.id !== conversationId || result.unread !== 0 || result.unansweredCount !== 0)
        throw new HttpError(503, "No se confirmó la lectura.");
      return json({ partial:true, markedRead:true, conversations:[result] });
    }

    if (pathname === "/api/inbox/changes" && req.method === "POST") {
      // Read-only with a stable URL so browsers can reuse the CORS preflight.
      const body = await readJson(req);
      const since = normalizeSyncCursor(body.since);
      const chat = body.conversationId ?? "";
      if (!since || (chat !== "" && !validActionId(chat))) throw new HttpError(400, "Consulta de bandeja inválida.");
      const changes = await inboxRpc("bormex_inbox_changes", { p_since: since, p_chat: chat });
      if (changes.conversationId !== chat || !Array.isArray(changes.messages) ||
          changes.messages.some((m: any) => m.conversationId !== chat)) throw new HttpError(502, "No se pudo actualizar este chat.");
      await hydrateQuotes(changes.messages, chat);
      applyChatReactions(changes.messages, changes.reactionsByMessage);
      return json(await withMediaTickets(changes));
    }

    if (pathname === "/api/state" && req.method === "GET") {
      const compact = url.searchParams.get("compact") === "1";
      const since = compact ? normalizeSyncCursor(url.searchParams.get("since")) : "";
      const db = compact ? await readCompactDb(accessRole, since) : await readDb();
      return json(filterStateForRole(db, accessRole));
    }

    if (pathname === "/api/debug/parse-whatsapp" && req.method === "POST") {
      return json(extractWhatsAppEvents(await readJson(req)));
    }

    if (pathname === "/api/debug/parse-meta" && req.method === "POST") {
      return json(extractMetaMessagingEvents(await readJson(req)));
    }

    if (pathname === "/api/meta/subscriptions" && req.method === "GET") {
      return json(await getMetaSubscriptionDiagnostics());
    }

    if (pathname === "/api/meta/credentials/status" && req.method === "GET") {
      if (accessRole !== "ads") return text("Acceso no permitido para este usuario", 403);
      return json(await metaMessagingCredentialStatus());
    }

    if (pathname === "/api/meta/coexistence" && req.method === "GET") {
      return json(await getMetaCoexistenceSetup(url));
    }

    if (pathname === "/api/meta/sales/evidence" && req.method === "POST") {
      if (accessRole !== "ads") return text("Acceso no permitido para este usuario", 403);
      const body = await readJson(req);
      return json(await ingestCrmSaleEvidence(body));
    }

    if (pathname === "/api/meta/buyers/status" && req.method === "GET") {
      return json(await getMetaBuyerStatus());
    }

    if (pathname === "/api/meta/buyers/sync" && req.method === "POST") {
      const body = await readJson(req);
      const audience = await syncBuyerAudience({ force: body.force !== false });
      const purchases = body.backfillPurchases === false
        ? { ok: true, skipped: true, reason: "backfill_disabled" }
        : await syncEligiblePurchaseEvents();
      return json({ ok: audience.ok && purchases.ok, audience, purchases });
    }

    if (pathname === "/api/meta/whatsapp/subscribe" && req.method === "POST") {
      if (accessRole !== "ads") return text("Acceso no permitido para este usuario", 403);
      return json(await subscribeWhatsAppSendingApp());
    }

    if (pathname === "/api/meta/subscribe" && req.method === "POST") {
      return json(await subscribeMetaWebhooks(url));
    }

    if (pathname === "/api/meta/coexistence/sync" && req.method === "POST") {
      return json(await initiateWhatsAppCoexistenceSync(await readJson(req)));
    }

    if (pathname === "/api/meta/webhook-token" && req.method === "POST") {
      return json(await saveAdditionalWebhookVerifyToken(await readJson(req)));
    }

    if (pathname === "/api/ads-range" && req.method === "POST") {
      return json(await syncMetaAdsRange(await readJson(req)));
    }

    if (pathname === "/api/stages" && req.method === "GET") return json(await stageRpc("bormex_stage_board"));
    if (pathname === "/api/stages" && req.method === "POST") {
      return json(await stageRpc("bormex_change_stage", stageChange(await readJson(req))));
    }
    if (pathname === "/api/stages/chats" && req.method === "GET") {
      const q = url.searchParams;
      const channel = q.get("channel") || "all";
      if (!["whatsapp", "messenger", "instagram", "all"].includes(channel)) throw new HttpError(400, "Canal desconocido.");
      return json(await stageRpc("bormex_stage_chats", {
        p_stage: q.has("stageId") ? stageId(q.get("stageId"), true) : null,
        p_channel: channel, p_search: normalizeSearchValue(q.get("q")).slice(0, 200),
        p_offset: clampInteger(q.get("offset"), 0, 10000000, 0),
        p_limit: clampInteger(q.get("limit"), 1, 200, 200),
      }));
    }

    if (pathname === "/api/conversations/search" && req.method === "GET") {
      const query = String(url.searchParams.get("query") || "").trim();
      const limit = clampInteger(url.searchParams.get("limit"), 1, CONVERSATION_SEARCH_LIMIT, CONVERSATION_SEARCH_LIMIT);
      return json({
        partial: true,
        compact: true,
        conversations: await searchConversations(query, limit, String(url.searchParams.get("channel") || "all")),
      });
    }

    const avatarMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/avatar$/);
    if (avatarMatch && req.method === "PUT") {
      if (Number(req.headers.get("content-length")) > 90000) throw new HttpError(413, "La foto es demasiado grande.");
      return await changeAvatar(decodeURIComponent(avatarMatch[1]), await readJson(req));
    }
    const storedAvatar = pathname.match(/^\/api\/media\/avatar\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/);
    if (storedAvatar && req.method === "GET") return await readAvatar(storedAvatar[1]);
    const socialAvatar = pathname.match(/^\/api\/media\/profile\/([^/]+)$/);
    if (socialAvatar && req.method === "GET") return await readSocialAvatar(decodeURIComponent(socialAvatar[1]));

    const windowMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/window$/);
    if (windowMatch && req.method === "GET") {
      const chatId = decodeURIComponent(windowMatch[1]);
      if (url.searchParams.get("channel") === "messenger") {
        const target = await messengerChat(chatId);
        const response = json(await messengerWindow(chatId, target.to, target.pageId));
        response.headers.set("cache-control", "private, no-store");
        return response;
      }
      return await readWhatsAppWindow(chatId);
    }

    const conversationMessagesMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (conversationMessagesMatch && req.method === "GET") {
      const conversationId = decodeURIComponent(conversationMessagesMatch[1]);
      const limit = clampInteger(url.searchParams.get("limit"), 1, CONVERSATION_MESSAGE_LIMIT, CONVERSATION_MESSAGE_LIMIT);
      const before = normalizeSyncCursor(url.searchParams.get("before"));
      const beforeId = url.searchParams.get("beforeId") || "";
      if (beforeId && (!before || !validActionId(beforeId))) throw new HttpError(400, "Referencia del historial no válida");
      const attachmentsOnly = url.searchParams.get("attachmentsOnly") === "1";
      const page = await readConversationMessages(conversationId, { limit, before, beforeId, attachmentsOnly });
      // Confirmaciones downloads the selected bytes with authenticated CRM
      // reads. Avoid issuing hundreds of expiring tickets for the catalog.
      return attachmentsOnly ? teamJson(page) : json(await withMediaTickets(page));
    }

    if (pathname.startsWith("/api/whatsapp/faq/media")) {
      if (accessRole !== "ads") return text("Acceso no permitido para este usuario",403);
      const fileMatch = pathname.match(/^\/api\/whatsapp\/faq\/media\/file\/([^/]+)$/);
      if (fileMatch && req.method === "GET") return await downloadAdsFaqMedia(decodeURIComponent(fileMatch[1]),req);
      if (req.method === "POST" && pathname === "/api/whatsapp/faq/media") {
        const form = await req.formData(); return json(await uploadCrmMedia(form,adsFaqQuestionId(form.get("questionId"))));
      }
      if (req.method === "POST" && pathname === "/api/whatsapp/faq/media/session") {
        const body = await readJson(req); return json(await startCrmUpload(body,adsFaqQuestionId(body.questionId)));
      }
      if (req.method === "POST" && pathname === "/api/whatsapp/faq/media/part") return json(await uploadCrmPart(await req.formData(),true));
      if (req.method === "POST" && pathname === "/api/whatsapp/faq/media/finish") return json(await finishCrmUpload(await readJson(req),true));
      if (req.method === "POST" && pathname === "/api/whatsapp/faq/media/cancel") { await cancelCrmUpload(await readJson(req),true); return json({ok:true}); }
      return text("Ruta no encontrada",404);
    }

    if (pathname === "/api/whatsapp/faq" && ["GET", "POST"].includes(req.method)) {
      if (accessRole !== "ads") return text("Acceso no permitido para este usuario", 403);
      return await adsFaqAdmin(req);
    }

    if (pathname === "/api/whatsapp/media-templates" && ["GET","POST"].includes(req.method)) {
      // Never put a browser credential in the URL.
      const body = req.method === "POST" ? await readJson(req).catch(() => null) : {};
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(k => k !== "deviceToken")) {
        throw new HttpError(400,"Vuelve a consultar las plantillas desde el chat.",false);
      }
      return await templateCatalog(accessRole,body.deviceToken);
    }

    if (pathname === "/api/messages/reaction" && req.method === "POST") {
      return json(await reactToMessage(await readJson(req)));
    }

    if (pathname === "/api/messages" && req.method === "POST") {
      const body = await readJson(req).catch(() => { throw new HttpError(400, "Mensaje incompleto.", false); });
      const message = await sendCrmMessage(body,accessRole);
      // Once the provider accepts the message, never tell the sender to resend
      // because of a later write/read error in the CRM. Keep the provider ID.
      try {
        const saved = await inboxRpc("bormex_commit_sent_message", {
          p_chat: message.conversation, p_message: message.record,
        });
        if (saved?.record?.id !== message.record.id || saved?.conversation?.id !== message.conversation.id) {
          throw new Error("Incomplete commit");
        }
        message.record = saved.record;
        message.conversation = saved.conversation;
      } catch {
        console.error("crm_accepted_history_incomplete");
        return json({ ...messageDeltaState(message, accessRole),
          historyError: "El canal aceptó el mensaje, pero no se guardó todo el historial. No lo reenvíes." });
      }
      const delta = messageDeltaState(message, accessRole);
      if (message.replyTo && message.record.replyToId === message.replyTo.id) {
        Object.assign(delta.messages[0], { replyTo: message.replyTo });
      }
      // A preview failure cannot change a confirmed send into a failed one.
      return json(await withMediaTickets(delta).catch(() => delta));
    }

    if (pathname === "/api/meta/inbox/sync" && req.method === "POST") {
      return json(await withMediaTickets(await syncSocialInbox(await readJson(req))));
    }

    if (pathname === "/api/media/upload/session" && req.method === "POST") return json(await startCrmUpload(await readJson(req)));
    if (pathname === "/api/media/upload/part" && req.method === "POST") return json(await uploadCrmPart(await req.formData()));
    if (pathname === "/api/media/upload/finish" && req.method === "POST") return json(await finishCrmUpload(await readJson(req)));
    if (pathname === "/api/media/upload/cancel" && req.method === "POST") { await cancelCrmUpload(await readJson(req)); return json({ ok: true }); }

    if (pathname === "/api/media/upload" && req.method === "POST") {
      return json(await uploadCrmMedia(await req.formData()));
    }

    const attachmentMatch = pathname.match(/^\/api\/media\/message\/([^/]+)\/(\d+)\/[^/]+$/);
    if (attachmentMatch && req.method === "GET") {
      return await downloadMessageAttachment(decodeURIComponent(attachmentMatch[1]), Number(attachmentMatch[2]), req);
    }

    if (pathname === "/api/media/whatsapp" && req.method === "POST") {
      return json(await uploadWhatsAppMedia(await req.formData()));
    }

    if (pathname.startsWith("/api/media/whatsapp/") && req.method === "GET") {
      const mediaRequest = parseWhatsAppMediaRequest(pathname);
      if (url.searchParams.get("checkMedia") === "1") {
        if (dualhookRuntimeEnabled() || !scope || !Deno.env.get("PANEL_PASSWORD") || getAccessRole(req) !== "ads" ||
            !await permitsMediaRead(scope, url.searchParams.get("ticket") || "")) {
          return text("Se requiere el acceso de administración y el permiso de este archivo.", 403);
        }
        return json(await probeWhatsAppMedia(mediaRequest.mediaId));
      }
      if (url.searchParams.get("photo") === "1" && !dualhookRuntimeEnabled()) {
        return await readReceivedPhoto(mediaRequest.mediaId, req, mediaRequest.filename);
      }
      return await downloadWhatsAppMedia(
        mediaRequest.mediaId,
        req,
        mediaRequest.filename,
      );
    }

    if (pathname.startsWith("/api/conversations/") && req.method === "POST") {
      const conversation = await updateConversation(
        decodeURIComponent(pathname.replace("/api/conversations/", "")),
        await readJson(req),
      );
      return json({ partial: true, conversations: [conversation] });
    }

    if (pathname === "/api/crm-tags" && req.method === "POST") {
      const crmTags = await saveCrmTag(await readJson(req));
      return json({ partial: true, crmTags });
    }

    if (pathname === "/api/followups/run" && req.method === "POST") {
      return json(await runFollowUpNotifications());
    }

    if (pathname === "/api/sync/ads" && req.method === "POST") {
      const payload = await syncMetaAds(await readJson(req));
      await replaceCollection("ads", payload.ads);
      await rememberAdsRange(payload);
      if (isSingleDayRange(payload.range)) await upsertItems("spend", payload.spend);
      await setSetting("lastAdsSync", new Date().toISOString());
      await setSetting("lastAdsRange", payload.range);
      return json({
        partial: true,
        ads: payload.ads,
        spend: isSingleDayRange(payload.range) ? payload.spend : [],
        lastAdsSync: new Date().toISOString(),
        lastAdsRange: payload.range,
      });
    }

    if (pathname === "/api/cron/sync" && req.method === "POST") {
      const secret = url.searchParams.get("secret") || req.headers.get("x-cron-secret") || "";
      if (!Deno.env.get("CRON_SECRET") || secret !== Deno.env.get("CRON_SECRET")) {
        return text("Forbidden", 403);
      }
      const payload = await syncMetaAds({});
      await replaceCollection("ads", payload.ads);
      await rememberAdsRange(payload);
      if (isSingleDayRange(payload.range)) await upsertItems("spend", payload.spend);
      await setSetting("lastAdsSync", new Date().toISOString());
      await setSetting("lastAdsRange", payload.range);
      const buyers = await syncBuyerAudience({ force: false });
      const purchases = await syncEligiblePurchaseEvents();
      return json({ ok: true, ads: payload.ads.length, buyers, purchases });
    }

    if (pathname === "/api/cron/meta-buyers" && req.method === "POST") {
      const secret = url.searchParams.get("secret") || req.headers.get("x-cron-secret") || "";
      if (!Deno.env.get("CRON_SECRET") || secret !== Deno.env.get("CRON_SECRET")) {
        return text("Forbidden", 403);
      }
      const audience = await syncBuyerAudience({ force: false });
      const purchases = await syncEligiblePurchaseEvents();
      return json({ ok: audience.ok && purchases.ok, audience, purchases });
    }

    if (pathname === "/api/cron/followups" && req.method === "POST") {
      const secret = url.searchParams.get("secret") || req.headers.get("x-cron-secret") || "";
      if (!Deno.env.get("CRON_SECRET") || secret !== Deno.env.get("CRON_SECRET")) {
        return text("Forbidden", 403);
      }
      return json(await runFollowUpNotifications());
    }

    if (pathname === "/api/sales/attribution" && req.method === "GET") {
      const conversationId = String(url.searchParams.get("conversationId") || "").trim();
      if (!conversationId) throw new HttpError(400, "Falta la conversación de origen");
      const conversation = await readItemById("conversations", conversationId);
      if (!conversation) throw new HttpError(404, "No se encontró la conversación de origen");
      const attribution = await findSaleAttributionFromDb({ sourceConversationId: conversationId, phone: conversation.phone || "" });
      return json({ conversationId, attribution });
    }

    if (pathname === "/api/sales" && req.method === "POST") {
      const normalized = normalizeSale(await readJson(req));
      if (!normalized.phone || !Number.isFinite(normalized.amount) || normalized.amount <= 0) {
        throw new HttpError(400, "Revisa el número de WhatsApp y escribe un monto mayor que cero.");
      }
      const existingSale = await readItemById("sales", String(normalized.id || ""));
      const sale = await enrichSaleAttribution({
        ...existingSale,
        ...normalized,
        confirmedAt: normalized.confirmedAt || existingSale?.confirmedAt || new Date().toISOString(),
      });
      await upsertItems("sales", [sale]);
      await syncConfirmedSaleToMeta(sale);
      return json({ partial: true, sales: [sale] });
    }

    if (pathname.startsWith("/api/sales/") && req.method === "DELETE") {
      const id = decodeURIComponent(pathname.replace("/api/sales/", ""));
      const deletedSale = await readItemById("sales", id);
      await deleteItem("sales", id);
      if (deletedSale?.phone) await removeBuyerFromAudienceIfUnused(String(deletedSale.phone));
      return json({ partial: true, deleted: { collection: "sales", id } });
    }

    if (pathname === "/api/rules" && req.method === "POST") {
      const rules = normalizeRules(await readJson(req));
      await setSetting("rules", rules);
      return json({ partial: true, rules });
    }

    if (pathname === "/api/campaign-periods" && req.method === "POST") {
      const body = await readJson(req);
      const periods = Array.isArray(body.periods) ? body.periods.map(normalizeCampaignPeriod) : [];
      await setSetting("campaignPeriods", periods);
      return json({ partial: true, campaignPeriods: periods });
    }

    if (pathname === "/api/import" && req.method === "POST") {
      const body = await readJson(req);
      const rows = Array.isArray(body.rows) ? body.rows : [];
      let imported: Array<Record<string, unknown>> = [];
      if (body.type === "sales") {
        imported = rows.map(normalizeSale);
        await upsertItems("sales", imported);
        await syncBuyerAudience({ force: false });
        await syncEligiblePurchaseEvents();
      }
      if (body.type === "leads") {
        imported = rows.map(normalizeLead);
        await upsertItems("leads", imported);
      }
      if (body.type === "spend") {
        imported = rows.map(normalizeSpend);
        await upsertItems("spend", imported);
      }
      return json({ partial: true, [String(body.type || "")]: imported });
    }

    if (pathname.startsWith("/api/records/") && req.method === "DELETE") {
      const [, , , collection, rawId] = pathname.split("/");
      if (!["sales", "leads", "spend"].includes(collection)) return text("Not found", 404);
      const id = decodeURIComponent(rawId || "");
      const deletedSale = collection === "sales"
        ? await readItemById("sales", id)
        : null;
      await deleteItem(collection as Collection, id);
      if (deletedSale?.phone) await removeBuyerFromAudienceIfUnused(String(deletedSale.phone));
      return json({ partial: true, deleted: { collection, id } });
    }

    if (pathname === "/webhooks/whatsapp" && req.method === "GET") {
      return await verifyWhatsAppWebhook(url);
    }

    if (pathname === "/webhooks/whatsapp" && req.method === "POST") {
      const rawBody = await req.text();
      await verifyMetaSignature(req, rawBody);
      let body;
      try { body = rawBody ? JSON.parse(rawBody) : {}; }
      catch { throw new HttpError(400, "Notificación de WhatsApp incompleta."); }
      const whatsappSignatureVerified = await verifyWhatsAppReceiptSignature(req, rawBody);
      let payload = extractWhatsAppEvents(body, whatsappSignatureVerified);
      const receipts = whatsappSignatureVerified ? extractWhatsAppReceipts(body) : [];
      // Check once per batch. Only a delayed original requires rebuilding the
      // previews, unread deltas, photo copies and leads without that message.
      const revoked = await readRevokedTargets(payload.messages);
      // Do not ACK a completed form before its one-use submission is durable.
      const forms = await receiveWhatsAppForms(body, whatsappSignatureVerified, revoked, payload.revokeEvents);
      if (revoked.size || forms.size) payload = extractWhatsAppEvents(body, whatsappSignatureVerified, revoked, forms);
      for (const event of payload.revokeEvents) addRevokedTarget(revoked, event);
      // Commit each new inbox message and its preview before acknowledging Meta.
      await Promise.all([
        receiveWhatsAppMessages(payload.messages, payload.conversations),
        storeWhatsAppMessages(receipts, true),
      ]);
      // Contact synchronization has no message ID or unread increment.
      await Promise.all([
        upsertItems("conversations", payload.conversations.filter(c => !("lastAt" in c))),
        upsertItems("leads", payload.leads),
      ]);
      // A batch can include the original and its revoke in either order.
      await storeReactionEvents(payload.reactionEvents.filter(event =>
        !wasRevoked(revoked, event.targetId, event.conversationId)), receipts);
      await storeRevokeEvents(payload.revokeEvents);
      if (payload.incomingPhotos.length) {
        const copies = archiveIncomingPhotos(payload.incomingPhotos);
        if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(copies);
        else await copies;
      }
      let adsFaq: any = { skipped: "not_processed" };
      const faqWork = handleAdsFaqWebhook(body, whatsappSignatureVerified, revoked).catch(() => {
        console.error("ads_faq_webhook_attention"); return { attentionRequired: true };
      });
      if (typeof EdgeRuntime !== "undefined") { EdgeRuntime.waitUntil(faqWork); adsFaq = { queued: true }; }
      else adsFaq = await faqWork;
      // Do not turn an analytics/diagnostics failure into another provider
      // delivery of an already persisted inbox event.
      const diagnostics = (async () => {
        const stats = await sendWhatsAppLeadsToMetaCapi(body, revoked);
        await Promise.all([rememberWebhookEvent("whatsapp", body, { ...payload, receipts, metaCapi:stats }),
          setSetting("lastWebhookAt", new Date().toISOString())]);
        return stats;
      })().catch(() => { console.error("crm_webhook_diagnostics_deferred"); return {ok:false}; });
      const metaCapi = typeof EdgeRuntime === "undefined" ? await diagnostics : {queued:true};
      if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(diagnostics);
      return json({ ok: true, leads: payload.leads.length, messages: payload.messages.length, receipts: receipts.length, metaCapi, adsFaq });
    }

    if (pathname === "/webhooks/meta" && req.method === "GET") {
      return await verifyWhatsAppWebhook(url);
    }

    if (pathname === "/webhooks/meta" && req.method === "POST") {
      const rawBody = await req.text();
      await verifyMetaSignature(req, rawBody);
      const body = rawBody ? JSON.parse(rawBody) : {};
      const payload = extractMetaMessagingEvents(body);
      if (payload.reactionEvents.length) {
        for (const channel of ["messenger", "instagram"]) {
          const events = payload.reactionEvents.filter(e => e.conversationId.startsWith(channel + "_"));
          if (events.length && await validEventSignature(req, rawBody, [socialAppSecret(channel), metaAppSecret()])) {
            await storeReactionEvents(events);
          }
        }
      }
      await Promise.all([
        upsertItems("messages", payload.messages),
        enrichMetaConversationProfiles(payload.conversations)
          .then(() => upsertItems("conversations", payload.conversations)),
      ]);
      await rememberWebhookEvent("meta", body, { leads: [], ...payload });
      await setSetting("lastWebhookAt", new Date().toISOString());
      return json({ ok: true, messages: payload.messages.length });
    }

    return text("Not found", 404);
  } catch (error) {
    console.error(error);
    const status = error instanceof HttpError ? error.status : 500;
    return json({ error: error instanceof Error ? error.message : "Error interno",
      ...(error instanceof HttpError && error.code ? { code:error.code } : {}),
      ...(error instanceof HttpError && error.uncertain !== undefined ? { uncertain: error.uncertain } : {}) }, status);
  }
});

class HttpError extends Error {
  status: number;

  uncertain?: boolean;
  code?: number;
  constructor(status: number, message: string, uncertain?: boolean, code?: number) {
    super(message);
    this.status = status;
    this.uncertain = uncertain;
    this.code = code;
  }
}

function frontendRedirectHtml() {
  const frontendUrl = Deno.env.get("BORMEX_FRONTEND_URL") || "https://bormex-edergustavo.github.io/bormex-ads-crm/";
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0; url=${frontendUrl}" />
    <title>Bormex Ads CRM</title>
  </head>
  <body>
    <p><a href="${frontendUrl}">Abrir Bormex Ads CRM</a></p>
  </body>
</html>`;
}

function normalizePath(pathname: string) {
  if (pathname === "/bormex-crm") return "/";
  if (pathname.startsWith("/bormex-crm/")) return pathname.slice("/bormex-crm".length);
  return pathname;
}

function configPayload(role = "") {
  const whatsappSendTokenConfigured = Boolean(whatsappSendAccessToken());
  return {
    metaAdsConfigured: Boolean(metaAdsAccessToken() && Deno.env.get("META_AD_ACCOUNT_ID")),
    metaCapiConfigured: Boolean(metaPixelId() && metaCapiAccessToken()),
    whatsappWebhookConfigured: Boolean(metaWebhookVerifyToken()),
    whatsappPhoneConfigured: Boolean(Deno.env.get("WHATSAPP_PHONE_NUMBER_ID")),
    whatsappApiConfigured: Boolean(whatsappSendTokenConfigured && Deno.env.get("WHATSAPP_PHONE_NUMBER_ID")),
    whatsappSendApiConfigured: Boolean(whatsappSendTokenConfigured && Deno.env.get("WHATSAPP_PHONE_NUMBER_ID")),
    whatsappSendProofConfigured: dualhookRuntimeEnabled() || Boolean(whatsappSendAppSecret()),
    whatsappSendCredentialSource: dualhookRuntimeEnabled() ? "dualhook" : Deno.env.get("WHATSAPP_SEND_CREDENTIALS_SOURCE") === "paired_media" ? "paired_media" : "send",
    whatsappReceiveApiConfigured: Boolean(whatsappAccessToken() && Deno.env.get("WHATSAPP_PHONE_NUMBER_ID")),
    whatsappCoexistenceReady: Boolean(metaWebhookVerifyToken() && whatsappAccessToken() && Deno.env.get("WHATSAPP_PHONE_NUMBER_ID")),
    whatsappCoexistenceOnboardingConfigured: Boolean(metaAppId() && metaEmbeddedSignupConfigId()),
    webhookSignatureConfigured: Boolean(metaAppSecret()),
    mediaCredentialsConfigured: dualhookRuntimeEnabled() ? Boolean(dualhookRuntimeKey()) : Boolean(
      (Deno.env.get("WHATSAPP_MEDIA_ACCESS_TOKEN") || "").trim() &&
      (Deno.env.get("WHATSAPP_MEDIA_APP_SECRET") || "").trim(),
    ),
    messengerWebhookConfigured: Boolean(metaWebhookVerifyToken()),
    messengerApiConfigured: Boolean(messengerAccessToken()),
    messengerPageConfigured: Boolean(messengerPageId()),
    instagramWebhookConfigured: Boolean(metaWebhookVerifyToken()),
    instagramApiConfigured: Boolean(instagramAccessToken()),
    instagramAccountConfigured: Boolean(instagramAccountId()),
    instagramEmojiReactions: Deno.env.get("INSTAGRAM_LOGIN_MODE") === "instagram",
    adAccountId: maskValue(Deno.env.get("META_AD_ACCOUNT_ID") || ""),
    webhookPath: "/webhooks/whatsapp",
    metaWebhookPath: "/webhooks/meta",
    graphVersion: graphVersion(),
    panelAuthConfigured: Boolean(Deno.env.get("PANEL_PASSWORD")),
    teamEnabled: Boolean(Deno.env.get("PANEL_PASSWORD") && ["ads","sales"].includes(role)),
    teamRequiresKey: false,
    adsSyncIntervalMinutes: Number(Deno.env.get("ADS_SYNC_INTERVAL_MINUTES") || 15),
    role,
  };
}

function isPublicPath(pathname: string) {
  return [
    "/",
    "/index.html",
    "/health",
    "/webhooks/whatsapp",
    "/webhooks/meta",
    "/api/cron/sync",
    "/api/cron/followups",
    "/api/cron/meta-buyers",
    "/oauth/meta",
  ].includes(pathname);
}

function getAccessRole(req: Request, pathname = "") {
  const team = pathname === "/api/shipping" || pathname === "/api/team" || pathname.startsWith("/api/team/");
  const password = Deno.env.get("PANEL_PASSWORD") || "";
  const windowCheck = /^\/api\/conversations\/[^/]+\/window$/.test(pathname);
  const catalog = pathname === "/api/whatsapp/media-templates";
  if (!password) return team || windowCheck || catalog ? "" : "ads";
  const header = req.headers.get("authorization") || "";
  let encodedCredentials = header.startsWith("Basic ") ? header.slice(6) : "";
  if (!encodedCredentials && req.method === "GET" && /^\/api\/media\/(whatsapp|message|file)\//.test(pathname)) {
    encodedCredentials = new URL(req.url).searchParams.get("media_token") || "";
  }
  if (!encodedCredentials) return "";
  let decoded = "";
  try {
    decoded = atob(encodedCredentials);
  } catch {
    return "";
  }
  const separator = decoded.indexOf(":");
  if ((team || windowCheck || catalog || pathname === "/api/messages") && separator < 0) return "";
  const username = decoded.slice(0, separator);
  const incomingPassword = decoded.slice(separator + 1);
  const expectedUser = Deno.env.get("PANEL_USERNAME") || "";
  const userMatches = expectedUser ? username === expectedUser : true;
  if (!userMatches) return "";
  if (incomingPassword === password) return "ads";
  const sales = Deno.env.get("SALES_PANEL_PASSWORD") || "1234";
  if (sales && incomingPassword === sales) return "sales";
  return "";
}

function isPathAllowed(pathname: string, method: string, role: string) {
  if (pathname === "/api/shipping") return method === "POST" && ["ads","sales"].includes(role);
  if (pathname === "/api/team" || pathname.startsWith("/api/team/")) {
    return ["ads","sales"].includes(role) &&
      (method === "GET" || (method === "POST" && pathname === "/api/team"));
  }
  if (role === "ads") return true;
  if (role !== "sales") return false;
  if (method === "GET" && ["/", "/index.html", "/styles.css", "/app.js", "/privacy.html"].includes(pathname)) return true;
  if (method === "GET" && ["/api/config", "/api/state"].includes(pathname)) return true;
  if (pathname === "/api/stages" && ["GET", "POST"].includes(method)) return true;
  if (pathname === "/api/stages/chats" && method === "GET") return true;
  if (["GET","POST"].includes(method) && pathname === "/api/whatsapp/media-templates") return true;
  if (method === "GET" && pathname === "/api/conversations/search") return true;
  if (method === "GET" && /^\/api\/conversations\/[^/]+\/(messages|window)$/.test(pathname)) return true;
  if (method === "GET" && /^\/api\/media\/(avatar|profile)\/[^/]+$/.test(pathname)) return true;
  if (method === "PUT" && /^\/api\/conversations\/[^/]+\/avatar$/.test(pathname)) return true;
  if (method === "GET" && pathname.startsWith("/api/media/whatsapp/")) return true;
  if (method === "POST" && ["/api/messages", "/api/messages/reaction", "/api/inbox/changes", "/api/inbox/mark-read"].includes(pathname)) return true;
  if (method === "POST" && ["/api/inbox/search","/api/inbox/context"].includes(pathname)) return true;
  if (method === "POST" && pathname === "/api/media/whatsapp") return true;
  if (method === "POST" && ["/api/media/upload", "/api/media/upload/session", "/api/media/upload/part", "/api/media/upload/finish", "/api/media/upload/cancel"].includes(pathname)) return true;
  if (method === "GET" && pathname.startsWith("/api/media/message/")) return true;
  if (method === "POST" && pathname === "/api/meta/inbox/sync") return true;
  if (method === "POST" && pathname.startsWith("/api/conversations/")) return true;
  if (method === "POST" && pathname === "/api/crm-tags") return true;
  if (method === "POST" && pathname === "/api/followups/run") return true;
  if (method === "GET" && pathname === "/api/sales/attribution") return true;
  if (method === "POST" && pathname === "/api/sales") return true;
  if (method === "DELETE" && pathname.startsWith("/api/sales/")) return true;
  if (method === "DELETE" && pathname.startsWith("/api/records/sales/")) return true;
  return false;
}

function filterStateForRole(db: any, role: string) {
  if (role !== "sales") return db;
  return {
    ...structuredClone(defaultDb),
    compact: Boolean(db.compact),
    partial: Boolean(db.partial),
    serverTime: db.serverTime || null,
    conversations: db.conversations || [],
    messages: db.messages || [],
    sales: db.sales || [],
    crmTags: db.crmTags || defaultDb.crmTags,
    rules: db.rules || defaultDb.rules,
  };
}

function messageDeltaState(message: { conversation: Record<string, unknown>; record: Record<string, unknown> }, role: string) {
  return {
    partial: true,
    role,
    conversations: [message.conversation],
    messages: [message.record],
  };
}

function unauthorized() {
  return text("Autenticación requerida", 401, {
    "www-authenticate": 'Basic realm="Ventas Ads"',
  });
}

async function readDb() {
  const [conversations, messages, sales, leads, spend, ads, settings] = await Promise.all([
    readCollection("conversations"),
    readCollection("messages"),
    readCollection("sales"),
    readCollection("leads"),
    readCollection("spend"),
    readCollection("ads"),
    readSettings(),
  ]);
  return {
    ...structuredClone(defaultDb),
    conversations,
    messages,
    sales,
    leads,
    spend,
    ads,
    rules: settings.rules || defaultDb.rules,
    crmTags: normalizeCrmTags(settings.crmTags || defaultDb.crmTags),
    campaignPeriods: settings.campaignPeriods || [],
    webhookEvents: settings.webhookEvents || [],
    lastCoexistenceSync: settings.lastCoexistenceSync || null,
    lastAdsSync: settings.lastAdsSync || null,
    lastAdsRange: settings.lastAdsRange || null,
    lastWebhookAt: settings.lastWebhookAt || null,
  };
}

async function inboxRpc(name: "bormex_inbox_changes" | "bormex_commit_sent_message" | "bormex_set_contact_name" | "bormex_mark_chat_read" | "bormex_search_messages" | "bormex_message_context", body: Record<string, unknown>) {
  if (name === "bormex_commit_sent_message" && (body.p_message as any)?.channel === "whatsapp")
    return await whatsAppPersistence(name, body);
  const response = await supabaseFetch("/rest/v1/rpc/" + name, {
    method: "POST", body: JSON.stringify(body),
  });
  if (!response.ok) throw new HttpError(503, "No se pudo actualizar la bandeja.");
  return await response.json();
}

async function readCompactDb(role: string, since = "") {
  const serverTime = new Date().toISOString();
  const partial = Boolean(since);
  const readChanged = (collection: Collection) => partial
    ? readCollectionUpdatedSince(collection, since)
    : readCollection(collection);
  const conversationsPromise = partial
    ? readCollectionUpdatedSince("conversations", since)
    : readRecentCollection("conversations", COMPACT_CONVERSATION_LIMIT);
  const [conversations, sales, leads, spend, ads, settings] = await Promise.all([
    conversationsPromise,
    readChanged("sales"),
    role === "sales" ? Promise.resolve([]) : readChanged("leads"),
    role === "sales" ? Promise.resolve([]) : readChanged("spend"),
    role === "sales" ? Promise.resolve([]) : readChanged("ads"),
    readSettings(),
  ]);
  return {
    ...structuredClone(defaultDb),
    compact: true,
    partial,
    serverTime,
    conversations,
    messages: [],
    sales,
    leads,
    spend,
    ads,
    rules: settings.rules || defaultDb.rules,
    crmTags: normalizeCrmTags(settings.crmTags || defaultDb.crmTags),
    campaignPeriods: settings.campaignPeriods || [],
    webhookEvents: (settings.webhookEvents || []).slice(-20),
    lastCoexistenceSync: settings.lastCoexistenceSync || null,
    lastAdsSync: settings.lastAdsSync || null,
    lastAdsRange: settings.lastAdsRange || null,
    lastWebhookAt: settings.lastWebhookAt || null,
  };
}

async function readCollection(collection: Collection) {
  const pageSize = 1000;
  const items = [];
  for (let offset = 0; ; offset += pageSize) {
    const response = await supabaseFetch(`/rest/v1/${tableMap[collection]}?select=data&limit=${pageSize}&offset=${offset}`);
    const rows = await response.json();
    if (!response.ok) throw new Error(rows.message || `No se pudo leer ${collection}`);
    items.push(...rows.map((row: { data: unknown }) => row.data));
    if (rows.length < pageSize) break;
  }
  return items;
}

async function readRecentCollection(collection: Collection, limit: number) {
  const params = new URLSearchParams({
    select: "data",
    order: "updated_at.desc",
    limit: String(limit),
  });
  const response = await supabaseFetch(`/rest/v1/${tableMap[collection]}?${params.toString()}`);
  const rows = await response.json();
  if (!response.ok) throw new Error(rows.message || `No se pudo leer ${collection}`);
  return rows.map((row: { data: unknown }) => row.data);
}

async function readCollectionUpdatedSince(collection: Collection, since: string) {
  if (!since) return readCollection(collection);
  const pageSize = 1000;
  const items = [];
  for (let offset = 0; ; offset += pageSize) {
    const params = new URLSearchParams({
      select: "data",
      updated_at: `gt.${since}`,
      order: "updated_at.asc",
      limit: String(pageSize),
      offset: String(offset),
    });
    const response = await supabaseFetch(`/rest/v1/${tableMap[collection]}?${params.toString()}`);
    const rows = await response.json();
    if (!response.ok) throw new Error(rows.message || `No se pudo actualizar ${collection}`);
    items.push(...rows.map((row: { data: unknown }) => row.data));
    if (rows.length < pageSize) break;
  }
  return items;
}

async function readItemById(collection: Collection, id: string) {
  if (!id) return null;
  const params = new URLSearchParams({ select: "data", id: `eq.${id}`, limit: "1" });
  const response = await supabaseFetch(`/rest/v1/${tableMap[collection]}?${params.toString()}`);
  const rows = await response.json();
  if (!response.ok) throw new Error(rows.message || `No se pudo leer ${collection}`);
  return rows[0]?.data || null;
}

async function readItemsByIds(collection: Collection, ids: string[]) {
  const uniqueIds = [...new Set(ids.map((id) => String(id || "")).filter(Boolean))];
  if (!uniqueIds.length) return [];
  const items = [];
  const batchSize = 100;
  for (let offset = 0; offset < uniqueIds.length; offset += batchSize) {
    const batch = uniqueIds.slice(offset, offset + batchSize);
    const filter = `in.(${batch.map(quotePostgrestValue).join(",")})`;
    const params = new URLSearchParams({ select: "data", id: filter });
    const response = await supabaseFetch(`/rest/v1/${tableMap[collection]}?${params.toString()}`);
    const rows = await response.json();
    if (!response.ok) throw new Error(rows.message || `No se pudo leer ${collection}`);
    items.push(...rows.map((row: { data: unknown }) => row.data));
  }
  return items;
}

function quotePostgrestValue(value: string) {
  return `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

async function readCollectionByJsonField(
  collection: Collection,
  field: string,
  value: string,
  options: { limit?: number; order?: string } = {},
) {
  if (!value) return [];
  const params = new URLSearchParams({
    select: "data",
    [`data->>${field}`]: `eq.${value}`,
    order: options.order || "updated_at.desc",
    limit: String(options.limit || 20),
  });
  const response = await supabaseFetch(`/rest/v1/${tableMap[collection]}?${params.toString()}`);
  const rows = await response.json();
  if (!response.ok) throw new Error(rows.message || `No se pudo buscar ${collection}`);
  return rows.map((row: { data: unknown }) => row.data);
}

async function readConversationMessages(
  conversationId: string,
  options: { limit: number; before?: string; beforeId?: string; attachmentsOnly?: boolean },
) {
  if (!conversationId) throw new HttpError(400, "Falta id de conversación");
  const requested = Math.min(CONVERSATION_MESSAGE_LIMIT, Math.max(1, Number(options.limit || CONVERSATION_MESSAGE_LIMIT)));
  const params = new URLSearchParams({
    select: "data",
    "data->>conversationId": `eq.${conversationId}`,
    order: "data->>at.desc,id.desc",
    limit: String(requested + 1),
  });
  // Apply the attachment filter before pagination. Keep every attachment of
  // a matching row, including its original index for authenticated downloads.
  if (options.attachmentsOnly) params.set("data->attachments->0", "not.is.null");
  // Albums can straddle pages at the exact same second. Seek on the unique
  // message ID as a secondary key, keeping the chat constraint outside the OR.
  if (options.before && options.beforeId) {
    const at = quotePostgrestValue(options.before);
    params.set("or", `(data->>at.lt.${at},and(data->>at.eq.${at},id.lt.${quotePostgrestValue(options.beforeId)}))`);
  } else if (options.before) params.set("data->>at", `lt.${options.before}`);
  const [response, reactionsByMessage] = await Promise.all([
    supabaseFetch(`/rest/v1/${tableMap.messages}?${params.toString()}`),
    options.attachmentsOnly ? {} : chatReactions(conversationId).catch(() => {
      console.error("crm_reaction_read_unavailable");
      return {};
    }),
  ]);
  const rows = await response.json();
  if (!response.ok) throw new Error(rows.message || "No se pudo leer el historial");
  const page = rows.slice(0, requested).map((row: { data: unknown }) => row.data as Record<string, any>);
  const oldest = page[page.length - 1];
  if (!options.attachmentsOnly) {
    await hydrateQuotes(page, conversationId);
    applyChatReactions(page, reactionsByMessage);
  }
  return {
    partial: true,
    conversationId,
    messages: page.reverse(),
    reactionsByMessage,
    hasMore: rows.length > requested,
    nextBefore: oldest?.at || "",
    nextBeforeId: oldest?.at && rows[requested]?.data?.at === oldest.at ? oldest.id : "",
  };
}

// Team chats require panel authentication. Shared fallback sales credentials
// also require an active member key, checked afresh for every request.
const TEAM_FILE_LIMIT = 8 * 1024 * 1024;
const TEAM_UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const TEAM_TYPES = ["image/jpeg","image/png","image/webp","application/pdf"];

function teamJson(data: unknown, status = 200) {
  const response = json(data, status);
  response.headers.set("cache-control", "private, no-store");
  return response;
}

async function teamRpc(name: "list" | "detail" | "file" | "write" | "cleanup", params: Record<string, unknown>) {
  const response = await supabaseFetch("/rest/v1/rpc/bormex_team_" + name, {
    method: "POST", body: JSON.stringify(params),
  });
  if (!response.ok) throw new HttpError(503, "No se pudo confirmar la operación del equipo. Vuelve a intentarlo.");
  const data = await response.json();
  if (!data || data.missing) throw new HttpError(404, "No se encontró el hilo, contacto o archivo.");
  if (data.conflict) throw new HttpError(409, "La solicitud o el estado del hilo cambió. Actualiza y revisa antes de continuar.");
  if (data.invalid) throw new HttpError(400, "Revisa los campos y el estado del hilo.");
  if (data.limited) throw new HttpError(429, "Hay muchas solicitudes. Espera un minuto y vuelve a intentarlo.");
  return data;
}

// Only authenticated CRM staff reach this route. The name is an editable
// signature on each action, not a second login or a verified identity.
async function teamRoute(req: Request, url: URL, pathname: string) {
  try {
    if (pathname === "/api/team" && req.method === "POST") return await writeTeamEntry(req);
    if (pathname === "/api/team" && req.method === "GET") {
      const q = url.searchParams;
      const kind = q.get("kind") ?? "preview";
      const closed = q.get("closed") ?? "0";
      const offset = q.get("offset") ?? "0";
      const limit = q.get("limit") ?? "50";
      if (!["preview","purchase"].includes(kind) || !["0","1"].includes(closed) ||
        !/^\d{1,7}$/.test(offset) || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit)>100) {
        throw new HttpError(400, "Revisa el tipo de hilo y la página solicitada.");
      }
      const page = await teamRpc("list", { p_kind: kind, p_closed: closed==="1", p_offset: Number(offset), p_limit: Number(limit) });
      if (page.cleanup) {
        const cleanup = cleanTeamUploads(null);
        if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(cleanup);
        else await cleanup;
      }
      return teamJson({ items: page.items, hasMore: page.hasMore, counts: page.counts });
    }
    const match = pathname.match(/^\/api\/team\/(files\/)?([^/]+)$/);
    if (req.method === "GET" && match && TEAM_UUID.test(match[2])) {
      if (match[1]) return await downloadTeamFile(match[2]);
      return teamJson(await teamRpc("detail", { p_id: match[2] }));
    }
    throw new HttpError(404,"Ruta de equipo no encontrada.");
  } catch (error) {
    if (error instanceof HttpError) return teamJson({ error: error.message },error.status);
    // Network errors can include private Storage paths. Do not forward or log them.
    return teamJson({ error: "No se pudo confirmar la operación del equipo. Vuelve a intentarlo." },503);
  }
}

async function teamRequestBytes(req: Request, max: number, limitMessage: string) {
  if (!req.body) throw new HttpError(400, "Solicitud de equipo vacía.");
  const tooLarge = new HttpError(413,limitMessage);
  if (Number(req.headers.get("content-length")) > max) throw tooLarge;
  // Enforce the same bound when the sender streams without Content-Length.
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      reader.releaseLock();
      throw tooLarge;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk,offset);
    offset += chunk.length;
  }
  return bytes;
}

async function teamForm(req: Request) {
  const type = req.headers.get("content-type") || "";
  if (!/^multipart\/form-data\s*;/i.test(type)) throw new HttpError(400, "Formulario de equipo inválido.");
  const bytes = await teamRequestBytes(req, TEAM_FILE_LIMIT + 64 * 1024, "El archivo debe pesar hasta 8 MB.");
  const form = await new Response(bytes, { headers: { "content-type": type } }).formData()
    .catch(() => { throw new HttpError(400, "Formulario de equipo inválido."); });
  const fields = new Set<string>();
  for (const [key,value] of form) {
    // At most 4,000 Unicode characters, even when every one is a surrogate pair.
    if (typeof value === "string" && value.length > 8000) throw new HttpError(400, "El texto es demasiado largo.");
    if (fields.has(key) || (key === "file" ? !(value instanceof File) : typeof value !== "string")
      || !["file","requestId","action","author","body","title","kind","conversationId","itemId","status","previousStatus"].includes(key)) {
      throw new HttpError(400, "Envía un solo archivo y un valor por campo.");
    }
    fields.add(key);
  }
  return form;
}

async function teamAttachment(file: File) {
  if (file.size > TEAM_FILE_LIMIT) throw new HttpError(413, "El archivo debe pesar hasta 8 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start,end));
  let type = "";
  if (bytes.length >= 5 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255 &&
      bytes.at(-2)===255 && bytes.at(-1)===217) type = "image/jpeg";
  if (ascii(0,8)==="\x89PNG\r\n\x1a\n") type = "image/png";
  if (ascii(0,4)==="RIFF" && /^WEBPVP8[ LX]$/.test(ascii(8,16))) type = "image/webp";
  if (ascii(0,5)==="%PDF-" && ascii(-1024,bytes.length).includes("%%EOF")) type = "application/pdf";
  if (!type || !["","application/octet-stream",type].includes(file.type)) {
    throw new HttpError(415,"Adjunta una imagen JPG, PNG o WebP, o un PDF válido.");
  }
  const safe = file.name.replace(/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,"_").trim();
  const ext = type === "image/jpeg" ? "jpg" : type.split("/")[1];
  const name = (safe.replace(/\.[^.]*$/, "").slice(0,160).trim() || "archivo") + "." +
    (type==="image/jpeg" && /\.jpeg$/i.test(safe) ? "jpeg" : ext);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  const digest = [...hash].map(byte => byte.toString(16).padStart(2,"0")).join("");
  return { name, type, size: file.size, digest };
}

// Only delete keys returned by the reservation RPC, never by guessing whether
// a timed-out commit succeeded. Failed cleanup is retried on a later list read.
async function cleanTeamUploads(abort: string | null) {
  try {
    const ids: string[] = await teamRpc("cleanup", { p_abort: abort, p_removed: [] });
    if (!ids.length || !ids.every(id => TEAM_UUID.test(id))) return;
    const result = await crmStorageFetch("/object/" + CRM_MEDIA_BUCKET, {
      method: "DELETE", headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefixes: ids.map(id=>"team/"+id) }),
    });
    if (!result.ok) throw new Error();
    await teamRpc("cleanup", { p_abort: null, p_removed: ids });
  } catch {
    console.error("team_cleanup_pending");
  }
}

async function writeTeamEntry(req: Request) {
  const form = await teamForm(req);
  const field = (name: string) => String(form.get(name) || "").trim();
  const request = field("requestId");
  const action = field("action");
  const author = field("author");
  const body = field("body");
  if (!TEAM_UUID.test(request) || !["create","comment","status"].includes(action) ||
      !author || [...author].length>60 || /[\x00-\x1f\x7f]/.test(author) || [...body].length>4000 || body.includes("\0")) {
    throw new HttpError(400,"Revisa el autor, mensaje y tipo de acción.");
  }
  const input: Record<string, unknown> = { action, author, body };
  if (action === "create") {
    const title = field("title");
    const kind = field("kind");
    const conversationId = field("conversationId");
    if (!["preview","purchase"].includes(kind) || !title || [...title].length>120 || /[\x00-\x1f\x7f]/.test(title)
        || (conversationId && !validActionId(conversationId))) throw new HttpError(400, "Revisa el título, tipo y contacto.");
    Object.assign(input,{ title,kind,conversationId: conversationId || null });
  } else {
    const itemId = field("itemId");
    if (!TEAM_UUID.test(itemId)) throw new HttpError(400, "Elige un hilo válido.");
    input.itemId = itemId;
    if (action === "status") {
      const status = field("status");
      const previousStatus = field("previousStatus");
      if (![status,previousStatus].every(value => ["open","working","ready","paid","closed"].includes(value))) {
        throw new HttpError(400, "Revisa el estado anterior y el nuevo.");
      }
      Object.assign(input,{ status,previousStatus });
    } else if (!body && !form.has("file")) throw new HttpError(400,"Escribe un mensaje o añade un archivo.");
  }
  const file = form.get("file");
  const metadata = file instanceof File ? await teamAttachment(file) : null;
  if (metadata) input.file = metadata;
  const write = (upload: string | null) => teamRpc("write", { p_request: request, p_input: input, p_upload: upload });
  let result = await write(null);
  if (result.upload) {
    const id = result.upload;
    if (!TEAM_UUID.test(id) || !metadata || !(file instanceof File)) throw new HttpError(503,"No se pudo reservar el archivo.");
    let uploading = false;
    try {
      const bucket = await crmStorageFetch("/bucket/" + CRM_MEDIA_BUCKET);
      if (!bucket.ok || (await bucket.json()).public !== false) throw new HttpError(503,"El almacenamiento privado no está disponible.");
      uploading = true;
      const upload = await crmStorageFetch("/object/" + CRM_MEDIA_BUCKET + "/team/" + id, {
        method: "POST", headers: { "content-type": metadata.type, "x-upsert": "false", "cache-control": "no-store" },
        body: file,
      });
      uploading = false;
      if (!upload.ok) throw new HttpError(502, "No se pudo guardar el archivo privado. Vuelve a intentarlo.");
      result = await write(id);
      if (result.duplicate) await cleanTeamUploads(id);
    } catch (error) {
      // A disconnected Storage request can still finish. In that case leave
      // cleanup to the reservation timeout instead of racing the in-flight upload.
      if (!uploading) await cleanTeamUploads(id);
      throw error;
    }
  }
  return teamJson({ item: result.item, entries: result.entries, conversation: result.conversation });
}

async function downloadTeamFile(entryId: string) {
  const meta = await teamRpc("file", { p_id: entryId });
  if (!TEAM_UUID.test(meta.id) || !TEAM_TYPES.includes(meta.type) ||
      !Number.isInteger(meta.size) || meta.size<1 || meta.size>TEAM_FILE_LIMIT) {
    throw new HttpError(404,"Archivo no disponible.");
  }
  const file = await crmStorageFetch("/object/authenticated/" + CRM_MEDIA_BUCKET + "/team/" + meta.id);
  if (!file.ok || !file.body || (file.headers.has("content-length") && Number(file.headers.get("content-length"))!==meta.size)) {
    throw new HttpError(502,"No se pudo abrir el archivo del equipo.");
  }
  const name = String(meta.name).replace(/[^A-Za-z0-9_.-]/g,"_");
  return cors(new Response(file.body, { headers: {
    "content-type":meta.type, "content-disposition":'attachment; filename="' + name + '"',
    "cache-control":"private, no-store", "x-content-type-options":"nosniff", "referrer-policy":"no-referrer",
  } }));
}

async function stageRpc(name: string, params: Record<string, unknown> = {}) {
  const response = await supabaseFetch("/rest/v1/rpc/" + name, { method: "POST", body: JSON.stringify(params) });
  if (!response.ok) throw new HttpError(503, "No se pudo consultar el estado de los chats. Vuelve a intentarlo.");
  const data = await response.json();
  if (data?.conflict) throw new HttpError(409, "Otro equipo modificó los estatus de la bandeja. Revisa los cambios y vuelve a intentarlo.");
  if (data?.missing) throw new HttpError(404, "No se encontró la conversación.");
  if (data?.invalid) throw new HttpError(400, "Revisa los nombres y colores de los estatus.");
  return data;
}

function stageId(value: unknown, allowEmpty = false) {
  if (allowEmpty && value === "") return "";
  if (typeof value !== "string" || !/^[a-z0-9_-]{1,50}$/.test(value)
      || ["all", "unassigned", "__proto__", "constructor", "prototype"].includes(value)) {
    throw new HttpError(400, "El identificador del estatus no es válido.");
  }
  return value;
}

function stageChange(input: any) {
  if (!Number.isSafeInteger(input?.revision) || input.revision < 1) throw new HttpError(400, "Actualiza la bandeja antes de guardar.");
  const args = { p_revision: input.revision, p_conversation: null, p_previous: null, p_target: null, p_stages: null };
  if ("stages" in input) {
    if (!Array.isArray(input.stages) || !input.stages.length || input.stages.length > 30 || "conversationId" in input)
      throw new HttpError(400, "Guarda entre 1 y 30 estatus.");
    const ids = new Set(), names = new Set(["todos", "sin asignar"]);
    const stages = input.stages.map((s: any) => {
      const id = stageId(s?.id);
      const name = typeof s.name === "string" ? s.name.trim().replace(/\s+/g," ") : "";
      if (!name || [...name].length > 40 || /[\x00-\x1f]/.test(name) || !/^#[a-f0-9]{6}$/i.test(String(s.color)) || typeof s.color !== "string")
        throw new HttpError(400, "Usa un nombre de hasta 40 caracteres y elige un color.");
      const key = normalizeSearchValue(name);
      if (ids.has(id) || names.has(key)) throw new HttpError(400, "Cada estatus necesita un nombre diferente.");
      ids.add(id); names.add(key);
      return { id, name, color: s.color };
    });
    return { ...args, p_stages: stages };
  }
  if (typeof input.conversationId !== "string" || !input.conversationId.trim() || input.conversationId.length > 250)
    throw new HttpError(400, "Selecciona un chat para moverlo.");
  return { ...args, p_conversation: input.conversationId,
    p_previous: stageId(input.previousStageId, true), p_target: stageId(input.stageId, true) };
}

async function searchConversations(query: string, limit: number, channel = "all") {
  const normalizedQuery = normalizeSearchValue(query);
  const validChannel = ["whatsapp", "messenger", "instagram"].includes(channel) ? channel : "all";
  if (normalizedQuery.length < 2) return validChannel === "all" ? readRecentCollection("conversations", limit) : readCollectionByJsonField("conversations", "channel", validChannel, {limit});
  const conversations = await readCollection("conversations");
  return conversations
    .filter((conversation: any) => (validChannel === "all" || conversation.channel === validChannel) && conversationSearchValue(conversation).includes(normalizedQuery))
    .sort((a: any, b: any) => Date.parse(String(b.lastAt || b.updatedAt || "")) - Date.parse(String(a.lastAt || a.updatedAt || "")))
    .slice(0, limit);
}

function conversationSearchValue(conversation: any) {
  return normalizeSearchValue([
    conversation?.name,
    conversation?.customName,
    conversation?.whatsappProfileName,
    conversation?.whatsappContactName,
    conversation?.phone,
    conversation?.contactId,
    conversation?.lastMessage,
    conversation?.ad,
    conversation?.adset,
    conversation?.campaign,
  ].filter(Boolean).join(" "));
}

function normalizeSearchValue(value: unknown) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function normalizeSyncCursor(value: unknown) {
  const cursor = String(value || "").trim();
  return Number.isFinite(Date.parse(cursor)) ? new Date(cursor).toISOString() : "";
}

function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  const parsed = Number.parseInt(String(value || ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

async function readSettings() {
  const params = new URLSearchParams({ select: "key,value", and: "(key.not.like.crmUpload:*,key.not.like.whatsappReceipt:*,key.not.like.whatsappAdsFaqContent*)" });
  const response = await supabaseFetch(`/rest/v1/bormex_settings?${params}`);
  const rows = await response.json();
  if (!response.ok) throw new Error(rows.message || "No se pudo leer configuración");
  return Object.fromEntries(rows.map((row: { key: string; value: unknown }) => [row.key, row.value]));
}

async function setSetting(key: string, value: unknown) {
  const response = await supabaseFetch("/rest/v1/bormex_settings?on_conflict=key", {
    method: "POST",
    headers: { prefer: "resolution=merge-duplicates" },
    body: JSON.stringify([{ key, value }]),
  });
  if (!response.ok) throw new Error((await response.json()).message || "No se pudo guardar configuración");
}

async function upsertItems(
  collection: Collection,
  items: Array<Record<string, unknown>>,
  existingOverride?: Array<Record<string, unknown>>,
) {
  if (!items.length) return;
  const table = tableMap[collection];
  const compacted = compactItemsById(items);
  if (collection === "messages") {
    const whatsapp = compacted.filter((item) => item.channel === "whatsapp");
    await storeWhatsAppMessages(whatsapp);
    const other = compacted.filter((item) => item.channel !== "whatsapp");
    if (!other.length) return;
    compacted.splice(0, compacted.length, ...other);
  }
  const existing = collection === "conversations"
    ? existingOverride ?? await readItemsByIds("conversations", compacted.map((item) => String(item.id || "")))
    : [];
  const existingById = new Map(existing.map((item: any) => [String(item.id || ""), item]));
  const rows = compacted.map((item) => {
    const id = String(item.id);
    const data = collection === "conversations" ? mergeConversationData(existingById.get(id), item) : item;
    return { id, data };
  });
  const response = await supabaseFetch(`/rest/v1/${table}?on_conflict=id`, {
    method: "POST",
    headers: { prefer: "resolution=merge-duplicates" },
    body: JSON.stringify(rows),
  });
  if (!response.ok) throw new Error((await response.json()).message || `No se pudo guardar ${collection}`);
}

// Only operations deduplicated in Postgres. Never call the provider from a
// retry or let an uncertain client response submit a second WhatsApp message.
async function whatsAppPersistence(name: "bormex_receive_whatsapp" | "bormex_store_whatsapp_messages" |
    "bormex_commit_sent_message" | "bormex_revoked_ids", args: Record<string,unknown>) {
  const body = JSON.stringify(args);
  for (let attempt=0; attempt<3; attempt++) {
    let transient = true;
    try {
      const res = await supabaseFetch("/rest/v1/rpc/" + name, {
        method:"POST", body, signal:AbortSignal.timeout(7000),
      });
      if (res.ok) return await res.json();
      const info = await res.json().catch(()=>({}));
      transient = [408,429,500,502,503,504,520,522,524].includes(res.status) ||
        ["57014","55P03","40P01","40001","PGRST003"].includes(info?.code);
      if (info?.code && /^(22|23|42)/.test(String(info.code))) transient=false;
    } catch { /* transport failure after a possible commit */ }
    if (!transient || attempt===2) break;
    await new Promise(resolve=>setTimeout(resolve, (attempt+1)*180 + Math.floor(Math.random()*90)));
  }
  console.error("crm_whatsapp_persistence_unavailable",name);
  throw new HttpError(503,"No se pudo completar el guardado en la bandeja.");
}

async function receiveWhatsAppMessages(messages: Array<Record<string,unknown>>, conversations: Array<Record<string,unknown>>) {
  const previews = conversations.filter(c => "lastAt" in c);
  if (previews.length !== messages.length) throw new Error("Incomplete WhatsApp preview batch");
  for (let offset=0; offset<messages.length; offset+=50) {
    const p_events = messages.slice(offset,offset+50).map((message,i)=>({message,chat:previews[offset+i]}));
    const count = await whatsAppPersistence("bormex_receive_whatsapp",{p_events});
    if (!Number.isInteger(count) || count<0 || count>p_events.length) throw new Error("Invalid WhatsApp commit");
  }
}

async function storeWhatsAppMessages(messages: Array<Record<string, unknown>>, receipts = false) {
  if (!messages.length) return;
  for (let offset = 0; offset < messages.length; offset += 100) {
    await whatsAppPersistence("bormex_store_whatsapp_messages", {
      p_messages: messages.slice(offset, offset + 100), p_receipts: receipts,
    });
  }
}

function compactItemsById(items: Array<Record<string, unknown>>) {
  const map = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    const id = String(item.id || "");
    if (!id) continue;
    const previous = map.get(id);
    if (!previous) {
      map.set(id, item);
      continue;
    }
    const previousAt = Date.parse(String(previous.lastAt || previous.at || ""));
    const nextAt = Date.parse(String(item.lastAt || item.at || ""));
    if (Number.isFinite(nextAt) && (!Number.isFinite(previousAt) || nextAt >= previousAt)) {
      map.set(id, {
        ...previous,
        ...item,
        unreadDelta: item.unreadReset ? 0 : Number(previous.unreadDelta || 0) + Number(item.unreadDelta || 0),
      });
    } else {
      map.set(id, {
        ...item,
        ...previous,
        unreadDelta: previous.unreadReset ? Number(previous.unreadDelta || 0) : Number(previous.unreadDelta || 0) + Number(item.unreadDelta || 0),
      });
    }
    // Contact events have their own timestamps, independent of chat activity.
    const merged = map.get(id)!;
    if (merged.channel === "whatsapp") {
      for (const [stamp, fields] of [
        ["whatsappAvatarAt", ["avatarUrl"]],
        ["whatsappContactUpdatedAt", ["whatsappContactName","whatsappContactRemoved"]],
      ] as const) {
        if (!previous[stamp] && !item[stamp]) continue;
        const latest = String(item[stamp] || "") >= String(previous[stamp] || "") ? item : previous;
        merged[stamp] = latest[stamp];
        for (const key of fields) merged[key] = latest[key];
      }
    }
  }
  return [...map.values()];
}

function mergeConversationData(existing: any, incoming: Record<string, unknown>) {
  const merged: Record<string, unknown> = { ...(existing || {}), ...incoming };
  for (const field of [
    "tags",
    "followUpAt",
    "followUpDays",
    "followUpContact",
    "followUpNote",
    "followUpNotifiedAt",
    "crmNote",
    "customName",
    "avatarUrl",
    "whatsappContactName",
    "whatsappProfileName",
    "whatsappContactUpdatedAt",
    "whatsappContactRemoved",
    "whatsappLists",
  ]) {
    if (!Object.prototype.hasOwnProperty.call(incoming, field) && existing?.[field] !== undefined) {
      merged[field] = existing[field];
    }
  }
  if (existing?.whatsappAvatarAt && (!incoming.avatarUrl || String(incoming.whatsappAvatarAt || "") < existing.whatsappAvatarAt)) {
    merged.avatarUrl = existing.avatarUrl;
    merged.whatsappAvatarAt = existing.whatsappAvatarAt;
  } else if (!incoming.avatarUrl && existing?.avatarUrl) {
    merged.avatarUrl = existing.avatarUrl;
  }
  for (const field of ["adId", "ad", "adset", "campaign", "campaignId", "ctwaClid", "sourceUrl", "attributionSource"]) {
    if (!Object.prototype.hasOwnProperty.call(incoming, field) && existing?.[field] !== undefined) {
      merged[field] = existing[field];
    }
    if (Object.prototype.hasOwnProperty.call(incoming, field) && !incoming[field] && existing?.[field] && !incoming.attributionSource) {
      merged[field] = existing[field];
    }
  }
  const existingUnread = Math.max(0, Number(existing?.unread || 0));
  const unreadDelta = Math.max(0, Number(incoming.unreadDelta || 0));
  if (incoming.unreadReset === true) {
    merged.unread = 0;
  } else if (unreadDelta > 0) {
    merged.unread = existingUnread + unreadDelta;
  } else if (existing?.unread !== undefined && Number(incoming.unread || 0) === 0) {
    merged.unread = existingUnread;
  } else if (!Object.prototype.hasOwnProperty.call(incoming, "unread") && existing?.unread !== undefined) {
    merged.unread = existingUnread;
  }
  delete merged.unreadDelta;
  delete merged.unreadReset;
  merged.tags = normalizeTagIds(merged.tags);
  if (Date.parse(String(incoming.whatsappContactUpdatedAt || "")) < Date.parse(String(existing?.whatsappContactUpdatedAt || ""))) {
    for (const field of ["whatsappContactName", "whatsappContactUpdatedAt", "whatsappContactRemoved", "name"]) merged[field] = existing[field];
  }
  if (existing?.name && (!incoming.name || isContactIdentifier(incoming.name, incoming.phone || incoming.contactId))) merged.name = existing.name;
  if (merged.whatsappContactName) merged.name = String(merged.whatsappContactName);
  if (incoming.whatsappContactRemoved === true && !merged.whatsappContactName) merged.name = String(merged.whatsappProfileName || merged.phone || merged.contactId || "");
  if (merged.customName) merged.name = String(merged.customName);
  merged.updatedAt = String(incoming.updatedAt || new Date().toISOString());
  return merged;
}

async function updateConversation(id: string, body: any) {
  if (!id) throw new HttpError(400, "Falta id de conversación");
  if (body?.previousName !== undefined) {
    const name = typeof body.customName === "string" ? body.customName.trim() : "";
    if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name) || typeof body.previousName !== "string")
      throw new HttpError(400, "Escribe un nombre de hasta 120 caracteres.");
    const saved = await inboxRpc("bormex_set_contact_name", { p_id:id, p_name:name, p_previous:body.previousName });
    if (saved?.missing) throw new HttpError(404, "No se encontró el chat.");
    if (saved?.conflict) throw new HttpError(409, "Alguien cambió el nombre. Revisa el actual antes de volver a guardar.");
    return saved;
  }
  const existing = await readItemById("conversations", id) || {};
  const conversation = normalizeConversationPatch({ ...existing, ...body, id });
  await upsertItems("conversations", [conversation], existing?.id ? [existing] : []);
  return conversation;
}

function normalizeConversationPatch(body: any) {
  const id = String(body.id || "");
  const channel = String(body.channel || "").trim();
  const phone = normalizePhone(body.phone || "");
  const contactId = String(body.contactId || body.contact_id || phone || "").trim();
  return {
    id,
    channel,
    contactId,
    phone,
    name: String(body.name || contactId || phone || ""),
    customName: String(body.customName || ""),
    whatsappContactName: String(body.whatsappContactName || ""),
    whatsappProfileName: String(body.whatsappProfileName || ""),
    whatsappContactUpdatedAt: String(body.whatsappContactUpdatedAt || ""),
    whatsappContactRemoved: body.whatsappContactRemoved === true,
    whatsappLists: normalizeTagIds(body.whatsappLists),
    avatarUrl: String(body.avatarUrl || body.avatar_url || body.profilePic || body.profile_pic || body.picture || ""),
    lastMessage: String(body.lastMessage || body.last_message || ""),
    lastAt: String(body.lastAt || body.last_at || new Date().toISOString()),
    unread: Number(body.unread || 0),
    tags: normalizeTagIds(body.tags),
    adId: normalizeAdId(body.adId || body.ad_id || ""),
    ad: String(body.ad || ""),
    adset: String(body.adset || ""),
    campaign: String(body.campaign || ""),
    campaignId: String(body.campaignId || ""),
    ctwaClid: String(body.ctwaClid || ""),
    sourceUrl: String(body.sourceUrl || ""),
    attributionSource: String(body.attributionSource || ""),
    followUpAt: String(body.followUpAt || ""),
    followUpDays: Number(body.followUpDays || 0),
    followUpContact: normalizePhone(body.followUpContact || ""),
    followUpNote: String(body.followUpNote || ""),
    followUpNotifiedAt: String(body.followUpNotifiedAt || ""),
    crmNote: String(body.crmNote || ""),
    updatedAt: new Date().toISOString(),
  };
}

function normalizeTagIds(value: unknown) {
  const items = Array.isArray(value) ? value : String(value || "").split(",");
  return [...new Set(items.map((item) => String(item).trim()).filter(Boolean))];
}

async function saveCrmTag(body: any) {
  const tag = normalizeCrmTag(body);
  const settings = await readSettings();
  const tags = normalizeCrmTags(settings.crmTags || defaultDb.crmTags);
  const index = tags.findIndex((item) => item.id === tag.id);
  const next = index >= 0 ? tags.map((item, itemIndex) => (itemIndex === index ? { ...item, ...tag } : item)) : [...tags, tag];
  await setSetting("crmTags", next);
  return next;
}

function normalizeCrmTags(value: unknown) {
  const source = Array.isArray(value) ? value : defaultDb.crmTags;
  return source.map(normalizeCrmTag).filter((tag) => tag.name);
}

function normalizeCrmTag(body: any) {
  const name = String(body.name || "").trim();
  const fallbackId = name
    ? `tag_${name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`
    : crypto.randomUUID();
  return {
    id: String(body.id || fallbackId),
    name,
    color: normalizeColor(body.color || "#2563eb"),
    action: ["none", "sale", "followup"].includes(String(body.action || "")) ? String(body.action) : "none",
    followUpDays: Math.max(0, Number(body.followUpDays || 0)),
    notifyPhone: normalizePhone(body.notifyPhone || ""),
  };
}

function normalizeColor(value: unknown) {
  const color = String(value || "").trim();
  return /^#[0-9a-f]{6}$/i.test(color) ? color : "#2563eb";
}

async function replaceCollection(collection: Collection, items: Array<Record<string, unknown>>) {
  await supabaseFetch(`/rest/v1/${tableMap[collection]}?id=not.is.null`, { method: "DELETE" });
  await upsertItems(collection, items);
}

async function deleteItem(collection: Collection, id: string) {
  // The spend history trigger can skip a row and still return HTTP 200.
  // Only announce deletion when Postgres actually returned the requested ID.
  const response = await supabaseFetch(`/rest/v1/${tableMap[collection]}?id=eq.${encodeURIComponent(id)}&select=id`, {
    method: "DELETE", headers: { Prefer: "return=representation" },
  });
  if (!response.ok) throw new HttpError(503, "No se pudo confirmar la eliminación.");
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== id) {
    throw new HttpError(409, collection === "spend" ?
      "No se eliminó el gasto. Los registros de Meta están protegidos. Actualiza el historial." :
      "El registro ya no está disponible. Actualiza el historial.");
  }
}

async function supabaseFetch(path: string, options: RequestInit = {}) {
  const baseUrl = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || readFirstSecretKey();
  if (!baseUrl || !key) throw new Error("Faltan secretos de Supabase en Edge Function");
  const headers = new Headers(options.headers);
  headers.set("apikey", key);
  headers.set("authorization", `Bearer ${key}`);
  headers.set("content-type", "application/json");
  return fetch(`${baseUrl}${path}`, { ...options, headers });
}

function readFirstSecretKey() {
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (!raw) return "";
  const values = Object.values(JSON.parse(raw));
  return String(values[0] || "");
}

async function syncMetaAdsRange(options: any = {}) {
  const range = normalizeSyncRange(options);
  try {
    const payload = await syncMetaAds(range);
    await rememberAdsRange(payload);
    return { ...payload, cacheStatus: "fresh", syncedAt: new Date().toISOString() };
  } catch (error) {
    const cached = await readCachedAdsRange(range, error);
    if (cached) return cached;
    throw new Error(formatMetaAdsSyncError(error));
  }
}

async function rememberAdsRange(payload: any) {
  const settings = await readSettings();
  const cache = normalizeAdsRangeCache(settings.adsRangeCache);
  const key = adsRangeKey(payload.range);
  const entry = {
    key,
    at: new Date().toISOString(),
    range: payload.range,
    ads: payload.ads || [],
    spend: payload.spend || [],
  };
  await setSetting("adsRangeCache", [entry, ...cache.filter((item: any) => item.key !== key)].slice(0, ADS_RANGE_CACHE_LIMIT));
}

async function readCachedAdsRange(range: { since: string; until: string }, error: unknown) {
  const settings = await readSettings();
  const exact = normalizeAdsRangeCache(settings.adsRangeCache).find((item: any) => item.key === adsRangeKey(range));
  if (exact) {
    return {
      ads: exact.ads || [],
      spend: exact.spend || [],
      range: exact.range || range,
      cacheStatus: "exact-cache",
      cachedAt: exact.at || "",
      warning: cachedAdsWarning(error),
    };
  }

  const db = await readDb();
  const daily = buildDailyCachedAdsRange(range, db);
  if (!daily) return null;
  return {
    ...daily,
    cacheStatus: "daily-cache",
    warning: cachedAdsWarning(error),
  };
}

function buildDailyCachedAdsRange(range: { since: string; until: string }, db: typeof defaultDb) {
  const dailyRows = (db.spend || []).filter((spend: any) => isDailyMetaSpendInRange(spend, range));
  if (!dailyRows.length) return null;
  const coveredDays = new Set(dailyRows.map((spend: any) => String(spend.rangeStart || spend.date || "")));
  const expectedDays = daysInRange(range);
  if (!expectedDays.every((day) => coveredDays.has(day))) return null;

  const adsById = new Map((db.ads || []).map((ad: any) => [String(ad.id || ad.adId || ""), ad]));
  const grouped = new Map<string, any>();
  for (const spend of dailyRows) {
    const adId = normalizeAdId(spend.adId || spend.ad_id || "");
    const key = adId || `${spend.campaign || "Sin campaña"}::${spend.ad || "Sin anuncio"}`;
    const row = grouped.get(key) || {
      source: "meta",
      campaign: spend.campaign || "Sin campaña",
      campaignId: spend.campaignId || "",
      adset: spend.adset || "",
      adsetId: spend.adsetId || "",
      ad: spend.ad || "Sin anuncio",
      adId,
      spend: 0,
      dailyBudget: 0,
      messages: 0,
    };
    row.spend += Number(spend.spend || 0);
    row.dailyBudget = Math.max(Number(row.dailyBudget || 0), Number(spend.dailyBudget || 0));
    row.messages += Number(spend.messages || 0);
    grouped.set(key, row);
  }

  const spend = [...grouped.values()].map((row: any) => ({
    ...row,
    id: `meta_spend_${row.adId || row.ad}_${range.since}_${range.until}`,
    date: range.since === range.until ? range.since : `${range.since} - ${range.until}`,
    rangeStart: range.since,
    rangeEnd: range.until,
  }));
  const ads = spend.map((row: any) => {
    const ad = adsById.get(String(row.adId || "")) || {};
    return {
      ...ad,
      id: row.adId || ad.id || "",
      name: ad.name || row.ad || "Sin anuncio",
      campaign: ad.campaign || row.campaign || "Sin campaña",
      campaignId: ad.campaignId || row.campaignId || "",
      adset: ad.adset || row.adset || "",
      adsetId: ad.adsetId || row.adsetId || "",
      dailyBudget: row.dailyBudget,
      spend: row.spend,
      messages: row.messages,
      rangeStart: range.since,
      rangeEnd: range.until,
    };
  });
  return { ads, spend, range };
}

function normalizeAdsRangeCache(value: unknown) {
  return (Array.isArray(value) ? value : []).filter((item: any) => item?.range?.since && item?.range?.until);
}

function adsRangeKey(range: { since: string; until: string }) {
  return `${range.since}..${range.until}`;
}

function isSingleDayRange(range: { since?: string; until?: string } = {}) {
  return Boolean(range.since && range.since === range.until);
}

function isDailyMetaSpendInRange(spend: any, range: { since: string; until: string }) {
  if (spend.source !== "meta") return false;
  const start = String(spend.rangeStart || spend.date || "");
  const end = String(spend.rangeEnd || spend.date || start);
  if (!start || !end || start !== end) return false;
  return start >= range.since && start <= range.until;
}

function daysInRange(range: { since: string; until: string }) {
  const days = [];
  const cursor = new Date(`${range.since}T12:00:00Z`);
  const end = new Date(`${range.until}T12:00:00Z`);
  while (cursor <= end) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

function cachedAdsWarning(error: unknown) {
  const message = formatMetaAdsSyncError(error);
  return `${message} Mostrando el último dato real guardado para este rango.`;
}

function formatMetaAdsSyncError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error || "Meta Ads no respondió");
  if (/quota|cuota|limit|rate/i.test(message)) {
    return "Meta Ads no permitió actualizar este rango porque la cuota del API se agotó.";
  }
  return message;
}

async function syncMetaAds(options: any = {}) {
  const token = metaAdsAccessToken();
  const rawAccountId = Deno.env.get("META_AD_ACCOUNT_ID");
  if (!token || !rawAccountId) {
    throw new Error("Faltan META_ADS_ACCESS_TOKEN/META_ACCESS_TOKEN y META_AD_ACCOUNT_ID");
  }

  const accountId = rawAccountId.startsWith("act_") ? rawAccountId : `act_${rawAccountId}`;
  const range = normalizeSyncRange(options);
  const fields = [
    "id",
    "name",
    "status",
    "effective_status",
    "campaign{id,name,effective_status}",
    "adset{id,name,effective_status,daily_budget,lifetime_budget}",
    `insights.time_range({'since':'${range.since}','until':'${range.until}'}){spend,impressions,clicks,actions,cost_per_action_type}`,
  ].join(",");

  const url = new URL(`https://graph.facebook.com/${graphVersion()}/${accountId}/ads`);
  url.searchParams.set("fields", fields);
  url.searchParams.set("limit", "100");
  url.searchParams.set("access_token", token);

  const ads = await fetchAllPages(url);
  const normalizedAds = ads
    .map((ad: any) => normalizeMetaAd(ad, range))
    .filter((ad: Record<string, unknown>) => ad.effectiveStatus === "ACTIVE" || Number(ad.spend || 0) > 0 || Number(ad.messages || 0) > 0);
  const spend = normalizedAds.map((ad: Record<string, unknown>) => ({
    id: `meta_spend_${ad.id}_${range.since}_${range.until}`,
    source: "meta",
    campaign: ad.campaign,
    campaignId: ad.campaignId,
    adset: ad.adset,
    adsetId: ad.adsetId,
    ad: ad.name,
    adId: ad.id,
    spend: ad.spend,
    dailyBudget: ad.dailyBudget,
    date: range.since === range.until ? range.since : `${range.since} - ${range.until}`,
    rangeStart: range.since,
    rangeEnd: range.until,
    messages: ad.messages,
  }));

  return { ads: normalizedAds, spend, range };
}

function normalizeSyncRange(options: any) {
  const today = todayInBusinessTimeZone();
  const since = validDate(options?.since || options?.startDate) || today;
  const until = validDate(options?.until || options?.endDate) || since;
  if (since > until) throw new Error("La fecha de inicio no puede ser mayor que la fecha fin");
  return { since, until };
}

function validDate(value: unknown) {
  const text = String(value || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

async function fetchAllPages(firstUrl: URL) {
  const rows = [];
  let next = firstUrl.toString();
  while (next) {
    const response = await fetch(next);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error?.message || `Meta API respondió ${response.status}`);
    rows.push(...(payload.data || []));
    next = payload.paging?.next || "";
  }
  return rows;
}

function normalizeMetaAd(ad: any, range: { since: string; until: string }) {
  const insights = ad.insights?.data?.[0] || {};
  const actions = insights.actions || [];
  const messages = pickActionValue(actions, [
    "onsite_conversion.messaging_conversation_started_7d",
    "onsite_conversion.total_messaging_connection",
    "onsite_conversion.messaging_first_reply",
  ]);
  return {
    id: ad.id,
    name: ad.name || "Sin nombre",
    status: ad.status || "",
    effectiveStatus: ad.effective_status || "",
    campaign: ad.campaign?.name || "Sin campaña",
    campaignId: ad.campaign?.id || "",
    adset: ad.adset?.name || "Sin conjunto",
    adsetId: ad.adset?.id || "",
    dailyBudget: centsToMoney(ad.adset?.daily_budget),
    spend: Number(insights.spend || 0),
    impressions: Number(insights.impressions || 0),
    clicks: Number(insights.clicks || 0),
    messages,
    rangeStart: range.since,
    rangeEnd: range.until,
    metaLeads: pickActionValue(actions, ["onsite_conversion.lead_grouped", "onsite_conversion.lead", "lead"]),
  };
}

function pickActionValue(actions: any[], actionTypes: string[]) {
  for (const actionType of actionTypes) {
    const found = actions.find((item: any) => item.action_type === actionType);
    if (found) return Number(found.value || 0);
  }
  return 0;
}

function businessTimeZone() {
  return Deno.env.get("BUSINESS_TIME_ZONE") || Deno.env.get("ADS_TIME_ZONE") || "America/Mexico_City";
}

function todayInBusinessTimeZone() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: businessTimeZone(),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

type MessageActionEvent = {
  eventId: string; targetId: string; conversationId: string;
  actor: "inbound" | "outbound"; at: string;
};
type ReactionEvent = MessageActionEvent & { emoji: string };
type RevokedTarget = Pick<MessageActionEvent, "targetId" | "conversationId" | "actor">;
type RevokedTargets = Map<string, RevokedTarget[]>;

function addRevokedTarget(targets: RevokedTargets, row: RevokedTarget) {
  const matches = targets.get(row.targetId);
  if (matches) matches.push(row);
  else targets.set(row.targetId, [row]);
}

function wasRevoked(targets: RevokedTargets | undefined, id: string, chat: string, actor?: "inbound" | "outbound") {
  return targets?.get(id)?.some(row => row.conversationId === chat && (!actor || row.actor === actor));
}

async function readRevokedTargets(messages: Array<{ id: string }>): Promise<RevokedTargets> {
  const targets: RevokedTargets = new Map();
  if (!messages.length) return targets;
  const ids = [...new Set(messages.map(row => row.id))];
  const rows = await whatsAppPersistence("bormex_revoked_ids",{p_ids:ids});
  if (!Array.isArray(rows)) throw new HttpError(503, "No se pudieron verificar los mensajes eliminados.");
  for (const row of rows) addRevokedTarget(targets, row);
  return targets;
}

function validActionId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 512 && !/[\s\x00-\x1f\x7f]/.test(id);
}

function validReaction(emoji: unknown): emoji is string {
  if (emoji === "") return true; // Explicit removal. A missing property is never a removal.
  if (typeof emoji !== "string" || emoji.length > 64) return false;
  // One emoji, including flags, skin tones and ZWJ sequences. Some clients omit VS16.
  const single = new RegExp("^\\p{RGI_Emoji}$", "v");
  return single.test(emoji) || (/^\p{Extended_Pictographic}$/u.test(emoji) && single.test(emoji + "\uFE0F"));
}

async function chatReactions(conversationId: string) {
  const response = await supabaseFetch("/rest/v1/rpc/bormex_chat_reactions", {
    method: "POST", body: JSON.stringify({ p_chat: conversationId }),
  });
  if (!response.ok) throw new HttpError(503, "No se pudieron consultar las reacciones.");
  return await response.json();
}

async function storeReactionEvents(events: ReactionEvent[], receipts: Array<Record<string, unknown>> = []) {
  const failed = receipts.filter(row => row.status === "failed").map(row => row.id);
  if (!events.length && !failed.length) return;
  const response = await supabaseFetch("/rest/v1/rpc/bormex_record_reactions", {
    method: "POST", body: JSON.stringify({ p_events: events, p_failed_ids: failed }),
  });
  if (!response.ok) throw new HttpError(503, "No se pudieron guardar las reacciones.");
}

async function storeRevokeEvents(events: MessageActionEvent[]) {
  if (!events.length) return;
  const response = await supabaseFetch("/rest/v1/rpc/bormex_revoke_messages", {
    method: "POST", body: JSON.stringify({ p_events: events }),
  });
  if (!response.ok) throw new HttpError(503, "No se pudieron procesar los mensajes eliminados.");
}

async function messageTarget(conversationId: string, id: unknown) {
  if (!validActionId(conversationId) || !validActionId(id)) throw new HttpError(400, "Selecciona un mensaje válido.");
  const [chat, message] = await Promise.all([readItemById("conversations", conversationId), readItemById("messages", id)]);
  if (chat?.id !== conversationId || message?.id !== id || message.conversationId !== conversationId ||
      chat.channel !== message.channel || !["whatsapp", "instagram", "messenger"].includes(chat.channel)) {
    throw new HttpError(400, "El mensaje no pertenece a esta conversación.");
  }
  const channel = chat.channel;
  const to = normalizeChannelRecipient(channel, channel === "whatsapp" ? chat.phone || chat.contactId : chat.contactId);
  const contact = message.direction === "inbound" ? message.from : message.to;
  if (!to || (contact && normalizeChannelRecipient(channel, contact) !== to) ||
      !["inbound", "outbound"].includes(message.direction) || ["failed","deleted"].includes(message.status) ||
      message.type === "reaction" || message.deleted || (channel === "whatsapp" && (isWhatsAppRevoke(message) || isWhatsAppSystemEvent(message))) ||
      (channel === "whatsapp" ? !/^wamid\..+/.test(id) : /^(msg_\d+_|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$)/i.test(id))) {
    throw new HttpError(400, "Este mensaje no admite respuestas ni reacciones.");
  }
  return { channel, to, message };
}

function applyChatReactions(messages: any[], reactionsByMessage?: Record<string, any>) {
  if (!reactionsByMessage) return;
  for (const row of messages) {
    if (!Object.hasOwn(reactionsByMessage, row.id)) continue;
    if (row.deleted || row.status === "deleted" || (row.channel === "whatsapp" && (isWhatsAppRevoke(row) || isWhatsAppSystemEvent(row)))) {
      delete reactionsByMessage[row.id];
    } else Object.assign(row, reactionsByMessage[row.id]);
  }
}

function quotePreview(original: any) {
  const attachment = original.attachments?.[0];
  const text = String(original.text || attachment?.caption || attachment?.filename || "");
  return { id: original.id, direction: original.direction, text: text.slice(0, 240).replace(/[\ud800-\udbff]$/, ""),
    type: String(attachment?.type || original.type || "") };
}

async function hydrateQuotes(page: any[], conversationId: string) {
  const originals = new Map(page.map(row => [row.id, row]));
  const missing = page.map(row => row.replyToId).filter(id => validActionId(id) && !originals.has(id));
  // Keep the query string bounded even for long Instagram IDs.
  for (let offset = 0; offset < missing.length; offset += 10) {
    const extra = await readItemsByIds("messages", missing.slice(offset, offset + 10)).catch(() => []);
    for (const row of extra) if (row.conversationId === conversationId) originals.set(row.id, row);
  }
  for (const row of page) {
    if (!validActionId(row.replyToId)) continue;
    const original = originals.get(row.replyToId);
    if (!original || original.conversationId !== conversationId || original.channel !== row.channel) continue;
    if (row.deleted || row.status === "deleted" || (original.channel === "whatsapp" && (isWhatsAppRevoke(original) || isWhatsAppSystemEvent(original)))) {
      delete row.replyTo;
      delete row.replyToId;
      continue;
    }
    if (original.deleted || original.status === "deleted") {
      if (original.channel === "whatsapp") row.replyTo = { id: original.id, direction: original.direction,
        deleted: true, type: "deleted", status: "deleted", text: "" };
    } else row.replyTo = quotePreview(original);
  }
}

async function reactToMessage(body: any) {
  const { conversationId, messageId, emoji, previousEmoji } = body;
  if (!validReaction(emoji)) throw new HttpError(400, "Elige un solo emoji.");
  const { channel, to, message } = await messageTarget(conversationId, messageId);
  if (message.direction !== "inbound") throw new HttpError(400, "Elige un mensaje recibido.");
  if (channel === "whatsapp" && !(Date.now() - Date.parse(message.at) <= 30 * 86400000)) {
    throw new HttpError(400, "WhatsApp solo admite reacciones durante 30 días.");
  }
  const current = (await chatReactions(conversationId))[messageId] || {};
  const prior = current.reactions?.outbound || "";
  if (previousEmoji !== undefined && previousEmoji !== prior) {
    throw new HttpError(409, "La reacción cambió. Actualiza el chat para revisarla.");
  }
  const delta = (state: any) => ({ partial: true, messages: [{ ...message, ...state }] });
  if (prior === emoji && !current.reactionError) return await withMediaTickets(delta(current));

  let eventId: string;
  const at = new Date().toISOString();
  if (channel === "whatsapp") {
    const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
    const token = whatsappSendAccessToken();
    if (!phoneId || !token) throw new HttpError(503, "Falta conectar WhatsApp.");
    const response = await postWhatsAppMessage(phoneId, token, {
      messaging_product: "whatsapp", recipient_type: "individual", to, type: "reaction",
      reaction: { message_id: messageId, emoji },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const uncertain = response.status >= 500 || response.status === 408;
      throw new HttpError(response.status === 403 ? 403 : 502, uncertain
        ? "WhatsApp no confirmó la reacción. Revisa el chat."
        : "WhatsApp no aceptó la reacción.", uncertain);
    }
    eventId = payload.messages?.[0]?.id;
    if (!validActionId(eventId)) throw new HttpError(502, "WhatsApp no confirmó la reacción.", true);
  } else {
    const target = await socialTarget(channel);
    const viaPage = channel === "instagram" && target.host === "graph.facebook.com";
    if (viaPage && emoji && !/^❤\uFE0F?$/u.test(emoji)) throw new HttpError(400, "Esta conexión de Instagram solo admite ❤️.");
    const payload = await socialGraph(target, "/" + (viaPage ? target.pageId : target.accountId) + "/messages", "POST", {
      recipient: { id: to }, sender_action: emoji ? "react" : "unreact",
      payload: { message_id: messageId, ...(emoji ? { reaction: viaPage ? "love" : emoji } : {}) },
    });
    if ((!payload.recipient_id && !payload.message_id) || (payload.recipient_id && String(payload.recipient_id) !== to)) {
      throw new HttpError(502, "Meta no confirmó la reacción.", true);
    }
    eventId = channel + ":" + crypto.randomUUID();
  }
  try {
    await storeReactionEvents([{ eventId, targetId: messageId, conversationId, actor: "outbound", emoji, at }]);
    const saved = (await chatReactions(conversationId))[messageId];
    if (!saved) throw new Error("reaction missing");
    return await withMediaTickets(delta(saved)).catch(() => delta(saved));
  } catch {
    console.error("crm_accepted_reaction_history_incomplete");
    return { partial: true, messages: [], historyError: "Meta aceptó la reacción. No se pudo actualizar el historial. No la reenvíes." };
  }
}

const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;
const WHATSAPP_WINDOW_ERROR = "Terminó el plazo de 24 horas para enviar texto libre. Revisa las plantillas disponibles en el CRM o envía el mensaje manualmente desde WhatsApp.";

function whatsappWindowState(inbound = 0, rejected = 0, now = Date.now()) {
  const expiry = inbound + WHATSAPP_WINDOW_MS;
  return {
    lastInboundAt: inbound ? new Date(inbound).toISOString() : null,
    expiresAt: inbound ? new Date(expiry).toISOString() : null,
    open: rejected > inbound ? false : inbound ? now < expiry : null,
    serverTime: new Date(now).toISOString(),
  };
}

async function whatsappWindowHistory(conversationId: string, recipient: string) {
  // Use the conversation/time index. Only incoming messages or an explicit
  // 131047 can affect the window. Never infer it from previews or unread counts.
  const pageSize = 8;
  const params = new URLSearchParams({
    select: "data",
    "data->>conversationId": "eq." + conversationId,
    or: "(data->>direction.eq.inbound,data->>direction.eq.in,and(data->>status.eq.failed,data->deliveryError->>code.eq.131047))",
    order: "data->>at.desc,id.desc",
    limit: String(pageSize),
  });
  let rejected = 0;
  try {
    const signal = AbortSignal.timeout(2500);
    for (let offset = 0; ; offset += pageSize) {
      if (offset) params.set("offset",String(offset));
      const response = await supabaseFetch("/rest/v1/bormex_messages?" + params, { signal });
      if (!response.ok) throw new Error();
      const rows = await response.json();
      for (const { data: m } of rows) {
        if (!m || m.conversationId !== conversationId || (m.channel && m.channel !== "whatsapp")) continue;
        const inbound = ["inbound","in"].includes(m.direction);
        const phone = inbound ? m.from : m.to;
        if (phone && normalizeWhatsAppEventPhone(phone) !== recipient) continue;
        // Old rows lack a type and used display placeholders for system
        // events. A typed text message containing that literal is still text.
        if (m.windowEligible === false || isWhatsAppRevoke(m) || m.reaction || ["reaction","system","status"].includes(m.type) ||
            (!m.type && (/^\[(reaction|system|status)\]$/i.test(m.text) || /^Reaccionó\s+\p{Extended_Pictographic}/u.test(m.text)))) continue;
        // Compare message times, not the arrival of a delayed failure receipt.
        const at = Date.parse(m.at || (!inbound && m.failedAt) || "");
        if (!Number.isFinite(at) || at <= 0 || at > Date.now()+60000) continue;
        if (inbound) {
          if (m.status === "failed" || m.is_echo || m.echo || m.fromMe || m.from_me ||
              /echo|system|status|smb_app_state_sync/i.test(m.sourceField || "")) continue;
          return { inbound:at, rejected };
        }
        if (["outbound","out"].includes(m.direction) && m.status === "failed" && Number(m.deliveryError?.code) === 131047) {
          rejected = Math.max(rejected,at);
        }
      }
      if (rows.length < pageSize) return { inbound:0, rejected };
    }
  } catch {
    // Incomplete history is not proof that the customer service window closed.
    return { inbound:0, rejected:0 };
  }
}

async function readWhatsAppWindow(id: string) {
  if (!validActionId(id)) throw new HttpError(400,"Selecciona una conversación válida.");
  // The canonical ID already carries the normalized recipient, so the common
  // case needs only one network round trip. Always verify the stored chat.
  const number = /^whatsapp_(\d{7,15})$/.exec(id)?.[1];
  const candidate = number && normalizeWhatsAppEventPhone(number);
  const history = candidate ? whatsappWindowHistory(id,candidate) : null;
  const chat = await readItemById("conversations",id);
  if (!chat || chat.id !== id) throw new HttpError(404,"No se encontró la conversación.");
  const phone = normalizeWhatsAppEventPhone(chat.phone || chat.contactId);
  if (chat.channel !== "whatsapp" || !/^\d{7,15}$/.test(phone)) throw new HttpError(400,"Selecciona una conversación de WhatsApp.");
  const { inbound,rejected } = await (history && candidate === phone ? history : whatsappWindowHistory(id,phone));
  const response = json(whatsappWindowState(inbound,rejected));
  response.headers.set("cache-control","private, no-store");
  return response;
}

// Outside the service window a manual send must use a reviewed template.
// The two support replies use a fixed body only. Other approved templates
// still need one photo/video header. Never take components from the browser.
const SUPPORT_TEMPLATES = new Set(["bormex_atencion_consulta_v1", "bormex_revision_diseno_v1"]);

function mediaTemplateAccess(role: string) {
  return !!Deno.env.get("PANEL_PASSWORD") && !dualhookRuntimeEnabled() &&
    (role === "ads" || (role === "sales" && !!Deno.env.get("SALES_PANEL_PASSWORD")));
}

// A fallback Sales login requires the same approved browser as a paid Flow.
// Check again on send. This read cannot enroll a device or grant purchases.
async function canUseTemplates(role: string, deviceToken?: unknown) {
  if (mediaTemplateAccess(role)) return true;
  if (role !== "sales" || !Deno.env.get("PANEL_PASSWORD") || dualhookRuntimeEnabled() ||
      typeof deviceToken !== "string" || !/^[a-f0-9]{64}$/.test(deviceToken)) return false;
  try {
    const result = await supabaseFetch("/rest/v1/rpc/bormex_shipping_device", {
      method:"POST", signal:AbortSignal.timeout(3500),
      body:JSON.stringify({p_action:"check",p_hash:await sha256Hex(deviceToken),p_id:null}),
    });
    if (result.ok) return (await result.json())?.approved === true;
  } catch { /* Do not log the browser credential or the RPC response. */ }
  throw new HttpError(503,"No se pudo verificar este equipo. Vuelve a consultar las plantillas.",false);
}

function templateOption(row: any) {
  if (typeof row?.name !== "string" || !/^[a-z0-9_]{1,512}$/.test(row.name) ||
      typeof row.language !== "string" || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(row.language) ||
      !["UTILITY","MARKETING"].includes(row.category) || !Array.isArray(row.components)) return null;
  const textOnly = SUPPORT_TEMPLATES.has(row.name);
  if (textOnly ? row.language !== "es_MX" || row.components.length !== 1 : row.components.length !== 2) return null;
  const header = row.components.find((c:any) => c?.type === "HEADER");
  const body = row.components.find((c:any) => c?.type === "BODY");
  if ((!textOnly && !["IMAGE","VIDEO"].includes(header?.format)) || typeof body?.text !== "string" ||
      !body.text.trim() || body.text.includes("{{")) return null;
  return { name:row.name, language:row.language, category:row.category, status:row.status,
    type:textOnly ? "text" : header.format.toLowerCase(), text:body.text };
}

// Both checks must use the same WABA. Never expose the Graph response,
// payment details or a token to the browser. Only these two reads are allowed.
async function readTemplateAccount(kind: "health" | "templates", name = "") {
  const account = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "";
  if (!/^\d+$/.test(account) || dualhookRuntimeEnabled()) throw new HttpError(503,"Revisa la conexión de WhatsApp Business.",false);
  const health = kind === "health";
  const tokens = uniqueTokens([whatsappAccessToken(), whatsappSendAccessToken()]);
  for (const token of tokens) {
    try {
      const url = new URL("https://graph.facebook.com/" + graphVersion() + "/" + account + (health ? "" : "/message_templates"));
      url.searchParams.set("fields",health ? "health_status" : "name,status,language,category,components");
      if (!health) {
        url.searchParams.set("limit","100");
        if (name) url.searchParams.set("name",name);
      }
      if (token === whatsappSendAccessToken() && whatsappSendAppSecret()) {
        url.searchParams.set("appsecret_proof",await metaAppSecretProof(token,whatsappSendAppSecret()));
      }
      const response = await fetch(url, { headers:{authorization:"Bearer "+token}, signal:AbortSignal.timeout(health ? 3500 : 6000), redirect:"error" });
      if (!response.ok) continue;
      const json = await response.json();
      if (health) {
        if (String(json.id) === account && Array.isArray(json.health_status?.entities)) return json.health_status.entities;
      } else if (Array.isArray(json.data)) return json.data;
    } catch { /* The next configured credential may allow this read. */ }
  }
  throw new HttpError(503,health
    ? "No se pudo verificar la facturación de WhatsApp. Vuelve a consultar antes de enviar."
    : "No se pudieron consultar las plantillas de Meta. Inténtalo de nuevo.",false);
}

async function readMediaTemplates(name = "") {
  return (await readTemplateAccount("templates",name)).map(templateOption).filter(Boolean);
}

async function templateBilling() {
  const entities = await readTemplateAccount("health");
  const accounts = entities.filter((e:any) => e?.entity_type === "WABA");
  // A SIP, verification or phone limit is not evidence of a payment problem.
  for (const entity of entities) {
    const payment = Array.isArray(entity?.errors) && entity.errors.find((e:any) =>
      [141006,131042].includes(Number(e?.error_code)));
    if (payment) return {blocked:true,code:Number(payment.error_code)};
  }
  if (accounts.length !== 1 || accounts[0].can_send_message !== "AVAILABLE") {
    throw new HttpError(503,"No se pudo confirmar que la cuenta de WhatsApp pueda enviar plantillas. Vuelve a consultar.",false);
  }
  return {blocked:false,code:null};
}

async function templateCatalog(role: string, deviceToken?: unknown) {
  const allowed = await canUseTemplates(role,deviceToken);
  const [templates,billing] = allowed ? await Promise.all([readMediaTemplates(),templateBilling()]) : [[],null];
  const response = json({allowed, billing, templates:templates.filter((t:any)=>t.status==="APPROVED"),
    pending:[...new Set(templates.filter((t:any)=>t.status==="PENDING").map((t:any)=>t.type))]});
  response.headers.set("cache-control","private, no-store");
  return response;
}

async function confirmMediaTemplate(choice: any, chatId: string, to: string, media: any) {
  if (choice?.confirmed !== true || typeof choice.name !== "string" || !/^[a-z0-9_]{1,512}$/.test(choice.name) ||
      !validActionId(chatId) || !/^\d{7,15}$/.test(to)) {
    throw new HttpError(400,"Revisa la conversación y confirma la plantilla de WhatsApp.",false);
  }
  const textOnly = SUPPORT_TEMPLATES.has(choice.name);
  if (!textOnly && (!media.id || media.id !== media.whatsappMediaId || !["image","video"].includes(media.type) ||
      !media.storagePath || media.channel !== "whatsapp" || media.conversationId !== chatId)) {
    throw new HttpError(400,"Selecciona una foto o un video de este chat.",false);
  }
  const chat = await readItemById("conversations",chatId);
  if (chat?.id !== chatId || chat.channel !== "whatsapp" || normalizeWhatsAppEventPhone(chat.phone || chat.contactId) !== to) {
    throw new HttpError(400,"Revisa el destinatario de la plantilla.",false);
  }
  // Check status, category, content and language again after the upload. An
  // edited, paused or reclassified template requires a new explicit review.
  // Reread health at the last possible moment, including for older clients.
  const [options,billing] = await Promise.all([readMediaTemplates(choice.name),templateBilling()]);
  if (billing.blocked) throw new HttpError(409,
    "Meta bloqueó las plantillas por un problema de pago de WhatsApp. Se conservó el borrador.", false, billing.code || 141006);
  const matches = options.filter((t:any) => t.name === choice.name && t.language === choice.language);
  const current = matches[0];
  if (matches.length !== 1 || current.status !== "APPROVED" || current.type !== (textOnly ? "text" : media.type) ||
      (choice.type !== undefined && choice.type !== current.type) ||
      current.category !== choice.category || current.text !== choice.text) {
    throw new HttpError(409,"La plantilla cambió o ya no está aprobada. Vuelve a elegirla.",false);
  }
  if (current.category === "MARKETING" && choice.recipientOptIn !== true) {
    throw new HttpError(400,"Confirma el permiso del cliente para recibir esta plantilla de marketing.",false);
  }
  return current;
}

async function sendMediaTemplate(to: string, media: any, option: any) {
  const token = whatsappSendAccessToken();
  const phone = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  if (!token || !phone) throw new HttpError(503,"Falta conectar WhatsApp para enviar la plantilla.",false);
  const unconfirmed = (code?:number) => new HttpError(502,"WhatsApp no confirmó el envío. Revisa el chat antes de reintentar.",true,code);
  let response, result;
  try {
    response = await postWhatsAppMessage(phone,token,{
      messaging_product:"whatsapp", recipient_type:"individual", to, type:"template",
      template:{name:option.name, language:{code:option.language},
        ...(option.type === "text" ? {} : {
          components:[{type:"header",parameters:[{type:media.type,[media.type]:{id:media.id}}]}],
        })},
    },AbortSignal.timeout(25000));
    result = await response.json();
  } catch {
    // The request may have reached Meta. No retry, fallback or raw network error.
    throw unconfirmed();
  }
  const code = Number(result?.error?.code) || undefined;
  if (!response.ok) {
    if (response.status >= 500 || response.status === 408) throw unconfirmed(code);
    const reason = [132001,132015,132016].includes(code || 0) ? "La plantilla no está disponible en Meta."
      : [131042,141006].includes(code || 0) ? "Revisa el método de pago de WhatsApp Business."
      : "Meta rechazó el envío de la plantilla.";
    throw new HttpError(502, reason + (code ? " Código " + code + "." : ""), false, code);
  }
  if (!validActionId(result?.messages?.[0]?.id)) throw unconfirmed(code);
  return result.messages[0].id;
}

const SHIPPING_FLOW_TEXT = "Para preparar tu guía de envío, completa los datos de quien recibe el paquete.";
const SHIPPING_FLOW_HEADER = "Datos de envío";
const SHIPPING_FLOW_BUTTON = "Completar datos";
const SHIPPING_FLOW_SCREEN = "CONTACTO";
const SHIPPING_UTILITY_NAME = "bormex_solicitud_envio_folio_v1";
const SHIPPING_UTILITY_TEXT = "Para generar la guía de tu solicitud de envío {{1}} de Bormex, completa la dirección de entrega y los datos de quien recibe el paquete.";
const SHIPPING_MARKETING_NAME = "bormex_datos_envio_v1";
const SHIPPING_TEMPLATE_LANGUAGE = "es_MX";
type ShippingFlow = { flowId: string; flowToken: string } &
  ({category?:undefined} | {category:"UTILITY"; reference:string} | {category:"MARKETING"});
type ShippingChoice = { token:string; confirmUtility?:true; confirmMarketing?:true; recipientOptIn?:true; deviceToken?:string };
type ShippingTemplateStatus = "approved" | "pending" | "unavailable" | "billing";
type ShippingOptions = { utilityStatus:ShippingTemplateStatus; marketingStatus:ShippingTemplateStatus };

function shippingUtilityPreview(reference: string) {
  return SHIPPING_UTILITY_TEXT.replace("{{1}}", reference);
}

// Each template is bound to one exact category, body and Flow. The marketing
// version has no body parameters. Never use a name supplied by the browser.
function shippingTemplateStatus(flowId:string, category:"UTILITY"|"MARKETING", rows:any[]): ShippingTemplateStatus {
  const name = category === "UTILITY" ? SHIPPING_UTILITY_NAME : SHIPPING_MARKETING_NAME;
  const text = category === "UTILITY" ? SHIPPING_UTILITY_TEXT : SHIPPING_FLOW_TEXT;
  const matches = rows.filter(row => row?.name === name && row.language === SHIPPING_TEMPLATE_LANGUAGE);
  const template = matches[0];
  if (matches.length !== 1 || template.category !== category || !Array.isArray(template.components) ||
      template.components.length !== 3) return "unavailable";
  const part = (type:string) => template.components.find((c:any) => c?.type === type);
  const header = part("HEADER"), body = part("BODY"), buttons = part("BUTTONS")?.buttons;
  const button = Array.isArray(buttons) && buttons.length === 1 ? buttons[0] : null;
  // Meta returns /flows IDs as text and may serialize the same template
  // button ID as a number. Never round a large ID or coerce an array.
  const buttonId = button?.flow_id;
  if (header?.format !== "TEXT" || header.text !== SHIPPING_FLOW_HEADER || body?.text !== text ||
      button?.type !== "FLOW" || button.text !== SHIPPING_FLOW_BUTTON ||
      (typeof buttonId !== "string" && !Number.isSafeInteger(buttonId)) || String(buttonId) !== flowId ||
      button.flow_action !== "NAVIGATE" || button.navigate_screen !== SHIPPING_FLOW_SCREEN) return "unavailable";
  if (template.status === "PENDING") return "pending";
  return template.status === "APPROVED" ? "approved" : "unavailable";
}

// Use one current billing check for both options. A failed utility lookup
// cannot establish whether a service template is now available for this chat.
async function shippingFlowOptions(flowId:string, only?:"UTILITY"|"MARKETING"): Promise<ShippingOptions> {
  const unavailable: ShippingOptions = {utilityStatus:"unavailable", marketingStatus:"unavailable"};
  if (typeof flowId !== "string" || !/^\d+$/.test(flowId)) return unavailable;
  try {
    const [utility, marketing, entities] = await Promise.all([
      only === "MARKETING" ? [] : readTemplateAccount("templates", SHIPPING_UTILITY_NAME),
      only === "UTILITY" ? [] : readTemplateAccount("templates", SHIPPING_MARKETING_NAME).catch(() => []),
      readTemplateAccount("health"),
    ]);
    const accounts = entities.filter((entity:any) => entity?.entity_type === "WABA");
    if (entities.some((entity:any) => entity?.errors?.some((e:any) => [141006,131042].includes(Number(e.error_code))))) {
      return {utilityStatus:"billing", marketingStatus:"billing"};
    }
    if (accounts.length !== 1 || accounts[0].can_send_message !== "AVAILABLE" || accounts[0].errors?.length) return unavailable;
    return {
      utilityStatus:shippingTemplateStatus(flowId,"UTILITY",utility),
      marketingStatus:shippingTemplateStatus(flowId,"MARKETING",marketing),
    };
  } catch {
    return unavailable;
  }
}

function requireClosedShippingWindow(open: boolean | null) {
  if (open === true) throw new HttpError(409, "El cliente volvió a escribir. Pulsa Actualizar para enviar el formulario sin plantilla.", false);
  if (open !== false) throw new HttpError(409, "No se pudo confirmar el plazo de WhatsApp. Pulsa Actualizar antes de enviar.", false);
}

async function outgoingShippingFlow(choice: ShippingChoice, conversationId: string, to: string, role: string): Promise<ShippingFlow> {
  if (!Deno.env.get("PANEL_PASSWORD") || !["ads","sales"].includes(role) || dualhookRuntimeEnabled()) {
    throw new HttpError(403, "Abre Guías desde una sesión autorizada de WhatsApp.", false);
  }
  const paid = choice.confirmUtility || choice.confirmMarketing;
  if (paid && role === "sales" && !Deno.env.get("SALES_PANEL_PASSWORD") && !choice.deviceToken) {
    throw new HttpError(403, "Abre Guías en un navegador autorizado para enviar este formulario.", false);
  }
  let flow;
  try {
    flow = await prepareShippingFlow({token:choice.token, conversationId, to, role,
      ...(choice.confirmUtility ? {confirmUtility:true} : {}),
      ...(choice.confirmMarketing ? {confirmMarketing:true} : {}),
      ...(paid && choice.deviceToken ? {deviceToken:choice.deviceToken} : {}),
    }, shippingServices());
  } catch (error) {
    const status = (error as {status?: number})?.status;
    if (status === 403 && paid) {
      throw new HttpError(403, "Verifica el chat y la autorización de este equipo desde Guías.", false);
    }
    if (status && [400,403,404,409,410].includes(status)) {
      throw new HttpError(status, "Este formulario ya no está disponible para el chat. Vuelve a abrir Guías.", false);
    }
  }
  if (!flow || typeof flow.flowId !== "string" || !/^\d+$/.test(flow.flowId) || !/^bmx1\.[0-9a-f]{64}$/.test(flow.flowToken)) {
    throw new HttpError(503, "El formulario de WhatsApp no está disponible. Pulsa Actualizar en Guías.", false);
  }
  if (paid) {
    if (choice.confirmUtility && (typeof flow.reference !== "string" || !/^BMX-[A-F0-9]{8}$/.test(flow.reference))) {
      throw new HttpError(409, "No se pudo verificar el folio de la solicitud. Pulsa Actualizar en Guías.", false);
    }
    const options = await shippingFlowOptions(flow.flowId, choice.confirmUtility ? "UTILITY" : undefined);
    if (choice.confirmMarketing && options.utilityStatus === "approved") {
      throw new HttpError(409, "La plantilla de servicio ya está aprobada. Pulsa Actualizar para revisarla antes de enviar.", false);
    }
    const status = choice.confirmUtility ? options.utilityStatus : options.marketingStatus;
    if (status === "pending") throw new HttpError(409, "Meta todavía revisa la plantilla del formulario. Inténtalo cuando esté aprobada.", false);
    if (status === "billing") throw new HttpError(409, "Revisa la facturación de WhatsApp Business antes de enviar el formulario.", false, 141006);
    if (status !== "approved") throw new HttpError(409, "No se pudo validar la plantilla elegida para este formulario. Pulsa Actualizar.", false);
    if (choice.confirmMarketing) return {flowId:flow.flowId, flowToken:flow.flowToken, category:"MARKETING"};
    return {flowId:flow.flowId, flowToken:flow.flowToken, category:"UTILITY", reference:flow.reference};
  }
  return {flowId:flow.flowId, flowToken:flow.flowToken};
}

async function sendCrmMessage(body: any, role = "") {
  const channel = String(body.channel || "").trim();
  const conversationId = String(body.conversationId || "").trim();
  const useFlow = body.shippingFlow !== undefined;
  const utility = body.shippingFlow?.confirmUtility === true;
  const marketing = body.shippingFlow?.confirmMarketing === true;
  const allowedFields = marketing ? ["token","confirmMarketing","recipientOptIn","deviceToken"]
    : utility ? ["token","confirmUtility","deviceToken"] : ["token"];
  if (marketing && (utility || body.shippingFlow.recipientOptIn !== true)) {
    throw new HttpError(400, "Confirma una sola opción y la autorización del cliente para recibir el formulario.", false);
  }
  if (useFlow && (channel !== "whatsapp" || !validActionId(conversationId) ||
      typeof body.shippingFlow?.token !== "string" || !/^[a-f0-9]{64}$/.test(body.shippingFlow.token) ||
      Object.keys(body.shippingFlow).some(key => !allowedFields.includes(key)) ||
      (body.shippingFlow.deviceToken !== undefined &&
        (typeof body.shippingFlow.deviceToken !== "string" || !/^[a-f0-9]{64}$/.test(body.shippingFlow.deviceToken))) ||
      body.text !== SHIPPING_FLOW_TEXT ||
      body.mediaTemplate !== undefined || body.replyToId !== undefined || body.voice || body.shareLink)) {
    throw new HttpError(400, "Prepara el formulario de nuevo desde Guías sin cita, plantilla ni adjuntos.", false);
  }
  const agent = body.messengerAgent === true;
  if (body.messengerAgent !== undefined && (!agent || channel !== "messenger")) {
    throw new HttpError(400, "Selecciona una respuesta manual de Messenger.", false);
  }
  const messenger = channel === "messenger" ? await messengerChat(conversationId) : null;
  if (messenger && [body.to, body.contactId].some(value => value && String(value).trim() !== messenger.to)) {
    throw new HttpError(400, "El destinatario no corresponde a este chat de Messenger.", false);
  }
  const to = messenger?.to || normalizeChannelRecipient(channel, body.to || body.phone || body.contactId || "");
  let textBody = String(body.text || "").trim();
  // Reject a web-form draft still open on another PC running the old CRM.
  if (channel === "whatsapp" && /https:\/\/bormex-edergustavo\.github\.io\/bormex-ads-crm\/envio\.html#[a-f0-9]{64}/i.test(textBody)) {
    throw new HttpError(409,"Actualiza el CRM y prepara el formulario de WhatsApp desde Guías.",false);
  }
  const media = normalizeOutgoingMedia(body);
  if (useFlow && (media.type || media.storagePath || !/^\d{7,15}$/.test(to) || conversationId !== "whatsapp_" + to)) {
    throw new HttpError(400, "Selecciona el chat de WhatsApp correspondiente al formulario.", false);
  }
  const shareLink = body.shareLink === true;
  if (shareLink && (!media.storagePath || channel !== "whatsapp" || media.id || media.url || body.voice)) {
    throw new HttpError(400, "Selecciona el documento que quieres compartir.");
  }
  const useTemplate = body.mediaTemplate !== undefined;
  if (useTemplate && !await canUseTemplates(role,body.mediaTemplate?.deviceToken)) {
    throw new HttpError(403,"Abre el CRM en un equipo autorizado para enviar plantillas de WhatsApp.",false);
  }
  const textTemplate = useTemplate && SUPPORT_TEMPLATES.has(body.mediaTemplate?.name);
  if (useTemplate && (channel !== "whatsapp" || textBody || body.replyToId !== undefined || shareLink || body.voice || media.url ||
      (textTemplate ? media.type || media.storagePath || body.mediaType || body.media || body.attachments?.length
        : !media.storagePath || !media.id))) {
    throw new HttpError(400,"Envía solo la plantilla aprobada, sin cita, comentarios ni otros adjuntos.",false);
  }
  // Overlap the indexed lookup with file validation and quote resolution.
  const windowHistory = !useTemplate && channel === "whatsapp" && to && validActionId(conversationId) && (media.storagePath || body.replyToId)
    ? whatsappWindowHistory(conversationId,to) : null;
  if (media.storagePath) {
    const stored = await readCrmUpload(media.storagePath);
    if (shareLink !== Boolean(stored.shareLink) || stored.purpose === "ads_faq") {
      throw new HttpError(400, "Vuelve a seleccionar el archivo desde este chat.");
    }
    if (stored.channel !== channel || stored.conversationId !== conversationId) throw new HttpError(400, "El archivo pertenece a otra conversación");
    const crossAppUpload = channel === "whatsapp" && (
      stored.whatsappTransport !== (dualhookRuntimeEnabled() ? "dualhook" : "meta") ||
      stored.whatsappCredentialSource !== (Deno.env.get("WHATSAPP_SEND_CREDENTIALS_SOURCE") || "send")
    );
    if (crossAppUpload) media.id = "";
    Object.assign(media, stored, { url: shareLink || (channel === "whatsapp" && media.id) ? "" : await signedCrmMediaUrl(media.storagePath) });
  }
  if (!channel || !conversationId || !to || (!textTemplate && !textBody && !media.url && !media.id && !shareLink)) {
    throw new HttpError(400, "Faltan datos para enviar el mensaje.");
  }
  const target = body.replyToId === undefined ? null : await messageTarget(conversationId, body.replyToId);
  if (target && (target.to !== to || target.channel !== channel)) {
    throw new HttpError(400, "La cita no corresponde al destinatario de este chat.");
  }
  if (target && channel !== "whatsapp" && textBody && media.url) {
    throw new HttpError(400, "Envía la respuesta y el adjunto por separado.");
  }
  const replyToId = target?.message.id || "";
  let linkText = "";
  if (shareLink) {
    const chat = await readItemById("conversations", conversationId);
    if (chat?.channel !== channel || normalizeWhatsAppEventPhone(chat.phone || chat.contactId) !== to) {
      throw new HttpError(400, "El destinatario no corresponde al archivo de este chat.");
    }
    // The private archive never contains the bearer URL. Only the recipient gets it.
    const link = new URL(await signedCrmMediaUrl(media.storagePath, 7 * 24 * 3600));
    const filename = String(media.filename || "archivo").replace(/[\x00-\x1f\x7f/\\]/g, "_").slice(-180);
    link.searchParams.set("download", filename);
    linkText = [textBody, filename + " · Descarga disponible durante 7 días", link.href].filter(Boolean).join("\n");
    if (linkText.length > 4096) throw new HttpError(400, "Acorta el comentario para incluir el enlace.");
  }

  if (body.voice === true) {
    if (channel !== "whatsapp" || media.type !== "audio" || !/^audio\/ogg(?:;|$)/i.test(media.mimeType) || (!media.id && !media.url)) {
      throw new HttpError(400, "Para enviar una nota de voz se necesita un audio Ogg Opus.");
    }
    media.voice = true;
  }
  if (channel === "whatsapp" && media.type === "audio" && textBody) {
    throw new HttpError(400, "Envía el comentario por separado del audio.");
  }
  if (channel === "whatsapp" && media.type && [...textBody].length > 1024) {
    throw new HttpError(400, "El comentario del archivo admite hasta 1024 caracteres.");
  }
  let providerMessageId: string = crypto.randomUUID();
  let template;
  if (useTemplate) {
    template = await confirmMediaTemplate(body.mediaTemplate,conversationId,to,media);
    // A new inbound during the upload or approval check cancels the paid send.
    const { inbound,rejected } = await whatsappWindowHistory(conversationId,to);
    const {open} = whatsappWindowState(inbound,rejected);
    if (open !== false) {
      throw new HttpError(409,open ? "El cliente volvió a escribir. Pulsa Actualizar para responder sin plantilla."
        : "No se pudo confirmar el plazo de WhatsApp. Pulsa Actualizar antes de enviar.",false);
    }
    textBody = template.text;
    await pauseAdsFaq(conversationId);
    providerMessageId = await sendMediaTemplate(to,media,template);
  } else if (channel === "whatsapp") {
    const { inbound,rejected } = await (windowHistory || whatsappWindowHistory(conversationId,to));
    const {open} = whatsappWindowState(inbound,rejected);
    if (utility || marketing) requireClosedShippingWindow(open);
    else if (open === false) throw new HttpError(409, useFlow ? "Terminó el plazo de 24 horas. Pulsa Actualizar para revisar las opciones de envío del formulario." : WHATSAPP_WINDOW_ERROR, false, 131047);
    else if (useFlow && !open) throw new HttpError(409, "No se pudo confirmar el plazo de WhatsApp. Pulsa Actualizar antes de enviar.", false);
    const flow = useFlow ? await outgoingShippingFlow(body.shippingFlow, conversationId, to, role) : undefined;
    if (flow?.category) {
      // The customer may have replied during the live approval and billing
      // checks. Never switch modes or start a paid send on stale history.
      const latest = await whatsappWindowHistory(conversationId,to);
      requireClosedShippingWindow(whatsappWindowState(latest.inbound, latest.rejected).open);
      if (flow.category === "UTILITY") textBody = shippingUtilityPreview(flow.reference);
    }
    await pauseAdsFaq(conversationId);
    providerMessageId = shareLink ? await sendWhatsAppText(to, linkText, replyToId) : await sendWhatsAppMessage(to, textBody, media, replyToId, flow);
  }
  else if (messenger) {
    if (media.id || (!media.url && !textBody) || (media.url && textBody)) {
      throw new HttpError(400, "Envía el texto y el adjunto de Messenger por separado.", false);
    }
    if (agent && !(await messengerWindow(conversationId,to,messenger.pageId)).agentEligible) {
      throw new HttpError(409, "La respuesta de agente requiere una consulta de hace más de 24 horas y menos de 7 días. Actualiza el chat.", false);
    }
    providerMessageId = await sendMessengerMessage(to, textBody, media, replyToId, agent);
  }
  else if (channel === "instagram") providerMessageId = await sendInstagramMessage(to, textBody, media, replyToId);
  else throw new Error(`Canal no soportado: ${channel}`);

  const now = new Date().toISOString();
  return {
    conversation: {
      id: conversationId,
      channel,
      contactId: to,
      phone: channel === "whatsapp" ? to : "",
      name: String(body.name || to),
      customName: String(body.customName || ""),
      lastMessage: textBody || `[${media.type}]`,
      lastAt: now,
      unread: 0,
      unreadReset: true,
    },
    replyTo: target ? quotePreview(target.message) : null,
    record: {
      id: providerMessageId,
      ...(agent ? {messengerAgent:true} : {}),
      ...(template ? {mediaTemplate:{name:template.name,language:template.language,category:template.category}} : {}),
      ...(useFlow ? { type:"interactive", shippingFlow:true } : channel === "whatsapp" ? { type: media.type || "text" } : {}),
      ...(utility ? { shippingFlowUtility:true } : {}),
      ...(marketing ? { shippingFlowMarketing:true } : {}),
      ...(replyToId ? { replyToId } : {}),
      conversationId,
      channel,
      direction: "outbound",
      from: channelSenderId(channel),
      to,
      text: textBody,
      at: now,
      status: "sent",
      attachments: media.url || media.id || shareLink ? [{ ...media, url: media.storagePath ? "" : media.url }] : [],
    },
  };
}

function normalizeChannelRecipient(channel: string, value: unknown) {
  if (channel === "whatsapp") return normalizeWhatsAppEventPhone(value);
  return String(value || "").trim();
}

function channelSenderId(channel: string) {
  if (channel === "whatsapp") return Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || Deno.env.get("WHATSAPP_DISPLAY_PHONE_NUMBER") || "crm";
  if (channel === "messenger") return messengerPageId() || "page";
  if (channel === "instagram") return instagramAccountId() || "instagram";
  return "crm";
}

function normalizeOutgoingMedia(body: any) {
  const url = String(body.mediaUrl || body.media?.url || "").trim();
  const id = String(body.mediaId || body.media?.id || "").trim();
  const filename = String(body.mediaFilename || body.media?.filename || "").trim();
  const mimeType = String(body.mediaMimeType || body.media?.mimeType || "").trim();
  const rawType = String(body.mediaType || body.media?.type || "").trim().toLowerCase();
  const hasMedia = Boolean(url || id || filename || mimeType);
  const type = hasMedia
    ? inferMediaType(mimeType) || inferMediaType(filename) || inferMediaType(url) || normalizeMediaType(rawType) || "document"
    : "";
  return {
    type,
    url,
    id,
    filename,
    mimeType,
    ...(body.voice === true ? { voice: true } : {}),
    storagePath: String(body.mediaStoragePath || body.media?.storagePath || ""),
  };
}

function normalizeMediaType(value: unknown) {
  const type = String(value || "").trim().toLowerCase();
  return ["image", "video", "audio", "document"].includes(type) ? type : "";
}

function inferMediaType(value: unknown) {
  const input = String(value || "").trim().toLowerCase();
  if (!input) return "";
  if (input.startsWith("image/") || /\.(jpe?g|png|gif|webp|heic|heif)([?#].*)?$/i.test(input)) return "image";
  if (input.startsWith("video/") || /\.(mp4|mov|webm|m4v|3gp|3gpp)([?#].*)?$/i.test(input)) return "video";
  if (input.startsWith("audio/") || /\.(mp3|ogg|oga|opus|wav|m4a|aac|amr)([?#].*)?$/i.test(input)) return "audio";
  if (
    input.startsWith("application/") ||
    input.startsWith("text/") ||
    /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|csv|txt|zip|rar)([?#].*)?$/i.test(input)
  ) {
    return "document";
  }
  return "";
}

async function sendWhatsAppText(to: string, textBody: string, replyToId = "") {
  return await sendWhatsAppMessage(to, textBody, { type: "", url: "", filename: "" }, replyToId);
}

function shippingFlowMessage(to: string, flow: ShippingFlow) {
  const recipient = {messaging_product:"whatsapp", recipient_type:"individual", to};
  if (flow.category) {
    // The template already binds the Flow ID and start screen. Its single
    // static button receives just the chat-specific one-use token.
    return {...recipient, type:"template", template:{
      name:flow.category === "UTILITY" ? SHIPPING_UTILITY_NAME : SHIPPING_MARKETING_NAME, language:{code:SHIPPING_TEMPLATE_LANGUAGE},
      components:[
        ...(flow.category === "UTILITY" ? [{type:"body",parameters:[{type:"text",text:flow.reference}]}] : []),
        {type:"button",sub_type:"flow",index:"0",parameters:[{type:"action",action:{flow_token:flow.flowToken}}]},
      ],
    }};
  }
  return {...recipient, type:"interactive", interactive:{
    type:"flow", header:{ type:"text", text:SHIPPING_FLOW_HEADER }, body:{ text:SHIPPING_FLOW_TEXT },
    action:{name:"flow",parameters:{
      flow_message_version:"3", flow_id:flow.flowId, flow_token:flow.flowToken,
      flow_cta:SHIPPING_FLOW_BUTTON, mode:"published", flow_action:"navigate", flow_action_payload:{screen:SHIPPING_FLOW_SCREEN},
    }},
  }};
}

async function sendWhatsAppMessage(to: string, textBody: string, media: { type: string; url: string; id?: string; filename?: string; mimeType?: string; voice?: boolean }, replyToId = "", flow?: ShippingFlow) {
  const token = whatsappSendAccessToken();
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  if (!token || !phoneNumberId) {
    throw new HttpError(503, "Falta completar la conexión oficial de WhatsApp para enviar desde el CRM");
  }
  async function submit(body: Record<string, unknown>) {
    try {
      const response = await postWhatsAppMessage(phoneNumberId!, token, body, AbortSignal.timeout(20000));
      const payload = await response.json();
      if (!payload || typeof payload !== "object" || (!response.ok && payload.messages?.[0]?.id)) {
        throw new Error("Ambiguous acknowledgement");
      }
      return {response,payload};
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "WhatsApp no confirmó el envío. Revisa el chat antes de volver a enviarlo.", true);
    }
  }
  // Only Meta receives this token. The CRM archive holds the fixed summary
  // and an indicator, never the provider payload or the separate public URL.
  let {response,payload} = await submit(flow ? shippingFlowMessage(to,flow) : buildWhatsAppMessageBody(to, textBody, media, replyToId));
  // Only an explicit parameter rejection permits resubmitting by URL.
  if (!flow && response.status === 400 && shouldRetryMediaByLink(payload, media)) {
    const body = buildWhatsAppMessageBody(to, textBody, {
      ...media,
      id: "",
      url: await mediaProxyUrl(String(media.id || ""), media.filename, media.mimeType, media.type),
    }, replyToId);
    ({response,payload} = await submit(body));
  }
  if (!response.ok) {
    console.error("whatsapp_send_rejected", JSON.stringify({
      status: response.status, code: Number(payload.error?.code) || null,
      subcode: Number(payload.error?.error_subcode) || null,
      ...(flow ? { form:true } : { type: String(payload.error?.type || ""), traceId: String(payload.error?.fbtrace_id || "") }),
    }));
    if (response.status >= 500 || response.status === 408) {
      throw new HttpError(502, "WhatsApp no confirmó el envío. Revisa el chat antes de volver a enviarlo.", true);
    }
    if (Number(payload.error?.code) === 131047) throw new HttpError(409, flow ? "El plazo de WhatsApp cambió. Pulsa Actualizar antes de enviar el formulario." : WHATSAPP_WINDOW_ERROR, false, 131047);
    const denied = [10, 200].includes(Number(payload.error?.code)) || (Number(payload.error?.code) === 100 && Number(payload.error?.error_subcode) === 33) || /necessary permissions/i.test(String(payload.error?.message || ""));
    if (flow?.category && [141006,131042].includes(Number(payload.error?.code))) {
      throw new HttpError(409,"Meta rechazó el envío. Revisa la facturación de WhatsApp Business.",false,Number(payload.error.code));
    }
    if (flow) throw new HttpError(denied ? 403 : 502, "WhatsApp rechazó el formulario. Pulsa Actualizar en Guías.", false);
    throw new HttpError(denied ? 403 : 502, formatWhatsAppSendError(payload, { to, media }), false);
  }
  const messageId = payload.messages?.[0]?.id;
  if (!messageId) throw new HttpError(502, "Meta no confirmó el envío. El mensaje no se marcó como enviado.", true);
  return messageId;
}

function buildWhatsAppMessageBody(to: string, textBody: string, media: { type: string; url: string; id?: string; filename?: string; mimeType?: string; voice?: boolean }, replyToId = "") {
  return media.url || media.id
    ? {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...(replyToId ? { context: { message_id: replyToId } } : {}),
        to,
        type: media.type,
        [media.type]: {
          ...(media.url ? { link: media.url } : { id: media.id }),
          ...(media.voice && media.type === "audio" ? { voice: true } : {}),
          ...(media.filename && media.type === "document" ? { filename: media.filename } : {}),
          ...(textBody && ["image", "video", "document"].includes(media.type) ? { caption: textBody } : {}),
        },
      }
    : {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...(replyToId ? { context: { message_id: replyToId } } : {}),
        to,
        type: "text",
        text: { preview_url: false, body: textBody },
      };
}

async function postWhatsAppMessage(phoneNumberId: string, token: string, body: Record<string, unknown>, signal?: AbortSignal) {
  const endpoint = await whatsappSendEndpoint(phoneNumberId, "messages", token);
  // The phone may have several Messaging Accounts. Select our configured
  // business explicitly instead of letting Meta infer one from the token.
  const messagingAccountId = String(Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "").trim();
  if (messagingAccountId && !/^\d+$/.test(messagingAccountId)) throw new HttpError(503, "La cuenta de mensajes de WhatsApp no está configurada correctamente");
  return fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ ...body, ...(messagingAccountId ? { messaging_account_id: messagingAccountId } : {}) }),
    ...(signal ? { signal } : {}),
    redirect: "error",
  });
}

function shouldRetryMediaByLink(payload: any, media: { type: string; id?: string; url?: string }) {
  const message = String(payload?.error?.message || "").toLowerCase();
  const code = String(payload?.error?.code || "");
  return Boolean(media.id && !media.url && code === "100" && message.includes("invalid parameter"));
}

async function mediaProxyUrl(mediaId: string, filename = "", mimeType = "", type = "") {
  if (!mediaId) return "";
  const base = publicFunctionBaseUrl();
  const safeFilename = mediaProxyFilename(filename, mimeType, type);
  const url = new URL(`${base}/api/media/whatsapp/${encodeURIComponent(mediaId)}/${encodeURIComponent(safeFilename)}`);
  url.searchParams.set("ticket", await mediaTicket(JSON.stringify(["whatsapp",mediaId])));
  return url.toString();
}

function mediaProxyFilename(filename = "", mimeType = "", type = "") {
  const basename = String(filename || "")
    .split(/[\\/]/)
    .pop()
    ?.replace(/[?#]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .replace(/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/gu, "_");
  const fallbackBase = type === "video" ? "video" : type === "audio" ? "audio" : type === "image" ? "foto" : "documento";
  const base = basename || fallbackBase;
  if (/\.[a-z0-9]{2,8}$/i.test(base)) return base;
  const extension = extensionForMedia(mimeType, type);
  return `${base}.${extension}`;
}

// Old links can contain the entire caption. Keep header bytes ASCII and
// preserve Unicode download names separately in the UTF-8 parameter.
function mediaDisposition(filename: string, mimeType: string) {
  const name = mediaProxyFilename(filename, mimeType);
  const ascii = name.replace(/[^a-zA-Z0-9._ -]/gu, "_");
  const fallback = 'inline; filename="' + ascii + '"';
  if (ascii === name) return fallback;
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return fallback + "; filename*=UTF-8''" + encoded;
}

function extensionForMedia(mimeType = "", type = "") {
  const mime = String(mimeType || "").toLowerCase();
  if (mime.includes("pdf")) return "pdf";
  if (mime.includes("msword")) return "doc";
  if (mime.includes("wordprocessingml")) return "docx";
  if (mime.includes("spreadsheetml")) return "xlsx";
  if (mime.includes("presentationml")) return "pptx";
  if (mime.includes("csv")) return "csv";
  if (mime.includes("plain")) return "txt";
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("quicktime")) return "mov";
  if (mime.includes("ogg") || mime.includes("opus")) return "ogg";
  if (mime.includes("mpeg")) return "mp3";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("aac")) return "aac";
  if (type === "video") return "mp4";
  if (type === "audio") return "ogg";
  if (type === "image") return "jpg";
  return "pdf";
}

function publicFunctionBaseUrl() {
  const configuredBase = Deno.env.get("BORMEX_FUNCTION_BASE_URL") || Deno.env.get("CRM_FUNCTION_BASE_URL") || "";
  if (configuredBase) return configuredBase.replace(/\/$/, "");
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  try {
    const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
    if (projectRef) return `https://${projectRef}.functions.supabase.co/bormex-crm`;
  } catch {
    // fall through to the known production project
  }
  return "https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm";
}

// Safari fetches native video ranges itself. Give the player permission to
// read one attachment, without embedding a reusable panel login in the URL.
function mediaScope(path: string) {
  const wa = path.match(/^\/api\/media\/whatsapp\/(\d{1,40})\/[^/]+$/);
  if (wa) return JSON.stringify(["whatsapp",wa[1]]);
  const msg = path.match(/^\/api\/media\/message\/([^/]+)\/(\d+)\/[^/]+$/);
  return msg ? JSON.stringify(["message",decodeURIComponent(msg[1]),Number(msg[2])]) : "";
}

let ticketKey: Promise<CryptoKey> | undefined;
function mediaTicketKey() {
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || readFirstSecretKey();
  if (!secret) throw new HttpError(503, "Falta configurar los archivos privados.");
  return ticketKey ||= crypto.subtle.importKey("raw", new TextEncoder().encode("bormex.media.1:" + secret),
    {name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
}

async function mediaTicket(scope: string) {
  // Same ticket across polling cycles so the browser can reuse downloaded bytes.
  const until = (Math.floor(Date.now()/3600000)+6)*3600;
  const bytes = new TextEncoder().encode(until + ":" + scope);
  const mac = await crypto.subtle.sign("HMAC",await mediaTicketKey(),bytes);
  return until+"."+btoa(String.fromCharCode(...new Uint8Array(mac))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}

async function permitsMediaRead(scope: string, ticket: string) {
  if (!scope || !/^\d{10}\.[A-Za-z0-9_-]{43}$/.test(ticket)) return false;
  const [until,encoded] = ticket.split(".");
  if (+until <= Date.now()/1000) return false;
  const signature = Uint8Array.from(atob(encoded.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0));
  return crypto.subtle.verify("HMAC",await mediaTicketKey(),signature,new TextEncoder().encode(until + ":" + scope));
}

async function withMediaTickets(result: any) {
  // Only decorate responses, never store temporary tickets in message history.
  if (!result.messages?.length) return result;
  const messages = await Promise.all(result.messages.map(async (m: any) => {
    if (!Array.isArray(m.attachments) || !m.attachments.length) return m;
    const attachments = await Promise.all(m.attachments.map(async (a: any, index: number) => {
      const useMessage = m.id && (a.storagePath || ["messenger","instagram"].includes(m.channel));
      const scope = useMessage ? ["message",String(m.id),index] : ["whatsapp",String(a.id)];
      if (!useMessage && !a.id) return a;
      return { ...a, ticket:await mediaTicket(JSON.stringify(scope)) };
    }));
    return { ...m, attachments };
  }));
  return { ...result, messages };
}

async function uploadWhatsAppMedia(formData: FormData) {
  const token = whatsappSendAccessToken();
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  if (!token || !phoneNumberId) {
    throw new HttpError(503, "Falta completar la conexión oficial de WhatsApp para enviar archivos");
  }
  const file = formData.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "Selecciona un archivo valido");
  const requestedType = String(formData.get("mediaType") || "").toLowerCase();
  const mediaType = inferMediaType(file.type) || inferMediaType(file.name) || normalizeMediaType(requestedType) || "document";
  const sizeLimit = mediaUploadLimit(mediaType);
  if (file.size > sizeLimit) {
    throw new HttpError(
      400,
      `El archivo pesa ${formatMegabytes(file.size)}. Para WhatsApp el limite de ${mediaTypeLabel(mediaType)} es ${formatMegabytes(sizeLimit)}.`,
    );
  }

  const graphForm = new FormData();
  graphForm.append("messaging_product", "whatsapp");
  if (!dualhookRuntimeEnabled()) graphForm.append("type", file.type || "application/octet-stream");
  graphForm.append("file", file, file.name || "archivo");

  const endpoint = await whatsappSendEndpoint(phoneNumberId, "media", token);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: graphForm,
    redirect: "error",
  });
  const payload = await response.json();
  if (!response.ok) {
    const raw = String(payload.error?.message || "Error al subir el archivo");
    if (/appsecret_proof/i.test(raw)) throw new HttpError(503, "WhatsApp necesita completar su conexión segura para enviar archivos. La recepción sigue disponible.");
    const message = raw.replaceAll(token, "[token]").slice(0, 500);
    throw new HttpError(502, `Meta rechazó la subida del archivo: ${message}`);
  }
  if (!payload.id) throw new HttpError(502, "Meta no confirmó la subida del archivo");
  return {
    ok: true,
    mediaId: String(payload.id || ""),
    type: mediaType,
    filename: file.name || "",
    mimeType: file.type || "",
    size: file.size || 0,
  };
}

function mediaUploadLimit(type: string) {
  if (type === "image") return 5 * 1024 * 1024;
  if (type === "video" || type === "audio") return 16 * 1024 * 1024;
  return 100 * 1024 * 1024;
}

function mediaTypeLabel(type: string) {
  if (type === "image") return "foto";
  if (type === "video") return "video";
  if (type === "audio") return "audio";
  if (type === "document") return "documento";
  return "archivo";
}

function formatMegabytes(bytes: number) {
  const mb = bytes / 1024 / 1024;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

function parseWhatsAppMediaRequest(pathname: string) {
  const rest = pathname.replace("/api/media/whatsapp/", "");
  const [rawMediaId = "", ...rawFilenameParts] = rest.split("/");
  return {
    mediaId: decodeURIComponent(rawMediaId),
    filename: decodeURIComponent(rawFilenameParts.join("/") || ""),
  };
}

type ReceivedPhoto = { id: string; sha256: string };

// Separate from customer uploads. Never expose a bucket URL, service key or original media ID in the object name.
async function photoPath(id: string) {
  if (!/^\d{1,40}$/.test(id)) throw new HttpError(400, "Identificador de foto no válido");
  return CRM_MEDIA_BUCKET + "/received/v1/" + await sha256Hex("whatsapp:image:" + id);
}

const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
async function saveReceivedPhoto(path: string, response: Response, expected = "") {
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!response.body || response.status !== 200 || (type !== "image/jpeg" && type !== "image/png") ||
      Number(response.headers.get("content-length")) > PHOTO_MAX_BYTES) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > PHOTO_MAX_BYTES) { await reader.cancel(); return; }
    chunks.push(value);
  }
  const blob = new Blob(chunks, { type });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (type === "image/jpeg" ? !(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
      bytes.at(-2) === 255 && bytes.at(-1) === 217) :
      !(bytes.length > 32 && [137,80,78,71,13,10,26,10].every((v,i)=>bytes[i] === v)
      && [73,69,78,68].every((v,i)=>bytes[bytes.length-8+i] === v))) return;
  if (expected) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const actual = btoa(String.fromCharCode(...digest));
    const hex = Array.from(digest, b => b.toString(16).padStart(2,"0")).join("");
    if (actual !== expected && hex !== expected.toLowerCase()) throw new Error("photo_integrity");
  }
  const stored = await crmStorageFetch("/object/" + path, { method: "POST",
    headers: { "content-type":type, "x-upsert":"false" }, body:blob });
  if (!stored.ok && stored.status !== 409) {
    const reason = await stored.json().catch(()=>({}));
    if (!/duplicate|already exists/i.test(String(reason.error) + " " + String(reason.message))) throw new Error("photo_storage");
  }
}

async function archiveIncomingPhotos(photos: ReceivedPhoto[]) {
  const queue = [...new Map(photos.map(p=>[p.id,p])).values()];
  // Signature, WABA and business phone are checked before enqueueing. Keep receipt processing independent.
  async function worker() {
    for (let photo; (photo = queue.shift()); ) {
      try {
        const path = await photoPath(photo.id);
        const original = await downloadWhatsAppMedia(photo.id, new Request("https://crm.invalid/"));
        await saveReceivedPhoto(path, original, photo.sha256);
      } catch { console.error("whatsapp_inbound_photo_unavailable"); }
    }
  }
  await Promise.all([worker(),worker()]);
}

async function readReceivedPhoto(id: string, req: Request, filename = "") {
  const path = await photoPath(id);
  const headers = new Headers();
  const range = req.headers.get("range");
  if (range) headers.set("range", range);
  const archived = await crmStorageFetch("/object/authenticated/" + path, { headers }).catch(()=>null);
  const type = archived?.headers.get("content-type")?.split(";")[0] || "";
  if (archived?.ok && archived.body && (type === "image/jpeg" || type === "image/png")) {
    const out = new Headers({ "cache-control":"private, max-age=300", "content-type":type,
      "x-content-type-options":"nosniff", "x-crm-photo":"private",
      "content-disposition":mediaDisposition(filename, type) });
    for (const key of ["content-length","content-range","accept-ranges"]) {
      const value = archived.headers.get(key);
      if (value) out.set(key,value);
    }
    return cors(new Response(archived.body, {status:archived.status, headers:out}));
  }
  await archived?.body?.cancel();
  // Older chats have only a temporary Meta ID. Preserve a successful full read while it still works.
  const original = await downloadWhatsAppMedia(id, req, filename);
  if (!range && original.status === 200 && /^image\/(jpeg|png)\b/i.test(original.headers.get("content-type") || "")) {
    const saving = saveReceivedPhoto(path, original.clone()).catch(()=>console.error("whatsapp_photo_copy_failed"));
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(saving);
    else await saving;
  }
  return original;
}

async function downloadWhatsAppMedia(mediaId: string, req: Request, filename = "") {
  if (dualhookRuntimeEnabled()) return downloadDualhookMedia(mediaId, req, filename);
  if (!/^\d{1,40}$/.test(mediaId)) throw new HttpError(400, "Identificador de medio no válido");
  // Each app must use its own proof, including on a retry. Never repeat a
  // write, or treat a rate limit as an invitation to retry a download.
  const primary = { token: whatsappSendAccessToken(), appSecret: whatsappSendAppSecret() };
  if (primary.token && primary.appSecret) {
    try {
      return await readWhatsAppFile(mediaId, req, filename, primary);
    } catch (error) {
      if (!(error instanceof HttpError) || ![401,403,404,503].includes(error.status)) throw error;
      const fallback = whatsappMediaCredentials();
      if (!fallback.token || !fallback.appSecret || fallback.token === primary.token) throw error;
      try {
        return await readWhatsAppFile(mediaId, req, filename, fallback);
      } catch (secondary) {
        if (error.status === 404 && secondary instanceof HttpError && [401,403].includes(secondary.status)) throw error;
        throw secondary;
      }
    }
  }
  return await readWhatsAppFile(mediaId, req, filename, whatsappMediaCredentials());
}

async function readWhatsAppFile(mediaId: string, req: Request, filename: string, credentials: { token: string; appSecret: string }, retry = true): Promise<Response> {
  let stage: "credentials" | "proof" | "metadata" | "binary" = "credentials";
  let upstreamStatus = 0;
  try {
    const token = credentials.token;
    if (!token) throw new HttpError(503, "Faltan credenciales de medios");

    stage = "proof";
    const appSecretProof = await metaAppSecretProof(token, credentials.appSecret);
    stage = "metadata";
    const endpoint = new URL(`https://graph.facebook.com/${graphVersion()}/${mediaId}`);
    if (appSecretProof) endpoint.searchParams.set("appsecret_proof", appSecretProof);
    const info = await fetch(endpoint, {
      headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(8000),
    });
    upstreamStatus = info.status;
    const metadata = await info.json();
    if (info.status === 400 && Number(metadata.error?.code) === 100 && Number(metadata.error?.error_subcode) === 33) {
      throw new HttpError(404, "Medio no disponible en esta aplicación");
    }
    if (!info.ok) throw new HttpError(info.status, graphApiErrorMessage(metadata, info.status));
    if (!metadata.url) throw new HttpError(404, "Meta no devolvió dirección para este archivo");
    const mediaUrl = new URL(metadata.url);
    if (!["lookaside.fbsbx.com", "lookaside.facebook.com", "mmg.whatsapp.net"].includes(mediaUrl.hostname)
        || mediaUrl.protocol !== "https:" || mediaUrl.port || mediaUrl.username || mediaUrl.password)
      throw new HttpError(502, "Dirección de medio no válida");

    stage = "binary";
    upstreamStatus = 0;
    const headers = new Headers({ authorization: `Bearer ${token}` });
    const range = req.headers.get("range");
    if (range) headers.set("range", range);

    // Limit only the wait for headers. Seeking or streaming a long video
    // must not be interrupted by a timer created at the start of the GET.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let response: Response;
    try {
      response = await fetch(mediaUrl, { headers, redirect: "error", signal:controller.signal });
    } finally { clearTimeout(timer); }
    upstreamStatus = response.status;
    if (!response.ok || !response.body) {
      let errorText = "";
      try {
        errorText = await response.text();
      } catch {
        errorText = "";
      }
      throw new Error(errorText || "Meta no permitio descargar el archivo");
    }

    const responseHeaders = new Headers({
      "cache-control": "private, max-age=300",
      "content-type": response.headers.get("content-type") || String(metadata.mime_type || "application/octet-stream"),
    });
    responseHeaders.set("content-disposition", mediaDisposition(filename, String(metadata.mime_type || "")));
    for (const header of ["content-length", "content-range", "accept-ranges"]) {
      const value = response.headers.get(header);
      if (value) responseHeaders.set(header, value);
    }
    return cors(new Response(whatsappMediaStream(response.body), { status: response.status === 206 ? 206 : 200, headers: responseHeaders }));
  } catch (error) {
    const failure = whatsappMediaReadError(stage, error, upstreamStatus);
    if (retry && (stage === "metadata" || stage === "binary") && !req.signal.aborted &&
        ((failure.status === 502 && (!upstreamStatus || upstreamStatus >= 500 || upstreamStatus === 408)) ||
          (stage === "binary" && failure.status === 404))) {
      // A temporary download address can expire. Request fresh metadata once.
      await new Promise(resolve => setTimeout(resolve, 250));
      return await readWhatsAppFile(mediaId, req, filename, credentials, false);
    }
    throw failure;
  }
}

function formatWhatsAppSendError(payload: any, context: { to?: string; media?: { type?: string; filename?: string; mimeType?: string } } = {}) {
  if (Number(payload?.error?.code) === 131047) return WHATSAPP_WINDOW_ERROR;
  const message = String(payload?.error?.message || "");
  if (Number(payload?.error?.code) === 100 && Number(payload?.error?.error_subcode) === 33) return "(#100/33) Meta no permite acceder al número de WhatsApp emisor con la credencial seleccionada. Hay que revisar su acceso a la cuenta de Bormex.";
  if (/appsecret_proof/i.test(message)) return "WhatsApp necesita completar su conexión segura para enviar mensajes y archivos. La recepción sigue disponible.";
  const code = payload?.error?.code ? `#${payload.error.code}` : "";
  const details = String(payload?.error?.error_data?.details || payload?.error?.error_user_msg || "");
  if (["#10", "#200"].includes(code) || message.toLowerCase().includes("necessary permissions")) {
    return `(${code || "#200"}) Meta no autorizó el envío en nombre de la cuenta de WhatsApp de Bormex. Hay que completar los permisos de envío de esta conexión.`;
  }
  if (code === "#100" || message.toLowerCase().includes("invalid parameter")) {
    const mediaType = context.media?.type ? ` ${context.media.type}` : "";
    const filename = context.media?.filename ? ` (${context.media.filename})` : "";
    return `(#100) Meta no aceptó los datos del mensaje${mediaType}${filename}. ${details}`.trim();
  }
  return [code ? `(${code})` : "", message, details].filter(Boolean).join(" ") || "Meta no acepto el mensaje de WhatsApp";
}

// A Messenger PSID belongs to a specific page. Never derive it from a phone
// number, the signed-in user or an unrelated conversation in the browser.
async function messengerChat(chatId: string) {
  if (!validActionId(chatId)) throw new HttpError(400, "Selecciona un chat de Messenger.", false);
  const pageId = messengerPageId();
  if (!pageId || !messengerAccessToken()) throw new HttpError(503, "Revisa la conexión de la página de Messenger.", false);
  let chat;
  try { chat = await readItemById("conversations", chatId); }
  catch { throw new HttpError(503, "No se pudo confirmar el contacto de Messenger. Inténtalo de nuevo.", false); }
  const to = String(chat?.contactId || "");
  if (chat?.id !== chatId || chat.channel !== "messenger" || !validActionId(to) || to === pageId ||
      (chat.businessAccountId && String(chat.businessAccountId) !== pageId)) {
    throw new HttpError(400, "El chat no corresponde a esta página de Messenger.", false);
  }
  return { to, pageId };
}

const MESSENGER_DAY = 24 * 60 * 60 * 1000;

// This is eligibility for a manually confirmed HUMAN_AGENT reply only. Meta
// also permits some standard ad conversations beyond 24 hours. Never convert
// a normal send into a tagged one, or retry a rejected message automatically.
async function messengerWindow(chatId: string, to: string, pageId: string) {
  const params = new URLSearchParams({
    select:"data", "data->>conversationId":"eq." + chatId,
    "data->>direction":"eq.inbound", "data->>from":"eq." + to,
    order:"data->>at.desc,id.desc", limit:"16",
  });
  let inbound = 0;
  try {
    const result = await supabaseFetch("/rest/v1/bormex_messages?" + params, {signal:AbortSignal.timeout(3500)});
    if (!result.ok) throw new Error();
    for (const { data:m } of await result.json()) {
      if (m?.conversationId !== chatId || m.channel !== "messenger" || m.direction !== "inbound" ||
          String(m.from) !== to || (m.to && String(m.to) !== pageId) || m.reaction || m.deleted ||
          m.is_echo || m.echo || m.fromMe || m.from_me || m.windowEligible === false ||
          ["system","reaction","status","delivery","read"].includes(m.type) ||
          ["failed","deleted"].includes(m.status)) continue;
      const at = Date.parse(m.at);
      if (at > 0 && at <= Date.now()) { inbound = at; break; }
    }
  } catch {
    throw new HttpError(503, "No se pudo consultar el plazo de Messenger. Inténtalo de nuevo.", false);
  }
  const now = Date.now();
  const until = inbound + 7 * MESSENGER_DAY;
  return {
    lastInboundAt: inbound ? new Date(inbound).toISOString() : null,
    serverTime: new Date(now).toISOString(), pageId,
    agentUntil: inbound ? new Date(until).toISOString() : null,
    agentEligible: !!inbound && now >= inbound + MESSENGER_DAY && now < until,
  };
}

async function sendMessengerMessage(to: string, textBody: string, media: {type:string; url:string}, replyToId: string, agent: boolean) {
  const target = await socialTarget("messenger");
  const message = media.url ? {attachment:{
    type:media.type === "document" ? "file" : media.type, payload:{url:media.url,is_reusable:true},
  }} : {text:textBody};
  const payload = await socialGraph(target, "/" + target.pageId + "/messages", "POST", {
    ...(agent ? {messaging_type:"MESSAGE_TAG",tag:"HUMAN_AGENT"} : {messaging_type:"RESPONSE"}),
    recipient:{id:to}, ...(replyToId ? {reply_to:{mid:replyToId}} : {}), message,
  });
  if (!validActionId(payload?.message_id) || (payload.recipient_id && String(payload.recipient_id) !== to)) {
    throw new HttpError(502, "Messenger no confirmó el envío. Revisa el chat antes de reintentar.", true);
  }
  return payload.message_id;
}

async function sendInstagramText(to: string, textBody: string) {
  return await sendInstagramMessage(to, textBody, { type: "", url: "", filename: "" });
}

async function sendInstagramMessage(to: string, textBody: string, media: { type: string; url: string; filename?: string }, replyToId = "") {
  const target = await socialTarget("instagram");
  if (media.url && !["image", "video", "audio"].includes(media.type)) throw new HttpError(400, "Instagram permite fotos, videos y audio en este formulario");
  const messages = [];
  if (textBody) messages.push({ text: textBody });
  if (media.url) messages.push({ attachment: { type: media.type, payload: { url: media.url } } });
  let id = "";
  for (const message of messages) {
    const idForSend = replyToId && target.host === "graph.facebook.com" ? target.pageId : target.accountId;
    const payload = await socialGraph(target, "/" + idForSend + "/messages", "POST", {
      recipient: { id: to }, message, ...(replyToId ? { reply_to: { mid: replyToId } } : {}),
    });
    id = String(payload.message_id || payload.messages?.[0]?.id || "");
    if (!id) throw new Error("Meta no confirmó el envío de Instagram");
  }
  return id;
}

async function runFollowUpNotifications() {
  const db = await readDb();
  const tags = new Map(normalizeCrmTags(db.crmTags).map((tag) => [tag.id, tag]));
  const today = todayInBusinessTimeZone();
  const now = new Date().toISOString();
  const groups = new Map<string, any[]>();

  for (const conversation of db.conversations as any[]) {
    const followUpAt = String(conversation.followUpAt || "");
    if (!followUpAt || followUpAt > today || conversation.followUpNotifiedAt) continue;
    const tagIds = normalizeTagIds(conversation.tags);
    const followUpTag = tagIds.map((tagId) => tags.get(tagId)).find((tag) => tag?.action === "followup");
    const notifyPhone = normalizePhone(conversation.followUpContact || followUpTag?.notifyPhone || Deno.env.get("FOLLOWUP_NOTIFY_PHONE") || "");
    if (!notifyPhone) continue;
    const bucket = groups.get(notifyPhone) || [];
    bucket.push({ ...conversation, followUpTagName: followUpTag?.name || "" });
    groups.set(notifyPhone, bucket);
  }

  const results = [];
  const notified = [];
  for (const [notifyPhone, conversations] of groups) {
    const lines = conversations.slice(0, 20).map((conversation) => {
      const name = conversation.name || conversation.phone || conversation.contactId;
      const source = conversation.ad || conversation.campaign || conversation.adId || "Sin anuncio";
      const note = conversation.followUpNote ? ` - ${conversation.followUpNote}` : "";
      return `- ${name} (${conversation.phone || conversation.contactId}) | ${source}${note}`;
    });
    const textBody = [
      "CRM Bormex: contactos que necesitan retroalimentacion.",
      ...lines,
      conversations.length > lines.length ? `+ ${conversations.length - lines.length} contactos mas.` : "",
    ].filter(Boolean).join("\n");
    try {
      const messageId = await sendWhatsAppText(notifyPhone, textBody);
      results.push({ notifyPhone: maskValue(notifyPhone), ok: true, messageId, conversations: conversations.length });
      notified.push(...conversations);
    } catch (error) {
      results.push({ notifyPhone: maskValue(notifyPhone), ok: false, error: error instanceof Error ? error.message : "No se pudo avisar", conversations: conversations.length });
    }
  }

  if (notified.length) {
    await upsertItems("conversations", notified.map((conversation) => ({ ...conversation, followUpNotifiedAt: now })));
  }
  return {
    ok: results.every((result) => result.ok !== false),
    checkedAt: now,
    due: [...groups.values()].reduce((sum, conversations) => sum + conversations.length, 0),
    notified: notified.length,
    results,
  };
}

async function verifyWhatsAppWebhook(url: URL) {
  const verifyTokens = await metaWebhookVerifyTokens();
  if (!verifyTokens.length) return text("Webhook sin configurar", 500);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  if (mode === "subscribe" && token && verifyTokens.includes(token)) return text(challenge || "");
  return text("Forbidden", 403);
}

async function handleMetaOAuthCallback(url: URL) {
  const code = url.searchParams.get("code") || "";
  const error = url.searchParams.get("error") || "";
  const errorDescription = url.searchParams.get("error_description") || "";
  const assetParams = Object.fromEntries(
    ["business_id", "waba_id", "phone_number_id", "state"].map((key) => [key, url.searchParams.get(key) || ""]),
  );
  const setupResults = code ? await completeCoexistenceSetup(url) : null;

  await setSetting("lastMetaOAuthCallback", {
    at: new Date().toISOString(),
    hasCode: Boolean(code),
    codeLength: code.length,
    error,
    errorDescription,
    ...assetParams,
    setupResults,
  });

  const title = error ? "Meta devolvio un error" : code ? "Registro recibido" : "Callback recibido";
  const message = error
    ? errorDescription || error
    : code
      ? "Meta regreso correctamente al CRM. Ya puedes cerrar esta ventana y volver al panel. El CRM intento suscribir webhooks e iniciar la sincronizacion COEX."
      : "Meta regreso al CRM, pero no incluyo codigo de autorizacion.";

  return text(`${title}\n\n${message}`);
}

async function completeCoexistenceSetup(url: URL) {
  const results: Record<string, unknown> = {};
  try {
    results.subscriptions = await subscribeMetaWebhooks(url);
  } catch (error) {
    results.subscriptions = { ok: false, error: error instanceof Error ? error.message : "No se pudo suscribir Meta" };
  }
  try {
    results.sync = await initiateWhatsAppCoexistenceSync({ reason: "oauth_callback" });
  } catch (error) {
    results.sync = { ok: false, error: error instanceof Error ? error.message : "No se pudo iniciar sync COEX" };
  }
  return results;
}

async function getMetaSubscriptionDiagnostics() {
  const pages = await discoverMetaPages();
  const whatsappBusinessAccountId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "";
  const whatsappToken = whatsappAccessToken();
  const settings = await readSettings();
  return {
    whatsapp: {
      configured: Boolean(whatsappBusinessAccountId && whatsappToken),
      businessAccountId: maskValue(whatsappBusinessAccountId),
      phoneNumberId: maskValue(Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || ""),
      phoneNumbers: whatsappBusinessAccountId && whatsappToken
        ? sanitizeWhatsAppPhoneNumbers(await safeGraphGet(`/${whatsappBusinessAccountId}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,code_verification_status,name_status`, whatsappToken))
        : null,
      subscribedApps: whatsappBusinessAccountId && whatsappToken
        ? await safeGraphGet(`/${whatsappBusinessAccountId}/subscribed_apps?fields=whatsapp_business_api_data`, whatsappToken)
        : null,
    },
    pages: await Promise.all(
      pages.map(async (page) => ({
        id: maskValue(page.id),
        name: page.name,
        hasToken: Boolean(page.accessToken),
        instagramBusinessAccount: page.instagramBusinessAccount
          ? { id: maskValue(page.instagramBusinessAccount.id), username: page.instagramBusinessAccount.username || "" }
          : null,
        subscribedApps: page.accessToken ? await safeGraphGet(`/${page.id}/subscribed_apps`, page.accessToken) : null,
      })),
    ),
    configuredIds: {
      messengerPageId: maskValue(messengerPageId()),
      instagramAccountId: maskValue(instagramAccountId()),
    },
    lastMetaOAuthCallback: sanitizeMetaOAuthCallback(settings.lastMetaOAuthCallback),
    lastCoexistenceSync: sanitizeCoexistenceSync(settings.lastCoexistenceSync),
  };
}

async function getMetaCoexistenceSetup(requestUrl: URL) {
  const explicitAppId = metaAppId();
  const appId = explicitAppId || await inferMetaAppIdFromWaba();
  const configId = metaEmbeddedSignupConfigId();
  const callbackUrl = metaOAuthRedirectUrl(requestUrl);
  const missing = [
    appId ? "" : "META_APP_ID",
    configId ? "" : "META_EMBEDDED_SIGNUP_CONFIG_ID",
  ].filter(Boolean);
  const settings = await readSettings();
  const onboardingUrl = appId && configId ? buildWhatsAppBusinessAppOnboardingUrl(appId, configId, callbackUrl) : "";

  return {
    connectable: Boolean(onboardingUrl),
    appIdConfigured: Boolean(appId),
    appIdSource: explicitAppId ? "env" : appId ? "waba_subscribed_app" : "",
    configIdConfigured: Boolean(configId),
    missing,
    feature: "whatsapp_business_app_onboarding",
    callbackUrl,
    onboardingUrl,
    safety: "Usa Coexistence oficial. No migra ni desregistra el numero de WhatsApp Business App.",
    lastMetaOAuthCallback: sanitizeMetaOAuthCallback(settings.lastMetaOAuthCallback),
    lastCoexistenceSync: sanitizeCoexistenceSync(settings.lastCoexistenceSync),
  };
}

async function inferMetaAppIdFromWaba() {
  const whatsappBusinessAccountId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "";
  const token = whatsappAccessToken();
  if (!whatsappBusinessAccountId || !token) return "";
  const payload = await safeGraphGet(`/${whatsappBusinessAccountId}/subscribed_apps?fields=whatsapp_business_api_data`, token);
  const app = payload?.data?.find((item: any) => item?.whatsapp_business_api_data?.id)?.whatsapp_business_api_data;
  return String(app?.id || "");
}

function buildWhatsAppBusinessAppOnboardingUrl(appId: string, configId: string, callbackUrl: string) {
  const url = new URL(`https://www.facebook.com/${graphVersion()}/dialog/oauth`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("redirect_uri", callbackUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("override_default_response_type", "true");
  url.searchParams.set("config_id", configId);
  url.searchParams.set("scope", Deno.env.get("META_ONBOARDING_SCOPES") || "whatsapp_business_management,whatsapp_business_messaging,business_management");
  url.searchParams.set(
    "extras",
    JSON.stringify({
      feature: "whatsapp_embedded_signup",
      featureType: "whatsapp_business_app_onboarding",
      sessionInfoVersion: "3",
      setup: {
        external_business_id: Deno.env.get("META_EXTERNAL_BUSINESS_ID") || "bormex-ads-crm",
      },
    }),
  );
  return url.toString();
}

function metaOAuthRedirectUrl(requestUrl: URL) {
  return Deno.env.get("META_OAUTH_REDIRECT_URI") || absoluteWebhookUrl(requestUrl, "/oauth/meta");
}

function sanitizeMetaOAuthCallback(value: any) {
  if (!value || typeof value !== "object") return null;
  return {
    at: value.at || "",
    hasCode: Boolean(value.hasCode),
    codeLength: Number(value.codeLength || 0),
    error: value.error || "",
    errorDescription: value.errorDescription || "",
    businessId: maskValue(String(value.business_id || "")),
    wabaId: maskValue(String(value.waba_id || "")),
    phoneNumberId: maskValue(String(value.phone_number_id || "")),
    state: value.state ? "recibido" : "",
    setupResults: sanitizeSetupResults(value.setupResults),
  };
}

function sanitizeSetupResults(value: any) {
  if (!value || typeof value !== "object") return null;
  return {
    subscriptions: value.subscriptions
      ? {
          ok: Boolean(value.subscriptions.ok),
          results: Array.isArray(value.subscriptions.results)
            ? value.subscriptions.results.map((item: any) => ({
                channel: item.channel || "",
                target: item.target || "",
                callbackUrl: item.callbackUrl || "",
                ok: item.result?.ok !== false,
                error: item.result?.error || "",
              }))
            : [],
        }
      : null,
    sync: sanitizeCoexistenceSync(value.sync),
  };
}

function sanitizeCoexistenceSync(value: any) {
  if (!value || typeof value !== "object") return null;
  return {
    ok: Boolean(value.ok),
    at: value.at || "",
    phoneNumberId: value.phoneNumberId || "",
    syncTypes: Array.isArray(value.syncTypes) ? value.syncTypes.map((item: unknown) => String(item)) : [],
    results: Array.isArray(value.results)
      ? value.results.map((item: any) => ({
          syncType: item.syncType || "",
          ok: item.result?.ok !== false,
          requestId: item.result?.payload?.request_id || item.result?.payload?.requestId || "",
          error: item.result?.error || "",
        }))
      : [],
    skipped: Boolean(value.skipped),
    reason: value.reason || "",
  };
}

async function subscribeWhatsAppSendingApp() {
  if (dualhookRuntimeEnabled()) throw new HttpError(400, "La suscripción se administra en la conexión de Dualhook");
  const token = whatsappSendAccessToken();
  const wabaId = String(Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "");
  if (!token || !wabaId) throw new HttpError(503, "Falta la conexión de WhatsApp de Bormex");
  const endpoint = await whatsappSendEndpoint(wabaId, "subscribed_apps", token);
  const response = await fetch(endpoint, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({}), signal: AbortSignal.timeout(45000),
  });
  const payload = await response.json();
  const result = { ok: response.ok && payload.success === true, accountId: wabaId,
    code: payload.error?.code || null, subcode: payload.error?.error_subcode || null,
    error: String(payload.error?.message || "").replaceAll(token, "[token]").slice(0, 300) };
  if (result.ok) await setSetting("whatsappSendingAppSubscription", { ok: true, accountId: wabaId, at: new Date().toISOString() });
  return result;
}

async function subscribeMetaWebhooks(requestUrl: URL) {
  const results = [];
  const whatsappBusinessAccountId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "";
  if (whatsappBusinessAccountId && whatsappAccessToken()) {
    const callbackUrl = absoluteWebhookUrl(requestUrl, "/webhooks/whatsapp");
    results.push({
      channel: "whatsapp",
      target: maskValue(whatsappBusinessAccountId),
      callbackUrl,
      result: await safeGraphPostJson(`/${whatsappBusinessAccountId}/subscribed_apps`, whatsappAccessToken(), {
        override_callback_uri: callbackUrl,
        verify_token: metaWebhookVerifyToken(),
        subscribed_fields: "messages,history,smb_app_state_sync,smb_message_echoes,account_update",
      }),
    });
  } else {
    results.push({ channel: "whatsapp", target: "", result: { ok: false, error: "Falta WHATSAPP_BUSINESS_ACCOUNT_ID o token de WhatsApp" } });
  }

  const pages = await discoverMetaPages();
  for (const page of pages) {
    if (!page.accessToken) {
      results.push({ channel: "messenger_instagram", target: maskValue(page.id), result: { ok: false, error: "No hay page access token para suscribir la pagina" } });
      continue;
    }
    results.push({
      channel: "messenger_instagram",
      target: maskValue(page.id),
      name: page.name,
      instagramBusinessAccount: page.instagramBusinessAccount
        ? { id: maskValue(page.instagramBusinessAccount.id), username: page.instagramBusinessAccount.username || "" }
        : null,
      result: await safeGraphPost(`/${page.id}/subscribed_apps`, page.accessToken, {
        subscribed_fields: "messages,message_echoes,messaging_postbacks,messaging_referrals,message_reads,message_deliveries,messaging_seen",
      }),
    });
  }
  if (!pages.length) {
    results.push({ channel: "messenger_instagram", target: "", result: { ok: false, error: "No encontre paginas con el token actual" } });
  }

  return {
    ok: results.some((item) => item.result?.ok !== false),
    results,
    nextCheck: "/api/meta/subscriptions",
  };
}

async function initiateWhatsAppCoexistenceSync(options: any = {}) {
  const token = whatsappAccessToken();
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || "";
  if (!token || !phoneNumberId) {
    throw new Error("Falta WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_ACCESS_TOKEN/META_ACCESS_TOKEN para iniciar sync COEX");
  }

  const settings = await readSettings();
  const previous = sanitizeCoexistenceSync(settings.lastCoexistenceSync);
  if (previous?.ok && !options.force) {
    return { ...previous, skipped: true, reason: "La sincronizacion COEX ya se inicio correctamente; usa force=true solo si Meta te pidio reintentar." };
  }

  const requestedTypes = Array.isArray(options.syncTypes) && options.syncTypes.length
    ? options.syncTypes
    : ["smb_app_state_sync", "history"];
  const syncTypes = [...new Set(requestedTypes.map((item: unknown) => String(item)).filter(Boolean))];
  const results = [];
  for (const syncType of syncTypes) {
    results.push({
      syncType,
      result: await safeGraphPostJson(`/${phoneNumberId}/smb_app_data`, token, {
        messaging_product: "whatsapp",
        sync_type: syncType,
      }),
    });
  }

  const summary = {
    ok: results.some((item) => item.result?.ok !== false),
    at: new Date().toISOString(),
    phoneNumberId: maskValue(phoneNumberId),
    syncTypes,
    results,
  };
  await setSetting("lastCoexistenceSync", summary);
  return summary;
}

async function discoverMetaPages() {
  const explicitPageId = messengerPageId();
  const explicitToken = messengerAccessToken();
  const pages = new Map<string, { id: string; name: string; accessToken: string; instagramBusinessAccount?: { id: string; username?: string } }>();

  if (explicitPageId) {
    const pageInfo = explicitToken ? await safeGraphGet(`/${explicitPageId}?fields=id,name,instagram_business_account{id,username}`, explicitToken) : null;
    pages.set(explicitPageId, {
      id: explicitPageId,
      name: typeof pageInfo?.name === "string" ? pageInfo.name : "Pagina configurada",
      accessToken: explicitToken,
      instagramBusinessAccount: pageInfo?.instagram_business_account,
    });
  }

  for (const token of uniqueTokens([messengerAccessToken(), instagramAccessToken(), metaAdsAccessToken()])) {
    const payload = await safeGraphGet("/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100", token);
    addDiscoveredPages(pages, payload, token);

    for (const businessId of await discoverMetaBusinessIds(token)) {
      for (const edge of ["owned_pages", "client_pages"]) {
        const businessPages = await safeGraphGet(`/${businessId}/${edge}?fields=id,name,access_token,instagram_business_account{id,username}&limit=100`, token);
        addDiscoveredPages(pages, businessPages, token);
      }
    }
  }

  return [...pages.values()];
}

function addDiscoveredPages(
  pages: Map<string, { id: string; name: string; accessToken: string; instagramBusinessAccount?: { id: string; username?: string } }>,
  payload: any,
  fallbackToken: string,
) {
  for (const page of payload?.data || []) {
    if (!page?.id) continue;
    pages.set(String(page.id), {
      id: String(page.id),
      name: String(page.name || "Pagina"),
      accessToken: String(page.access_token || fallbackToken),
      instagramBusinessAccount: page.instagram_business_account,
    });
  }
}

async function discoverMetaBusinessIds(token: string) {
  const ids = new Set([
    Deno.env.get("META_BUSINESS_ID") || "",
    Deno.env.get("META_BUSINESS_ACCOUNT_ID") || "",
    Deno.env.get("BUSINESS_ID") || "",
  ].filter(Boolean));

  const payload = await safeGraphGet("/me/businesses?fields=id,name&limit=100", token);
  for (const business of payload?.data || []) {
    if (business?.id) ids.add(String(business.id));
  }

  const whatsappBusinessAccountId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "";
  if (whatsappBusinessAccountId) {
    const waba = await safeGraphGet(`/${whatsappBusinessAccountId}?fields=owner_business{id,name}`, token);
    if (waba?.owner_business?.id) ids.add(String(waba.owner_business.id));
  }

  return [...ids];
}

function uniqueTokens(tokens: string[]) {
  return [...new Set(tokens.filter(Boolean))];
}

function sanitizeWhatsAppPhoneNumbers(payload: any) {
  if (!payload?.data) return payload;
  return {
    ...payload,
    data: payload.data.map((phone: any) => ({
      ...phone,
      id: maskValue(String(phone.id || "")),
      display_phone_number: maskValue(String(phone.display_phone_number || "")),
    })),
  };
}

async function safeGraphGet(path: string, token: string) {
  try {
    return await graphRequest(path, token, "GET");
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Error Graph API" };
  }
}

async function safeGraphPost(path: string, token: string, params: Record<string, string>) {
  try {
    const payload = await graphRequest(path, token, "POST", params);
    return { ok: true, payload };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Error Graph API" };
  }
}

async function safeGraphPostJson(path: string, token: string, body: Record<string, unknown>) {
  try {
    const payload = await graphJsonRequest(path, token, "POST", body);
    return { ok: true, payload };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Error Graph API" };
  }
}

async function graphRequest(path: string, token: string, method: "GET" | "POST", params: Record<string, string> = {}) {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`https://graph.facebook.com/${graphVersion()}${cleanPath}`);
  url.searchParams.set("access_token", token);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (!url.searchParams.has("appsecret_proof")) {
    const proof = await metaMessagingProofFor(token);
    if (proof) url.searchParams.set("appsecret_proof", proof);
  }
  const response = await fetch(url.toString(), { method });
  const payload = await response.json();
  if (!response.ok) throw new Error(graphApiErrorMessage(payload, response.status));
  return payload;
}

async function graphJsonRequest(path: string, token: string, method: "POST", body: Record<string, unknown>) {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`https://graph.facebook.com/${graphVersion()}${cleanPath}`);
  url.searchParams.set("access_token", token);
  const proof = await metaMessagingProofFor(token);
  if (proof) url.searchParams.set("appsecret_proof", proof);
  const response = await fetch(url.toString(), {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(graphApiErrorMessage(payload, response.status));
  return payload;
}

async function graphFormRequest(
  path: string,
  token: string,
  method: "POST" | "DELETE",
  params: Record<string, string>,
) {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`https://graph.facebook.com/${graphVersion()}${cleanPath}`);
  const body = new URLSearchParams(params);
  body.set("access_token", token);
  const proof = await metaMessagingProofFor(token);
  if (proof) body.set("appsecret_proof", proof);
  const response = await fetch(url.toString(), {
    method,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(graphApiErrorMessage(payload, response.status));
  return payload;
}

function graphApiErrorMessage(payload: any, status: number) {
  const error = payload?.error || {};
  const details = [
    error.code ? `code ${error.code}` : "",
    error.error_subcode ? `subcode ${error.error_subcode}` : "",
    error.type ? String(error.type) : "",
  ].filter(Boolean).join(", ");
  const message = String(error.message || `Graph API respondio ${status}`);
  return details ? `${message} (${details})` : message;
}

function absoluteWebhookUrl(requestUrl: URL, path: string) {
  const configuredBase = Deno.env.get("BORMEX_FUNCTION_BASE_URL") || Deno.env.get("CRM_FUNCTION_BASE_URL") || "";
  const origin = requestUrl.origin.replace(/^http:/, "https:");
  const base = configuredBase || `${origin}${requestUrl.pathname.startsWith("/bormex-crm/") ? "/bormex-crm" : ""}`;
  return `${base.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

function normalizeReferralAttribution(referral: any, source: string) {
  if (!referral || typeof referral !== "object") return {};
  const adId = normalizeAdId(
    referral.source_id ||
      referral.ad_id ||
      referral.ads_context_data?.ad_id ||
      referral.ads_context_data?.source_id ||
      referral.ctwa_ad_id ||
      "",
  );
  const ctwaClid = String(referral.ctwa_clid || referral.ctwa_clid_v2 || "");
  const sourceUrl = String(referral.source_url || referral.url || "");
  const ref = String(referral.ref || referral.referral_code || "");
  const campaign = String(referral.headline || referral.source || referral.type || (source.includes("whatsapp") ? "Click-to-WhatsApp" : "Click-to-Meta"));
  const ad = String(referral.body || referral.ad_title || referral.ads_context_data?.ad_title || sourceUrl || ref || adId || "");
  const hasAttribution = Boolean(adId || ctwaClid || sourceUrl || ref || referral.headline || referral.body || referral.ad_title);
  if (!hasAttribution) return {};
  return {
    adId,
    adset: String(referral.adset || referral.adset_name || ""),
    ad,
    campaign,
    campaignId: String(referral.campaign_id || ""),
    ctwaClid,
    sourceUrl,
    attributionSource: source,
  };
}

function extractWhatsAppReceipts(payload: any) {
  const receipts: Array<Record<string, unknown>> = [];
  const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || "";
  const wabaId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "";
  for (const entry of payload.entry || []) {
    if (wabaId && String(entry.id || "") !== wabaId) continue;
    for (const change of entry.changes || []) {
      if (change.field !== "messages" || !phoneId || String(change.value?.metadata?.phone_number_id || "") !== phoneId) continue;
      for (const item of change.value?.statuses || []) {
        if (!item.id || !["sent", "delivered", "read", "failed"].includes(item.status)) continue;
        const seconds = Number(item.timestamp);
        if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(new Date(seconds * 1000).getTime())) continue;
        const at = new Date(seconds * 1000).toISOString();
        const code = Number(item.errors?.[0]?.code || 0);
        receipts.push({
          id: String(item.id), status: item.status, [`${item.status}At`]: at,
          ...(item.status === "failed" ? { deliveryError: { code, message: whatsappDeliveryErrorMessage(code) } } : {}),
        });
      }
    }
  }
  return receipts;
}

function whatsappDeliveryErrorMessage(code: number) {
  if (code === 131047) return "Meta no lo entregó. " + WHATSAPP_WINDOW_ERROR;
  if ([131042, 141006].includes(code)) return "Meta no lo entregó por un problema con el método de pago de la cuenta de WhatsApp Bormex.";
  if (code === 131026) return "WhatsApp no pudo entregar el mensaje al destinatario.";
  if (code === 131053) return "Meta no pudo descargar o procesar el archivo adjunto.";
  return `Meta no entregó el mensaje${code ? ` (código ${code})` : ""}. El contenido se conserva en este chat.`;
}

function isWhatsAppForm(message: any) {
  const interaction = message?.interactive;
  return interaction?.type === "nfm_reply" || Boolean(interaction?.nfm_reply) || interaction?.type === "flow";
}

// Responses can contain full addresses and a private token. Only signed,
// live messages from our own number can submit them. Keep plain labels for
// other forms, historical sync, and responses that need an operator's help.
async function receiveWhatsAppForms(payload: any, verified: boolean, revoked: RevokedTargets, batchRevokes: MessageActionEvent[]) {
  const outcomes = new Map<object, string>();
  const account = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID");
  const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  if (!verified || !account || !phoneId || payload?.object !== "whatsapp_business_account") return outcomes;
  for (const entry of payload.entry || []) {
    if (String(entry.id) !== account) continue;
    for (const change of entry.changes || []) {
      const value = change.value;
      if (change.field !== "messages" || String(value?.metadata?.phone_number_id) !== phoneId || !Array.isArray(value?.messages)) continue;
      const businessPhone = normalizeWhatsAppEventPhone(value.metadata.display_phone_number || Deno.env.get("WHATSAPP_DISPLAY_PHONE_NUMBER"));
      for (const message of value.messages) {
        const reply = message?.interactive?.nfm_reply;
        if (message?.type !== "interactive" || message.interactive?.type !== "nfm_reply" || reply?.name !== "flow") continue;
        const raw = reply.response_json;
        delete reply.response_json;
        if (typeof raw !== "string" || raw.length > 16384 || !validActionId(message.id) || !/^\d{7,15}$/.test(message.from || "")) continue;
        const from = normalizeWhatsAppEventPhone(message.from);
        const conversationId = "whatsapp_" + from;
        const sent = Number(message.timestamp) * 1000;
        if (!Number.isFinite(sent) || sent <= 0 || sent > Date.now() + 60000 ||
            isWhatsAppEcho(message, change.field, from, businessPhone) ||
            wasRevoked(revoked, message.id, conversationId, "inbound") ||
            batchRevokes.some(event => event.actor === "inbound" && event.targetId === message.id && event.conversationId === conversationId)) continue;
        let data;
        try { data = JSON.parse(raw); } catch { continue; }
        const token = data?.flow_token;
        if (typeof token !== "string" || !/^bmx1\.[a-f0-9]{64}$/.test(token)) continue;
        const contextId = validActionId(message.context?.id) ? message.context.id : "";
        const address = Object.fromEntries(["name","phone","email","company","postalCode","colony","city","state","street","interior","reference"]
          .map(key => [key, data[key]]));
        try {
          const result = await receiveShippingFlow({token,conversationId,from,address,messageId:message.id,contextId}, shippingServices());
          outcomes.set(message, result?.accepted ? "Datos de envío recibidos. Revisa Guías." : "No se guardaron los datos de envío. Revisa Guías.");
        } catch {
          // A safe non-2xx prompts a Meta redelivery. The shipping submission
          // and the inbox message both deduplicate repeat deliveries.
          throw new HttpError(503, "No se pudo guardar el formulario de envío.");
        }
      }
    }
  }
  return outcomes;
}

function extractWhatsAppEvents(payload: any, signatureVerified = false, revoked?: RevokedTargets, forms = new Map<object, string>()) {
  const accountId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID");
  const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  const leads = [];
  const conversations = [];
  const messages = [];
  const reactionEvents: ReactionEvent[] = [];
  const revokeEvents: MessageActionEvent[] = [];
  const incomingPhotos: ReceivedPhoto[] = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const field = String(change.field || "messages");
      const value = change.value || {};
      const businessPhone = normalizeWhatsAppEventPhone(value.metadata?.display_phone_number || Deno.env.get("WHATSAPP_DISPLAY_PHONE_NUMBER") || "");
      const trustedBusinessEvent = signatureVerified && payload.object === "whatsapp_business_account"
        && Boolean(accountId && phoneId) && String(entry.id) === accountId && String(value.metadata?.phone_number_id) === phoneId;
      const contacts = new Map<string, any>();
      for (const person of Array.isArray(value.contacts) ? value.contacts : []) {
        const key = whatsAppProfilePhone(person?.wa_id || person?.phone_number);
        if (key && key !== businessPhone) contacts.set(key, person);
      }
      const contactSyncItems = field.toLowerCase().includes("smb_app_state_sync") || value.smb_app_state_sync
        ? getWhatsAppContactSyncItems(value)
        : [];
      for (const contact of contactSyncItems) {
        const phone = whatsAppProfilePhone(
          contact.wa_id ||
            contact.phone_number ||
            contact.contact_phone_number ||
            contact.CONTACT_PHONE_NUMBER ||
            contact.phone ||
            contact.number ||
            contact.id ||
            "",
        );
        if (!phone) continue;
        const removed = ["remove", "delete", "deleted"].includes(String(contact.action || contact.ACTION || "").toLowerCase());
        const name = removed ? "" : String(contact.full_name || contact.contact_full_name || contact.CONTACT_FULL_NAME || contact.name || contact.profile?.name || "").trim();
        const at = timestampToIso(contact.timestamp || contact.change_timestamp || contact.contact_change_timestamp || contact.CONTACT_CHANGE_TIMESTAMP || contact.updated_at);
        conversations.push({
          id: `whatsapp_${phone}`, channel: "whatsapp", contactId: phone, phone,
          ...(name ? { name } : {}),
          whatsappContactName: name, whatsappContactUpdatedAt: at, whatsappContactRemoved: removed,
          ...whatsAppProfilePhoto(contact, at, trustedBusinessEvent && !removed && phone !== businessPhone),
        });
      }
      for (const message of getWhatsAppMessageItems(value)) {
        const form = isWhatsAppForm(message);
        if (form && (!trustedBusinessEvent || !validActionId(message.id))) continue;
        const fromPhone = normalizeWhatsAppEventPhone(message.from || message.sender?.wa_id || message.sender?.id || "");
        const toPhone = normalizeWhatsAppEventPhone(message.to || message.recipient_id || message.recipient?.wa_id || message.recipient?.id || "");
        const isEcho = isWhatsAppEcho(message, field, fromPhone, businessPhone);
        const phone = isEcho ? toPhone || fromPhone : fromPhone || toPhone;
        if (!phone) continue;
        if (isWhatsAppRevoke(message)) {
          // Never infer a missing target from a quote, the event ID or the latest chat message.
          const targetId = message.revoke?.original_message_id;
          const seconds = Number(message.timestamp);
          if (trustedBusinessEvent && /^\d{7,15}$/.test(phone) && phone !== businessPhone && (isEcho ? toPhone : fromPhone) &&
              validActionId(message.id) && validActionId(targetId) && /^wamid\..+/.test(targetId) &&
              seconds > 0 && Number.isFinite(new Date(seconds * 1000).getTime())) {
            revokeEvents.push({ eventId: message.id, targetId, conversationId: "whatsapp_" + phone,
              actor: isEcho ? "outbound" : "inbound", at: timestampToIso(seconds) });
          }
          continue;
        }
        if (message.type === "reaction" || message.reaction) {
          const targetId = message.reaction?.message_id;
          const emoji = message.reaction?.emoji ?? "";
          const seconds = Number(message.timestamp);
          if (trustedBusinessEvent && validActionId(message.id) && validActionId(targetId) && validReaction(emoji) &&
              seconds > 0 && Number.isFinite(new Date(seconds * 1000).getTime())) {
            reactionEvents.push({ eventId: message.id, targetId, conversationId: "whatsapp_" + phone,
              actor: isEcho ? "outbound" : "inbound", emoji, at: timestampToIso(seconds) });
          }
          continue;
        }
        const conversationId = `whatsapp_${phone}`;
        if (wasRevoked(revoked, message.id, conversationId, isEcho ? "outbound" : "inbound")) continue;
        if (trustedBusinessEvent && field === "messages" && !isEcho && message.type === "image"
            && /^\d{1,40}$/.test(String(message.image?.id || ""))) {
          incomingPhotos.push({ id:String(message.image.id), sha256:String(message.image.sha256 || "") });
        }
        const contact = contacts.get(isEcho ? toPhone : fromPhone) || {};
        const textBody = form ? (forms.get(message) || (isEcho ? "Formulario de WhatsApp" : "Respuesta de formulario de WhatsApp")) : extractMessageText(message);
        const at = timestampToIso(message.timestamp);
        const referral = form ? {} : message.referral || message.context?.referral || {};
        const attribution = normalizeReferralAttribution(referral, "whatsapp_referral");
        conversations.push({
          id: conversationId,
          channel: "whatsapp",
          contactId: phone,
          phone,
          name: contact.profile?.name || phone,
          ...(contact.profile?.name ? { whatsappProfileName: String(contact.profile.name) } : {}),
          ...whatsAppProfilePhoto(contact, at, trustedBusinessEvent),
          lastMessage: textBody,
          lastAt: at,
          unread: isEcho ? 0 : 1,
          unreadDelta: isEcho ? 0 : 1,
          unreadReset: isEcho,
          ...attribution,
        });
        messages.push({
          id: message.id || crypto.randomUUID(),
          ...(validActionId(message.context?.id) ? { replyToId: message.context.id } : {}),
          conversationId,
          channel: "whatsapp",
          direction: isEcho ? "outbound" : "inbound",
          from: isEcho ? businessPhone || fromPhone || "business" : phone,
          to: isEcho ? phone : businessPhone || value.metadata?.display_phone_number || "",
          text: textBody,
          at,
          status: isEcho ? "sent" : "received",
          sourceField: field,
          ...(typeof message.type === "string" ? { type: message.type } : {}),
          ...(!isEcho && !(Number(message.timestamp)>0)
            ? {windowEligible:false} : {}),
          attachments: form ? [] : extractMessageAttachments(message),
          ...attribution,
        });
        if (isEcho || !Object.keys(attribution).length) continue;
        leads.push({
          id: `wa_${message.id || crypto.randomUUID()}`,
          source: "whatsapp_cloud",
          phone,
          campaign: attribution.campaign || referral.headline || "Click-to-WhatsApp",
          adset: attribution.adset || "",
          ad: attribution.ad || referral.body || referral.source_url || referral.source_id || "Anuncio WhatsApp",
          adId: attribution.adId || referral.source_id || "",
          ctwaClid: attribution.ctwaClid || referral.ctwa_clid || "",
          date: timestampToDate(message.timestamp),
          message: textBody,
        });
      }
    }
  }
  return { leads, conversations, messages, reactionEvents, revokeEvents, incomingPhotos };
}

async function sendWhatsAppLeadsToMetaCapi(payload: any, revoked?: RevokedTargets) {
  const events = await buildWhatsAppLeadCapiEvents(payload, revoked);
  if (!events.length) {
    return { ok: true, skipped: true, reason: "no_real_inbound_messages", events: 0 };
  }

  const pixelId = metaPixelId();
  const token = metaCapiAccessToken();
  if (!pixelId || !token) {
    return { ok: false, skipped: true, reason: "missing_meta_capi_config", events: events.length };
  }

  try {
    const body: Record<string, unknown> = { data: events };
    const testEventCode = Deno.env.get("META_CAPI_TEST_EVENT_CODE") || Deno.env.get("META_TEST_EVENT_CODE") || "";
    if (testEventCode) body.test_event_code = testEventCode;
    const result = await graphJsonRequest(`/${pixelId}/events`, token, "POST", body);
    return {
      ok: true,
      events: events.length,
      eventsReceived: Number(result.events_received || 0),
      fbtraceId: String(result.fbtrace_id || ""),
    };
  } catch (error) {
    console.error("Meta CAPI Lead error", error instanceof Error ? error.message : error);
    return {
      ok: false,
      events: events.length,
      error: error instanceof Error ? error.message : "Meta CAPI no respondio",
    };
  }
}

async function buildWhatsAppLeadCapiEvents(payload: any, revoked?: RevokedTargets) {
  const events = [];
  const siteUrl = Deno.env.get("BORMEX_SITE_URL") || Deno.env.get("PUBLIC_SITE_URL") || "https://bormex-souvenirs-web.vercel.app/";
  const eventName = Deno.env.get("META_CAPI_EVENT_NAME") || "Lead";
  const actionSource = Deno.env.get("META_CAPI_ACTION_SOURCE") || "website";
  const oldestAllowed = Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60;

  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const field = String(change.field || "messages");
      if (!field.toLowerCase().includes("messages")) continue;
      const value = change.value || {};
      const businessPhone = normalizePhone(value.metadata?.display_phone_number || Deno.env.get("WHATSAPP_DISPLAY_PHONE_NUMBER") || "");
      const messages = Array.isArray(value.messages) ? value.messages.filter(looksLikeWhatsAppMessage) : [];
      for (const message of messages) {
        if (isWhatsAppForm(message) || isWhatsAppRevoke(message) || message.type === "reaction" || message.reaction) continue;
        const from = message.from || message.sender?.wa_id || message.sender?.id || "";
        const fromPhone = normalizePhone(from);
        const to = message.to || message.recipient_id || message.recipient?.wa_id || message.recipient?.id || "";
        const toPhone = normalizePhone(to);
        if (isWhatsAppEcho(message, field, fromPhone, businessPhone)) continue;
        const phone = fromPhone || toPhone;
        if (!phone || wasRevoked(revoked, message.id, "whatsapp_" + normalizeWhatsAppEventPhone(from || to), "inbound")) continue;

        const timestamp = Number(message.timestamp || 0);
        const eventTime = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Math.floor(Date.now() / 1000);
        if (eventTime < oldestAllowed) continue;

        const referral = message.referral || message.context?.referral || {};
        const attribution = normalizeReferralAttribution(referral, "whatsapp_referral");
        const phoneHash = await sha256Hex(phone);
        const externalId = await sha256Hex(`whatsapp:${phone}`);
        const messageId = String(message.id || `${phone}_${message.timestamp || Date.now()}`);
        events.push({
          event_name: eventName,
          event_time: eventTime,
          event_id: `whatsapp_lead_${messageId}`,
          action_source: actionSource,
          event_source_url: String(referral.source_url || siteUrl),
          user_data: {
            ph: [phoneHash],
            external_id: [externalId],
          },
          custom_data: compactMetaCapiData({
            content_name: "WhatsApp real enviado",
            content_category: "BORMEX cotizacion",
            messaging_channel: "whatsapp",
            message_type: message.type || "unknown",
            business_phone_number_id: value.metadata?.phone_number_id,
            business_display_phone_number: value.metadata?.display_phone_number,
            referral_source_id: referral.source_id,
            referral_source_url: referral.source_url,
            referral_headline: referral.headline,
            ad_id: attribution.adId || normalizeAdId(referral.source_id || ""),
            ad_name: attribution.ad,
            adset_name: attribution.adset,
            campaign_name: attribution.campaign,
            ctwa_clid: attribution.ctwaClid || referral.ctwa_clid,
          }),
        });
      }
    }
  }

  return events;
}

function compactMetaCapiData(data: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined && value !== null && value !== ""),
  );
}

async function sha256Hex(value: string) {
  const encoded = new TextEncoder().encode(String(value || "").trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function syncConfirmedSaleToMeta(sale: Record<string, any>) {
  const [purchaseResult, audienceResult] = await Promise.allSettled([
    sendPurchaseEventToMeta(sale),
    syncBuyerAudience({ force: false }),
  ]);
  const purchase = purchaseResult.status === "fulfilled"
    ? purchaseResult.value
    : { ok: false, error: purchaseResult.reason instanceof Error ? purchaseResult.reason.message : "Error CAPI" };
  const audience = audienceResult.status === "fulfilled"
    ? audienceResult.value
    : { ok: false, error: audienceResult.reason instanceof Error ? audienceResult.reason.message : "Error de público" };
  const summary = {
    ok: purchase.ok && audience.ok,
    saleId: String(sale.id || ""),
    purchase,
    audience,
    at: new Date().toISOString(),
  };
  try {
    await setSetting("lastMetaCommerceSync", summary);
  } catch (error) {
    console.error("No se pudo guardar el resumen Meta Commerce", error instanceof Error ? error.message : error);
  }
  return summary;
}

async function sendPurchaseEventToMeta(sale: Record<string, any>) {
  const saleId = String(sale.id || "").trim();
  const phone = normalizePhone(sale.phone || "");
  const amount = Number(sale.amount || 0);
  if (!saleId || !phone || !Number.isFinite(amount) || amount <= 0) {
    return { ok: true, skipped: true, reason: "invalid_confirmed_sale", saleId };
  }

  const testEventCode = Deno.env.get("META_CAPI_TEST_EVENT_CODE") || Deno.env.get("META_TEST_EVENT_CODE") || "";
  const isTest = Boolean(testEventCode);
  const settings = await readSettings();
  const settingKey = `${META_PURCHASE_SETTING_PREFIX}${saleId}`;
  const previous = isTest ? undefined : settings[settingKey] as Record<string, any> | undefined;
  if (previous?.status === "sent") {
    return {
      ok: true,
      skipped: true,
      reason: "already_sent",
      saleId,
      eventId: String(previous.eventId || purchaseEventId(saleId)),
    };
  }

  const verification = await evaluateCrmSaleEvidence(sale, settings);
  if (!verification.ok) {
    return { ok: true, skipped: true, reason: verification.reason, saleId, requiresCrmEvidence: true };
  }

  const canonical = (await verifiedCrmSales(await readCollection("sales"), settings))
    .find(({ sale: candidate }) => normalizePhone(candidate.phone || "") === phone);
  if (!canonical || String(canonical.sale.id || "") !== saleId) {
    return { ok: true, skipped: true, reason: "duplicate_certified_first_purchase", saleId };
  }
  const eventTime = verification.eventTime;
  const now = Math.floor(Date.now() / 1000);
  if (eventTime < now - META_PURCHASE_MAX_AGE_SECONDS) {
    return { ok: true, skipped: true, reason: "outside_meta_7_day_window", saleId, eventTime };
  }

  const ctwaClid = String(sale.ctwaClid || "");
  if (!ctwaClid.trim()) {
    return { ok: false, skipped: true, reason: "missing_ctwa_clid", saleId };
  }
  const wabaId = String(Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "").trim();
  if (!/^[1-9]\d*$/.test(wabaId)) {
    return { ok: false, skipped: true, reason: "missing_whatsapp_business_account_id", saleId };
  }
  const dataset = settings.metaMessagingDataset as Record<string, any> | undefined;
  const datasetId = String(dataset?.id || "").trim();
  const datasetWabaId = String(dataset?.wabaId || "").trim();
  if (!/^[1-9]\d*$/.test(datasetId) || !/^[1-9]\d*$/.test(datasetWabaId)) {
    return { ok: false, skipped: true, reason: "missing_or_invalid_meta_messaging_dataset", saleId };
  }
  if (datasetWabaId !== wabaId) {
    return { ok: false, skipped: true, reason: "meta_messaging_dataset_waba_mismatch", saleId };
  }
  const token = metaCapiAccessToken();
  if (!token) {
    return { ok: false, skipped: true, reason: "missing_meta_capi_config", saleId };
  }

  const eventId = isTest ? `bormex_purchase_test_${saleId}` : purchaseEventId(saleId);
  const products = Array.isArray(sale.products)
    ? sale.products.map((product: unknown) => String(product).trim()).filter(Boolean)
    : String(sale.product || "").split(/[|,]/).map((product) => product.trim()).filter(Boolean);
  const phoneHash = await sha256Hex(phone);
  const externalId = await sha256Hex(`bormex_buyer:${phone}`);
  const event = {
    event_name: "Purchase",
    event_time: Math.min(eventTime, now),
    event_id: eventId,
    action_source: "business_messaging",
    messaging_channel: "whatsapp",
    user_data: {
      ph: [phoneHash],
      external_id: [externalId],
      whatsapp_business_account_id: wabaId,
      ctwa_clid: ctwaClid,
    },
    custom_data: compactMetaCapiData({
      currency: "MXN",
      value: Math.round(amount * 100) / 100,
      order_id: saleId,
      content_name: products.join(", ") || "Souvenirs personalizados",
      content_category: "BORMEX venta confirmada",
      content_type: "product",
      content_ids: products,
      contents: products.map((product: string) => ({ id: product, quantity: 1 })),
      num_items: products.length || 1,
      ad_id: normalizeAdId(sale.adId || ""),
      ad_name: String(sale.ad || ""),
      adset_name: String(sale.adset || ""),
      campaign_id: String(sale.campaignId || ""),
      campaign_name: String(sale.campaign || ""),
      attribution_source: String(sale.attributionSource || ""),
    }),
  };

  if (!isTest) {
    const claimKey = `metaPurchaseClaim:${saleId}`;
    const claimResponse = await supabaseFetch("/rest/v1/bormex_settings?on_conflict=key", {
      method: "POST",
      headers: { prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify([{
        key: claimKey,
        value: { status: "claimed", eventId, eventTime: event.event_time, datasetId, wabaId, claimedAt: new Date().toISOString() },
      }]),
    });
    const claimRows = await claimResponse.json();
    if (!claimResponse.ok) {
      return { ok: false, skipped: true, reason: "purchase_claim_failed", saleId, eventId, error: String(claimRows?.message || "No se pudo reservar envio de compra") };
    }
    if (!Array.isArray(claimRows) || claimRows.length !== 1 || claimRows[0]?.key !== claimKey) {
      return { ok: true, skipped: true, reason: "delivery_in_progress_or_requires_review", saleId, eventId };
    }
    await setSetting(settingKey, {
      status: "pending",
      eventId,
      eventTime: event.event_time,
      updatedAt: new Date().toISOString(),
    });
  }

  try {
    const body: Record<string, unknown> = { data: [event] };
    if (testEventCode) body.test_event_code = testEventCode;
    const result = await graphJsonRequest(`/${datasetId}/events`, token, "POST", body);
    const eventsReceived = Number(result.events_received);
    if (!Number.isFinite(eventsReceived) || eventsReceived <= 0) {
      throw new Error("Meta CAPI no confirmo eventos recibidos");
    }
    const delivery = {
      status: isTest ? "test_received" : "sent",
      eventId,
      eventTime: event.event_time,
      eventsReceived,
      fbtraceId: String(result.fbtrace_id || ""),
      sentAt: new Date().toISOString(),
    };
    if (!isTest) {
      try {
        await setSetting(settingKey, delivery);
      } catch (error) {
        const message = error instanceof Error ? error.message : "No se pudo guardar acuse de compra";
        console.error("Meta CAPI Purchase delivery record error", saleId, message);
        return { ok: false, saleId, ...delivery, status: "delivery_record_requires_review", error: message };
      }
    }
    return { ok: true, saleId, ...delivery, ...(isTest ? { test: true } : {}) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Meta CAPI no respondio";
    console.error("Meta CAPI Purchase error", saleId, message);
    if (!isTest) {
      await setSetting(settingKey, {
        status: "failed",
        eventId,
        eventTime: event.event_time,
        error: message,
        updatedAt: new Date().toISOString(),
      });
    }
    return { ok: false, saleId, eventId, error: message, ...(isTest ? { test: true, status: "test_failed" } : {}) };
  }
}

async function syncEligiblePurchaseEvents() {
  const [sales, settings] = await Promise.all([readCollection("sales"), readSettings()]);
  const now = Math.floor(Date.now() / 1000);
  const verified = await verifiedCrmSales(sales, settings);
  const eligible = verified
    .filter(({ sale, verification }) => {
      const saleId = String(sale.id || "");
      if ((settings[`${META_PURCHASE_SETTING_PREFIX}${saleId}`] as any)?.status === "sent") return false;
      return verification.eventTime >= now - META_PURCHASE_MAX_AGE_SECONDS;
    })
    .sort((a, b) => a.verification.eventTime - b.verification.eventTime);

  const results = [];
  for (const { sale } of eligible) results.push(await sendPurchaseEventToMeta(sale));
  const failed = results.filter((result: any) => !result.ok);
  return {
    ok: failed.length === 0,
    totalCrmRows: sales.length,
    verifiedCrmSales: verified.length,
    excludedWithoutCertifiedCrmEvidenceOrScope: sales.length - verified.length,
    eligible: eligible.length,
    sent: results.filter((result: any) => result.ok && !result.skipped).length,
    skipped: results.filter((result: any) => result.skipped).length,
    failed: failed.length,
    errors: failed.map((result: any) => ({ saleId: result.saleId, error: result.error || result.reason })),
    at: new Date().toISOString(),
  };
}

function purchaseEventId(saleId: string) {
  return `bormex_purchase_${saleId}`;
}

function salePurchaseEventTime(sale: Record<string, any>) {
  const confirmedAt = Date.parse(String(sale.confirmedAt || ""));
  if (Number.isFinite(confirmedAt)) return Math.floor(confirmedAt / 1000);

  const timestampMatch = String(sale.id || "").match(/(?:^|_)(\d{13})(?:_|$)/);
  const idTimestamp = Number(timestampMatch?.[1] || 0);
  if (idTimestamp > 946684800000 && idTimestamp < Date.now() + 24 * 60 * 60 * 1000) {
    return Math.floor(idTimestamp / 1000);
  }

  const localDate = Date.parse(`${String(sale.date || new Date().toISOString().slice(0, 10)).slice(0, 10)}T12:00:00-06:00`);
  return Number.isFinite(localDate) ? Math.floor(localDate / 1000) : Math.floor(Date.now() / 1000);
}

function crmMoneyCents(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) : null;
}

const CRM_SALE_EVIDENCE_SNAPSHOT_FIELDS = [
  "sourceFolio", "sourceNoteMessageId", "latestNoteMessageId", "sourceReceiptMessageId",
  "sourceNoteMediaId", "sourceReceiptMediaId", "latestNoteAt", "noteAt", "notePublishedAt", "noteDocumentAt",
  "receiptAt", "receiptReceivedAt", "receiptPublishedAt", "paymentProofReceivedAt", "paymentDocumentAt",
  "paymentDate", "paymentDocumentDate", "sourceMessageTime", "sourceFinancials", "noteEvidence", "receiptEvidence",
  "latestNoteEvidence", "earliestNoteEvidence", "sourceEvidence", "evidence", "audit", "paymentVerified",
  "paymentStatus", "verifiedBy", "verifiedAt", "firstPurchase", "paid", "balance", "products", "product", "productDetails",
];

function canonicalCrmEvidenceValue(value: any): any {
  if (Array.isArray(value)) return value.map(canonicalCrmEvidenceValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalCrmEvidenceValue(value[key])]));
  }
  return value;
}

async function crmSaleFingerprint(sale: Record<string, any>) {
  const evidenceSnapshot = canonicalCrmEvidenceValue(Object.fromEntries(
    CRM_SALE_EVIDENCE_SNAPSHOT_FIELDS.map((key) => [key, sale[key] ?? null]),
  ));
  const payload = JSON.stringify([
    String(sale.id || ""), normalizePhone(sale.phone || ""), normalizeAdId(sale.adId || ""),
    Math.round(Number(sale.amount) * 100), String(sale.date || ""),
    String(sale.confirmedAt || ""), String(sale.ctwaClid || ""), evidenceSnapshot,
  ]);
  // Use exact canonical JSON; sha256Hex lowercases strings and must not be used for snapshot fingerprints.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalCrmNoteUpdatedAt(value: unknown) {
  const text = String(value || "");
  const epoch = Date.parse(text);
  if (!Number.isFinite(epoch)) return "";
  const fraction = (text.match(/\.(\d+)/)?.[1] || "").padEnd(6, "0").slice(0, 6);
  return `${new Date(epoch).toISOString().slice(0, 19)}.${fraction}Z`;
}

async function crmNoteFingerprint(row: Record<string, any>) {
  const payload = JSON.stringify(canonicalCrmEvidenceValue({
    id: String(row.id || ""), data: row.data, updated_at: canonicalCrmNoteUpdatedAt(row.updated_at),
  }));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readCrmFinancialNoteSnapshot(id: string) {
  const response = await supabaseFetch(`/rest/v1/bormex_notes?select=id,data,updated_at&id=eq.${encodeURIComponent(id)}&limit=1`);
  const rows = await response.json();
  if (!response.ok || !Array.isArray(rows) || rows.length !== 1 || String(rows[0]?.id || "") !== id) return null;
  return rows[0];
}

async function evaluateCrmSaleEvidence(sale: Record<string, any>, settings: Record<string, any>) {
  const fail = (reason: string) => ({ ok: false, reason, eventTime: 0 });
  const id = String(sale.id || "");
  const phone = normalizePhone(sale.phone || "");
  const adId = normalizeAdId(sale.adId || "");
  const amountCents = crmMoneyCents(sale.amount);
  if (!id || !phone || !adId || amountCents === null || amountCents <= 0) return fail("invalid_confirmed_sale");
  const record = settings[`${META_SALE_EVIDENCE_PREFIX}${id}`];
  if (!record || record.version !== 1 || record.status !== "verified" || record.source !== "crm") {
    return fail("crm_note_and_payment_proof_not_certified");
  }
  if (String(record.saleId || "") !== id || normalizePhone(record.phone || "") !== phone || normalizeAdId(record.adId || "") !== adId) {
    return fail("crm_evidence_identity_mismatch");
  }
  if (record.firstPurchase !== true) return fail("not_certified_first_purchase");
  if (record.scope !== "active_ads_since_first_delivery") return fail("crm_evidence_scope_not_certified");
  const policy = settings[META_SALES_SIGNAL_POLICY_SETTING];
  const expectedAccountId = String(metaAdAccountId() || "").replace(/^act_/, "");
  if (!policy || policy.version !== 1 || policy.source !== "crm" ||
      String(policy.accountId || "").replace(/^act_/, "") !== expectedAccountId ||
      !Array.isArray(policy.activeAdIds) || !policy.activeAdIds.includes(adId)) {
    return fail("ad_signal_scope_requires_refresh");
  }
  const firstDeliveryDate = String(policy.firstDeliveryDates?.[adId] || "");
  const saleDate = String(sale.date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDeliveryDate)) return fail("ad_first_delivery_not_verified");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate) || saleDate < firstDeliveryDate) return fail("sale_before_ad_first_delivery");
  if (!/^[a-f0-9]{64}$/.test(String(record.saleFingerprint || "")) || record.saleFingerprint !== await crmSaleFingerprint(sale)) {
    return fail("crm_sale_changed_since_verification");
  }
  const note = record.note || {};
  const payment = record.payment || {};
  if (!String(note.evidenceRef || "").trim() || note.latestForOrder !== true || !Number.isFinite(Date.parse(String(note.sentAt || "")))) {
    return fail("latest_sent_crm_note_not_certified");
  }
  if (!String(payment.evidenceRef || "").trim() || payment.verified !== true || payment.isDepositOrPaymentProof !== true ||
      !Number.isFinite(Date.parse(String(payment.receivedAt || "")))) {
    return fail("crm_deposit_payment_proof_not_certified");
  }
  if (payment.amount !== undefined && payment.amount !== null) {
    const paymentCents = crmMoneyCents(payment.amount);
    if (paymentCents === null || paymentCents <= 0) return fail("crm_payment_proof_amount_invalid");
  }
  const totalCents = crmMoneyCents(note.total);
  const ivaCents = crmMoneyCents(note.iva);
  if (!["crm_note_explicit", "certified_crm_financial"].includes(String(note.ivaBasis || "")) ||
      totalCents === null || ivaCents === null || ivaCents > totalCents) return fail("crm_note_net_value_not_certified");
  if (amountCents !== totalCents - ivaCents) return fail("crm_sale_amount_differs_from_note_net_total");
  if (note.crmNoteId || String(note.evidenceRef || "").includes("bormex_notes")) {
    const noteId = String(note.crmNoteId || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(noteId) ||
        !/^[a-f0-9]{64}$/.test(String(note.crmNoteFingerprint || ""))) return fail("crm_external_note_snapshot_not_certified");
    let row;
    try { row = await readCrmFinancialNoteSnapshot(noteId); }
    catch { return fail("crm_external_note_snapshot_unavailable"); }
    if (!row || !row.data || !canonicalCrmNoteUpdatedAt(row.updated_at)) return fail("crm_external_note_snapshot_unavailable");
    if (note.crmNoteFingerprint !== await crmNoteFingerprint(row)) return fail("crm_external_note_changed_since_verification");
    if (normalizePhone(row.data.clienteTelefono || "") !== phone ||
        (sale.sourceFolio && String(row.data.folio || "") !== String(sale.sourceFolio))) return fail("crm_external_note_identity_mismatch");
    if (crmMoneyCents(row.data.total) !== totalCents || crmMoneyCents(row.data.iva) !== ivaCents) {
      return fail("crm_external_note_financials_mismatch");
    }
  }
  const confirmedAt = Date.parse(String(record.confirmedAt || ""));
  const verifiedAt = Date.parse(String(record.verifiedAt || ""));
  const noteSentAt = Date.parse(String(note.sentAt || ""));
  const paymentReceivedAt = Date.parse(String(payment.receivedAt || ""));
  if (![confirmedAt, verifiedAt, noteSentAt, paymentReceivedAt].every((at) => Number.isFinite(at) && at > 0 && at <= Date.now())) {
    return fail("crm_purchase_timestamp_not_certified");
  }
  // Later note revisions may change the final value but cannot rejuvenate the first purchase.
  const saleConfirmedAtText = String(sale.confirmedAt || "");
  if (saleConfirmedAtText && (!Number.isFinite(Date.parse(saleConfirmedAtText)) || Date.parse(saleConfirmedAtText) !== confirmedAt)) {
    return fail("crm_purchase_timestamp_differs_from_sale");
  }
  const confirmedDateCDMX = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(confirmedAt));
  if (confirmedDateCDMX !== saleDate) return fail("crm_purchase_date_differs_from_sale");
  return { ok: true, reason: "verified_crm_first_purchase", eventTime: Math.floor(confirmedAt / 1000) };
}

async function verifiedCrmSales(sales: any[], settings: Record<string, any>) {
  const results = await Promise.all(sales.map(async (sale: any) => ({ sale, verification: await evaluateCrmSaleEvidence(sale, settings) })));
  const verified = results.filter(({ verification }) => verification.ok)
    .sort((a, b) => a.verification.eventTime - b.verification.eventTime || String(a.sale.id).localeCompare(String(b.sale.id)));
  // A certificate must assert first purchase. Keep one canonical first purchase per buyer even if two certificates were mistakenly supplied.
  const phones = new Set<string>();
  return verified.filter(({ sale }) => {
    const phone = normalizePhone(sale.phone || "");
    if (phones.has(phone)) return false;
    phones.add(phone);
    return true;
  });
}

async function ingestCrmSaleEvidence(body: any) {
  if (!Array.isArray(body.records) || body.records.length < 1 || body.records.length > 500) {
    return { ok: false, reason: "evidence_records_required_max_500" };
  }
  const ids = body.records.map((record: any) => String(record?.saleId || ""));
  if (new Set(ids).size !== ids.length) return { ok: false, reason: "duplicate_evidence_sale_ids" };
  const [sales, settings] = await Promise.all([readCollection("sales"), readSettings()]);
  const byId = new Map(sales.map((sale: any) => [String(sale.id || ""), sale]));
  const staged = { ...settings };
  const errors = [];
  for (const record of body.records) {
    const id = String(record.saleId || "");
    const sale = byId.get(id);
    if (!sale) { errors.push({ saleId: id, reason: "crm_sale_not_found" }); continue; }
    staged[`${META_SALE_EVIDENCE_PREFIX}${id}`] = record;
    const verification = await evaluateCrmSaleEvidence(sale, staged);
    if (!verification.ok) errors.push({ saleId: id, reason: verification.reason });
  }
  if (errors.length) return { ok: false, reason: "crm_evidence_rejected", errors, inserted: 0 };
  // This endpoint stores certification only. It cannot contact customers or trigger Meta uploads/events.
  for (const record of body.records) await setSetting(`${META_SALE_EVIDENCE_PREFIX}${String(record.saleId)}`, record);
  return { ok: true, verified: body.records.length, metaEventsSent: 0, at: new Date().toISOString() };
}

async function syncBuyerAudience(options: { force?: boolean } = {}) {
  const tokenCandidates = metaAudienceAccessTokens();
  const accountId = metaAdAccountId();
  if (!tokenCandidates.length || !accountId) {
    return { ok: false, skipped: true, reason: "missing_meta_ads_config" };
  }

  try {
    const [sales, settings] = await Promise.all([readCollection("sales"), readSettings()]);
    const verified = await verifiedCrmSales(sales, settings);
    const phones = uniqueBuyerPhones(verified.map(({ sale }) => sale));
    const hashes = await Promise.all(phones.map((phone) => sha256Hex(phone)));
    const fingerprint = await sha256Hex([...hashes].sort().join("|"));
    const previous = (settings[META_BUYER_SYNC_SETTING] || {}) as Record<string, any>;
    const storedAudience = (settings[META_BUYER_AUDIENCE_SETTING] || {}) as Record<string, any>;


    const tokenErrors = [];
    for (const candidate of tokenCandidates) {
      try {
        const audience = await ensureMetaBuyerAudience(candidate.token, accountId, storedAudience);
        if (!options.force && previous.audienceId === String(audience.id) && previous.sourceMode === "customer_list" && previous.fingerprint === fingerprint) {
          return {
            ok: true,
            skipped: true,
            reason: "audience_unchanged",
            audienceId: String(storedAudience.id),
            audienceName: META_BUYER_AUDIENCE_NAME,
            buyerCount: phones.length,
            fingerprint,
          };
        }

        const sourceMode = "customer_list";
        const previousHashes = previous.audienceId === String(audience.id) && Array.isArray(previous.uploadedHashes)
          ? [...new Set([...previous.uploadedHashes.map(String), ...(Array.isArray(previous.pendingRemovalHashes) ? previous.pendingRemovalHashes.map(String) : [])])] : [];
        const removals = previousHashes.filter((hash: string) => !hashes.includes(hash));
        for (const batch of chunk(removals, 500)) {
          if (!batch.length) continue;
          const removal = await graphFormRequest(`/${audience.id}/users`, candidate.token, "DELETE", {
            payload: JSON.stringify({ schema: "PHONE_SHA256", is_raw: false, data: batch }),
          });
          const removedCount = Number(removal.num_received);
          if (!Number.isFinite(removedCount) || removedCount !== batch.length) {
            throw new Error("Meta no confirmo recepcion de todas las bajas de audiencia");
          }
        }
        await setSetting(META_BUYER_SYNC_SETTING, {
          ...previous, status: "uploading", audienceId: String(audience.id), sourceMode,
          fingerprint: "", uploadedHashes: [...new Set([...previousHashes, ...hashes])],
          updatedAt: new Date().toISOString(),
        });
        const batches = chunk(hashes, 500);
        let received = 0;
        for (const batch of batches) {
          if (!batch.length) continue;
          const result = await graphFormRequest(`/${audience.id}/users`, candidate.token, "POST", {
            payload: JSON.stringify({ schema: "PHONE_SHA256", is_raw: false, data: batch }),
          });
          const count = Number(result.num_received);
          if (!Number.isFinite(count) || count !== batch.length) throw new Error("Meta no confirmo recepcion de todos los registros de audiencia");
          received += count;
        }

        const at = new Date().toISOString();
        const audienceSetting = {
          id: String(audience.id),
          name: META_BUYER_AUDIENCE_NAME,
          accountId,
          tokenSource: candidate.source,
          sourceMode,
          createdAt: String(storedAudience.createdAt || audience.time_created || at),
          verifiedAt: at,
        };
        const syncSetting = {
          status: "synced",
          audienceId: String(audience.id),
          tokenSource: candidate.source,
          sourceMode,
          fingerprint,
          buyerCount: phones.length,
          verifiedCrmSales: verified.length,
          totalCrmRows: sales.length,
          recordsReceived: received,
          matchCountConfirmed: false,
          batches: batches.length,
          uploadedHashes: hashes,
          pendingRemovalHashes: [],
          removedHashes: removals.length,
          syncedAt: at,
        };
        await Promise.all([
          setSetting(META_BUYER_AUDIENCE_SETTING, audienceSetting),
          setSetting(META_BUYER_SYNC_SETTING, syncSetting),
        ]);
        return {
          ok: true,
          audienceId: String(audience.id),
          audienceName: META_BUYER_AUDIENCE_NAME,
          tokenSource: candidate.source,
          sourceMode,
          buyerCount: phones.length,
          recordsReceived: received,
          batches: batches.length,
          fingerprint,
          syncedAt: at,
        };
      } catch (error) {
        tokenErrors.push(`${candidate.source}: ${error instanceof Error ? error.message : "error desconocido"}`);
      }
    }
    throw new Error(tokenErrors.join(" | "));
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo sincronizar el publico";
    console.error("Meta buyer audience error", message);
    try {
      const persisted = (await readSettings())[META_BUYER_SYNC_SETTING] || {};
      await setSetting(META_BUYER_SYNC_SETTING, {
        ...persisted,
        status: "failed",
        fingerprint: "",
        error: message,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // The sale must remain saved even if both Meta and the settings write fail.
    }
    return { ok: false, skipped: true,
      reason: message.includes("customer_list_not_configured") ? "customer_list_not_configured" : "customer_list_sync_failed",
      error: message };
  }
}

async function ensureMetaBuyerAudience(token: string, accountId: string, stored: Record<string, any>) {
  if (!/^[1-9]\d*$/.test(String(stored.id || "")) || stored.sourceMode !== "customer_list") {
    throw new Error("customer_list_not_configured: legacy Purchase-rule audience is not historical CRM coverage");
  }
  const audience = await graphRequest(`/${stored.id}`, token, "GET", { fields: "id,name,subtype,account_id,time_created" });
  if (String(audience?.subtype || "").toUpperCase() !== "CUSTOM") {
    throw new Error("CRM customer-list audience must have CUSTOM subtype; no WEBSITE fallback");
  }
  if (String(audience?.account_id || "").replace(/^act_/, "") !== String(accountId).replace(/^act_/, "")) {
    throw new Error("CRM customer-list audience belongs to another ad account");
  }
  return { ...audience, sourceMode: "customer_list" };
}

async function listMetaBuyerAudiences(token: string, accountId: string) {
  const payload = await graphRequest(`/${accountId}/customaudiences`, token, "GET", {
    fields: "id,name,subtype,delivery_status,operation_status,approximate_count_lower_bound,approximate_count_upper_bound,time_created,time_updated",
    limit: "500",
  });
  return Array.isArray(payload.data) ? payload.data : [];
}

async function getMetaBuyerStatus() {
  const [sales, settings] = await Promise.all([readCollection("sales"), readSettings()]);
  const audienceSetting = (settings[META_BUYER_AUDIENCE_SETTING] || {}) as Record<string, any>;
  const syncSetting = (settings[META_BUYER_SYNC_SETTING] || {}) as Record<string, any>;
  const verified = await verifiedCrmSales(sales, settings);
  const counts: Record<string, number> = {};
  for (const sale of sales) {
    const verification = await evaluateCrmSaleEvidence(sale, settings);
    if (!verification.ok) counts[verification.reason] = (counts[verification.reason] || 0) + 1;
  }
  const individuallyVerifiedCount = sales.length - Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (individuallyVerifiedCount > verified.length) counts.duplicate_certified_first_purchase = individuallyVerifiedCount - verified.length;
  const purchaseRows = Object.entries(settings)
    .filter(([key]) => key.startsWith(META_PURCHASE_SETTING_PREFIX))
    .map(([, value]) => value as Record<string, any>);
  const token = metaAdsAccessToken();
  const accountId = metaAdAccountId();
  let meta: any = null;
  let audienceError = "";
  if (audienceSetting.id && token && accountId) {
    try { meta = await ensureMetaBuyerAudience(token, accountId, audienceSetting); }
    catch (error) { audienceError = error instanceof Error ? error.message : "No se pudo consultar Meta"; }
  }
  const now = Math.floor(Date.now() / 1000);
  const eligible = verified.filter(({ sale, verification }) => {
    const id = String(sale.id || "");
    return verification.eventTime >= now - META_PURCHASE_MAX_AGE_SECONDS &&
      (settings[`${META_PURCHASE_SETTING_PREFIX}${id}`] as any)?.status !== "sent" &&
      !settings[`metaPurchaseClaim:${id}`] && Boolean(String(sale.ctwaClid || "").trim());
  });
  const policy = settings[META_SALES_SIGNAL_POLICY_SETTING] || {};
  return {
    ok: !audienceError,
    signalPolicy: {
      source: "crm", scope: "active_ads_since_first_delivery", activeAdIds: policy.activeAdIds || [],
      firstDeliveryDates: policy.firstDeliveryDates || {}, updatedAt: policy.updatedAt || "",
    },
    audience: {
      configuredId: String(audienceSetting.id || ""), name: META_BUYER_AUDIENCE_NAME,
      configured: Boolean(audienceSetting.id && audienceSetting.sourceMode === "customer_list"),
      configurationReason: audienceSetting.id ? "" : "customer_list_not_configured",
      sourceMode: "customer_list", buyerCount: uniqueBuyerPhones(verified.map(({ sale }) => sale)).length,
      totalCrmRows: sales.length, verifiedCrmSales: verified.length, exclusions: counts,
      sync: syncSetting, meta, error: audienceError, matchCountConfirmed: false,
      legacyAudience: {
        id: String(settings.metaBuyerAudience?.id || ""),
        sourceMode: String(settings.metaBuyerAudience?.sourceMode || ""),
        historicalCrmUploadConfirmed: false,
      },
    },
    purchases: {
      totalSales: sales.length, verifiedCrmSales: verified.length,
      sent: purchaseRows.filter((row) => row.status === "sent").length,
      pending: purchaseRows.filter((row) => row.status === "pending").length,
      failed: purchaseRows.filter((row) => row.status === "failed").length,
      eligibleUnsent: eligible.length,
      verifiedHistoricalOutsideMetaWindow: verified.filter(({ verification }) => verification.eventTime < now - META_PURCHASE_MAX_AGE_SECONDS).length,
      exclusions: counts,
    },
    at: new Date().toISOString(),
  };
}

async function removeBuyerFromAudienceIfUnused(phoneValue: string) {
  const phone = normalizePhone(phoneValue);
  if (!phone) return { ok: true, skipped: true, reason: "missing_phone" };
  const [sales, settings] = await Promise.all([readCollection("sales"), readSettings()]);
  const verified = await verifiedCrmSales(sales, settings);
  if (verified.some(({ sale }) => normalizePhone(sale.phone || "") === phone)) {
    return { ok: true, skipped: true, reason: "buyer_has_other_sales" };
  }
  const audience = (settings[META_BUYER_AUDIENCE_SETTING] || {}) as Record<string, any>;
  const token = metaAdsAccessToken();
  if (!audience.id || !token) return { ok: true, skipped: true, reason: "audience_not_configured" };
  if (audience.sourceMode !== "customer_list") {
    return { ok: true, skipped: true, reason: "verified_customer_list_not_configured" };
  }
  try {
    await ensureMetaBuyerAudience(token, metaAdAccountId(), audience);
    const hash = await sha256Hex(phone);
    const result = await graphFormRequest(`/${audience.id}/users`, token, "DELETE", {
      payload: JSON.stringify({ schema: "PHONE_SHA256", is_raw: false, data: [hash] }),
    });
    const removedCount = Number(result.num_received);
    if (!Number.isFinite(removedCount) || removedCount !== 1) {
      throw new Error("Meta no confirmo recepcion de la baja del comprador");
    }
    await setSetting(META_BUYER_SYNC_SETTING, {
      ...(settings[META_BUYER_SYNC_SETTING] as Record<string, any> || {}),
      fingerprint: "",
      buyerCount: uniqueBuyerPhones(verified.map(({ sale }) => sale)).length,
      lastRemovalAt: new Date().toISOString(),
    });
    return { ok: true, removed: removedCount, audienceId: String(audience.id) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo retirar el comprador";
    console.error("Meta buyer removal error", message);
    try {
      const previous = (settings[META_BUYER_SYNC_SETTING] || {}) as Record<string, any>;
      const hash = await sha256Hex(phone);
      await setSetting(META_BUYER_SYNC_SETTING, {
        ...previous, status: "removal_pending", fingerprint: "",
        pendingRemovalHashes: [...new Set([...(Array.isArray(previous.pendingRemovalHashes) ? previous.pendingRemovalHashes : []), hash])],
        error: message, updatedAt: new Date().toISOString(),
      });
    } catch { /* Retain previous acknowledged membership if status persistence also fails. */ }
    return { ok: false, reason: "customer_list_removal_pending", error: message };
  }
}

function uniqueBuyerPhones(sales: any[]) {
  return [...new Set(
    sales
      .filter((sale: any) => Number(sale.amount || 0) > 0)
      .map((sale: any) => normalizePhone(sale.phone || ""))
      .filter(Boolean),
  )].sort();
}

function chunk<T>(values: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function isContactIdentifier(name: unknown, identifier: unknown) {
  const text = String(name || "").trim();
  return !text || text === String(identifier || "") || /^\+?[\d\s()-]+$/.test(text);
}

function getWhatsAppContactSyncItems(value: any) {
  const flattened = [value.contacts, value.contact, value.smb_app_state_sync?.contacts,
    value.smb_app_state_sync?.data?.contacts, value.smb_app_state_sync?.payload?.contacts]
    .flatMap(candidate => Array.isArray(candidate) ? candidate : candidate && typeof candidate === "object" ? [candidate] : []);
  const stateItems = [value.state_sync, value.smb_app_state_sync?.state_sync].flatMap(items => Array.isArray(items) ? items : []);
  for (const item of stateItems) {
    if (String(item?.type || "").toLowerCase() !== "contact" || !item.contact) continue;
    flattened.push({ ...item.contact, action: item.action || item.contact.action, timestamp: item.metadata?.timestamp || item.timestamp || item.contact.timestamp });
  }
  return flattened.filter(contact => contact && typeof contact === "object" &&
    Boolean(contact.wa_id || contact.phone_number || contact.contact_phone_number || contact.CONTACT_PHONE_NUMBER || contact.phone || contact.number));
}

function getWhatsAppMessageItems(value: any) {
  const candidates = [
    value.messages,
    value.message_echoes,
    value.smb_message_echoes,
    value.echoes,
    value.history?.messages,
    value.history?.data?.messages,
    value.history?.payload?.messages,
    value.history,
  ];
  const direct = candidates.flatMap((candidate) => {
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === "object") return [candidate];
    return [];
  }).filter(looksLikeWhatsAppMessage);
  if (direct.length) return direct;
  return collectNestedWhatsAppMessages(value);
}

function collectNestedWhatsAppMessages(root: any) {
  const found = new Map<string, any>();
  const visit = (node: any, depth = 0) => {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node !== "object") return;
    if (looksLikeWhatsAppMessage(node)) {
      found.set(String(node.id || `${node.from || ""}_${node.to || ""}_${node.timestamp || crypto.randomUUID()}`), node);
    }
    if (isWhatsAppRevoke(node) || isWhatsAppSystemEvent(node)) return;
    for (const value of Object.values(node)) visit(value, depth + 1);
  };
  visit(root);
  return [...found.values()];
}

// WhatsApp can send account notices in the messages array. Inspect the
// envelope type only. Text that a customer typed (even "[system]") is content.
function isWhatsAppSystemEvent(value: any) {
  const type = String(value?.type || "").toLowerCase();
  return type === "system" || type === "status";
}

function looksLikeWhatsAppMessage(value: any) {
  if (!value || typeof value !== "object") return false;
  if (isWhatsAppSystemEvent(value)) return false;
  const hasSenderOrRecipient = Boolean(value.from || value.to || value.recipient_id || value.sender || value.recipient);
  const hasMessageShape = Boolean(
    value.text ||
      value.button ||
      value.interactive ||
      value.image ||
      value.video ||
      value.audio ||
      value.document ||
      value.sticker ||
      value.reaction ||
      value.type,
  );
  return hasSenderOrRecipient && hasMessageShape;
}

function isWhatsAppEcho(message: any, field: string, fromPhone: string, businessPhone: string) {
  const normalizedField = field.toLowerCase();
  return Boolean(
    normalizedField.includes("echo") ||
      message.from_me === true ||
      message.fromMe === true ||
      message.echo === true ||
      message.direction === "outbound" ||
      (businessPhone && fromPhone && businessPhone === fromPhone),
  );
}

function extractMetaMessagingEvents(payload: any) {
  const reactionEvents: ReactionEvent[] = [];
  const symbols: Record<string, string> = { like: "👍", love: "❤️", haha: "😂", laugh: "😂", wow: "😮",
    sad: "😢", angry: "😡", dislike: "👎", other: "" };
  const conversations = [];
  const messages = [];
  for (const entry of payload.entry || []) {
    for (const event of entry.messaging || []) {
      const channel = getMetaMessagingChannel(payload, entry, event);
      const businessAccountId = channel === "instagram" ? instagramAccountId() : messengerPageId();
      if (!businessAccountId || String(entry.id || "") !== businessAccountId) continue;
      const sender = String(event.sender?.id || "");
      const recipient = String(event.recipient?.id || "");
      if (!sender || (!event.message && !event.postback && !event.referral && !event.reaction)) continue;
      const isEcho = isMetaMessageEcho(entry, event, channel);
      const contactId = isEcho ? recipient : sender;
      if (!contactId) continue;
      const conversationId = `${channel}_${contactId}`;
      if (event.reaction) {
        const { mid, action, reaction } = event.reaction;
        const emoji = action === "unreact" ? "" : event.reaction.emoji || symbols[reaction];
        const when = new Date(Number(event.timestamp));
        if ((isEcho ? sender : recipient) === businessAccountId && validActionId(mid) && validActionId(contactId) &&
            (action === "unreact" || (action === "react" && emoji)) && validReaction(emoji) &&
            Number.isFinite(when.getTime()) && when.getTime() > 0) {
          reactionEvents.push({ eventId: [channel, mid, sender, event.timestamp, emoji].join(":"),
            targetId: mid, conversationId, actor: isEcho ? "outbound" : "inbound", emoji, at: when.toISOString() });
        }
        continue;
      }
      const textBody = extractMetaMessageText(event);
      const at = event.timestamp ? new Date(event.timestamp).toISOString() : new Date().toISOString();
      const referral = event.referral || event.message?.referral || event.postback?.referral || {};
      const attribution = normalizeReferralAttribution(referral, `${channel}_referral`);
      const avatarUrl = extractMetaAvatarUrl(event, entry);
      conversations.push({
        id: conversationId,
        channel,
        contactId,
        businessAccountId,
        phone: "",
        name: contactId,
        avatarUrl,
        lastMessage: textBody,
        lastAt: at,
        unread: isEcho ? 0 : 1,
        unreadDelta: isEcho ? 0 : 1,
        unreadReset: isEcho,
        ...attribution,
      });
      messages.push({
        id: event.message?.mid || event.postback?.mid || crypto.randomUUID(),
        ...(validActionId(event.message?.reply_to?.mid) ? { replyToId: event.message.reply_to.mid } : {}),
        conversationId,
        channel,
        direction: isEcho ? "outbound" : "inbound",
        from: sender,
        to: recipient,
        text: textBody,
        at,
        status: isEcho ? "sent" : "received",
        attachments: extractMetaMessageAttachments(event.message || {}),
        referral: event.referral || event.message?.referral || null,
        ...attribution,
      });
    }
  }
  return { conversations, messages, reactionEvents };
}

function getMetaMessagingChannel(payload: any, entry: any, event: any) {
  const object = String(payload.object || "").toLowerCase();
  if (object.includes("instagram")) return "instagram";
  if (event.message?.is_echo && instagramAccountId() && String(event.sender?.id || "") === instagramAccountId()) return "instagram";
  if (instagramAccountId() && String(entry.id || "") === instagramAccountId()) return "instagram";
  return "messenger";
}

function isMetaMessageEcho(entry: any, event: any, channel: string) {
  const sender = String(event.sender?.id || "");
  const recipient = String(event.recipient?.id || "");
  const businessId = channel === "instagram" ? instagramAccountId() : messengerPageId();
  return Boolean(
    event.message?.is_echo === true ||
      (businessId && sender === businessId) ||
      (entry.id && sender === String(entry.id) && recipient),
  );
}

function extractMetaMessageText(event: any) {
  if (event.message?.text) return event.message.text;
  if (event.postback?.title) return event.postback.title;
  if (event.postback?.payload) return event.postback.payload;
  if (event.message?.quick_reply?.payload) return event.message.quick_reply.payload;
  if (event.message?.attachments?.length) return `[${event.message.attachments.map((item: any) => item.type || "archivo").join(", ")}]`;
  return "[mensaje sin texto]";
}

function extractMetaMessageAttachments(message: any) {
  const attachments = Array.isArray(message.attachments) ? message.attachments : message.attachments?.data || [];
  return attachments.map((attachment: any) => ({
    type: attachment.type || (attachment.image_data ? "image" : attachment.video_data ? "video" : inferMediaType(attachment.mime_type || attachment.name) || "document"),
    url: attachment.payload?.url || attachment.image_data?.url || attachment.video_data?.url || attachment.file_url || attachment.url || "",
    id: String(attachment.id || attachment.payload?.attachment_id || ""),
    mimeType: attachment.mime_type || "",
    filename: attachment.name || "",
    title: attachment.title || "",
  }));
}

async function enrichMetaConversationProfiles(conversations: Array<Record<string, any>>) {
  const targets = new Map<string, Record<string, any>>();
  for (const conversation of conversations) {
    if (!conversation.contactId || conversation.avatarUrl) continue;
    targets.set(`${conversation.channel}:${conversation.contactId}`, conversation);
  }
  for (const conversation of [...targets.values()].slice(0, 12)) {
    try {
      const profile = await fetchMetaMessagingProfile(String(conversation.channel || ""), String(conversation.contactId || ""));
      if (!profile) continue;
      for (const item of conversations) {
        if (item.channel !== conversation.channel || item.contactId !== conversation.contactId) continue;
        if (profile.avatarUrl) item.avatarUrl = profile.avatarUrl;
        if (profile.name && item.name === item.contactId) item.name = profile.name;
      }
    } catch {
      // Webhook delivery should keep working even when Meta withholds profile details.
    }
  }
}

const avatarHeaders = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
function parseAvatarData(value: unknown) {
  if (value === "") return "";
  const invalid = () => new HttpError(400, "Selecciona una foto JPEG de hasta 64 KB.");
  const prefix = "data:image/jpeg;base64,";
  if (typeof value !== "string" || !value.startsWith(prefix) || value.length > prefix.length + 87384) throw invalid();
  const encoded = value.slice(prefix.length);
  let bytes: string;
  try { bytes = atob(encoded); } catch { throw invalid(); }
  if (bytes.length > 65536 || !bytes.startsWith("\xff\xd8\xff") || !bytes.endsWith("\xff\xd9") || btoa(bytes) !== encoded) throw invalid();
  // The CRM canvas sends a small JPEG. Bound the decoded dimensions too.
  const word = (offset: number) => bytes.charCodeAt(offset) * 256 + bytes.charCodeAt(offset+1);
  for (let i=2; i+4<bytes.length && bytes.charCodeAt(i)===255;) {
    const marker = bytes.charCodeAt(i+1);
    const size = word(i+2);
    if (size < 2 || i+2+size > bytes.length || marker === 0xda) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      const w = word(i+7), h = word(i+5);
      if (size >= 11 && w > 0 && h > 0 && w <= 512 && h <= 512) return encoded;
      break;
    }
    i += 2 + size;
  }
  throw invalid();
}

async function changeAvatar(id: string, body: any) {
  if (typeof body?.previous !== "string" || body.previous.length > 100) throw new HttpError(400, "Actualiza la foto antes de guardar.");
  const response = await supabaseFetch("/rest/v1/rpc/bormex_set_avatar", {
    method: "POST", body: JSON.stringify({ p_id:id, p_previous:body.previous, p_base64:parseAvatarData(body.dataUrl) }),
  });
  if (!response.ok) throw new HttpError(503, "No se pudo guardar la foto.");
  const result = await response.json();
  if (result?.missing) throw new HttpError(404, "No se encontró la conversación.");
  if (result?.conflict) throw new HttpError(409, "Otro equipo modificó la foto. Actualiza el contacto.");
  return json(result);
}

async function readAvatar(version: string) {
  const response = await supabaseFetch("/rest/v1/rpc/bormex_avatar", {
    method: "POST", body: JSON.stringify({ p_version:version }),
  });
  if (!response.ok) throw new HttpError(503, "No se pudo consultar la foto.");
  const data = await response.json();
  if (!data) throw new HttpError(404, "Esta foto ya no está disponible.");
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  return cors(new Response(bytes, { headers: { ...avatarHeaders, "content-type":"image/jpeg" } }));
}

async function readSocialAvatar(id: string) {
  // Keep provider payloads and customer identifiers out of diagnostics.
  let phase = "contact";
  const unavailable = (reason = phase) => cors(new Response(null, {
    status:204, headers:{ ...avatarHeaders, "x-avatar-result": reason },
  }));
  const chat = await readItemById("conversations", id);
  if (!chat || !["messenger","instagram"].includes(chat.channel) || !/^\d{1,30}$/.test(chat.contactId)) return unavailable();
  try {
    let url = "";
    if (chat.channel === "messenger") {
      // Request the picture by Page-scoped ID with the same Page account.
      // Unlike the name fields, this edge can return a photo independently.
      phase = "picture";
      const target = await socialTarget("messenger");
      const pic = await socialGraph(target, `/${chat.contactId}/picture?redirect=false&width=160&height=160`).catch(() => null);
      if (pic?.data?.is_silhouette) return unavailable("silhouette");
      if (safeMetaMediaUrl(pic?.data?.url)) url = pic.data.url;
      phase = pic?.data?.url ? "picture-host" : "profile";
    }
    if (!url) url = (await fetchMetaMessagingProfile(chat.channel, chat.contactId))?.avatarUrl || "";
    if (!url) return unavailable("no-photo");
    if (!safeMetaMediaUrl(url)) return unavailable("profile-host");
    phase = "download";
    const options = { redirect: "manual" as const, signal: AbortSignal.timeout(10000) };
    let photo = await fetch(url, options);
    for (let hop = 0; hop < 2 && photo.status >= 300 && photo.status < 400; hop++) {
      const next = photo.headers.get("location") || "";
      await photo.body?.cancel();
      if (!safeMetaMediaUrl(next)) return unavailable("redirect");
      photo = await fetch(next, options);
    }
    const mime = (photo.headers.get("content-type") || "").split(";")[0].trim();
    if (!photo.ok || !photo.body || !["image/jpeg","image/png","image/webp"].includes(mime)
        || Number(photo.headers.get("content-length")) > 5 * 1024 * 1024) {
      await photo.body?.cancel();
      return unavailable("image-" + photo.status);
    }
    return cors(new Response(photo.body,{headers:{ ...avatarHeaders,"content-type":mime }}));
  } catch (error) {
    // Meta can withhold a private or expired profile without affecting the chat.
    const code = error instanceof HttpError && error.message.match(/\bcode (\d{1,6})\b/);
    return unavailable(code ? phase+"-"+code[1] : phase);
  }
}

async function fetchMetaMessagingProfile(channel: string, contactId: string) {
  if (!/^\d{1,30}$/.test(contactId)) return null;
  const target = await socialTarget(channel);
  const fields = channel === "instagram" ? "name,username,profile_pic" : "first_name,last_name,profile_pic";
  const payload = await socialGraph(target, `/${contactId}?fields=${fields}`);
  const name = [payload.first_name, payload.last_name].filter(Boolean).join(" ") || payload.name || payload.username || "";
  const avatarUrl = extractFirstHttpUrl(payload.profile_pic, payload.picture?.data?.url, payload.picture);
  return { name: String(name || ""), avatarUrl };
}

function extractMetaAvatarUrl(event: any, entry: any) {
  return extractFirstHttpUrl(
    event.sender?.profile_pic,
    event.sender?.profile_pic_url,
    event.sender?.picture?.data?.url,
    event.sender?.picture,
    event.profile_pic,
    event.profile_pic_url,
    entry.profile_pic,
    entry.profile_pic_url,
  );
}

// A contact identity must match the other end of this chat. Never infer a
// photo from the sender of an outbound echo, a business profile or an ad.
function whatsAppProfilePhone(value: unknown) {
  const phone = String(value ?? "").trim();
  if (!/^\+?[\d() .-]+$/.test(phone)) return "";
  return normalizeWhatsAppEventPhone(phone);
}

// Standard WhatsApp contacts usually provide only a name and identifier.
// Use an explicit profile photo only if the signed account supplies one.
function whatsAppProfilePhoto(contact: any, at: string, trusted: boolean) {
  if (!trusted) return {};
  for (const profile of [contact?.profile, contact]) {
    if (!profile || profile.is_silhouette) continue;
    for (const candidate of [
      profile.profile_picture_url, profile.profile_pic_url, profile.profile_pic,
      profile.picture, profile.avatar, profile.avatar_url, profile.avatarUrl, profile.photo,
    ]) {
      if (!candidate || candidate.is_silhouette || candidate.data?.is_silhouette) continue;
      const raw = candidate.data?.url || candidate.url || candidate;
      if (typeof raw !== "string" || raw.length > 4096) continue;
      try {
        const photo = new URL(raw);
        if (photo.protocol !== "https:" || photo.username || photo.password || photo.port) continue;
        if (!/(^|\.)(whatsapp\.net|fbcdn\.net|fbsbx\.com)$/.test(photo.hostname)) continue;
        if ([...photo.searchParams.keys()].some(k => /^(access_token|media_token|appsecret_proof)$/i.test(k))) continue;
        return { avatarUrl: photo.href, whatsappAvatarAt: at };
      } catch { /* Ignore malformed profile fields without dropping the message. */ }
    }
  }
  return {};
}

function extractFirstHttpUrl(...values: unknown[]) {
  for (const value of values) {
    const text = String(value || "").trim();
    if (/^https?:\/\//i.test(text)) return text;
  }
  return "";
}

function normalizeSale(body: any) {
  const products = Array.isArray(body.products)
    ? body.products.map((product: unknown) => String(product).trim()).filter(Boolean)
    : String(body.product || "").split(/[|,]/).map((product) => product.trim()).filter(Boolean);
  return {
    id: String(body.id || crypto.randomUUID()),
    phone: normalizePhone(body.phone || ""),
    products,
    product: products.join(", "),
    amount: Number(body.amount || 0),
    date: String(body.date || new Date().toISOString().slice(0, 10)),
    adId: normalizeAdId(body.adId || body.ad_id || body.metaAdId || ""),
    ad: String(body.ad || ""),
    adset: String(body.adset || ""),
    campaign: String(body.campaign || ""),
    campaignId: String(body.campaignId || ""),
    ctwaClid: String(body.ctwaClid || body.ctwa_clid || ""),
    sourceUrl: String(body.sourceUrl || body.source_url || ""),
    attributionSource: String(body.attributionSource || ""),
    sourceConversationId: String(body.sourceConversationId || ""),
    confirmedAt: String(body.confirmedAt || body.confirmed_at || ""),
  };
}

async function enrichSaleAttribution(sale: Record<string, any>) {
  const attribution = await findSaleAttributionFromDb(sale);
  if (sale.adId && attribution?.adId && normalizeAdId(sale.adId) !== normalizeAdId(attribution.adId)) return { ...sale, attributionSource: sale.attributionSource || "manual_ad_id" };
  if (!attribution) {
    return {
      ...sale,
      attributionSource: sale.attributionSource || (hasAttribution(sale) ? "manual_sale_attribution" : "missing_meta_referral"),
    };
  }
  return {
    ...sale,
    adId: sale.adId || attribution.adId || "",
    ad: sale.ad || attribution.ad || "",
    adset: sale.adset || attribution.adset || "",
    campaign: sale.campaign || attribution.campaign || "",
    campaignId: sale.campaignId || attribution.campaignId || "",
    ctwaClid: sale.ctwaClid || attribution.ctwaClid || "",
    sourceUrl: sale.sourceUrl || attribution.sourceUrl || "",
    attributionSource: sale.attributionSource || attribution.attributionSource || "auto_sale_attribution",
  };
}

async function findSaleAttributionFromDb(sale: Record<string, any>) {
  const sourceConversationId = String(sale.sourceConversationId || "").trim();
  const phone = normalizePhone(sale.phone || "");
  const [directConversation, phoneConversations, contactConversations, leads] = await Promise.all([
    sourceConversationId ? readItemById("conversations", sourceConversationId) : Promise.resolve(null),
    phone ? readCollectionByJsonField("conversations", "phone", phone, { limit: 10 }) : Promise.resolve([]),
    phone ? readCollectionByJsonField("conversations", "contactId", phone, { limit: 10 }) : Promise.resolve([]),
    phone ? readCollectionByJsonField("leads", "phone", phone, { limit: 20 }) : Promise.resolve([]),
  ]);
  if (directConversation?.phone && phone && normalizePhone(directConversation.phone) !== phone) throw new HttpError(400, "El número de la venta no coincide con la conversación de origen");
  const conversations = compactItemsById([
    ...(directConversation ? [directConversation] : []),
    ...phoneConversations,
    ...contactConversations,
  ]);
  const context = {
    ...structuredClone(defaultDb),
    conversations,
    leads,
  };
  const directAttribution = findSaleAttribution(sale, context);
  if (directAttribution?.adId && (!conversations.length || extractAttribution(findConversationForSale(sale, context), "conversation")?.adId)) return directAttribution;

  // Filter referrals in the database so an old ad survives a long conversation.
  const messageConversations = directConversation ? [directConversation] : conversations.slice(0, 3);
  const messages = await Promise.all(messageConversations.map(async (conversation: any) => {
    const params = new URLSearchParams({
      select: "data", "data->>conversationId": `eq.${conversation.id}`,
      or: '(data->>adId.neq."",data->>ad_id.neq."",data->>metaAdId.neq."")',
      order: "data->>at.desc", limit: "20",
    });
    const response = await supabaseFetch(`/rest/v1/${tableMap.messages}?${params}`);
    const rows = await response.json();
    if (!response.ok) throw new Error(rows.message || "No se pudo consultar el anuncio de origen");
    return rows.map((row: any) => row.data);
  }));
  context.messages = messages.flat();
  return findSaleAttribution(sale, context);
}

function preferredAttribution(...candidates: any[]) {
  return candidates.find((candidate) => candidate?.adId) || candidates.find(Boolean) || null;
}

function findSaleAttribution(sale: Record<string, any>, db: typeof defaultDb) {
  const conversation = findConversationForSale(sale, db);
  return preferredAttribution(
    extractAttribution(conversation, "conversation"),
    extractAttribution(findMessageAttributionForSale(sale, conversation, db), "message_referral"),
    extractAttribution(findLeadForSaleRecord(sale, db), "lead"),
  );
}

function findConversationForSale(sale: Record<string, any>, db: typeof defaultDb) {
  const sourceConversationId = String(sale.sourceConversationId || "");
  if (sourceConversationId) {
    const direct = (db.conversations || []).find((conversation: any) => String(conversation.id || "") === sourceConversationId);
    if (direct) return direct;
  }
  const phone = normalizePhone(sale.phone || "");
  if (!phone) return null;
  return [...(db.conversations || [])]
    .filter((conversation: any) => normalizePhone(conversation.phone || conversation.contactId || "") === phone)
    .sort((a: any, b: any) => Date.parse(String(b.lastAt || "")) - Date.parse(String(a.lastAt || "")))[0] || null;
}

function findLeadForSaleRecord(sale: Record<string, any>, db: typeof defaultDb) {
  const phone = normalizePhone(sale.phone || "");
  if (!phone) return null;
  return [...(db.leads || [])]
    .filter((lead: any) => normalizePhone(lead.phone || "") === phone)
    .sort((a: any, b: any) => Number(Boolean(extractAttribution(b, "lead")?.adId)) - Number(Boolean(extractAttribution(a, "lead")?.adId)) || Date.parse(String(b.date || "")) - Date.parse(String(a.date || "")))[0] || null;
}

function findMessageAttributionForSale(sale: Record<string, any>, conversation: any, db: typeof defaultDb) {
  const phone = normalizePhone(sale.phone || conversation?.phone || conversation?.contactId || "");
  const conversationId = String(sale.sourceConversationId || conversation?.id || "");
  return [...(db.messages || [])]
    .filter((message: any) => {
      if (conversationId) return String(message.conversationId || "") === conversationId;
      return phone && [message.from, message.to].some((value) => normalizePhone(value || "") === phone);
    })
    .filter(hasAttribution)
    .sort((a: any, b: any) => Number(Boolean(normalizeAdId(b.adId || ""))) - Number(Boolean(normalizeAdId(a.adId || ""))))[0] || null;
}

function extractAttribution(record: any, source: string) {
  if (!hasAttribution(record)) return null;
  return {
    adId: normalizeAdId(record.adId || record.ad_id || record.metaAdId || ""),
    ad: String(record.ad || ""),
    adset: String(record.adset || ""),
    campaign: String(record.campaign || ""),
    campaignId: String(record.campaignId || ""),
    ctwaClid: String(record.ctwaClid || ""),
    sourceUrl: String(record.sourceUrl || ""),
    attributionSource: String(record.attributionSource || source),
  };
}

function hasAttribution(record: any) {
  if (!record) return false;
  return Boolean(
    normalizeAdId(record.adId || record.ad_id || record.metaAdId || "") ||
      record.ad ||
      record.adset ||
      record.campaign ||
      record.campaignId ||
      record.ctwaClid ||
      record.sourceUrl,
  );
}

function normalizeCampaignPeriod(body: any) {
  return {
    id: String(body.id || body.key || crypto.randomUUID()),
    campaignId: String(body.campaignId || ""),
    campaign: String(body.campaign || "Sin campaña"),
    startDate: String(body.startDate || ""),
    endDate: String(body.endDate || ""),
  };
}

function normalizeLead(body: any) {
  return {
    id: String(body.id || crypto.randomUUID()),
    source: body.source || "manual_import",
    phone: normalizePhone(body.phone || ""),
    campaign: String(body.campaign || ""),
    adset: String(body.adset || ""),
    ad: String(body.ad || ""),
    adId: String(body.adId || ""),
    ctwaClid: String(body.ctwaClid || ""),
    date: String(body.date || new Date().toISOString().slice(0, 10)),
    message: String(body.message || ""),
  };
}

function normalizeSpend(body: any) {
  return {
    id: String(body.id || crypto.randomUUID()),
    source: body.source || "manual_import",
    campaign: String(body.campaign || ""),
    adset: String(body.adset || ""),
    ad: String(body.ad || ""),
    adId: String(body.adId || ""),
    spend: Number(body.spend || 0),
    dailyBudget: Number(body.dailyBudget || 0),
    date: String(body.date || new Date().toISOString().slice(0, 10)),
  };
}

function normalizeRules(body: any) {
  return {
    targetCpa: Number(body.targetCpa || 0),
    minRoas: Number(body.minRoas || 0),
    minLeads: Number(body.minLeads || 0),
  };
}

function extractMessageText(message: any) {
  if (message.text?.body) return message.text.body;
  if (message.button?.text) return message.button.text;
  if (message.interactive?.button_reply?.title) return message.interactive.button_reply.title;
  if (message.interactive?.list_reply?.title) return message.interactive.list_reply.title;
  if (message.image?.caption) return message.image.caption;
  if (message.video?.caption) return message.video.caption;
  if (message.document?.caption) return message.document.caption;
  if (message.reaction?.emoji) return `Reaccionó ${message.reaction.emoji}`;
  return `[${message.type || "mensaje"}]`;
}

function extractMessageAttachments(message: any) {
  return ["image", "video", "audio", "document", "sticker"]
    .filter((type) => message[type])
    .map((type) => ({
      type,
      id: message[type]?.id || "",
      mimeType: message[type]?.mime_type || "",
      ...(type === "audio" && message[type]?.voice ? { voice: true } : {}),
      filename: message[type]?.filename || "",
      caption: message[type]?.caption || "",
    }));
}

function normalizePhone(value: unknown) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `52${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `52${digits.slice(1)}`;
  if (digits.length >= 13 && digits.startsWith("521")) return `52${digits.slice(3)}`;
  return digits;
}

function normalizeAdId(value: unknown) {
  const text = String(value || "").trim();
  if (!text) return "";
  const numeric = text.match(/(?:ad[_\s-]?id|source[_\s-]?id)?\D*(\d{8,})/i);
  if (numeric) return numeric[1];
  return text.replace(/^ad[_\s-]?id[:\s-]*/i, "").trim();
}

function timestampToDate(value: unknown) {
  const numeric = Number(value || 0);
  if (!numeric) return new Date().toISOString().slice(0, 10);
  return new Date(numeric * 1000).toISOString().slice(0, 10);
}

function timestampToIso(value: unknown) {
  const numeric = Number(value || 0);
  if (!numeric) return new Date().toISOString();
  return new Date(numeric * 1000).toISOString();
}

function centsToMoney(value: unknown) {
  const amount = Number(value || 0);
  return amount ? amount / 100 : 0;
}

function graphVersion() {
  return Deno.env.get("META_GRAPH_VERSION") || "v25.0";
}

function metaAppId() {
  return Deno.env.get("META_APP_ID") || Deno.env.get("FACEBOOK_APP_ID") || Deno.env.get("WHATSAPP_APP_ID") || Deno.env.get("META_CLIENT_ID") || "";
}

function metaEmbeddedSignupConfigId() {
  return (
    Deno.env.get("META_EMBEDDED_SIGNUP_CONFIG_ID") ||
    Deno.env.get("WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID") ||
    Deno.env.get("WHATSAPP_BUSINESS_APP_ONBOARDING_CONFIG_ID") ||
    Deno.env.get("META_LOGIN_CONFIG_ID") ||
    "937228176021764"
  );
}

function metaWebhookVerifyToken() {
  return Deno.env.get("META_WEBHOOK_VERIFY_TOKEN") || Deno.env.get("WHATSAPP_VERIFY_TOKEN") || "";
}

async function metaWebhookVerifyTokens() {
  const tokens = new Set<string>();
  const envToken = metaWebhookVerifyToken().trim();
  if (envToken) tokens.add(envToken);

  try {
    const settings = await readSettings();
    for (const token of normalizeWebhookVerifyTokens(settings.additionalWebhookVerifyTokens)) {
      tokens.add(token);
    }
  } catch {
    // Keep the public webhook handshake resilient if the settings table is temporarily unavailable.
  }

  return [...tokens];
}

async function saveAdditionalWebhookVerifyToken(body: any) {
  const token = String(body.token || "").trim();
  if (token.length < 8) throw new HttpError(400, "El verify token debe tener al menos 8 caracteres");

  const settings = await readSettings();
  const tokens = new Set(normalizeWebhookVerifyTokens(settings.additionalWebhookVerifyTokens));
  tokens.add(token);
  await setSetting("additionalWebhookVerifyTokens", [...tokens]);

  return {
    ok: true,
    tokenConfigured: true,
    count: tokens.size,
  };
}

function normalizeWebhookVerifyTokens(value: unknown) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === "string") return [value.trim()].filter(Boolean);
  return [];
}

function metaAppSecret() {
  return Deno.env.get("META_APP_SECRET") || Deno.env.get("FACEBOOK_APP_SECRET") || "";
}

async function metaAppSecretProof(token: string, secret = metaAppSecret()) {
  if (!secret || !token) return "";

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function metaAdsAccessToken() {
  return Deno.env.get("META_ADS_ACCESS_TOKEN") || Deno.env.get("META_ACCESS_TOKEN") || "";
}

function metaAudienceAccessTokens() {
  const candidates = [
    { source: "META_ADS_ACCESS_TOKEN", token: Deno.env.get("META_ADS_ACCESS_TOKEN") || "" },
    { source: "META_ACCESS_TOKEN", token: Deno.env.get("META_ACCESS_TOKEN") || "" },
    { source: "META_CAPI_ACCESS_TOKEN", token: Deno.env.get("META_CAPI_ACCESS_TOKEN") || "" },
  ];
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    if (!candidate.token || seen.has(candidate.token)) return false;
    seen.add(candidate.token);
    return true;
  });
}

function metaAdAccountId() {
  const raw = String(Deno.env.get("META_AD_ACCOUNT_ID") || "").trim();
  if (!raw) return "";
  return raw.startsWith("act_") ? raw : `act_${raw}`;
}

function metaCapiAccessToken() {
  return Deno.env.get("META_CAPI_ACCESS_TOKEN") || metaAdsAccessToken();
}

function metaPixelId() {
  return Deno.env.get("META_PIXEL_ID") || Deno.env.get("META_DATASET_ID") || "1150202023932183";
}

function whatsappAccessToken() {
  return Deno.env.get("WHATSAPP_ACCESS_TOKEN") || Deno.env.get("META_ACCESS_TOKEN") || "";
}

function dualhookRuntimeEnabled() {
  return Deno.env.get("WHATSAPP_SEND_TRANSPORT") === "dualhook";
}

function dualhookRuntimeKey() {
  const key = String(Deno.env.get("DUALHOOK_RUNTIME_API_KEY") || "").trim();
  return /^dh_live_[A-Za-z0-9_-]{16,}$/.test(key) ? key : "";
}

function dualhookRuntimeEndpoint(id: string, edge = "") {
  if (!dualhookRuntimeKey()) throw new HttpError(503, "Falta completar la conexión oficial de WhatsApp");
  const phoneId = String(Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || "");
  const allowed = ["messages", "media"].includes(edge)
    ? Boolean(phoneId && id === phoneId)
    : /^\d{5,50}$/.test(id) && edge === "content";
  if (!allowed) throw new HttpError(400, "Operación de WhatsApp no admitida");
  return new URL(`https://api.dualhook.com/v25.0/${encodeURIComponent(id)}/${edge}`);
}

// The provider owns the Meta credential and proof. Never forward our Meta
// tokens, proofs, or a provider key to another host, including redirects.
async function downloadDualhookMedia(mediaId: string, req: Request, filename: string) {
  let status = 0;
  try {
    const endpoint = dualhookRuntimeEndpoint(mediaId, "content");
    const headers = new Headers({ authorization: `Bearer ${dualhookRuntimeKey()}` });
    if (req.headers.get("range")) headers.set("range", req.headers.get("range")!);
    const response = await fetch(endpoint, { headers, redirect: "error" });
    status = response.status;
    if (!response.ok || !response.body) throw new HttpError(status, "El proveedor no permitió descargar el archivo");
    const contentType = response.headers.get("content-type") || "application/octet-stream";
    const responseHeaders = new Headers({ "cache-control": "private, max-age=300", "content-type": contentType });
    responseHeaders.set("content-disposition", mediaDisposition(filename, contentType));
    for (const header of ["content-length", "content-range", "accept-ranges"]) {
      const value = response.headers.get(header); if (value) responseHeaders.set(header, value);
    }
    return cors(new Response(whatsappMediaStream(response.body), { status: status === 206 ? 206 : 200, headers: responseHeaders }));
  } catch (error) {
    if (error instanceof HttpError && [400, 503].includes(error.status)) throw error;
    throw whatsappMediaReadError("binary", error, status);
  }
}

function whatsappSendAccessToken() {
  if (dualhookRuntimeEnabled()) return dualhookRuntimeKey();
  if (Deno.env.get("WHATSAPP_SEND_CREDENTIALS_SOURCE") === "paired_media") {
    const token = String(Deno.env.get("WHATSAPP_MEDIA_ACCESS_TOKEN") || "").trim();
    const secret = String(Deno.env.get("WHATSAPP_MEDIA_APP_SECRET") || "").trim();
    if (!token || !secret) throw new HttpError(503, "Falta el par de credenciales elegido para envío de WhatsApp");
    return token;
  }
  const sendToken = Deno.env.get("WHATSAPP_SEND_ACCESS_TOKEN") || Deno.env.get("WHATSAPP_COEX_ACCESS_TOKEN") || "";
  if (sendToken) return sendToken;
  return Deno.env.get("WHATSAPP_USE_ACCESS_TOKEN_FOR_SEND") === "true" ? whatsappAccessToken() : "";
}

function whatsappMediaAccessToken() {
  return whatsappSendAccessToken() || whatsappAccessToken();
}

function whatsappMediaPair() {
  const token = Deno.env.get("WHATSAPP_MEDIA_ACCESS_TOKEN") || "";
  const appSecret = Deno.env.get("WHATSAPP_MEDIA_APP_SECRET") || "";
  const read = whatsappAccessToken();
  // This installation's read credential belongs to the original messaging
  // app. Never pair it with the separate send app's secret.
  if (Deno.env.get("META_MESSAGING_APP_SECRET_SOURCE") === "paired_whatsapp_media" &&
      Deno.env.get("WHATSAPP_SEND_CREDENTIALS_SOURCE") === "send" &&
      appSecret.trim() && read.trim() && read !== whatsappSendAccessToken()) {
    return {token:read, appSecret, source:"whatsapp_read"};
  }
  return {token, appSecret, source:"dedicated"};
}

function whatsappMediaCredentials() {
  const {token,appSecret} = whatsappMediaPair();
  if (token || appSecret) {
    if (!token.trim() || !appSecret.trim()) {
      throw new HttpError(503, "Configura juntas WHATSAPP_MEDIA_ACCESS_TOKEN y WHATSAPP_MEDIA_APP_SECRET para appsecret_proof de medios");
    }
    return { token, appSecret };
  }
  return { token: whatsappMediaAccessToken(), appSecret: metaAppSecret() };
}

function whatsappMediaReadError(stage: "credentials" | "proof" | "metadata" | "binary", error: unknown, upstreamStatus = 0) {
  const location = stage === "metadata" ? "metadatos" : stage === "binary" ? "archivo" : stage === "proof" ? "prueba" : "credenciales";
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : String(error || "");
  const status = error instanceof HttpError ? error.status : upstreamStatus;
  if (stage === "credentials") {
    if (status === 400) return new HttpError(400, "Falta identificador de medio");
    return new HttpError(503, "Configura credenciales de medios emparejadas para appsecret_proof");
  }
  if (stage === "proof") return new HttpError(503, "No se pudo generar appsecret_proof de medios");
  if (/(?:^|\s)(?:invalid|missing)\s+appsecret_proof\b|\bappsecret_proof\s+(?:(?:is|es)\s+)?(?:required|requerid[oa]|missing|invalid|not provided|no es v[aá]lid[oa])\b|\brequires?(?:\s+an?)?\s+appsecret_proof\b/i.test(message)) {
    return new HttpError(503, `appsecret_proof de medios no valido o ausente (${location})`);
  }
  if (status === 401 || /invalid oauth access token|invalid access token|error validating access token|(?:code[\s"':]*)(?:190|102)\b/i.test(message)) {
    return new HttpError(401, `Invalid access token de medios (${location})`);
  }
  if (status === 403 || /permissions?|permission denied|(?:code[\s"':]*)(?:10|200)\b/i.test(message)) {
    return new HttpError(403, `Permisos de medios insuficientes (${location})`);
  }
  if (status === 429 || /rate limit|request limit|(?:code[\s"':]*)(?:4|17|32|613)\b/i.test(message)) {
    return new HttpError(429, `Limite temporal de medios (rate limit; ${location})`);
  }
  if (status === 404) return new HttpError(404, `Medio no disponible (${location})`);
  return new HttpError(502, `No se pudo leer el medio (${location})`);
}

function whatsappMediaStream(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) controller.close();
        else controller.enqueue(result.value);
      } catch {
        controller.error(new HttpError(502, "No se pudo leer el medio (archivo)"));
      }
    },
    async cancel() {
      try {
        await reader.cancel();
      } catch {
        throw new HttpError(502, "No se pudo cancelar la lectura del medio");
      }
    },
  });
}

function messengerAccessToken() {
  return Deno.env.get("MESSENGER_PAGE_ACCESS_TOKEN") || Deno.env.get("META_PAGE_ACCESS_TOKEN") || Deno.env.get("META_ACCESS_TOKEN") || "";
}

function messengerPageId() {
  return Deno.env.get("MESSENGER_PAGE_ID") || Deno.env.get("FACEBOOK_PAGE_ID") || Deno.env.get("META_PAGE_ID") || "";
}

function instagramAccessToken() {
  return Deno.env.get("INSTAGRAM_ACCESS_TOKEN") || Deno.env.get("META_INSTAGRAM_ACCESS_TOKEN") || Deno.env.get("META_PAGE_ACCESS_TOKEN") || Deno.env.get("META_ACCESS_TOKEN") || "";
}

function instagramAccountId() {
  return Deno.env.get("INSTAGRAM_ACCOUNT_ID") || Deno.env.get("INSTAGRAM_BUSINESS_ACCOUNT_ID") || Deno.env.get("META_INSTAGRAM_ACCOUNT_ID") || Deno.env.get("IG_ID") || "";
}

function maskValue(value: string) {
  if (!value) return "";
  if (value.length <= 8) return "configurado";
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

async function rememberWebhookEvent(
  source: string,
  body: any,
  parsed: { leads?: unknown[]; messages?: unknown[]; conversations?: unknown[]; receipts?: any[]; metaCapi?: unknown },
) {
  const settings = await readSettings();
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    source,
    object: body.object || "",
    fields: getWebhookFields(body),
    entries: Array.isArray(body.entry) ? body.entry.length : 0,
    leads: parsed.leads?.length || 0,
    messages: parsed.messages?.length || 0,
    conversations: parsed.conversations?.length || 0,
    receipts: (parsed.receipts || []).map((item: any) => ({ id: item.id, status: item.status, code: item.deliveryError?.code || undefined })),
    metaCapi: parsed.metaCapi || null,
    sample: summarizeWebhookPayload(body),
  };
  const previous = Array.isArray(settings.webhookEvents) ? settings.webhookEvents : [];
  await setSetting("webhookEvents", [entry, ...previous].slice(0, 20));
}

function getWebhookFields(body: any) {
  const fields = new Set<string>();
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) fields.add(String(change.field || "messages"));
    if (Array.isArray(entry.messaging)) fields.add("messaging");
  }
  return [...fields];
}

function summarizeWebhookPayload(body: any) {
  return {
    entryIds: (body.entry || []).map((entry: any) => entry.id).filter(Boolean).slice(0, 5),
    messagingSenders: (body.entry || [])
      .flatMap((entry: any) => entry.messaging || [])
      .map((event: any) => event.sender?.id)
      .filter(Boolean)
      .slice(0, 5),
    phoneNumberIds: (body.entry || [])
      .flatMap((entry: any) => entry.changes || [])
      .map((change: any) => change.value?.metadata?.phone_number_id)
      .filter(Boolean)
      .slice(0, 5),
  };
}

async function readJson(req: Request) {
  const textBody = await req.text();
  return textBody ? JSON.parse(textBody) : {};
}

async function verifyWhatsAppReceiptSignature(req: Request, rawBody: string) {
  return validEventSignature(req, rawBody, [
    Deno.env.get("WHATSAPP_SEND_APP_SECRET"),
    Deno.env.get("WHATSAPP_MEDIA_APP_SECRET"),
    metaAppSecret(),
  ]);
}

async function validEventSignature(req: Request, rawBody: string, candidates: (string | undefined)[]) {
  const signature = req.headers.get("x-hub-signature-256") || "";
  if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const secrets = [...new Set(candidates.filter(Boolean))] as string[];
  for (const secret of secrets) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const actual = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
    if (constantTimeEqual(actual, hexToBytes(signature.slice(7)))) return true;
  }
  return false;
}

async function verifyMetaSignature(req: Request, rawBody: string) {
  const secret = metaAppSecret();
  if (!secret) return;

  const signature = req.headers.get("x-hub-signature-256") || "";
  const prefix = "sha256=";
  if (!signature.startsWith(prefix)) {
    throw new HttpError(403, "Firma de Meta faltante");
  }

  const expected = hexToBytes(signature.slice(prefix.length));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const actual = new Uint8Array(signed);
  if (!constantTimeEqual(actual, expected)) {
    throw new HttpError(403, "Firma de Meta no coincide");
  }
}

function hexToBytes(hex: string) {
  if (!/^[a-f0-9]+$/i.test(hex) || hex.length % 2 !== 0) {
    throw new HttpError(403, "Firma de Meta invalida");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < hex.length; index += 2) {
    bytes[index / 2] = Number.parseInt(hex.slice(index, index + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(actual: Uint8Array, expected: Uint8Array) {
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let index = 0; index < actual.length; index += 1) {
    diff |= actual[index] ^ expected[index];
  }
  return diff === 0;
}

function html(payload: string, status = 200) {
  return cors(new Response(payload, { status, headers: { "content-type": "text/html; charset=utf-8" } }));
}

function json(payload: unknown, status = 200) {
  return cors(new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json; charset=utf-8" } }));
}

function text(payload: string, status = 200, headers: HeadersInit = {}) {
  return cors(new Response(payload, { status, headers: { "content-type": "text/plain; charset=utf-8", ...headers } }));
}

function cors(response: Response) {
  if (response.status === 204) response.headers.set("access-control-max-age", "600");
  response.headers.set("access-control-allow-origin", "*");
  response.headers.set("access-control-allow-headers", "authorization, content-type, range, x-cron-secret");
  response.headers.set("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
  return response;
}

// Social inbox and private media. Credentials never leave this server.
type SocialTarget = { channel: string; accountId: string; pageId: string; token: string; host: string };

async function socialTarget(channel: string): Promise<SocialTarget> {
  if (!["messenger", "instagram"].includes(channel)) throw new HttpError(400, "Canal no soportado");
  const nativeInstagram = channel === "instagram" && Deno.env.get("INSTAGRAM_LOGIN_MODE") === "instagram";
  let accountId = channel === "messenger" ? messengerPageId() : instagramAccountId();
  let pageId = messengerPageId();
  let token = channel === "messenger" ? messengerAccessToken() : instagramAccessToken() || messengerAccessToken();
  if (!token) throw new HttpError(503, `Falta conectar ${channel === "messenger" ? "la página de Messenger" : "la cuenta de Instagram"} con el CRM`);
  if (!accountId || (!nativeInstagram && channel === "instagram" && !pageId)) throw new HttpError(503, channel === "messenger"
    ? "Messenger pendiente de conexión: falta una página accesible y su token con permiso de mensajes."
    : "Instagram pendiente de conexión: falta la cuenta profesional y su token con permiso de mensajes.");
  return { channel, accountId, pageId, token, host: nativeInstagram ? "graph.instagram.com" : "graph.facebook.com" };
}

async function socialGraph(target: SocialTarget, path: string, method = "GET", body?: unknown) {
  const url = new URL(`https://${target.host}/${graphVersion()}${path}`);
  const secret = socialAppSecret(target.channel);
  if (secret) url.searchParams.set("appsecret_proof", await metaAppSecretProof(target.token, secret));
  const headers = new Headers({ authorization: `Bearer ${target.token}` });
  if (body) headers.set("content-type", "application/json");
  let response: Response, payload: any;
  try {
    response = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(25000) });
    payload = await response.json();
  } catch {
    throw new HttpError(502, "No se recibió confirmación de Meta. Revisa el chat antes de reintentar.", method === "POST");
  }
  if (!response.ok) {
    // A definitive Graph rejection is different from a network outage or
    // a missing receipt. Preserve the draft and allow a conscious correction.
    if (method === "POST" && path.endsWith("/messages") && payload?.error) {
      const code = Number(payload.error.code);
      const subcode = Number(payload.error.error_subcode);
      const channel = target.channel === "messenger" ? "Messenger" : "Instagram";
      if (response.status >= 500 || response.status === 408) throw new HttpError(502, channel + " no confirmó el envío.", true);
      const reason = subcode === 2018278 || subcode === 2534022
        ? "Meta cerró el plazo de respuesta de " + channel + "."
        : code === 190 ? "Se venció el acceso a " + channel + ". Revisa la conexión de la página."
        : code === 10 || code === 200 || response.status === 403
          ? ((body as any)?.tag === "HUMAN_AGENT"
            ? "Meta no autorizó la respuesta de agente. Revisa el permiso Human Agent o abre la bandeja de Meta."
            : "Meta no autorizó esta acción. Revisa los permisos de " + channel + ".")
        : code === 551 ? "Esta persona no está disponible en " + channel + "."
        : "Meta rechazó la solicitud de " + channel + (code ? " (código " + code + ")." : ".");
      throw new HttpError(502, reason, false, subcode || code || undefined);
    }
    throw new HttpError(response.status === 401 || response.status === 403 ? 503 : 502, graphApiErrorMessage(payload, response.status));
  }
  return payload;
}

async function syncSocialInbox(options: any) {
  const channel = String(options.channel || "");
  const target = await socialTarget(channel);
  const params = new URLSearchParams({ fields: "id,participants,updated_time", limit: "15" });
  if (target.host === "graph.facebook.com") params.set("platform", channel);
  if (options.after) params.set("after", String(options.after).slice(0, 2000));
  const listId = target.host === "graph.facebook.com" ? target.pageId || target.accountId : target.accountId;
  const listing = await socialGraph(target, `/${listId}/conversations?${params}`);
  const conversations: any[] = [];
  const messages: any[] = [];
  let messagesHaveMore = false;
  for (const thread of listing.data || []) {
    const page = await socialGraph(target, `/${encodeURIComponent(thread.id)}/messages?fields=id,message,from,to,created_time,attachments&limit=100`);
    messagesHaveMore ||= Boolean(page.paging?.next);
    const participants = thread.participants?.data || [];
    const businessIds = new Set([target.accountId, target.pageId]);
    const contact = participants.find((p: any) => !businessIds.has(String(p.id)));
    if (!contact?.id) continue;
    const contactId = String(contact.id);
    const conversationId = `${channel}_${contactId}`;
    const records = (page.data || []).map((item: any) => ({
      id: String(item.id), conversationId, channel,
      direction: businessIds.has(String(item.from?.id)) ? "outbound" : "inbound",
      from: String(item.from?.id || ""), to: String(item.to?.data?.[0]?.id || ""),
      text: String(item.message || ""), at: item.created_time, status: "received",
      attachments: extractMetaMessageAttachments(item),
    })).filter((item: any) => item.id && Number.isFinite(Date.parse(item.at)));
    records.sort((a: any,b: any) => Date.parse(a.at)-Date.parse(b.at));
    const latest = records.at(-1);
    if (!latest) continue;
    const previous = await readItemById("conversations", conversationId);
    if (!previous || Date.parse(latest.at) >= Date.parse(previous.lastAt || "")) {
      conversations.push({ id: conversationId, channel, contactId, phone: "", name: contact.name || contact.username || previous?.name || contactId,
        providerConversationId: String(thread.id), businessAccountId: target.accountId,
        lastMessage: latest.text || `[${latest.attachments[0]?.type || "archivo"}]`, lastAt: latest.at });
    }
    messages.push(...records);
  }
  // Historical reads preserve existing records (including private uploaded files).
  const existing = new Map((await readItemsByIds("messages", messages.map(m => m.id))).map((m: any) => [m.id, m]));
  const known = new Set(existing.keys());
  await upsertItems("messages", messages.filter(m => !known.has(m.id)));
  await upsertItems("conversations", conversations);
  return { partial: true, conversations, messages: messages.map(m => existing.get(m.id) || m), channel, imported: messages.filter(m => !known.has(m.id)).length,
    nextAfter: listing.paging?.next ? listing.paging?.cursors?.after || "" : "", messagesHaveMore };
}

const CRM_MEDIA_BUCKET = "bormex-crm-media";

function socialAppSecret(channel: string) {
  const explicit = Deno.env.get(channel === "instagram" ? "INSTAGRAM_APP_SECRET" : "MESSENGER_APP_SECRET") || "";
  if (explicit) return explicit;
  return Deno.env.get("META_MESSAGING_APP_SECRET_SOURCE") === "paired_whatsapp_media"
    ? Deno.env.get("WHATSAPP_MEDIA_APP_SECRET") || "" : "";
}

async function metaMessagingProofFor(token: string) {
  if (token && token === messengerAccessToken()) return metaAppSecretProof(token, socialAppSecret("messenger"));
  if (token && token === instagramAccessToken()) return metaAppSecretProof(token, socialAppSecret("instagram"));
  return "";
}

// Admin-only, on demand. A valid token alone does not guarantee that the
// app can read this WhatsApp account's files. Never return IDs or content.
async function probeWhatsAppMedia(mediaId: string) {
  const check = async (pair:{token:string;appSecret:string}) => {
    if (!pair.token || !pair.appSecret) return {ok:false,status:0};
    try {
      const request = new Request("https://crm.invalid/",{headers:{range:"bytes=0-127"}});
      const response = await readWhatsAppFile(mediaId, request, "", pair, false);
      const reader = response.body!.getReader();
      try {
        const {value} = await reader.read();
        return {ok:Boolean(value?.length && /^image\//.test(response.headers.get("content-type") || "")),status:response.status};
      } finally { await reader.cancel().catch(()=>{}); }
    } catch (e) { return {ok:false,status:e instanceof HttpError ? e.status : 502}; }
  };
  const [primary,secondary] = await Promise.all([check({token:whatsappSendAccessToken(),appSecret:whatsappSendAppSecret()}),check(whatsappMediaPair())]);
  return {checked:true,primary,secondary};
}

async function metaMessagingCredentialStatus() {
  const backup = whatsappMediaPair();
  const result: Record<string, unknown> = {whatsappMediaSource:backup.source};
  for (const [label, token, secret] of [
    ["whatsapp_send", whatsappSendAccessToken(), whatsappSendAppSecret()],
    ["whatsapp_explicit", Deno.env.get("WHATSAPP_SEND_ACCESS_TOKEN") || Deno.env.get("WHATSAPP_COEX_ACCESS_TOKEN") || "", Deno.env.get("WHATSAPP_SEND_APP_SECRET") || ""],
    ["whatsapp_read", whatsappAccessToken(), ""],
    ["whatsapp_media", backup.token, backup.appSecret],
    ["messenger", messengerAccessToken(), socialAppSecret("messenger")],
    ["instagram", instagramAccessToken(), socialAppSecret("instagram")],
  ]) {
    if (label === "whatsapp_send" && dualhookRuntimeEnabled()) { result[label] = { configured: Boolean(token), transport: "dualhook", providerProof: true }; continue; }
    if (!token) { result[label] = { configured: false }; continue; }
    try {
      const url = new URL(`https://graph.facebook.com/${graphVersion()}/debug_token`);
      url.searchParams.set("input_token", token);
      if (secret) url.searchParams.set("appsecret_proof", await metaAppSecretProof(token, secret));
      const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
      const payload = await response.json();
      const d = payload.data || {};
      result[label] = { configured: true, ok: response.ok, valid: typeof d.is_valid === "boolean" ? d.is_valid : null,
        appId: String(d.app_id || ""), application: String(d.application || ""), type: String(d.type || ""),
        userId: String(d.user_id || ""),
        granularScopes: Array.isArray(d.granular_scopes) ? d.granular_scopes.map((scope: any) => ({ scope: String(scope.scope || ""), targetIds: scope.target_ids || [] })) : [],
        scopes: Array.isArray(d.scopes) ? d.scopes : [], expiresAt: d.expires_at || null,
        errorCode: payload.error?.code || null, error: String(payload.error?.message || "").replaceAll(token, "[token]").slice(0, 300) };
    } catch { result[label] = { configured: true, ok: false, error: "No se pudo verificar la credencial con Meta" }; }
  }
  // Inspect existing credentials with the already verified app's own credential.
  // This verifies the issuing app before any secret is paired for sending.
  const pairedSecret = Deno.env.get("WHATSAPP_MEDIA_APP_SECRET") || "";
  const pairedAppId = String((result.whatsapp_media as any)?.appId || "");
  if (pairedSecret && pairedAppId) await Promise.all([
    ["whatsapp_explicit_verified", Deno.env.get("WHATSAPP_SEND_ACCESS_TOKEN") || Deno.env.get("WHATSAPP_COEX_ACCESS_TOKEN") || ""],
    ["ads_verified", metaAdsAccessToken()],
  ].map(async ([label, token]) => {
    if (!token) return;
    try {
      const url = new URL(`https://graph.facebook.com/${graphVersion()}/debug_token`);
      url.searchParams.set("input_token", token);
      const response = await fetch(url, { headers: { authorization: `Bearer ${pairedAppId}|${pairedSecret}` }, signal: AbortSignal.timeout(15000) });
      const payload = await response.json(); const d = payload.data || {};
      result[label] = { ok: response.ok, valid: d.is_valid === true,
        sameApp: String(d.app_id || "") === pairedAppId, appId: String(d.app_id || ""),
        application: String(d.application || ""), type: String(d.type || ""), userId: String(d.user_id || ""),
        scopes: d.scopes || [], granularScopes: d.granular_scopes || [], expiresAt: d.expires_at || null,
        error: String(payload.error?.message || "").replaceAll(token, "[token]").replaceAll(pairedSecret, "[secret]").slice(0, 240) };
    } catch { result[label] = { ok: false, error: "No se pudo comprobar la credencial existente" }; }
  }));
  // Read-only diagnostics with the exact token/secret pair selected for sending.
  if ((result.whatsapp_send as any)?.valid) {
    const token = whatsappSendAccessToken();
    const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID") || "";
    const wabaId = Deno.env.get("WHATSAPP_BUSINESS_ACCOUNT_ID") || "";
    const read = async (id: string, edge: string, fields: string) => {
      try {
        const url = await whatsappSendEndpoint(id, edge, token);
        if (fields) url.searchParams.set("fields", fields);
        const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
        const body = await response.json();
        if (!response.ok) return { ok: false, code: body.error?.code, error: String(body.error?.message || "").replaceAll(token, "[token]").slice(0, 240) };
        return body;
      } catch { return { ok: false, error: "Meta no respondió a la comprobación" }; }
    };
    const [identity, phone, account, subscribedApps] = await Promise.all([
      read("me", "", "id,name"),
      phoneId ? read(phoneId, "", "id,display_phone_number,verified_name,is_on_biz_app,platform_type") : null,
      wabaId ? read(wabaId, "", "id,name,owner_business_info") : null,
      wabaId ? read(wabaId, "subscribed_apps", "") : null,
    ]);
    result.whatsappConnection = { phoneId, wabaId, identity, phone, account, subscribedApps };
  }
  if (messengerPageId() && messengerAccessToken()) {
    try {
      const page = await graphRequest(`/${messengerPageId()}?fields=id,name,link,instagram_business_account{id,username,name}`, messengerAccessToken(), "GET");
      result.businessPage = { id: String(page.id || ""), name: String(page.name || ""), link: String(page.link || ""), instagram: page.instagram_business_account || null };
    } catch (error) { result.businessPage = { ok: false, error: error instanceof Error ? error.message : "No se pudo leer la página comercial" }; }
  }
  return result;
}

function whatsappSendAppSecret() {
  if (dualhookRuntimeEnabled()) return "";
  if (Deno.env.get("WHATSAPP_SEND_CREDENTIALS_SOURCE") === "paired_media") return String(Deno.env.get("WHATSAPP_MEDIA_APP_SECRET") || "").trim();
  const explicit = String(Deno.env.get("WHATSAPP_SEND_APP_SECRET") || "").trim();
  if (explicit) return explicit;
  // Reuse a proof only when the existing dedicated media token is exactly the
  // effective send token. Never guess an app secret or enable global signatures.
  const mediaToken = String(Deno.env.get("WHATSAPP_MEDIA_ACCESS_TOKEN") || "").trim();
  if (mediaToken && mediaToken === whatsappSendAccessToken()) return String(Deno.env.get("WHATSAPP_MEDIA_APP_SECRET") || "").trim();
  return "";
}

async function whatsappSendEndpoint(phoneNumberId: string, edge: string, token: string) {
  if (dualhookRuntimeEnabled()) return dualhookRuntimeEndpoint(phoneNumberId, edge);
  const url = new URL(`https://graph.facebook.com/${graphVersion()}/${phoneNumberId}/${edge}`);
  const secret = whatsappSendAppSecret();
  if (secret) url.searchParams.set("appsecret_proof", await metaAppSecretProof(token, secret));
  return url;
}

async function crmStorageFetch(path: string, options: RequestInit = {}) {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || readFirstSecretKey();
  const base = Deno.env.get("SUPABASE_URL");
  if (!base || !key) throw new HttpError(503, "Almacenamiento no configurado");
  const headers = new Headers(options.headers);
  headers.set("authorization", `Bearer ${key}`);
  headers.set("apikey", key);
  return fetch(`${base}/storage/v1${path}`, { ...options, headers });
}

function validCrmStoragePath(path: string) {
  return /^uploads\/[0-9a-f-]{36}\/[a-zA-Z0-9_.-]{1,140}$/.test(path);
}

async function readCrmUpload(path: string) {
  if (!validCrmStoragePath(path)) throw new HttpError(400, "Archivo no válido");
  const params = new URLSearchParams({ select: "value", key: `eq.crmUpload:${path}`, limit: "1" });
  const response = await supabaseFetch(`/rest/v1/bormex_settings?${params}`);
  const rows = await response.json();
  if (!response.ok || !rows[0]?.value) throw new HttpError(404, "Archivo no encontrado");
  return rows[0].value;
}

async function signedCrmMediaUrl(path: string, expiresIn = 3600) {
  if (!validCrmStoragePath(path)) throw new HttpError(400, "Archivo no válido");
  const response = await crmStorageFetch(`/object/sign/${CRM_MEDIA_BUCKET}/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expiresIn }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.signedURL) throw new HttpError(502, "No se pudo preparar el archivo");
  return `${Deno.env.get("SUPABASE_URL")}/storage/v1${payload.signedURL}`;
}

async function ensureCrmMediaBucket() {
  const bucket = await crmStorageFetch(`/bucket/${CRM_MEDIA_BUCKET}`);
  if (bucket.status === 404 || bucket.status === 400) {
    const created = await crmStorageFetch("/bucket", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: CRM_MEDIA_BUCKET, name: CRM_MEDIA_BUCKET, public: false, file_size_limit: 52428800 }) });
    if (!created.ok && created.status !== 409) {
      const detail = await created.json().catch(() => ({}));
      console.error("crm_media_bucket", created.status, detail.message || detail.error || "");
      throw new HttpError(502, "No se pudo preparar el almacenamiento privado");
    }
  } else if (!bucket.ok) throw new HttpError(502, "No se pudo comprobar el almacenamiento privado");
}

const CRM_UPLOAD_CHUNK_SIZE = 1024 * 1024;
function crmSessionKey(id: unknown) {
  const text = String(id || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text)) throw new HttpError(400, "Subida no válida");
  return `crmUpload:session:${text}`;
}
async function readCrmSession(id: unknown) {
  const params = new URLSearchParams({ select: "value", key: `eq.${crmSessionKey(id)}`, limit: "1" });
  const response = await supabaseFetch(`/rest/v1/bormex_settings?${params}`);
  const rows = await response.json();
  const session = rows[0]?.value;
  if (!response.ok || !session || session.cancelled) throw new HttpError(404, "Subida no encontrada");
  if (Date.now() > session.expiresAt) throw new HttpError(400, "La subida caducó. Selecciona el archivo de nuevo.");
  return session;
}
async function startCrmUpload(body: any, faqQuestionId = "") {
  const channel = faqQuestionId ? "whatsapp" : String(body.channel || "");
  const conversationId = faqQuestionId ? "ads_faq_" + faqQuestionId : String(body.conversationId || "");
  const conversation = faqQuestionId ? {channel:"whatsapp"} : await readItemById("conversations", conversationId);
  if (!conversation || conversation.channel !== channel) throw new HttpError(400, "Selecciona una conversación válida");
  if (!["whatsapp", "messenger", "instagram"].includes(channel)) throw new HttpError(400, "Canal no soportado");
  const filename = String(body.filename || "archivo").slice(0, 180);
  const mimeType = String(body.mimeType || "application/octet-stream").slice(0, 120);
  const type = inferMediaType(mimeType) || inferMediaType(filename) || "document";
  if (faqQuestionId) validateAdsFaqMediaKind(mimeType);
  const size = Number(body.size);
  const limit = Math.min(50 * 1024 * 1024, channel === "whatsapp" ? mediaUploadLimit(type) : (type === "image" ? 8 : 25) * 1024 * 1024);
  if (!Number.isSafeInteger(size) || size <= 0 || size > limit) throw new HttpError(400, `El límite para este archivo es ${formatMegabytes(limit)}`);
  if (channel === "instagram" && type === "document") throw new HttpError(400, "Instagram permite fotos, videos y audio en este formulario");
  if (channel !== "whatsapp") await socialTarget(channel);
  await ensureCrmMediaBucket();
  const uploadId = crypto.randomUUID();
  const session = { uploadId, channel, conversationId, filename, mimeType, size, chunkSize: CRM_UPLOAD_CHUNK_SIZE,
    ...(!faqQuestionId && body.shareLink === true ? { shareLink: true } : {}),
    ...(faqQuestionId ? { faqQuestionId } : {}), parts: Math.ceil(size / CRM_UPLOAD_CHUNK_SIZE), expiresAt: Date.now() + 2 * 60 * 60 * 1000 };
  await setSetting(crmSessionKey(uploadId), session);
  return { uploadId, chunkSize: session.chunkSize, parts: session.parts };
}
function crmPartPath(session: any, index: number) { return `staging/${session.uploadId}/${index}.part`; }
async function uploadCrmPart(form: FormData, faqOnly = false) {
  const session = await readCrmSession(form.get("uploadId"));
  if (Boolean(session.faqQuestionId) !== faqOnly) throw new HttpError(403,"Esta subida pertenece a otra sección del CRM.");
  if (session.result) return { ok: true, complete: true };
  const index = Number(form.get("index"));
  const file = form.get("file");
  if (!Number.isSafeInteger(index) || index < 0 || index >= session.parts) throw new HttpError(400, "Parte no válida");
  const expected = Math.min(session.chunkSize, session.size - index * session.chunkSize);
  if (!(file instanceof File) || file.size !== expected) throw new HttpError(400, "La parte está incompleta");
  const response = await crmStorageFetch(`/object/${CRM_MEDIA_BUCKET}/${crmPartPath(session, index)}`, {
    method: "POST", headers: { "content-type": "application/octet-stream", "x-upsert": "true" }, body: file,
  });
  if (!response.ok) throw new HttpError(502, "No se pudo subir esta parte. Intenta de nuevo.");
  return { ok: true, index };
}
async function cleanCrmParts(session: any) {
  const response = await crmStorageFetch(`/object/${CRM_MEDIA_BUCKET}`, { method: "DELETE", headers: { "content-type": "application/json" },
    body: JSON.stringify({ prefixes: Array.from({ length: session.parts }, (_, i) => crmPartPath(session, i)) }) });
  if (!response.ok) console.error("crm_staging_cleanup", response.status);
}
async function finishCrmUpload(body: any, faqOnly = false) {
  const session = await readCrmSession(body.uploadId);
  if (Boolean(session.faqQuestionId) !== faqOnly) throw new HttpError(403,"Esta subida pertenece a otra sección del CRM.");
  if (session.result) return session.result;
  const parts: Uint8Array[] = [];
  for (let i = 0; i < session.parts; i += 1) {
    const response = await crmStorageFetch(`/object/authenticated/${CRM_MEDIA_BUCKET}/${crmPartPath(session, i)}`);
    if (!response.ok) throw new HttpError(400, "Faltan partes del archivo. Vuelve a intentarlo.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== Math.min(session.chunkSize, session.size - i * session.chunkSize)) throw new HttpError(400, "El archivo está incompleto");
    parts.push(bytes);
  }
  const form = new FormData();
  form.set("file", new File(parts, session.filename, { type: session.mimeType }));
  if (session.shareLink) form.set("shareLink", "true");
  form.set("channel", session.channel); form.set("conversationId", session.conversationId);
  const result = await uploadCrmMedia(form,session.faqQuestionId || "");
  await setSetting(crmSessionKey(session.uploadId), { ...session, result });
  await cleanCrmParts(session);
  return result;
}
async function cancelCrmUpload(body: any, faqOnly = false) {
  const session = await readCrmSession(body.uploadId);
  if (Boolean(session.faqQuestionId) !== faqOnly) throw new HttpError(403,"Esta subida pertenece a otra sección del CRM.");
  if (session.result) return;
  await cleanCrmParts(session);
  await setSetting(crmSessionKey(session.uploadId), { ...session, cancelled: true });
}

async function uploadCrmMedia(form: FormData, faqQuestionId = "") {
  const channel = faqQuestionId ? "whatsapp" : String(form.get("channel") || "");
  const conversationId = faqQuestionId ? "ads_faq_" + faqQuestionId : String(form.get("conversationId") || "");
  const conversation = faqQuestionId ? {channel:"whatsapp"} : await readItemById("conversations", conversationId);
  if (!conversation || conversation.channel !== channel) throw new HttpError(400, "Selecciona una conversación válida");
  if (!["whatsapp", "messenger", "instagram"].includes(channel)) throw new HttpError(400, "Canal no soportado");
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) throw new HttpError(400, "Selecciona un archivo válido");
  if (faqQuestionId) validateAdsFaqMediaKind(file.type);
  const type = inferMediaType(file.type) || inferMediaType(file.name) || "document";
  const shareLink = form.get("shareLink") === "true";
  if (shareLink && (faqQuestionId || type !== "document" || channel !== "whatsapp" || file.size > 50 * 1024 * 1024)) {
    throw new HttpError(400, "Los enlaces de descarga son para documentos de WhatsApp de hasta 50 MB.");
  }
  if (channel === "instagram" && type === "document") throw new HttpError(400, "Instagram permite fotos, videos y audio en este formulario");
  const limit = channel === "whatsapp" ? mediaUploadLimit(type) : (type === "image" ? 8 : 25) * 1024 * 1024;
  if (file.size > limit) throw new HttpError(400, `El límite para este archivo es ${formatMegabytes(limit)}`);
  // Keep the existing WhatsApp route for documents beyond the Storage plan limit.
  if (channel === "whatsapp" && file.size > 50 * 1024 * 1024) return uploadWhatsAppMedia(form);
  if (channel !== "whatsapp") await socialTarget(channel);
  await ensureCrmMediaBucket();
  const filename = (file.name || `archivo.${extensionForMedia(file.type, type)}`).replace(/[^a-zA-Z0-9_.-]/g, "_").slice(-120) || "archivo";
  const storagePath = `uploads/${crypto.randomUUID()}/${shareLink ? "file-" : ""}${filename}`;
  const mimeType = shareLink ? "application/octet-stream" : file.type || "application/octet-stream";
  const response = await crmStorageFetch(`/object/${CRM_MEDIA_BUCKET}/${storagePath}`, {
    method: "POST", headers: { "content-type": mimeType, "x-upsert": "false" }, body: file,
  });
  if (!response.ok) throw new HttpError(502, "No se pudo guardar el archivo. Intenta de nuevo.");
  const metadata = { channel, conversationId, ...(faqQuestionId ? { purpose:"ads_faq",questionId:faqQuestionId } : {}), type, filename: file.name || filename, mimeType, ...(shareLink ? { shareLink: true } : {}), storagePath, size: file.size, at: new Date().toISOString(), ...(channel === "whatsapp" ? { whatsappTransport: dualhookRuntimeEnabled() ? "dualhook" : "meta", whatsappCredentialSource: Deno.env.get("WHATSAPP_SEND_CREDENTIALS_SOURCE") || "send" } : {}) };
  if (channel === "whatsapp" && !faqQuestionId && !shareLink) {
    const upload = await uploadWhatsAppMedia(form);
    // Bind the provider media ID to the actual file and chat for template sends.
    await setSetting(`crmUpload:${storagePath}`, { ...metadata, whatsappMediaId:upload.mediaId });
    return { ...upload, storagePath };
  }
  await setSetting(`crmUpload:${storagePath}`, metadata);
  return { ok: true, ...metadata };
}

function safeMetaMediaUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && (!url.port || url.port === "443") &&
      ["fbcdn.net", "cdninstagram.com", "fbsbx.com"].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch { return false; }
}

async function downloadMessageAttachment(messageId: string, index: number, req: Request) {
  const message = await readItemById("messages", messageId);
  let attachment = message?.attachments?.[index];
  if (!attachment) throw new HttpError(404, "Archivo no encontrado");
  if (message.channel === "whatsapp" && attachment.id && !attachment.storagePath) {
    if (message.direction === "inbound" && attachment.type === "image" && !dualhookRuntimeEnabled())
      return readReceivedPhoto(String(attachment.id), req, attachment.filename || "");
    return downloadWhatsAppMedia(String(attachment.id), req, attachment.filename || "");
  }
  let url = attachment.storagePath ? await signedCrmMediaUrl(attachment.storagePath) : String(attachment.url || "");
  if (!attachment.storagePath && !safeMetaMediaUrl(url)) throw new HttpError(404, "Meta no entregó una dirección válida para el archivo");
  const headers = new Headers();
  if (req.headers.get("range")) headers.set("range", req.headers.get("range")!);
  let response = await fetch(url, { headers, redirect: "error" });
  if (!response.ok && !attachment.storagePath && ["messenger", "instagram"].includes(message.channel)) {
    const target = await socialTarget(message.channel);
    const fresh = await socialGraph(target, `/${encodeURIComponent(messageId)}?fields=attachments`);
    const attachments = extractMetaMessageAttachments(fresh);
    attachment = attachments[index];
    url = String(attachment?.url || "");
    if (!safeMetaMediaUrl(url)) throw new HttpError(410, "Meta ya no ofrece este archivo");
    response = await fetch(url, { headers, redirect: "error" });
    if (response.ok) await upsertItems("messages", [{ ...message, attachments }]);
  }
  if (!response.ok || !response.body) throw new HttpError(response.status === 416 ? 416 : 410, "No se pudo abrir el archivo; Meta puede haberlo retirado o su acceso puede haber vencido");
  const output = new Headers({ "content-type": response.headers.get("content-type") || attachment.mimeType || "application/octet-stream",
    "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  for (const header of ["content-length", "content-range", "accept-ranges"]) {
    const value = response.headers.get(header); if (value) output.set(header, value);
  }
  const filename = String(attachment.filename || "archivo").replace(/[^a-zA-Z0-9_.-]/g, "_");
  output.set("content-disposition", `${attachment.shareLink ? "attachment" : "inline"}; filename="${filename}"`);
  return cors(new Response(response.body, { status: response.status, headers: output }));
}
