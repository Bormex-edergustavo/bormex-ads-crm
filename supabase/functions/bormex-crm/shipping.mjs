import { createSkydropx } from "./skydropx.mjs";

// All money and address decisions use the immutable server-side quote. The
// browser can select a rate, never provide the purchase body or a PDF URL.
class ShippingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new ShippingError(status, message); };
const uuid = value => {
  if (typeof value !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) fail(400,"Identificador de guía o cotización incorrecto.");
  return value;
};
function field(value, max, label, optional=false) {
  if (value == null && optional) return "";
  if (typeof value !== "string" || (!value.trim() && !optional) || value.trim().length > max || /[\x00-\x1f\x7f]/.test(value)) {
    fail(400,"Revisa el campo " + label + ".");
  }
  return value.trim();
}
function address(data, from) {
  const who = from ? "del remitente" : "del destinatario";
  const name = field(data?.name,30,"nombre " + who);
  const phone = field(data.phone,10,"teléfono " + who);
  const email = field(data.email,120,"correo " + who);
  const postalCode = field(data.postalCode,5,"código postal " + who);
  if (!/^\d{10}$/.test(phone)) fail(400,"El teléfono " + who + " debe tener 10 dígitos.");
  if (!/^\d{5}$/.test(postalCode)) fail(400,"El código postal " + who + " debe tener 5 dígitos.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400,"Revisa el correo " + who + ".");
  return {
    name, phone, email, postalCode, company:field(data.company,60,"empresa " + who,true) || name,
    street:field(data.street,45,"calle y número " + who), state:field(data.state,80,"estado " + who),
    city:field(data.city,80,"municipio " + who), colony:field(data.colony,80,"colonia " + who),
    reference:field(data.reference,from ? 30 : 40,"referencia " + who,!from),
  };
}
function draftOf(input) {
  const from = address(input?.from,true), to = address(input?.to,false);
  const {weight,length,width,height} = input.parcel || {};
  if (!Number.isFinite(weight) || weight < 1 || ![length,width,height].every(n => Number.isSafeInteger(n) && n > 0)) {
    fail(400,"Revisa el peso en kg y las medidas enteras en cm.");
  }
  const consignmentNote = field(input.parcel.consignmentNote,8,"clave SAT");
  const packageType = field(input.parcel.packageType,10,"empaque").toUpperCase();
  if (!/^\d{8}$/.test(consignmentNote) || !/^[A-Z0-9]+$/.test(packageType)) fail(400,"Revisa las claves de Carta Porte y empaque.");
  return {from,to,parcel:{weight,length,width,height,consignmentNote,packageType},folio:field(input.folio,60,"folio",true)};
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) fail(400,"Recarga las cotizaciones de este chat.");
  return value;
}
function quoteSummary(row) {
  const ratedAt = row.refreshed_at || row.created_at;
  return {
    quoteId:row.id, createdAt:row.created_at, ratedAt,
    expiresAt:new Date(Date.parse(ratedAt) + 86400000).toISOString(),
    draft:row.draft, rates:row.rates, options:row.options, choice:row.choice, revision:row.revision,
  };
}
function summary(row) {
  const {carrier,service,amount,currency} = row.chosen;
  return {
    id:row.id, createdAt:row.ordered_at, status:row.status, carrier, service, amount, currency,
    recipientName:row.recipient_name ?? row.draft?.to?.name, folio:row.folio ?? row.draft?.folio,
    message:row.message || "", tracking:row.tracking || "",
    hasLabel:row.status !== "failed" && (row.has_label ?? Boolean(row.label_url)),
    canRefresh:row.can_refresh ?? Boolean(row.shipment),
    retryDraft:row.status === "failed" ? row.retry_draft ?? row.draft : undefined,
  };
}

