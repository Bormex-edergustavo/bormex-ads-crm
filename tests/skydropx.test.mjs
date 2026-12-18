import test from "node:test";
import assert from "node:assert/strict";
import { createSkydropx } from "../supabase/functions/bormex-crm/skydropx.mjs";

const from = {
  name: "Origen", company: "Taller", phone: "5555555555", email: "test@example.org", street: "Avenida 1",
  postalCode: "01000", city: "Álvaro Obregón", state: "Ciudad de México", colony: "San Ángel", reference: "Portón",
};
const draft = {
  from, to: { ...from, name: "Destino", postalCode: "64000", city: "Monterrey", state: "Nuevo León", colony: "Centro" },
  parcel: { length: "25", width: 20, height: 10, weight: 1.5, consignmentNote: "53102400", packageType: "4G" },
  folio: "BM-TEST",
};
const rate = {
  id: "rate-1", success: true, status: "approved", provider_name: "fedex", provider_display_name: "FedEx",
  provider_service_name: "Exprés", currency_code: "MXN", total: "131.50", amount: "95.32", days: "2",
};
const realShape = { id: "q1", is_completed: true, rates: [rate] };
const labelUrl = "https://api-pro.skydropx.com/cloud/storage/blobs/proxy/test/guia.pdf?signature=privada";
const pdf = new TextEncoder().encode("%PDF-1.5\n1 0 obj\nendobj\n%%EOF\n");
const credentials = { clientId: "id-prueba", clientSecret: "secreto-prueba" };
const asJson = (value, status = 200) => Response.json(value, { status });

function fake(t, responses, auth = () => asJson({ access_token: "token-prueba", expires_in: 7200 })) {
  const calls = [];
  const waits = [];
  // Emula el paso de los intervalos de sondeo sin esperar al reloj de pared.
  t.mock.method(globalThis, "setTimeout", (callback, ms) => {
    waits.push(ms);
    queueMicrotask(callback);
  });
  const client = createSkydropx({ ...credentials, fetchImpl: async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ url, pathname, searchParams, ...options, body: options.body ? JSON.parse(options.body) : undefined });
    if (pathname === "/api/v1/oauth/token") return auth();
    const next = responses.shift();
    if (!next) throw new Error("Solicitud inesperada");
    return typeof next === "function" ? next() : next;
  } });
  return { client, calls, waits };
}

test("OAuth en servidor, sin exponer el token, con una sola autenticación por cliente", async t => {
  const { client, calls } = fake(t, []);
  assert.deepEqual(await Promise.all([client.verify(), client.verify()]), [true, true]);
  assert.equal(calls.length, 1);
  const [auth] = calls;
  assert.equal(auth.url, "https://api-pro.skydropx.com/api/v1/oauth/token");
  assert.equal(auth.method, "POST");
  assert.equal(auth.redirect, "error");
  assert.deepEqual(auth.body, { client_id: credentials.clientId, client_secret: credentials.clientSecret, grant_type: "client_credentials" });
  assert.ok(auth.signal);
  await assert.rejects(createSkydropx({ fetchImpl: () => assert.fail() }).verify(), { definitive: true });
});

