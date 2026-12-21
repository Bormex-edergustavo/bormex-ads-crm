// Sólo para servidor. API v1, envíos nacionales MX de un paquete.
// Contrato: https://app.skydropx.com/es-MX/api-docs.json
const API = "https://api-pro.skydropx.com/api/v1";
const CREDITS = "/finance/credits";
const MAX_PDF = 16 * 1024 * 1024;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const field = value => typeof value === "string" ? value.trim() : Number.isSafeInteger(value) ? String(value) : "";
const identifier = value => /^[a-zA-Z0-9_-]{1,128}$/.test(field(value)) ? field(value) : "";

function rejected(message) {
  return Object.assign(new Error(message), { definitive: true });
}

function apiError(status, body, path) {
  // No exponer las respuestas del proveedor. Pueden incluir datos de contacto o credenciales.
  if (status === 401 || (status === 400 && path === "/oauth/token")) {
    return rejected("Skydropx rechazó las credenciales. Revisa el ID y el secreto de la aplicación.");
  }
  if (status === 403) return rejected("La aplicación de Skydropx no tiene permiso para esta operación.");
  if (status === 429) return new Error("Skydropx alcanzó el límite de solicitudes. Espera antes de consultar de nuevo.");
  if (path === CREDITS) return new Error("Skydropx no confirmó el saldo disponible. Vuelve a consultar.");
  if (status === 409) return new Error("Skydropx ya está procesando una solicitud. Revisa el envío antes de volver a comprar.");
  if (status === 400 || status === 422) {
    const errors = body?.errors;
    if (body?.error_code === "DEBT_LIMIT_REACHED") return rejected("Skydropx bloqueó la compra por cargos extra pendientes.");
    if (typeof errors === "string" && /cr[eé]ditos suficientes|saldo insuficiente/i.test(errors)) {
      return rejected("El saldo de Skydropx es insuficiente para comprar la guía.");
    }
    if (errors?.rate_id) return rejected("La tarifa de Skydropx ya no está disponible. Vuelve a cotizar.");
    if (errors?.declared_value || errors?.package_protected) {
      return rejected("Skydropx rechazó la protección. Revisa el valor declarado y la tarifa.");
    }
    if (errors?.consignment_note || errors?.package_type || errors?.packages) {
      return rejected("Skydropx rechazó los datos del paquete. Revisa la Carta Porte y el tipo de empaque.");
    }
    if (errors?.address_from || errors?.address_to) return rejected("Skydropx rechazó una dirección. Revisa el domicilio y los datos de contacto.");
    return rejected("Skydropx rechazó la solicitud. Revisa las direcciones, el paquete y la tarifa.");
  }
  return new Error("Skydropx no confirmó la operación (HTTP " + status + ").");
}

function zone(address = {}) {
  const postal_code = field(address?.postalCode);
  const area_level1 = field(address?.state), area_level2 = field(address?.city), area_level3 = field(address?.colony);
  if (!/^\d{5}$/.test(postal_code) || !area_level1 || !area_level2 || !area_level3) {
    throw rejected("Para cotizar completa código postal, estado, municipio y colonia de origen y destino.");
  }
  return { country_code: "MX", postal_code, area_level1, area_level2, area_level3 };
}

// Usar los mismos datos al cotizar y emitir. Los borradores anteriores al
// selector de protección siempre se cotizaron con package_protected en false.
function protection(parcel) {
  const { insured, declaredValue } = parcel || {};
  if (insured === undefined || insured === false) return { package_protected: false };
  const cents = Number.isFinite(declaredValue) ? Math.round(declaredValue * 100) : NaN;
  if (insured !== true || !(declaredValue > 0) || !Number.isSafeInteger(cents) || cents / 100 !== declaredValue) {
    throw rejected("Para proteger el envío indica el valor de la mercancía en pesos, con hasta dos decimales.");
  }
  return { package_protected: true, declared_value: declaredValue };
}

function parcelSize(parcel) {
  const { weight, length, width, height } = parcel || {};
  const kg = Number(weight);
  const cm = [length, width, height].map(Number);
  if (!Number.isFinite(kg) || kg < 1 || !cm.every(n => Number.isSafeInteger(n) && n >= 1)) {
    throw rejected("Skydropx requiere un peso mínimo de 1 kg y medidas positivas en centímetros enteros.");
  }
  return { weight: kg, length: cm[0], width: cm[1], height: cm[2], ...protection(parcel) };
}

