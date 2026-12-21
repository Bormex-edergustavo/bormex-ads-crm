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

test("El saldo es una lectura actual en pesos, incluso con cero o deuda", async t => {
  const { client, calls } = fake(t, [
    asJson({ data: { balance: 1500.5, currency: "MXN" }, meta: { country_code: "MX" } }),
    asJson({ data: { balance: 0, currency: "MXN" }, meta: { country_code: null } }),
    asJson({ data: { balance: -45.01, currency: "MXN" } }),
    asJson({ data: { balance: 0.29, currency: "MXN" } }),
  ]);
  for (const amount of [1500.5, 0, -45.01, 0.29]) assert.equal(await client.balance(), amount);
  assert.equal(calls.length, 5);
  for (const call of calls.slice(1)) {
    assert.equal(call.url, "https://api-pro.skydropx.com/api/v1/finance/credits");
    assert.equal(call.method, "GET");
    assert.equal(call.headers.Authorization, "Bearer token-prueba");
    assert.equal(call.body, undefined);
    assert.equal(call.redirect, "error");
    assert.equal(call.cache, "no-store");
    assert.ok(call.signal);
  }
});

test("Normaliza el residuo binario del saldo después de un cargo sin redondear fracciones reales de centavo", async t => {
  const valid = [
    [1700.23 - 110.11, 1590.12],
    [1200.12 - 120.13, 1079.99],
    [0.1 - 0.3, -0.20],
  ];
  const invalid = ["1590.12", 1590.121, 1590.119, -1590.121, 1590.120000001, 1e10 + 0.000005];
  const { client } = fake(t, [...valid.map(([raw]) => raw), ...invalid]
    .map(balance => asJson({ data: { balance, currency: "MXN" } })));
  for (const [raw, expected] of valid) {
    assert.notEqual(raw, expected);
    assert.equal(await client.balance(), expected);
  }
  for (const _ of invalid) await assert.rejects(client.balance(), /saldo válido en MXN/);
});

test("No presume saldo si la moneda, el país o el importe son inválidos", async t => {
  const invalid = [
    {}, { data: null }, { data: { balance: 100 } }, { data: { balance: 100, currency: "USD" } },
    { data: { balance: 100, currency: "MXN" }, meta: { country_code: "CO" } },
    ...[null, undefined, false, "", "100", [100], 0.001, Number.MAX_SAFE_INTEGER]
      .map(balance => ({ data: { balance, currency: "MXN" } })),
  ];
  const { client } = fake(t, invalid.map(value => asJson(value)));
  for (const _ of invalid) await assert.rejects(client.balance(), /saldo válido en MXN/);
});

test("Errores permanentes y respuestas inválidas no filtran datos ni disparan reintentos", async t => {
  const { client, calls } = fake(t, [
    ...[401, 403, 409, 422].map(status => asJson({ errors: "dato-privado" }, status)),
    new Response("<html>dato-privado</html>"),
    new Response("{}", {status:429,headers:{"retry-after":"60"}}),
  ]);
  for (let i = 0; i < 6; i++) {
    await assert.rejects(client.balance(), error => {
      assert.match(error.message, /Skydropx/);
      assert.doesNotMatch(error.message, /dato-privado|token-prueba|secreto-prueba|compra/);
      return true;
    });
    assert.equal(calls.length, i + 2);
  }
  assert.ok(calls.slice(1).every(call => call.method === "GET" && call.pathname === "/api/v1/finance/credits"));
});

test("Reintenta solo el saldo una vez tras un fallo temporal y respeta Retry-After",async t=>{
  const ok=()=>asJson({data:{balance:198.01,currency:"MXN"}});
  const {client,calls,waits}=fake(t,[
    new Response("{}", {status:429,headers:{"retry-after":"2"}}),ok(),
    asJson({},503),ok(),
    ()=>{throw new DOMException("sin red","TimeoutError");},ok(),
    asJson({},500),asJson({secret:"dato-privado"},500),
  ]);
  for(let i=0;i<3;i++)assert.equal(await client.balance(),198.01);
  await assert.rejects(client.balance(),err=>err.providerStatus===500 && !err.message.includes("dato-privado"));
  assert.ok(waits.includes(2000));
  assert.equal(calls.length,9);
  assert.ok(calls.slice(1).every(c=>c.method==="GET" && c.pathname.endsWith("/finance/credits")));
});