test("La cotización envía sólo zona y medidas, espera precios finales y usa el total en pesos", async t => {
  const { client, calls, waits } = fake(t, [
    asJson({ quotation_id: "q1" }, 201),
    asJson({ id: "q1", is_completed: false, rates: [{ ...rate, status: "pending" }] }),
    asJson({ ...realShape, rates: [
      rate, rate, { ...rate, id: "rate-2", status: "price_found_external", total: 108, days: null },
      ...[{ success: false }, { status: "pending" }, { status: "no_coverage" }, { currency_code: "USD" }, { status: "not_applicable" },
        { requires_origin_verification: true }, { total: "0" }, { total: null }, { total: "NaN" },
        { error_messages: [{ error_message: "No puede enviarse" }] }].map((entry, i) => ({ ...rate, id: "bad-" + i, ...entry })),
    ] }),
  ]);
  assert.deepEqual(await client.quote(draft), {
    quotationId: "q1", rates: [
      { id: "rate-2", carrier: "FedEx", service: "Exprés", amount: 108, currency: "MXN", days: null },
      { id: "rate-1", carrier: "FedEx", service: "Exprés", amount: 131.5, currency: "MXN", days: 2 },
    ],
  });
  assert.equal(calls.length, 4);
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[1].pathname, "/api/v1/quotations");
  assert.equal(calls[1].headers.Authorization, "Bearer token-prueba");
  assert.deepEqual(calls[1].body, { quotation: {
    address_from: { country_code: "MX", postal_code: "01000", area_level1: from.state, area_level2: from.city, area_level3: from.colony },
    address_to: { country_code: "MX", postal_code: "64000", area_level1: "Nuevo León", area_level2: "Monterrey", area_level3: "Centro" },
    parcels: [{ weight: 1.5, length: 25, width: 20, height: 10, package_protected: false }],
  } });
  assert.ok(calls.slice(2).every(c => c.method === "GET" && c.pathname === "/api/v1/quotations/q1"));
  assert.ok(waits.length >= 2 && waits.every(ms => ms >= 500));
});

test("El sondeo está limitado y permite conservar tarifas válidas parciales", async t => {
  const { client, calls } = fake(t, Array.from({ length: 15 }, () => asJson({ ...realShape, is_completed: false })));
  const quote = await client.quote(draft);
  assert.equal(quote.rates.length, 1);
  assert.ok(calls.length > 2 && calls.length <= 14);
});

test("No presenta tarifas pendientes como comprables", async t => {
  const { client } = fake(t, [asJson({ ...realShape, rates: [{ ...rate, status: "pending" }] })]);
  assert.deepEqual(await client.quote(draft), { quotationId: "q1", rates: [] });
});

test("Faltantes o medidas inválidas se rechazan antes de llamar al proveedor", async t => {
  const { client, calls } = fake(t, []);
  await assert.rejects(client.quote({ ...draft, parcel: { ...draft.parcel, height: 2.5 } }), { definitive: true });
  await assert.rejects(client.quote({ ...draft, to: { ...draft.to, colony: "" } }), { definitive: true });
  await assert.rejects(client.buy({ ...draft, to: { ...draft.to, street: "a".repeat(46) } }, rate.id), { definitive: true });
  await assert.rejects(client.buy({ ...draft, parcel: {} }, rate.id), { definitive: true });
  await assert.rejects(client.buy(draft, ""), { definitive: true });
  await assert.rejects(client.refresh("../oauth/token"));
  assert.equal(calls.length, 0);
});

test("Compra una vez sin seguro y sólo hace GET para recuperar rastreo y PDF del paquete correcto", async t => {
  const shipmentId = "s-01";
  const { client, calls } = fake(t, [
    asJson({ data: { id: shipmentId, attributes: { workflow_status: "pending", payment_status: "paid" } } }, 202),
    asJson({
      data: { id: shipmentId, attributes: { workflow_status: "success", order_detail_url: "https://app.skydropx.com/details.pdf" },
        relationships: { packages: { data: [{ type: "packages", id: "pkg-1" }] } } },
      included: [
        { id: "dest", type: "addresses", attributes: { name: "contacto" } },
        { id: "pkg-2", type: "packages", attributes: { tracking_number: "otro", label_url: "https://app.skydropx.com/otro.pdf" } },
        { id: "pkg-1", type: "package", attributes: { tracking_number: "001122", label_url: labelUrl } },
      ],
    }),
  ]);
  assert.deepEqual(await client.buy(draft, rate.id), { shipmentId, tracking: "", labelUrl: "", status: "pending" });
  assert.deepEqual(await client.refresh(shipmentId), { shipmentId, tracking: "001122", labelUrl, status: "ready" });
  assert.deepEqual(calls.slice(1).map(c => [c.method, c.pathname]), [["POST", "/api/v1/shipments"], ["GET", "/api/v1/shipments/s-01"]]);
  const contact = ({ name, phone, company, email, street, reference }) => ({ name, phone, company, email, street1: street, reference });
  assert.deepEqual(calls[1].body, { shipment: {
    rate_id: rate.id, unique_shipment: true, address_from: contact(draft.from), address_to: contact(draft.to),
    packages: [{ package_number: "1", consignment_note: "53102400", package_type: "4G", package_protected: false }],
  } });
  assert.equal(calls[1].redirect, "error");
});

