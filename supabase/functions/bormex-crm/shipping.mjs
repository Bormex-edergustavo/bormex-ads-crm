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
function address(data, from, customer=false) {
  const who = from ? "del remitente" : "del destinatario";
  const name = field(data?.name,30,"nombre " + who);
  const phone = field(data.phone,10,"teléfono " + who);
  // Only staff entering a destination manually can omit the recipient email.
  // Keep the public form and the native WhatsApp form unchanged.
  const email = field(data.email,120,"correo " + who,!from && !customer);
  const postalCode = field(data.postalCode,5,"código postal " + who);
  if (!/^\d{10}$/.test(phone)) fail(400,"El teléfono " + who + " debe tener 10 dígitos.");
  if (!/^\d{5}$/.test(postalCode)) fail(400,"El código postal " + who + " debe tener 5 dígitos.");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400,"Revisa el correo " + who + ".");
  const street = field(data.street,45,"calle y número " + who);
  const interior = field(data.interior,20,"número interior " + who,true);
  if (interior && street.length + 6 + interior.length > 45) fail(400,"Abrevia la calle. Con el número interior se permiten 45 caracteres, incluyendo « Int. ».");
  if (customer && (!/\p{L}/u.test(street) || !/\p{L}/u.test(name))) fail(400,"Escribe el nombre y la calle de quien recibe.");
  return {
    name, phone, email, postalCode, company:field(data.company,60,"empresa " + who,true) || (customer ? "" : name),
    street, ...(interior ? {interior} : {}), state:field(data.state,80,"estado " + who),
    city:field(data.city,80,"municipio " + who), colony:field(data.colony,80,"colonia " + who),
    reference:field(data.reference,from ? 30 : 40,"referencia " + who,!from && !customer),
  };
}
function parcelOf(input) {
  const {weight,length,width,height,insured,declaredValue} = input || {};
  if (!Number.isFinite(weight) || weight < 1 || ![length,width,height].every(n => Number.isSafeInteger(n) && n > 0)) {
    fail(400,"Revisa el peso en kg y las medidas enteras en cm.");
  }
  const parcel = {weight,length,width,height};
  if (insured !== undefined && typeof insured !== "boolean") fail(400,"Revisa la protección del envío.");
  if (insured) {
    const cents = Number.isFinite(declaredValue) ? Math.round(declaredValue*100) : NaN;
    if (!(declaredValue>0) || !Number.isSafeInteger(cents) || cents/100!==declaredValue)
      fail(400,"Indica el valor de la mercancía en pesos con hasta dos decimales.");
    Object.assign(parcel,{insured:true,declaredValue});
  }
  return parcel;
}
function draftOf(input) {
  const from = address(input?.from,true), to = address(input?.to,false);
  const parcel = parcelOf(input.parcel);
  const consignmentNote = field(input.parcel.consignmentNote,8,"clave SAT");
  const packageType = field(input.parcel.packageType,10,"empaque").toUpperCase();
  if (!/^\d{8}$/.test(consignmentNote) || !/^[A-Z0-9]+$/.test(packageType)) fail(400,"Revisa las claves de Carta Porte y empaque.");
  return {from,to,parcel:{...parcel,consignmentNote,packageType},folio:field(input.folio,60,"folio",true)};
}

function insuranceZone(zone) {
  const postalCode=field(zone?.postalCode,5,"código postal");
  if (!/^\d{5}$/.test(postalCode)) fail(400,"Revisa el código postal.");
  return {postalCode, state:field(zone.state,80,"estado"), city:field(zone.city,80,"municipio"),
    colony:field(zone.colony,80,"colonia")};
}