function contact(address, origin, senderEmail = "") {
  const name = field(address?.name), company = field(address?.company), phone = field(address?.phone);
  // En la emisión nacional v1 el interior se imprime dentro de street1.
  const street1 = fullStreet({ street1: address?.street, apartment_number: address?.interior });
  // National shipments require both emails. The fallback belongs only to
  // this request, never to the saved customer record or the next draft.
  const email = field(address?.email) || field(senderEmail), reference = field(address?.reference);
  if (!name || !street1 || !phone || !email) throw rejected("Completa nombre, calle con número, teléfono y correo del remitente.");
  if (name.length > 30 || company.length > 60 || street1.length > 45 || reference.length > (origin ? 30 : 40)) {
    throw rejected("Revisa los límites de Skydropx. Nombre 30, empresa 60, calle con interior 45 y referencia de origen 30 o de destino 40 caracteres.");
  }
  return { street1, name, company, phone, email, reference };
}

function price(value) {
  const amount = typeof value === "number" ? value : /^\d+(?:\.\d+)?$/.test(field(value)) ? Number(value) : NaN;
  return Number.isFinite(amount) && amount >= 0 ? amount : NaN;
}

function protectionMismatch(quotation, parcel) {
  const pkg = quotation?.packages?.[0];
  return parcel.package_protected && (pkg?.package_protected === false ||
    (pkg?.declared_value != null && price(pkg.declared_value) !== parcel.declared_value));
}

function ratesOf(quotation, parcel) {
  const rates = new Map();
  const pkg = quotation?.packages?.[0];
  if (protectionMismatch(quotation,parcel)) return [];
  for (const row of Array.isArray(quotation?.rates) ? quotation.rates : []) {
    const status = field(row?.status).toLowerCase();
    if (row?.success === false || row?.requires_origin_verification || row?.error_messages?.length) continue;
    if (status ? !["approved", "price_found_internal", "price_found_external", "success"].includes(status) : row?.success !== true) continue;
    if (field(row.currency_code).toUpperCase() !== "MXN") continue;
    const id = identifier(row.id);
    const carrier = field(row.provider_display_name) || field(row.provider_name);
    const service = field(row.provider_service_name) || field(row.provider_service_code);
    // El total incluye los cargos de la tarifa. El monto base puede ser menor.
    const amount = price(row.total);
    if (!id || !carrier || !service || !(amount > 0)) continue;
    const days = /^\d+$/.test(field(row.days)) ? Number(row.days) : null;
    const rate = { id, carrier, service, amount, currency: "MXN", days };
    if (parcel.package_protected) {
      // El total protegido ya incluye la tarifa y la protección. No cobrar
      // sólo el envío ni inventar un precio si la paquetería no lo confirmó.
      const protectedTotal = price(row.total_value_with_protection);
      const protectionAmount = price(row.protection_value_total);
      // Some MX rates have a nullable insurable flag. Require the package
      // confirmation, matching declared value and positive fee in that case.
      const packageConfirmed = pkg?.package_protected===true && price(pkg.declared_value)===parcel.declared_value;
      const eligible = row.insurable===true || (packageConfirmed && protectionAmount>0 &&
        [null,"true",1,"1"].includes(row.insurable));
      // Never show a premium that disagrees with the charge, even by a cent.
      const [base,fee,total] = [amount,protectionAmount,protectedTotal].map(n=>Math.round(n*100));
      if (!eligible || ![base,fee,total].every(Number.isSafeInteger) || base<=0 || fee<0 ||
          base+fee!==total || Math.abs(total/100-protectedTotal)>1e-9 || Math.abs(fee/100-protectionAmount)>1e-9) continue;
      Object.assign(rate, { amount: protectedTotal, insured: true, declaredValue: parcel.declared_value, protectionAmount });
    }
    rates.set(id, rate);
  }
  return [...rates.values()].sort((a, b) => a.amount - b.amount);
}

function safeLabel(value, base) {
  if (!field(value)) return "";
  try {
    const url = new URL(value, base);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return "";
    if (!/^(?:[a-z0-9-]+\.)*skydropx\.com$/.test(url.hostname)) return "";
    return url.href;
  } catch {
    return "";
  }
}