test("Valida identificador, origen de la etiqueta y estado real", async t => {
  const { client } = fake(t, [
    asJson({ data: { id: "s1", attributes: { workflow_status: "failed", error_detail: { error_message: "no compartir" } } } }),
    asJson({ data: { id: "s1", attributes: { workflow_status: "success", master_tracking_number: "00001", label_url: "https://example.org/token" } } }),
    asJson({ data: { id: "otro" } }),
  ]);
  assert.equal((await client.refresh("s1")).status, "failed");
  assert.deepEqual(await client.refresh("s1"), { shipmentId: "s1", tracking: "00001", labelUrl: "", status: "pending" });
  await assert.rejects(client.refresh("s1"), /identificador/);
});

for (const [status, definitive] of [[400, true], [401, true], [403, true], [422, true], [408, false], [409, false],
  [429, false], [500, false], [503, false], ["timeout", false], ["malformed", false], ["empty", false]]) {
  test("Compra sin reenvío, con error seguro ante " + status, async t => {
    const confidential = "no-mostrar-test";
    const response = status === "timeout" ? () => { throw new DOMException(confidential, "TimeoutError"); }
      : status === "malformed" ? new Response(confidential, { status: 202 })
      : status === "empty" ? asJson({ data: {} }, 202)
      : asJson({ errors: confidential }, status);
    const { client, calls } = fake(t, [response]);
    await assert.rejects(client.buy(draft, rate.id), error => {
      assert.equal(!!error.definitive, definitive);
      assert.doesNotMatch(error.message, /no-mostrar-test|secreto-prueba|token-prueba/);
      return true;
    });
    assert.equal(calls.length, 2);
  });
}

test("Las credenciales rechazadas detienen la compra sin divulgar ningún secreto", async t => {
  const { client, calls } = fake(t, [], () => asJson({ error: "no-mostrar" }, 401));
  await assert.rejects(client.buy(draft, rate.id), { definitive: true, message: /credenciales/ });
  assert.equal(calls.length, 1);
});

test("Descarga sólo PDF íntegro desde el dominio autorizado, sin credenciales incluso tras una redirección", async t => {
  const { client, calls } = fake(t, [
    new Response(null, { status: 302, headers: { Location: "/rails/active_storage/test.pdf" } }),
    new Response(pdf, { headers: { "Content-Type": "application/octet-stream" } }),
  ]);
  assert.deepEqual(await client.download(labelUrl), pdf);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => !c.headers?.Authorization && c.credentials === "omit" && c.redirect === "manual"));
  assert.equal(calls[1].url, "https://api-pro.skydropx.com/rails/active_storage/test.pdf");
});

test("Rechaza URLs externas, puertos, credenciales, redirecciones externas y PDF truncado o excesivo", async t => {
  const { client, calls } = fake(t, [
    new Response(null, { status: 302, headers: { Location: "https://example.org/test.pdf" } }),
    new Response("texto", { headers: { "Content-Type": "application/pdf" } }),
    new Response("%PDF-1.4\n"),
    new Response(pdf, { headers: { "Content-Length": String(17 * 1024 * 1024) } }),
  ]);
  for (const url of ["http://api-pro.skydropx.com/a", "https://skydropx.com.example.org/", "https://otroskydropx.com/a",
    "https://secret@skydropx.com", "https://skydropx.com:4443/", "http://localhost", "data:text/plain,abc"]) {
    await assert.rejects(client.download(url), /PDF/);
  }
  assert.equal(calls.length, 0);
  for (let i = 0; i < 4; i++) await assert.rejects(client.download(labelUrl), error => !error.message.includes("privada"));
  assert.equal(calls.length, 4);
});