const hex = bytes => Array.from(new Uint8Array(bytes), n=>n.toString(16).padStart(2,"0")).join("");
const encode = data => new TextEncoder().encode(data);
const digest = async data => hex(await crypto.subtle.digest("SHA-256",encode(data)));
// Recreate the same link on any authorized device. Only its digest is stored.
async function formKey(secret) {
  if (!secret) fail(503,"No se pudo preparar el formulario.");
  const key = await crypto.subtle.importKey("raw",encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return async id => hex(await crypto.subtle.sign("HMAC",key,encode("bormex.shipping.recipient.v1:"+id)));
}

// For this WABA only. Resolve the published form on the server; never take
// an id, target or launch mode from draft text. Keep the same request when
// the lookup fails so the operator can refresh without changing transport.
const nativeName = "Bormex - Datos de envio CRM v1";
const flowCache = new Map();
async function nativeForm({env, flowAuth, flowFetch=fetch}) {
  const account=env("WHATSAPP_BUSINESS_ACCOUNT_ID");
  if (!flowAuth || !/^\d+$/.test(account || "") || !env("WHATSAPP_PHONE_NUMBER_ID")) return null;
  const cached=flowCache.get(account);
  if (cached?.until>Date.now()) return cached.result;
  const result=(async()=>{
    try {
      const auth=await flowAuth();
      if (!auth?.token || !auth.proof || !/^v\d+\.\d+$/.test(auth.version)) return null;
      const url=new URL("https://graph.facebook.com/"+auth.version+"/"+account+"/flows");
      url.searchParams.set("fields","id,name,status,validation_errors,health_status");
      url.searchParams.set("limit","100");
      url.searchParams.set("appsecret_proof",auth.proof);
      const res=await flowFetch(url,{headers:{Authorization:"Bearer "+auth.token},
        redirect:"error",signal:AbortSignal.timeout(3000)});
      if (!res.ok) return null;
      const matches=(await res.json()).data.filter(r=>r.name===nativeName && r.status==="PUBLISHED");
      if (matches.length!==1) return null;
      const row=matches[0], health=row.health_status;
      if (!/^\d+$/.test(row.id || "") || row.validation_errors?.length || !Array.isArray(health?.entities)) return null;
      // Meta may permit an existing customer-service conversation while the
      // business has limited reach. Never retry a rejected delivery automatically.
      const limited=health.can_send_message==="LIMITED";
      const restricted=health.entities.filter(e=>e.can_send_message!=="AVAILABLE");
      if (limited) {
        if (restricted.length!==1 || restricted[0].entity_type!=="BUSINESS" ||
            !restricted[0].errors?.length || !restricted[0].errors.every(e=>Number(e.error_code)===141010)) return null;
      } else if (health.can_send_message!=="AVAILABLE" || restricted.length) return null;
      return {id:row.id,limited};
    } catch { return null; }
  })();
  flowCache.set(account,{result,until:Date.now()+60000});
  return result;
}
const flowPhone=value=>{
  const digits=String(value||"").replace(/\D/g,"");
  if (/^\d{10}$/.test(digits)) return "52"+digits;
  if (/^521\d{10}$/.test(digits)) return "52"+digits.slice(3);
  return /^\d{11,15}$/.test(digits) ? digits : "";
};
async function flowChat(services,id,phone) {
  const normalized=flowPhone(phone);
  if (!normalized || id!=="whatsapp_"+normalized) return false;
  const chat=await services.findChat(id);
  return chat?.id===id && chat.channel==="whatsapp" && flowPhone(chat.phone || chat.contactId)===normalized;
}
async function formRpc(db,params) {
  const res=await db("/rest/v1/rpc/bormex_shipping_form",{method:"POST",body:JSON.stringify(params)});
  if (!res.ok) fail(503,"No se pudo consultar el formulario de envío.");
  return await res.json();
}
// A native reply cannot be submitted on the web, or applied to a second chat.
// Both transports consume the same database row atomically (one use, 72 h).
async function nativeTokens(services,chat,id) {
  const tokenFor=await formKey(services.env("SUPABASE_SERVICE_ROLE_KEY"));
  return {web:await tokenFor(uuid(id)),native:"bmx1."+await tokenFor("wa:"+chat+":"+id)};
}
// A short display reference only. Authorization still requires the full
// chat-bound request and its single-use token.
const formReference = id => "BMX-"+uuid(id).slice(0,8).toUpperCase();
export async function prepareShippingFlow({token,conversationId,to,role,confirmUtility,confirmMarketing,deviceToken}, services) {
  if (!["ads","sales"].includes(role) || !/^[0-9a-f]{64}$/.test(token || "") ||
      !await flowChat(services,conversationId,to)) fail(403,"Abre el formulario desde el chat del destinatario.");
  if (confirmUtility && confirmMarketing) fail(400,"Selecciona una sola plantilla para el formulario.");
  if ((confirmUtility || confirmMarketing) && role==="sales" && !services.env("SALES_PANEL_PASSWORD")) {
    if (typeof deviceToken!=="string" || !/^[a-f0-9]{64}$/.test(deviceToken)) fail(403,"Equipo sin autorizar.");
    const res=await services.db("/rest/v1/rpc/bormex_shipping_device",{method:"POST",
      body:JSON.stringify({p_action:"check",p_hash:await digest(deviceToken),p_id:null})});
    if (!res.ok || (await res.json())?.approved!==true) fail(403,"Equipo sin autorizar.");
  }
  const {pending}=await formRpc(services.db,{p_action:"read",p_chat:conversationId});
  if (!pending?.id) fail(409,"El formulario ya no está pendiente. Vuelve a abrir Guías.");
  const pair=await nativeTokens(services,conversationId,pending.id);
  if (pair.web!==token) fail(409,"El formulario cambió o corresponde a otra conversación.");
  const flow=await nativeForm(services);
  if (!flow) fail(503,"Formulario de WhatsApp no disponible. Pulsa Actualizar en Guías.");
  return {flowId:flow.id,flowToken:pair.native,...(confirmUtility ? {reference:formReference(pending.id)} : {})};
}
export async function receiveShippingFlow({token,conversationId,from,address:fields},services) {
  const rejected={accepted:false};
  if (typeof token!=="string" || !/^bmx1\.[0-9a-f]{64}$/.test(token) ||
      !await flowChat(services,conversationId,from)) return rejected;
  const {pending,latest}=await formRpc(services.db,{p_action:"read",p_chat:conversationId});
  const pair=pending?.id && await nativeTokens(services,conversationId,pending.id);
  if (pair?.native!==token) {
    if (latest?.id && (await nativeTokens(services,conversationId,latest.id)).native===token)
      return {accepted:true,duplicate:true};
    return rejected;
  }
  let clean;
  try {
    // Flow TextInput values normally arrive as strings. Keep a leading zero
    // in postal codes and tolerate a numeric phone from some clients.
    const phone=Number.isSafeInteger(fields?.phone) ? String(fields.phone) : fields?.phone;
    clean=address({...fields,phone},false,true);
  } catch(err) {
    if (err instanceof ShippingError && err.status===400) return rejected;
    throw err;
  }
  const data=await formRpc(services.db,{p_action:"submit",p_hash:await digest(pair.web),p_address:clean});
  if (data?.status==="submitted") return {accepted:true};
  if (data?.gone || data?.used || data?.invalid) return rejected;
  fail(503,"No se pudo confirmar el formulario de envío.");
}

async function recipientRequest(body,db,json) {
  if (!["submit","status"].includes(body?.action) || typeof body.token !== "string" || !/^[a-f0-9]{64}$/.test(body.token)) {
    fail(410,"Este enlace no está disponible. Pide a Bormex otro formulario.");
  }
  const params = {p_action:body.action,p_hash:await digest(body.token)};
  if (body.action==="submit") params.p_address=address(body.address,false,true);
  const response=await db("/rest/v1/rpc/bormex_shipping_form",{method:"POST",body:JSON.stringify(params)});
  if (!response.ok) fail(503,"No se pudo confirmar la respuesta. Vuelve a intentarlo.");
  const data=await response.json();
  if (data?.gone) fail(410,"Este enlace venció o se canceló. Pide otro a Bormex.");
  if (data?.used) fail(409,"Ya recibimos una respuesta para esta solicitud.");
  if (data?.invalid) fail(400,"Completa los datos obligatorios del domicilio.");
  if (data?.status==="submitted") return json({status:"submitted"});
  if (data?.status==="pending" && body.action==="status") return json({status:"pending",expiresAt:data.expiresAt});
  fail(503,"No se pudo confirmar la respuesta.");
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
  const {carrier,service,amount,currency,insured,declaredValue,protectionAmount} = row.chosen;
  return {
    id:row.id, createdAt:row.ordered_at, status:row.status, carrier, service, amount, currency,
    ...(insured===true ? {insured,declaredValue,protectionAmount} : {}),
    recipientName:row.recipient_name ?? row.draft?.to?.name, folio:row.folio ?? row.draft?.folio,
    message:row.message || "", tracking:row.status === "ready" ? row.tracking || "" : "",
    hasLabel:row.status === "ready" && (row.has_label ?? Boolean(row.label_url)),
    canRefresh:row.can_refresh ?? Boolean(row.shipment),
    retryDraft:row.status === "failed" ? row.retry_draft ?? row.draft : undefined,
  };
}

export async function shippingRoute(req, role, services) {
  const {db,findChat,env,provider=createSkydropx}=services;
  const headers = {"cache-control":"private, no-store","x-content-type-options":"nosniff"};
  const json = (v,status=200) => Response.json(v,{status,headers});
  let beforePurchase = false;
  // Only the adapter emits safe provider errors. Never return a database or
  // transport exception, including invalid JSON or a signed URL.
  const safeProvider = async operation => {
    try { return await operation(); }
    catch (err) { fail(502,err.message || "Skydropx no confirmó la operación."); }
  };
  try {
    const admin = role === "ads";
    if (!env("PANEL_PASSWORD") || (!admin && role !== "sales" && role !== "recipient")) {
      fail(403,"Se requiere un perfil autorizado del CRM para consultar guías.");
    }
    if (req.method !== "POST") fail(405,"Usa el panel de Guías.");
    if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") fail(415,"Formato no permitido.");
    if (Number(req.headers.get("content-length")) > 32768) fail(413,"Solicitud demasiado grande.");
    const raw = await req.text();
    if (raw.length > 32768) fail(413,"Solicitud demasiado grande.");
    let body;
    try { body=JSON.parse(raw); } catch { fail(400,"Datos de envío no válidos."); }
    if (role==="recipient") return await recipientRequest(body,db,json);
    const chat = field(body?.conversationId,512,"chat");
    const {action} = body;
    const manage = ["devices","approve-device","revoke-device","grant-buy","revoke-buy"].includes(action);
    if ((manage || action==="connect") && !admin) fail(403,"Esta operación requiere el perfil de administración.");
    if (!manage && !["overview","connect","origins","catalog","insurance","coverage","quote","proposal","choose","requote","buy","balance","refresh","label","form-info","form-link","form-cancel","form-seen","flow-status"].includes(action)) fail(400,"Acción no disponible.");
    beforePurchase = action==="buy";
    const spending = beforePurchase || action==="balance";
    const needsBrowser = !admin && !env("SALES_PANEL_PASSWORD");
    const hasToken = typeof body.deviceToken==="string" && /^[a-f0-9]{64}$/.test(body.deviceToken);
    if (!admin && (needsBrowser || spending) && !hasToken) {
      fail(403,"Actualiza el CRM y abre Guías para autorizar este navegador desde Administración.");
    }
    const conversation=await findChat(chat);
    if (conversation?.id !== chat) fail(404,"El chat ya no está disponible.");

    async function rpc(kind, params) {
      const res = await db("/rest/v1/rpc/bormex_shipping_" + kind,{method:"POST",body:JSON.stringify(params)});
      if (!res.ok) fail(503,"No se pudo confirmar la operación en el CRM. Revisa el historial.");
      const data = await res.json();
      if (data?.purchaseDenied) fail(403,"Este equipo ya no tiene permiso para comprar guías.");
      if (data?.changed) fail(409,"El formulario cambió. Actualiza los datos de este chat.");
      if (data?.protectionChanged) fail(409,"Revisa la protección y el valor declarado en la cotización actual antes de comprar.");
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
      return json({devices:result.devices.map(({id,code,createdAt,approvedAt,approved,canBuy}) =>
        ({id,code,createdAt,approvedAt,approved,canBuy:approved===true && canBuy===true}))});
    }
    // A legacy Sales session alone never unlocks saved addresses or files.
    // Check each operation, including the PDF, against the current grant.
    let canBuy=admin, browserHash;
    if (!admin && (needsBrowser || spending || (action==="overview" && hasToken))) {
      browserHash = await digest(body.deviceToken);
      const access = await rpc("device",{p_action:needsBrowser && action==="overview" ? "request" : "check",p_hash:browserHash,p_id:null});
      canBuy = access?.approved===true && access.canBuy===true;
      if (needsBrowser && access?.approved !== true) {
        if (access?.full) fail(429,"Hay varias solicitudes pendientes. Pide a Administración revisar Equipos.");
        if (action!=="overview" || !/^\d{8}$/.test(access?.code || "")) {
          fail(403,"Este navegador necesita autorización. Cierra Guías y vuelve a abrirla.");
        }
        return json({configured:false,canBuy:false,canConfigure:false,shipments:[],quotes:[],
          activation:{code:access.code,expiresAt:access.expiresAt}});
      }
    }
    if (spending && !canBuy) fail(403,"Este equipo necesita permiso de compra para consultar el saldo y pagar guías.");
    const form = (p_action,fields={}) => rpc("form",{p_action,p_chat:chat,...fields});
    async function delivery(info) {
      if (!info || conversation.channel!=="whatsapp" ||
          chat!=="whatsapp_"+flowPhone(conversation.phone || conversation.contactId)) return info;
      const active=await nativeForm(services);
      return {...info,nativeAvailable:!!active,nativeLimited:!!active?.limited};
    }
    if (action==="flow-status") {
      const phone=flowPhone(conversation.phone || conversation.contactId);
      if (!phone || conversation.channel!=="whatsapp" || chat!=="whatsapp_"+phone) fail(403,"Abre el chat de WhatsApp del destinatario.");
      const {pending}=await form("read");
      if (!pending?.id || pending.id!==body.id) return json({utilityStatus:"expired"});
      const flow=await nativeForm(services);
      if (!flow) return json({utilityStatus:"unavailable"});
      const {utilityStatus:status,marketingStatus:marketing}=await services.flowOptions(flow.id);
      if (status==="approved") return json({utilityStatus:status,utilityText:services.flowPreview(formReference(pending.id))});
      if (["pending","unavailable"].includes(status)) {
        if (marketing==="billing") return json({utilityStatus:"billing"});
        if (marketing==="approved") return json({utilityStatus:status,marketingStatus:"approved"});
      }
      return json({utilityStatus:["pending","billing"].includes(status) ? status : "unavailable"});
    }
    if (action==="form-link") {
      const tokenFor = await formKey(env("SUPABASE_SERVICE_ROLE_KEY"));
      const id=crypto.randomUUID();
      const pending=await form("link",{p_id:id,p_hash:await digest(await tokenFor(id))});
      const token=await tokenFor(uuid(pending.id));
      if (await digest(token)!==pending.hash) fail(409,"Cancela el formulario anterior para pedir nuevos datos.");
      return json(await delivery({token,pending:{id:pending.id,expiresAt:pending.expiresAt}}));
    }
    if (action==="form-info") return json(await delivery(await form("read")));
    if (action==="form-seen" || action==="form-cancel") return json(await delivery(await form(action.slice(5),{p_id:uuid(body.id)})));
    const ledger = (p_action,p_data={}) => rpc("ledger",{p_action,p_chat:chat,p_data});
    const account = (p_mode,p_credentials=null) => rpc("account",{p_mode,p_credentials});
    const clientId = env("SKYDROPX_CLIENT_ID"), clientSecret = env("SKYDROPX_CLIENT_SECRET");
    if (Boolean(clientId) !== Boolean(clientSecret)) fail(503,"La configuración de Skydropx del servidor está incompleta.");
    const preset = clientId && clientSecret ? {clientId,clientSecret} : null;
    const connected = async () => Boolean(preset || (await account("check"))?.configured);
    async function overview() {
      const [configured,history,recipientForm] = await Promise.all([connected(),ledger("history"),form("read").then(delivery).catch(()=>null)]);
      return json({
        form:recipientForm,
        configured, canBuy:canBuy && configured, canConfigure:admin && !configured,
        canManageDevices:admin,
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
        if (!Array.isArray(body.rateIds)) fail(400,"Revisa las tarifas de la propuesta.");
        params.rateIds = body.rateIds.map(v => field(v,128,"tarifa"));
        if (new Set(params.rateIds).size !== params.rateIds.length) fail(400,"No repitas tarifas en la propuesta.");
      } else {
        params.rateId = field(body.rateId,128,"tarifa");
      }
      const {item} = await ledger(action,params);
      return json(quoteSummary(item));
    }
    // Another tab may already have ordered this exact quote. Recover its
    // private history entry before touching the wallet, even if it is down.
    // reserve still serializes concurrent orders after this read.
    if (spending && body.quoteId != null) {
      const id=uuid(body.quoteId);
      try {
        await ledger("read_quote",{id,revision:revision(body.revision ?? 0)});
      } catch (error) {
        if (!(error instanceof ShippingError) || error.status!==409) throw error;
        // A stale revision can mean either an edited quote or a purchase.
        // get is scoped to this chat and returns 404 for unpurchased quotes.
        const {item}=await ledger("get",{id}).catch(lookup=>{
          if (lookup instanceof ShippingError && lookup.status===404) throw error;
          throw lookup;
        });
        if (!item?.ordered_at || item.status==="quoted") throw error;
        return json({shipment:summary(item)});
      }
    }
    const credentials = preset || await account("read");
    if (!credentials?.clientId || !credentials?.clientSecret) fail(409,"Vincula Skydropx para continuar.");
    const sky = provider(credentials);
    // Read from the linked account. Neither the draft nor a prior UI balance
    // is authoritative for payment, and no wallet data is saved on a quote.
    async function balance() {
      let amount;
      try { amount=await sky.balance(); }
      catch (error) {
        // Only log fixed categories and HTTP status, never provider content.
        const status=Number.isInteger(error?.providerStatus) ? error.providerStatus : 0;
        console.warn("crm_shipping_balance_failed",status);
        if (status===429) fail(503,"Skydropx limitó las consultas de saldo. Espera un momento y vuelve a intentarlo.");
        fail(503,"No se pudo consultar el saldo de Skydropx. Actualízalo antes de pagar.");
      }
      if (!Number.isFinite(amount) || !Number.isSafeInteger(Math.round(amount*100)) ||
          Math.round(amount*100)/100!==amount) fail(503,"Skydropx no confirmó el saldo en MXN. Actualiza el saldo.");
      return amount;
    }
    if (action === "balance") {
      const amount=await balance();
      return json({balance:amount,currency:"MXN",checkedAt:new Date().toISOString()});
    }
    if (action === "origins") return json({origins:await safeProvider(() => sky.origins())});
    if (action === "catalog") {
      if (!["package","consignment"].includes(body.kind)) fail(400,"Catálogo no disponible.");
      const query = field(body.query,120,"búsqueda",true);
      return json({items:await safeProvider(() => sky.catalog(body.kind,query))});
    }
    if (action === "insurance") {
      // An informational price lookup needs only zones and package details.
      // It cannot save a proposal, reserve a guide or return a usable rate ID.
      const parcel=parcelOf(body.draft?.parcel);
      if (!parcel.insured) fail(400,"Activa el seguro e indica el valor de la mercancía.");
      const from=insuranceZone(body.draft.from), to=insuranceZone(body.draft.to);
      const {rates}=await safeProvider(()=>sky.quote({from,to,parcel}));
      return json({preview:true,rates:rates.map(({carrier,service,amount,currency,insured,declaredValue,protectionAmount})=>
        ({carrier,service,amount,currency,insured,declaredValue,protectionAmount}))});
    }
    if (action === "quote") {
      const draft = draftOf(body.draft);
      const {rates,quotationId} = await safeProvider(() => sky.quote(draft));
      // Admin preview never saves a draft, a provider ID or a purchasable rate.
      if (admin && body.previewOnly===true) {
        return json({preview:true,rates:rates.map(({id,...rate})=>rate)});
      }
      if (!rates.length) return json({rates:[],quoteId:null});
      const {item} = await ledger("quote",{draft,rates,quotationId});
      return json(quoteSummary(item));
    }
    if (action === "coverage") {
      const params = {id:uuid(body.quoteId),revision:revision(body.revision)};
      const {insured,declaredValue} = body;
      if (typeof insured !== "boolean") fail(400,"Elige si quieres seguro para la guía.");
      const {item:saved} = await ledger("read_quote",params);
      const prior=saved.choice;
      if (!prior || !saved.rates.some(r=>r.id===prior.id && r.carrier===prior.carrier &&
          r.service===prior.service && r.amount===prior.amount && r.currency==="MXN")) {
        fail(409,"Vuelve a elegir el servicio en Tarifas antes de cambiar el seguro.");
      }
      // Only change insurance. The chat, route, service and parcel come from
      // the stored quote, never from a replacement draft sent by the browser.
      const parcel={...saved.draft.parcel};
      delete parcel.insured;
      delete parcel.declaredValue;
      if (insured) Object.assign(parcel,{insured,declaredValue});
      parcelOf(parcel);
      const {rates,quotationId} = await safeProvider(()=>sky.quote({...saved.draft,parcel}));
      const matches=rates.filter(r=>r.carrier===prior.carrier && r.service===prior.service && r.currency==="MXN");
      if (matches.length!==1) fail(409,"Skydropx no confirmó el mismo servicio para este cambio. Conservamos tu cotización. Reintenta o revisa Tarifas.");
      const [selected]=matches;
      if (!selected.id || !(selected.amount>0) || Boolean(selected.insured)!==insured ||
          (insured && (selected.declaredValue!==declaredValue || !Number.isFinite(selected.protectionAmount) ||
          selected.protectionAmount<0 || selected.protectionAmount>=selected.amount))) {
        fail(409,"Skydropx no confirmó el costo del seguro. Revisa el valor declarado y vuelve a intentarlo.");
      }
      // The same revision must still be valid after the provider responds.
      const {item}=await rpc("coverage",{p_chat:chat,p_data:{...params,quotationId,rates,rateId:selected.id,
        insured,...(insured ? {declaredValue} : {})}});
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
      const age=Date.now()-Date.parse(typeof body.balanceCheckedAt==="string" ? body.balanceCheckedAt : "");
      if (!Number.isFinite(age) || age < -30000 || age > 300000) fail(412,"Actualiza el saldo de Skydropx antes de confirmar la compra.");
      // Resolve authentication before claiming a purchase. From reserve
      // through finish no execution path repeats the shipment POST.
      const available=await balance();
      if (Math.round(available*100)<Math.round(body.amount*100)) fail(402,"El saldo de Skydropx ya no alcanza para esta guía. Actualiza el saldo.");
      const protection=body.insured===true ? {insured:true,declaredValue:body.declaredValue} : {};
      const order={id,rateId,amount:body.amount,revision:revision(body.revision ?? 0),...protection};
      const {existing,item} = admin ? await ledger("reserve",order) :
        await rpc("device_reserve",{p_hash:browserHash,p_chat:chat,p_data:order});
      if (existing) return json({shipment:summary(item)});
      beforePurchase=false;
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
    const pdfRequest = action === "label";
    if (pdfRequest && (item.status !== "ready" || !item.tracking || !item.label_url)) {
      if (item.status === "failed") return json({error:item.message || "La guía ya no está disponible.",unavailable:true},409);
      fail(409,"La etiqueta aún no está disponible. Actualiza la guía.");
    }
    if (!item.shipment) fail(409,"Verifica el envío en Skydropx antes de continuar.");
    // Signed links can outlive a cancellation or expire before the shipment.
    // Validate against the same paid shipment before serving even a cached PDF.
    const fresh = await safeProvider(() => sky.refresh(item.shipment));
    if (fresh.shipmentId !== item.shipment) fail(409,"El identificador de Skydropx no coincide con la guía guardada.");
    if (item.tracking && fresh.tracking && fresh.tracking !== item.tracking) {
      fail(409,"El número de rastreo cambió. Verifica el envío en Skydropx antes de compartir el PDF.");
    }
    if (pdfRequest) {
      if (fresh.status === "failed") {
        await ledger("refresh",{...fresh,id});
        return json({error:fresh.message || "La guía ya no está disponible.",unavailable:true},409);
      }
      if (fresh.status !== "ready" || !fresh.labelUrl || !fresh.tracking) {
        fail(409,"Skydropx aún no tiene disponible el PDF de este envío. Intenta más tarde desde Historial.");
      }
      if (body.trackingOnly === true) return json({tracking:fresh.tracking});
      const pdf = await safeProvider(() => sky.download(fresh.labelUrl));
      return new Response(pdf,{headers:{...headers,"content-type":"application/pdf",
        "content-disposition":'attachment; filename="Guia-' + id + '.pdf"'}});
    }
    const saved = await ledger("refresh",{...fresh,id});
    return json({shipment:summary(saved.item)});
  } catch (error) {
    if (error instanceof ShippingError) return json({error:error.message,...(beforePurchase ? {beforePurchase:true} : {})},error.status);
    if (role==="recipient") return json({error:"No se pudo confirmar la respuesta. Vuelve a intentarlo."},503);
    return json({error:"No se pudo confirmar la operación. Revisa el historial antes de repetir una compra."},503);
  }
}