function shipmentResult(body, expectedId) {
  const data = body?.data ?? body;
  const attrs = data?.attributes ?? data;
  const shipmentId = identifier(data?.id ?? attrs?.id);
  if (!shipmentId || (expectedId && shipmentId !== expectedId) || (attrs?.id && attrs.id !== shipmentId)) {
    throw new Error("Skydropx no confirmó el identificador del envío. Verifica la operación en tu cuenta antes de volver a comprar.");
  }
  const packageId = data.relationships?.packages?.data?.[0]?.id;
  const included = Array.isArray(body.included) ? body.included : [];
  const entry = included.find(row => /^packages?$/i.test(row?.type) && (!packageId || row.id === packageId)
    && (!row.relationships?.shipment?.data?.id || row.relationships.shipment.data.id === shipmentId));
  const pkg = entry?.attributes ?? attrs.packages?.[0];
  const tracking = field(pkg?.tracking_number) || field(attrs.master_tracking_number) || field(attrs.tracking_number);
  const labelUrl = safeLabel(pkg?.label_url || attrs.label_url);
  const state = field(attrs.workflow_status || attrs.status).toLowerCase();
  const refunded = field(attrs.payment_status).toLowerCase() === "refunded";
  const cancelled = ["cancelled", "canceled"].includes(state);
  const failed = refunded || cancelled || ["failed", "error", "failure", "rejected"].includes(state);
  if (failed) {
    // Only disclose the normalized state, never a raw provider error.
    const message = refunded ? "Skydropx marcó la guía como reembolsada." :
      cancelled ? "Skydropx marcó la guía como cancelada." : "Skydropx reportó un fallo al generar la guía.";
    return { shipmentId, tracking, labelUrl: "", status: "failed", message };
  }
  const ready = tracking && labelUrl && !["pending", "processing", "queued"].includes(state);
  return { shipmentId, tracking, labelUrl, status: ready ? "ready" : "pending" };
}