test("Reintenta autenticación temporal únicamente al consultar el saldo",async t=>{
  let auths=0;
  const {client,calls}=fake(t,[asJson({data:{balance:1,currency:"MXN"}})],
    ()=>++auths===1 ? asJson({},503) : asJson({access_token:"test"}));
  assert.equal(await client.balance(),1);
  assert.deepEqual(calls.map(x=>x.pathname),["/api/v1/oauth/token","/api/v1/oauth/token","/api/v1/finance/credits"]);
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

const insured = {
  ...draft, to: { ...draft.to, interior: " 4B " },
  parcel: { ...draft.parcel, insured: true, declaredValue: 1075.29 },
};
const protectedRate = { ...rate, insurable: true, protection_value_total: "22.30", total_value_with_protection: 153.8 };

test("La protección usa el mismo valor al cotizar y emitir y ordena por total protegido sin duplicar el cargo", async t => {
  const { client, calls } = fake(t, [
    asJson({ quotation_id: "q1" }, 201),
    asJson({ ...realShape, packages: [{ package_protected: true, declared_value: "1075.29" }], rates: [
      protectedRate,
      { ...protectedRate, id: "r2", total: 135, protection_value_total: 13.5, total_value_with_protection: "148.50" },
      ...[{ insurable: false }, { insurable: undefined }, { insurable: "false" }, { total_value_with_protection: null },
        { total_value_with_protection: "NaN" }, { total_value_with_protection: "131.50" }, { total_value_with_protection: 1 },
        { protection_value_total: -100 }, { protection_value_total: "" }, { protection_value_total: undefined },
        { currency_code: "USD" }].map((r,i) => ({ ...protectedRate, ...r, id: "descartada-" + i })),
    ] }),
    asJson({ data: { id: "guia", attributes: { workflow_status: "pending" } } }, 202),
  ]);
  const { rates } = await client.quote(insured);
  assert.deepEqual(rates.map(r => [r.id, r.amount, r.protectionAmount, r.insured, r.declaredValue]), [
    ["r2", 148.5, 13.5, true, 1075.29], ["rate-1", 153.8, 22.3, true, 1075.29],
  ]);
  assert.deepEqual(calls[1].body.quotation.parcels, [
    { weight: 1.5, length: 25, width: 20, height: 10, package_protected: true, declared_value: 1075.29 },
  ]);
  assert.equal(calls[1].body.quotation.address_to.street1, undefined);
  assert.equal((await client.buy(insured, rates[0].id)).status, "pending");
  assert.equal(calls.length, 4);
  const { shipment } = calls[3].body;
  assert.equal(calls[3].pathname, "/api/v1/shipments");
  assert.equal(shipment.rate_id, "r2");
  assert.equal(shipment.unique_shipment, true);
  assert.equal(shipment.address_to.street1, "Avenida 1 Int. 4B");
  assert.equal(shipment.address_to.reference, from.reference);
  assert.deepEqual(shipment.packages, [
    { package_number: "1", consignment_note: "53102400", package_type: "4G", package_protected: true, declared_value: 1075.29 },
  ]);
});

test("Tarifa MX con indicador nulo requiere paquete protegido, valor y cargo desglosado coincidentes",async t=>{
  const nullable = {...rate,insurable:null,total:"147.20",protection_value_total:"25",total_value_with_protection:172.20};
  const packages=[{package_protected:true,declared_value:"2500"}];
  const valid={...realShape,packages,rates:[nullable]};
  const invalid=[{...valid,packages:[]},{...valid,packages:[{package_protected:true}]},
    ...[{insurable:false},{insurable:"false"},{insurable:0},{total_value_with_protection:147.2},
        {protection_value_total:null},{protection_value_total:0,total_value_with_protection:147.2}]
      .map(p=>({...valid,rates:[{...nullable,...p}]}))];
  const {client}=fake(t,[valid,...invalid.flatMap(v=>[v,v])].map(obj=>asJson(obj)));
  const d={...insured,parcel:{...insured.parcel,declaredValue:2500}};
  const {rates}=await client.quote(d);
  assert.equal(rates.length,1);
  assert.equal(rates[0].amount,172.2);
  assert.equal(rates[0].protectionAmount,25);
  for(const ignored of invalid) assert.deepEqual((await client.quote(d)).rates,[]);
});
test("Seguro sin desglose vuelve a consultar el mismo ID una vez y exige el total exacto en centavos", async t=>{
  const empty={...realShape,rates:[]};
  const wrong={...realShape,rates:[{...protectedRate,total_value_with_protection:"153.81"}]};
  const {client,calls}=fake(t,[empty,{...realShape,rates:[protectedRate]},wrong,wrong,
    empty,{...realShape,quotation_id:"otra",rates:[protectedRate]}].map(v=>asJson(v)));
  assert.equal((await client.quote(insured)).rates[0].protectionAmount,22.3);
  assert.deepEqual((await client.quote(insured)).rates,[]);
  await assert.rejects(client.quote(insured),/no coincide/);
  assert.deepEqual(calls.slice(1).map(c=>[c.method,c.pathname]),Array(3).fill([
    ["POST","/api/v1/quotations"],["GET","/api/v1/quotations/q1"]
  ]).flat());
});
test("No ofrece protección si el paquete regresa desprotegido o con otro valor", async t => {
  const { client } = fake(t, [{ package_protected: false }, { declared_value: "1000" }].map(pkg =>
    asJson({ ...realShape, packages: [pkg], rates: [protectedRate] })));
  for (let n = 0; n < 2; n++) assert.deepEqual((await client.quote(insured)).rates, []);
});

test("Desactivar la protección descarta el valor previo y conserva el precio normal sin duplicar interiores", async t => {
  const off = { ...insured, parcel: { ...insured.parcel, insured: false }, to: { ...insured.to, street: "Avenida 1 Int. 4B" } };
  const { client, calls } = fake(t, [
    asJson({ ...realShape, rates: [protectedRate] }),
    asJson({ data: { id: "guia" } }, 202),
  ]);
  const { rates } = await client.quote(off);
  assert.equal(rates[0].amount, 131.5);
  assert.equal(rates[0].insured, undefined);
  await client.buy(off, rate.id);
  assert.equal(calls[2].body.shipment.address_to.street1, off.to.street);
  for (const item of [calls[1].body.quotation.parcels[0], calls[2].body.shipment.packages[0]]) {
    assert.equal(item.package_protected, false);
    assert.ok(!Object.hasOwn(item, "declared_value"));
  }
});

test("Rechaza la protección ambigua, valores inválidos y calles con interior demasiado largas antes de solicitar la guía", async t => {
  const { client, calls } = fake(t, []);
  for (const change of [{ insured: "false" }, { insured: 1 }, { insured: null },
    ...[0, -1, "100", undefined, NaN, Infinity, 100.001, 1e18].map(declaredValue => ({ declaredValue }))]) {
    const invalid = { ...insured, parcel: { ...insured.parcel, ...change } };
    await assert.rejects(client.quote(invalid), { definitive: true, message: /valor/ });
    await assert.rejects(client.buy(invalid, rate.id), { definitive: true, message: /valor/ });
  }
  await assert.rejects(client.buy({ ...insured, to: { ...insured.to, street: "a".repeat(38) } }, rate.id), { definitive: true, message: /interior/ });
  assert.equal(calls.length, 0);
});

test("Al emitir sin correo del cliente solo se usa el del remitente de esa guía y el borrador queda intacto",async t=>{
  const replies=["1","2"].map(id=>asJson({data:{id,attributes:{workflow_status:"pending"}}},202));
  const {client,calls}=fake(t,replies);
  for (const email of ["","otro@example.org"]) {
    const to={...draft.to,email};
    await client.buy({...draft,to},rate.id);
    const {address_to,address_from}=calls.at(-1).body.shipment;
    assert.equal(address_from.email,from.email);
    assert.equal(address_to.email,email || from.email);
    assert.equal(to.email,email);
  }
  await assert.rejects(client.buy({...draft,from:{...from,email:""}},rate.id),/correo/);
  assert.equal(calls.filter(c=>c.pathname==="/api/v1/shipments").length,2);
});

test("La compra con protección nunca se repite sin confirmación del proveedor", async t => {
  const { client, calls } = fake(t, [() => { throw new DOMException("timeout", "TimeoutError"); }]);
  await assert.rejects(client.buy(insured, rate.id), error => !error.definitive);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.shipment.packages[0].package_protected, true);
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

test("Un reembolso impide reutilizar una etiqueta que conserva rastreo y PDF", async t => {
  const {client}=fake(t,[asJson({data:{id:"s1",attributes:{
    workflow_status:"success",payment_status:"refunded",master_tracking_number:"track",label_url:labelUrl,
  }}})]);
  const result=await client.refresh("s1");
  assert.equal(result.status,"failed");
  assert.equal(result.labelUrl,"");
  assert.match(result.message,/reembolsada/);
});

test("Distingue una cancelación de un reembolso sin copiar las notas del proveedor", async t => {
  const {client}=fake(t,["cancelled","canceled","failed"].map(workflow_status=>asJson({data:{id:"s1",attributes:{
    workflow_status,payment_status:"paid",master_tracking_number:"track",label_url:labelUrl,error_message:"private",
  }}})));
  for(const status of [/cancelada/,/cancelada/,/fallo/]) {
    const result=await client.refresh("s1");
    assert.equal(result.status,"failed");
    assert.equal(result.labelUrl,"");
    assert.match(result.message,status);
    assert.doesNotMatch(result.message,/private|reembolsada/);
  }
});