export async function shippingRoute(req, role, {db, findChat, env, provider=createSkydropx}) {
  const headers = {"cache-control":"private, no-store","x-content-type-options":"nosniff"};
  const json = (v,status=200) => Response.json(v,{status,headers});
  // Only the adapter emits safe provider errors. Never return a database or
  // transport exception, including invalid JSON or a signed URL.
  const safeProvider = async operation => {
    try { return await operation(); }
    catch (err) { fail(502,err.message || "Skydropx no confirmó la operación."); }
  };
  try {
    const admin = role === "ads";
    if (!env("PANEL_PASSWORD") || (!admin && role !== "sales")) {
      fail(403,"Se requiere un perfil autorizado del CRM para consultar guías.");
    }
    if (req.method !== "POST") fail(405,"Usa el panel de Guías.");
    if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") fail(415,"Formato no permitido.");
    if (Number(req.headers.get("content-length")) > 32768) fail(413,"Solicitud demasiado grande.");
    const raw = await req.text();
    if (raw.length > 32768) fail(413,"Solicitud demasiado grande.");
    let body;
    try { body=JSON.parse(raw); } catch { fail(400,"Datos de envío no válidos."); }
    const chat = field(body?.conversationId,512,"chat");
    const {action} = body;
    const manage = ["devices","approve-device","revoke-device"].includes(action);
    if ((manage || action==="buy" || action==="connect") && !admin) fail(403,"Esta operación requiere el perfil de administración.");
    if (!manage && !["overview","connect","origins","catalog","quote","proposal","choose","requote","buy","refresh","label"].includes(action)) fail(400,"Acción no disponible.");
    const needsBrowser = !admin && !env("SALES_PANEL_PASSWORD");
    if (needsBrowser && (typeof body.deviceToken !== "string" || !/^[a-f0-9]{64}$/.test(body.deviceToken))) {
      fail(403,"Actualiza el CRM y abre Guías para autorizar este navegador desde Administración.");
    }
    if ((await findChat(chat))?.id !== chat) fail(404,"El chat ya no está disponible.");

    async function rpc(kind, params) {
      const res = await db("/rest/v1/rpc/bormex_shipping_" + kind,{method:"POST",body:JSON.stringify(params)});
      if (!res.ok) fail(503,"No se pudo confirmar la operación en el CRM. Revisa el historial.");
      const data = await res.json();
      if (data?.missing) fail(404,"No se encontró la guía o cotización en este chat.");
      if (data?.stale && kind==="device") fail(409,"La solicitud venció o ya cambió. Actualiza la lista de equipos.");
      if (data?.stale) fail(409,"La cotización cambió en otro equipo. Vuelve a abrirla en Cotizaciones o revisa el Historial.");
      if (data?.expired || data?.invalid) fail(409,"Los datos de la tarifa cambiaron o vencieron. Vuelve a cotizar.");
      if (data?.duplicate) fail(409,"Hay otra compra de este paquete. Revisa el historial antes de continuar.");
      if (data?.conflict) fail(409,"La cuenta ya está vinculada. Recarga Guías.");
      return data;
    }
    if (manage) {
      const result = await rpc("device",{p_action:action,p_hash:null,p_id:action==="devices" ? null : uuid(body.deviceId)});
      return json({devices:result.devices.map(({id,code,createdAt,approvedAt,approved}) =>
        ({id,code,createdAt,approvedAt,approved}))});
    }
    // A legacy Sales session alone never unlocks saved addresses or files.
    // Check each operation, including the PDF, against the current grant.
    if (needsBrowser) {
      const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(body.deviceToken));
      const hash = Array.from(new Uint8Array(digest),n => n.toString(16).padStart(2,"0")).join("");
      const access = await rpc("device",{p_action:action==="overview" ? "request" : "check",p_hash:hash,p_id:null});
      if (access?.approved !== true) {
        if (access?.full) fail(429,"Hay varias solicitudes pendientes. Pide a Administración revisar Equipos.");
        if (action!=="overview" || !/^\d{8}$/.test(access?.code || "")) {
          fail(403,"Este navegador necesita autorización. Cierra Guías y vuelve a abrirla.");
        }
        return json({configured:false,canBuy:false,canConfigure:false,shipments:[],quotes:[],
          activation:{code:access.code,expiresAt:access.expiresAt}});
      }
    }
    const ledger = (p_action,p_data={}) => rpc("ledger",{p_action,p_chat:chat,p_data});
    const account = (p_mode,p_credentials=null) => rpc("account",{p_mode,p_credentials});
    const clientId = env("SKYDROPX_CLIENT_ID"), clientSecret = env("SKYDROPX_CLIENT_SECRET");
    if (Boolean(clientId) !== Boolean(clientSecret)) fail(503,"La configuración de Skydropx del servidor está incompleta.");
    const preset = clientId && clientSecret ? {clientId,clientSecret} : null;
    const connected = async () => Boolean(preset || (await account("check"))?.configured);
    async function overview() {
      const [configured,history] = await Promise.all([connected(),ledger("history")]);
      return json({
        configured, canBuy:admin && configured, canConfigure:admin && !configured,
        canManageDevices:admin && !env("SALES_PANEL_PASSWORD"),
        origin:history.origin, recipient:history.recipient, shipments:history.items.map(summary),
        quotes:(history.quotes || []).map(quoteSummary),
      });
    }
    if (action === "overview") return await overview();
    if (action === "connect") {
      if (await connected()) fail(409,"La cuenta ya está vinculada.");
      const credentials = {
        clientId:field(body.clientId,512,"Client ID"),
        clientSecret:field(body.clientSecret,1024,"Client Secret"),
      };
      await safeProvider(() => provider(credentials).verify());
      if (!(await account("link",credentials))?.configured) fail(503,"No se pudo guardar la conexión.");
      return await overview();
    }
    if (action === "proposal" || action === "choose") {
      const params = {id:uuid(body.quoteId),revision:revision(body.revision)};
      if (action === "proposal") {
        if (!Array.isArray(body.rateIds) || body.rateIds.length > 3 || new Set(body.rateIds).size !== body.rateIds.length) {
          fail(400,"Elige hasta tres tarifas distintas para el cliente.");
        }
        params.rateIds = body.rateIds.map(v => field(v,128,"tarifa"));
      } else {
        params.rateId = field(body.rateId,128,"tarifa");
      }
      const {item} = await ledger(action,params);
      return json(quoteSummary(item));
    }
    const credentials = preset || await account("read");
    if (!credentials?.clientId || !credentials?.clientSecret) fail(409,"Vincula Skydropx para continuar.");
    const sky = provider(credentials);
    if (action === "origins") return json({origins:await safeProvider(() => sky.origins())});
    if (action === "catalog") {
      if (!["package","consignment"].includes(body.kind)) fail(400,"Catálogo no disponible.");
      const query = field(body.query,120,"búsqueda",true);
      return json({items:await safeProvider(() => sky.catalog(body.kind,query))});
    }
    if (action === "quote") {
      const draft = draftOf(body.draft);
      const {rates,quotationId} = await safeProvider(() => sky.quote(draft));
      if (!rates.length) return json({rates:[],quoteId:null});
      const {item} = await ledger("quote",{draft,rates,quotationId});
      return json(quoteSummary(item));
    }
    if (action === "requote") {
      const params = {id:uuid(body.quoteId),revision:revision(body.revision)};
      const saved = await ledger("read_quote",params);
      // Use the stored package even if the browser supplies new fields.
      // Compare revision again after the provider returns.
      const {rates,quotationId} = await safeProvider(() => sky.quote(saved.item.draft));
      if (!rates.length) fail(409,"No hay tarifas nuevas. La cotización anterior sigue guardada.");
      const {item} = await ledger("requote",{...params,rates,quotationId});
      return json(quoteSummary(item));
    }
    if (action === "buy") {
      if (body.confirm !== true || !Number.isFinite(body.amount) || body.amount <= 0) fail(400,"Confirma la tarifa y el total antes de comprar.");
      const id = uuid(body.quoteId), rateId = field(body.rateId,128,"tarifa");
      // Resolve authentication before claiming a purchase. From reserve
      // through finish no execution path repeats the shipment POST.
      await safeProvider(() => sky.verify());
      const {existing,item} = await ledger("reserve",{id,rateId,amount:body.amount,revision:revision(body.revision ?? 0)});
      if (existing) return json({shipment:summary(item)});
      let result;
      try {
        result = await sky.buy(item.draft,item.chosen.id);
      } catch (error) {
        result = error.definitive ? {status:"failed",message:error.message} :
          {status:"uncertain",message:"Skydropx no confirmó el resultado de la compra."};
      }
      const saved = await ledger("finish",{...result,id});
      return json({shipment:summary(saved.item)});
    }
    const id = uuid(body.id);
    const {item} = await ledger("get",{id});
    if (action === "label") {
      if (!item.label_url || item.status === "failed") fail(409,"La etiqueta aún no está disponible. Actualiza la guía.");
      const pdf = await safeProvider(() => sky.download(item.label_url));
      return new Response(pdf,{headers:{...headers,"content-type":"application/pdf",
        "content-disposition":'attachment; filename="Guia-' + id + '.pdf"'}});
    }
    if (!item.shipment) fail(409,"Verifica el envío en Skydropx antes de continuar.");
    const fresh = await safeProvider(() => sky.refresh(item.shipment));
    const saved = await ledger("refresh",{...fresh,id});
    return json({shipment:summary(saved.item)});
  } catch (error) {
    if (error instanceof ShippingError) return json({error:error.message},error.status);
    return json({error:"No se pudo confirmar la operación. Revisa el historial antes de repetir una compra."},503);
  }
}