// El número exterior suele venir incluido en street1, pero algunas plantillas
// lo guardan aparte. Conservar el interior si también viene por separado.
function fullStreet(address) {
  let street = field(address.street1);
  if (!street) return "";
  const number = field(address.street_number), unit = field(address.apartment_number);
  if (number && !street.toLowerCase().split(/[\s,#]+/).includes(number.toLowerCase())) street += " " + number;
  const existingUnit = street.match(/\b(?:int(?:erior)?|depto|departamento|apartamento)\.?\s*#?\s*(.+)$/i)?.[1];
  if (unit && existingUnit?.toLowerCase() !== unit.toLowerCase()) street += " Int. " + unit;
  return street.trim();
}

async function readPdf(response) {
  if (Number(response.headers.get("content-length")) > MAX_PDF || !response.body) {
    await response.body?.cancel();
    throw new Error();
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PDF) {
      await reader.cancel();
      throw new Error();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const decoder = new TextDecoder();
  if (decoder.decode(bytes.subarray(0, 5)) !== "%PDF-" || !decoder.decode(bytes.subarray(-1024)).includes("%%EOF")) throw new Error();
  return bytes;
}

export function createSkydropx({ clientId, clientSecret, fetchImpl = fetch }) {
  let token = "", expires = 0, authorizing, nextCall = 0;

  async function request(path, data, bearer, timeout = 12000) {
    const headers = { Accept: "application/json" };
    if (bearer) headers.Authorization = "Bearer " + bearer;
    if (data) headers["Content-Type"] = "application/json";
    let response, payload;
    try {
      response = await fetchImpl(API + path, {
        method: data ? "POST" : "GET", headers, body: data ? JSON.stringify(data) : undefined,
        ...(path === CREDITS ? { cache: "no-store" } : {}),
        signal: AbortSignal.timeout(timeout), redirect: "error",
      });
      payload = await response.json().catch(error => {
        if (error instanceof SyntaxError) return null;
        throw error;
      });
    } catch {
      if (path === CREDITS || path === "/oauth/token") {
        throw Object.assign(new Error("No se pudo conectar con Skydropx. Inténtalo de nuevo."), { transient:true });
      }
      throw new Error("No se pudo confirmar la respuesta de Skydropx. Revisa tu cuenta antes de repetir una compra.");
    }
    if (!response.ok) {
      const error=apiError(response.status,payload,path);
      if (path === CREDITS || path === "/oauth/token") {
        error.providerStatus=response.status;
        error.transient=[408,429,500,502,503,504].includes(response.status);
        const after=response.headers.get("retry-after");
        if (after) error.retryMs=/^\d+$/.test(after) ? Number(after)*1000 : Date.parse(after)-Date.now();
      }
      throw error;
    }
    if (!payload || typeof payload !== "object") throw new Error("Skydropx devolvió una respuesta incompleta. Comprueba el estado en tu cuenta.");
    return payload;
  }

  async function authorize() {
    if (!field(clientId) || !field(clientSecret)) throw rejected("Faltan las credenciales de Skydropx.");
    const result = await request("/oauth/token", {
      grant_type: "client_credentials", client_id: field(clientId), client_secret: field(clientSecret),
    });
    token = field(result.access_token);
    if (!token) throw new Error("No se recibió un token válido de Skydropx.");
    expires = Date.now() + (Math.min(Number(result.expires_in) || 7200, 7200) - 60) * 1000;
  }

  async function verify() {
    if (!token || Date.now() >= expires) {
      authorizing ??= authorize().finally(() => { authorizing = undefined; });
      await authorizing;
    }
    return true;
  }

  async function api(path, data, timeout) {
    await verify();
    // La API admite hasta dos solicitudes por segundo por token.
    const now = Date.now(), start = Math.max(now, nextCall);
    nextCall = start + 525;
    if (start > now) await wait(start - now);
    return request(path, data, token, timeout);
  }

  async function balance() {
    // Retry only this read, once, after a short interruption or rate limit.
    // Never wrap a purchase, a quotation or an invalid wallet in this retry.
    const read = () => api(CREDITS,undefined,6000);
    const { data, meta } = await read().catch(async error=>{
      const delay=Math.max(1100,error.retryMs ?? 0);
      if (!error.transient || !Number.isFinite(delay) || delay>3000) throw error;
      await wait(delay);
      return read();
    });
    // El saldo ya está en pesos. Una deuda o un saldo cero son válidos.
    // Una respuesta incompleta o imprecisa no debe autorizar una compra.
    const amount = data?.balance;
    const cents = Number.isFinite(amount) ? Math.round(amount * 100) : NaN;
    const rounded = cents / 100;
    // Al restar un cargo pueden quedar unas unidades de precisión binaria.
    // Acotar también en pesos evita ampliar el margen para saldos grandes.
    const tolerance = Math.min(1e-9, 4 * Number.EPSILON * Math.max(1, Math.abs(rounded)));
    if (data?.currency !== "MXN" || (meta?.country_code != null && meta.country_code !== "MX") ||
        !Number.isSafeInteger(cents) || Math.abs(rounded - amount) > tolerance) {
      throw new Error("Skydropx no devolvió un saldo válido en MXN.");
    }
    return rounded;
  }

  async function quote(draft) {
    const parcel = parcelSize(draft?.parcel);
    let result = await api("/quotations", { quotation: {
      address_from: zone(draft?.from), address_to: zone(draft?.to), parcels: [parcel],
    } });
    const quotationId = identifier(result.id ?? result.quotation_id);
    if (!quotationId) throw new Error("Skydropx no devolvió un identificador de cotización.");
    const deadline = Date.now() + 10000;
    let rates = ratesOf(result, parcel);
    let rechecked = false;
    for (let attempt = 0; attempt < 12; attempt++) {
      // Some protected quotes complete before an itemized price is available.
      // Re-read that same quotation once. Never retry a POST or switch coverage.
      if (result.is_completed === true) {
        if (rates.length || !parcel.package_protected || rechecked || protectionMismatch(result,parcel)) break;
        rechecked = true;
      }
      await wait(750);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      try {
        result = await api("/quotations/" + quotationId, undefined, remaining);
      } catch (error) {
        if (!rates.length || error.definitive) throw error;
        break;
      }
      if ((result.id && result.id !== quotationId) || (result.quotation_id && result.quotation_id !== quotationId))
        throw new Error("La cotización recibida no coincide con la solicitada.");
      rates = ratesOf(result, parcel);
      if (rechecked) break;
    }
    if (result.is_completed !== true && !rates.length) throw new Error("Skydropx aún no tiene tarifas disponibles. Vuelve a cotizar en unos segundos.");
    return { quotationId, rates };
  }

  async function buy(draft, rateId) {
    const rate_id = identifier(rateId);
    const consignment_note = field(draft?.parcel?.consignmentNote), package_type = field(draft?.parcel?.packageType);
    if (!rate_id || !consignment_note || !package_type) throw rejected("Selecciona tarifa, código de Carta Porte y tipo de empaque.");
    // La tarifa ya contiene las zonas y medidas. El folio del CRM no es un order_id de Skydropx.
    // Un solo POST. El proveedor deduplica el mismo rate_id con unique_shipment.
    const sender = contact(draft?.from, true);
    return shipmentResult(await api("/shipments", { shipment: {
      rate_id, unique_shipment: true, address_from: sender, address_to: contact(draft?.to, false, sender.email),
      packages: [{ package_number: "1", consignment_note, package_type, ...protection(draft.parcel) }],
    } }, 20000));
  }

  async function refresh(shipmentId) {
    const id = identifier(shipmentId);
    if (!id) throw new Error("Falta un identificador válido de envío.");
    return shipmentResult(await api("/shipments/" + id), id);
  }

  async function download(labelUrl) {
    let url = safeLabel(labelUrl);
    // Las URLs de etiquetas son firmadas. Nunca se reenvían credenciales ni se sigue un salto sin validarlo.
    const signal = AbortSignal.timeout(15000);
    try {
      for (let hop = 0; url && hop <= 3; hop++) {
        const response = await fetchImpl(url, { method: "GET", redirect: "manual", credentials: "omit", signal });
        if (response.status === 200) return await readPdf(response);
        await response.body?.cancel();
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        url = safeLabel(response.headers.get("location"), url);
      }
    } catch { /* Conservar en privado la URL firmada y los errores de red. */ }
    throw new Error("No se pudo obtener un PDF válido de Skydropx. Verifica la guía en tu cuenta.");
  }

  async function origins() {
    const templates = [];
    for (let page = 1; page <= 20; page++) {
      const result = await api("/address_templates?page=" + page + "&per_page=20");
      if (!Array.isArray(result.data)) throw new Error("Skydropx no devolvió la lista de direcciones.");
      for (const row of result.data) {
        if (row?.address_type === "from" && field(row.address?.country_code).toUpperCase() === "MX") templates.push(row);
      }
      if (!(result.meta?.next_page || Number(result.meta?.total_pages) > page)) break;
    }
    return templates.sort((a, b) => Number(!!b.default) - Number(!!a.default)).map(({ address: a }) => ({
      name: field(a.name), company: field(a.company), phone: field(a.phone), email: field(a.email),
      street: fullStreet(a), postalCode: field(a.postal_code), state: field(a.area_level1),
      city: field(a.area_level2), colony: field(a.area_level3), reference: field(a.reference),
    }));
  }

  async function catalog(kind, query) {
    if (!["consignment", "package"].includes(kind)) throw new Error("Catálogo de Skydropx desconocido.");
    const note = kind === "consignment", value = field(query);
    const params = new URLSearchParams({ per_page: "20" });
    if (value) {
      if (note) params.set(/^\d{8}$/.test(value) ? "consignment_note" : "description", value);
      else if (/^\d[A-Za-z0-9]{0,5}$/.test(value)) params.set("code", value.toUpperCase());
      else params.set("name", value);
    }
    const path = "/shipments/" + (note ? "consignment_notes" : "packagings") + "?";
    let result = await api(path + params);
    if (!note && params.has("name") && /^[a-z]{2,4}$/i.test(value) && result.data?.length === 0) {
      params.delete("name");
      params.set("code", value.toUpperCase());
      result = await api(path + params);
    }
    if (!Array.isArray(result.data)) throw new Error("Skydropx no devolvió el catálogo solicitado.");
    return result.data.map(row => ({
      code: field(note ? row?.consignment_note : row?.code), name: field(note ? row?.description : row?.name),
    })).filter(item => item.code && item.name);
  }

  return { verify, balance, quote, buy, refresh, download, origins, catalog };
}