test("Importa sólo direcciones mexicanas de origen, pagina y coloca primero la predeterminada", async t => {
  const address = { name: from.name, company: from.company, email: from.email, phone: from.phone, street1: from.street,
    postal_code: from.postalCode, area_level1: from.state, area_level2: from.city, area_level3: from.colony, country_code: "MX",
    reference: from.reference, tax_id_number: "no-compartir" };
  const { client, calls } = fake(t, [
    asJson({ data: [{ address_type: "from", address: { ...address, name: "Otro" } }, { address_type: "to", address },
      { address_type: "from", address: { ...address, country_code: "US" } }], meta: { next_page: 2 } }),
    asJson({ data: [{ address_type: "from", default: true, address }], meta: { next_page: null, total_pages: 2 } }),
  ]);
  assert.deepEqual(await client.origins(), [from, { ...from, name: "Otro" }]);
  assert.equal(calls[2].searchParams.get("page"), "2");
});

test("Consulta Carta Porte y empaques por nombre o código exacto", async t => {
  const note = { data: [{ consignment_note: 53102400, description: "Artículo" }] };
  const box = { data: [{ code: "4G", name: "Caja" }] };
  const { client, calls } = fake(t, [asJson(note), asJson(note), asJson(box), asJson(box)]);
  assert.deepEqual(await client.catalog("consignment", "artículo & ropa"), [{ code: "53102400", name: "Artículo" }]);
  await client.catalog("consignment", "53102400");
  assert.deepEqual(await client.catalog("package", "caja"), box.data);
  await client.catalog("package", "4g");
  assert.equal(calls[1].pathname, "/api/v1/shipments/consignment_notes");
  assert.equal(calls[1].searchParams.get("description"), "artículo & ropa");
  assert.equal(calls[2].searchParams.get("consignment_note"), "53102400");
  assert.equal(calls[3].pathname, "/api/v1/shipments/packagings");
  assert.equal(calls[3].searchParams.get("name"), "caja");
  assert.equal(calls[4].searchParams.get("code"), "4G");
  await assert.rejects(client.catalog("otra", ""), /Catálogo/);
  assert.equal(calls.length, 5);
});

test("La plantilla conserva número e interior separados sin repetirlos en una dirección completa", async t => {
  const template = street1 => ({ address_type: "from", address: {
    country_code: "MX", street1, street_number: "31", apartment_number: "B",
  } });
  const { client } = fake(t, [asJson({ data: [template("Calle 8"), template("Calle 8 #31 Int. B")] })]);
  assert.deepEqual((await client.origins()).map(o => o.street), ["Calle 8 31 Int. B", "Calle 8 #31 Int. B"]);
});

test("Si el empaque es una clave de letras sin coincidencias por nombre, consulta el código", async t => {
  const { client, calls } = fake(t, [asJson({ data: [] }), asJson({ data: [{ name: "Ejemplo", code: "ABC" }] })]);
  assert.deepEqual(await client.catalog("package", "abc"), [{ name: "Ejemplo", code: "ABC" }]);
  assert.equal(calls[1].searchParams.get("name"), "abc");
  assert.equal(calls[2].searchParams.get("code"), "ABC");
});

test("Una desconexión al leer una respuesta no acredita rechazo definitivo", async t => {
  const { client, calls } = fake(t, [{ status: 422, ok: false, async json() { throw new DOMException("red", "TimeoutError"); } }]);
  await assert.rejects(client.buy(draft, rate.id), error => !error.definitive);
  assert.equal(calls.length, 2);
});
