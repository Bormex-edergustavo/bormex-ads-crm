import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const browser = {};
runInNewContext(readFileSync(new URL("../shipping-address.js",import.meta.url),"utf8"),{window:browser});
const chat = "qa-inbox";
const candidates = messages => structuredClone(browser.BormexShippingAddress.candidates({conversationId:chat,messages}));
const msg = (text,n=1) => ({
  conversationId:chat, direction:"inbound", id:"qa-"+n,
  at:new Date(Date.UTC(2026,11,18,16,n)).toISOString(), text
});
const first = text => candidates([msg(text)])[0];
test("Separa el interior de la calle y conserva el cero inicial del código",()=>{
  const {fields}=first("Calle y número: Calle de Prueba 23\nNúmero interior: 7B\nCP: 06000\nColonia: Centro");
  assert.equal(fields.street,"Calle de Prueba 23");
  assert.equal(fields.interior,"7B");
  assert.equal(fields.postalCode,"06000");
});
const reference = "Frente a la tienda de las ventanas grises, al lado del jardín de prueba, por el portón de madera.";
const labelled = [
  "- Nombre completo: Aurora de Ejemplo (Tienda de Prueba)",
  "- Calle y número: Calle de Ensayo 30",
  "- Código postal: 06000",
  "- Colonia: Centro, Alcaldía Cuauhtémoc, Ciudad de México",
  "- Número telefónico: 5500000001",
  "- Referencias del domicilio: "+reference,
  "- Correo electrónico: qa_contacto@example.test"
].join("\n");

test("Recognizes the complete bulleted destination even after newer casual messages",() => {
  const source = msg(labelled), newer = msg("¿Qué día saldría mi pedido?",2), latest = msg("Muchas gracias",3);
  const input = Object.freeze([newer,source,latest]);
  const found = candidates(input);
  assert.deepEqual(found.map(c => c.id),[latest.id,newer.id,source.id]);
  assert.deepEqual(found.map(c => c.auto),[false,false,true]);
  assert.deepEqual(found[0].fields,{});
  assert.deepEqual(found[1].fields,{});
  assert.equal(found[2].text,labelled);
  assert.equal(found[2].at,source.at);
  assert.match(found[2].when,/2026.*\d\d:\d\d/);
  assert.deepEqual(found[2].fields,{
    name:"Aurora de Ejemplo", company:"Tienda de Prueba", street:"Calle de Ensayo 30", postalCode:"06000",
    colony:"Centro", city:"Cuauhtémoc", state:"Ciudad de México", phone:"5500000001",
    reference, email:"qa_contacto@example.test"
  });
  assert.ok(found[2].fields.reference.length > 90);
});

test("Accepts WhatsApp emphasis, varied bullets, DOS lines and international Mexican prefixes",() => {
  const text = [
    "• **Nombre completo:** *Ejemplo Pérez (Negocio de Prueba)*",
    "– *Calle y No.*: **Monte-Real 25-B**", "▪ **C. P.:** 01234",
    "• *Colonia:* Ensayo, Municipio de Ejemplo, Estado de México",
    "• Tel. - +52 (55) 0000-0001", "- *Correo electrónico:* **ventas_prueba+1@example.test**",
    "• Referencias del domicilio: Entre Primera y Tercera, interior B-3: tocar arriba."
  ].join("\r\n");
  const c = first(text);
  assert.equal(c.auto,true);
  assert.equal(c.text,text);
  assert.deepEqual(c.fields,{
    name:"Ejemplo Pérez",company:"Negocio de Prueba",street:"Monte-Real 25-B",postalCode:"01234",
    colony:"Ensayo",city:"Ejemplo",state:"Estado de México",phone:"5500000001",
    email:"ventas_prueba+1@example.test",reference:"Entre Primera y Tercera, interior B-3: tocar arriba."
  });
  assert.equal(first("Teléfono celular: +52 1 55 0000 0001").fields.phone,"5500000001");
});

test("Reads values on the next line, preserves wrapping, and never limits references to the label length",() => {
  const long = reference.repeat(4);
  const text = ["Nombre completo:","Ejemplo Pérez", "Calle y número:", "Av. Trazo 10", "Código postal:", "00001",
    "Colonia:", "Centro", "Referencias del domicilio:",long,"En planta baja.","Correo: qa@example.test"].join("\n");
  const c = first(text);
  assert.equal(c.auto,true);
  assert.equal(c.fields.name,"Ejemplo Pérez");
  assert.equal(c.fields.reference,long+" En planta baja.");
  assert.equal(c.fields.email,"qa@example.test");
  assert.equal(c.text,text);
});

test("Preserves separate city/state lines and fills only the reported company",() => {
  const c = first(["1. Nombre del destinatario: Prueba Ejemplo","2) Negocio: Demo","3.- Dirección de entrega: Poniente 1",
    "C.P.: 12345","Col.: Las Pruebas","Municipio o alcaldía: Muestra","Estado: Puebla","Referencia: Acceso 2"].join("\n"));
  assert.deepEqual(c.fields,{
    name:"Prueba Ejemplo",company:"Demo",street:"Poniente 1",postalCode:"12345",colony:"Las Pruebas",
    city:"Muestra",state:"Puebla",reference:"Acceso 2"
  });
  assert.equal(c.auto,true);
  assert.deepEqual(first("Nombre completo: Persona de Ejemplo").fields,{name:"Persona de Ejemplo"});
});

test("Never invents location fields, including for free text or isolated codes",() => {
  const text = "Somos una tienda y nos interesan 200 piezas. ¿Cuánto cuesta el envío?";
  assert.deepEqual(first(text).fields,{});
  assert.equal(first(text).text,text);
  assert.deepEqual(first("06000").fields,{});
  assert.deepEqual(first("Folio 12345, teléfono pendiente").fields,{});
  assert.deepEqual(first("Colonia: Las Flores, cerca del parque").fields,{colony:"Las Flores, cerca del parque"});
  assert.deepEqual(first("C.P. 06000\nAv. Muestra 4\nCol. Ensayo\nqa@example.test").fields,
    {postalCode:"06000",street:"Av. Muestra 4",colony:"Ensayo",email:"qa@example.test"});
});

test("Specific order details and references cannot authorize address autofill",() => {
  assert.equal(first("Calle: Mirador 7\nC.P.: 01234").auto,false);
  assert.equal(first("Dirección: Mirador 7\nCP: 01234\nReferencia: Andén 3").auto,false);
  assert.equal(first("Calle: Mirador 7\nColonia: Centro").auto,false);
  assert.equal(first("CP: 01234\nMunicipio: Muestra\nEstado: Puebla").auto,false);
  assert.equal(first("CP: 1234\nCalle: Mirador 7\nColonia: Centro").auto,false);
  assert.equal(first("CP: 01234\nCalle: Mirador 7\nTeléfono: 1234567890 ext 1").auto,false);
  assert.equal(first("CP: 01234\nCalle: Mirador 7\nCorreo: sin arroba").auto,false);
});

test("Mismatched addresses stay readable without suggesting a hybrid",() => {
  const c = first(labelled+"\nCalle: Segundo domicilio 5\nCP: 12345");
  assert.equal(c.auto,false);
  assert.deepEqual(c.fields,{});
  assert.ok(c.text.includes("Segundo domicilio"));
  assert.equal(first(labelled+"\nCiudad: Otra ciudad").auto,false);
});

test("Never combines two partial customer messages or a newer correction with an old guide",() => {
  const rows = candidates([msg("Calle: Muestra 3\nColonia: Prueba"),msg("Código postal: 01234",2)]);
  assert.deepEqual(rows.map(c => c.fields),[{postalCode:"01234"},{street:"Muestra 3",colony:"Prueba"}]);
  assert.ok(rows.every(c => !c.auto));
  for (const correction of ["Me equivoqué, espera","CP: 12345","El domicilio cambió. No enviar ahí."]) {
    const found = candidates([msg(labelled),msg(correction,2)]);
    assert.ok(found.every(c => !c.auto));
    assert.equal(found[1].fields.postalCode,"06000");
  }
});

test("Only the newest clear destination is eligible and its fields cannot leak across chats",() => {
  const other = msg("Calle: Avenida de Muestra 15\nCP: 01234\nColonia: Altos",2);
  const found = candidates([other,msg(labelled)]);
  assert.deepEqual(found.map(c => c.auto),[true,false]);
  assert.deepEqual(found[0].fields,{street:"Avenida de Muestra 15",colony:"Altos",postalCode:"01234"});
  assert.deepEqual(candidates([{...other,conversationId:"other"}]),[]);
  assert.equal(candidates([msg(labelled)])[0].auto,true);
});

test("Hides removed, outgoing and protocol events but retains literal text, captions and untyped messages",() => {
  const approved = msg("Cotización, por favor");
  const blocked = [
    {hidden:true},{deleted:true},{revoked:true},{status:"deleted"},{type:"revoke"},{type:"reaction"},
    {type:"system"},{direction:"outbound"},{conversationId:null},{conversationId:"other"},{text:" \t"},{text:null}
  ].map(patch => ({...msg(labelled),...patch}));
  const found = candidates([null,approved,...blocked,{...msg("[revoke]",2),type:"text"},{...msg("Mi fachada",3),type:"image"}]);
  assert.deepEqual(found.map(c => c.text),["Mi fachada","[revoke]","Cotización, por favor"]);
  assert.equal(browser.BormexShippingAddress.candidates({}).length,0);
});

test("Preserves all messages and source text even when dates are missing or the guide is older than 100 messages",() => {
  const text = "  <b>Es texto del chat</b>\n Gracias  ";
  const rows = candidates([{...msg(text),at:"?"},msg(labelled),...Array.from({length:110},(_,i)=>msg("ok",i+2))]);
  assert.equal(rows.length,112);
  assert.equal(rows[110].auto,true);
  assert.equal(rows[111].when,"");
  assert.equal(rows[111].text,text);
});

test("Withholds sender details and unconfirmed addresses",() => {
  for (const header of ["Remitente:","Datos del remitente","Dirección de recolección:"]) {
    const row = first(header+"\n"+labelled);
    assert.equal(row.auto,false);
    assert.deepEqual(row.fields,{});
    assert.equal(row.text,header+"\n"+labelled);
  }
  assert.equal(first("Calle: Por confirmar\nCP: 01234\nColonia: Centro").auto,false);
});

test("Equally recent addresses and updates without a form require manual review",() => {
  const sameSecond = {...msg("CP: 01234"),id:"qa-correction"};
  assert.ok(candidates([msg(labelled),sameSecond]).every(c => !c.auto));
  assert.ok(candidates([msg(labelled),msg("El código postal correcto es 01234",2)]).every(c => !c.auto));
  assert.ok(candidates([msg(labelled),msg("Mi dirección cambió",2)]).every(c => !c.auto));
});

test("Historical search matches retain the address button without changing the current destination",() => {
  const old = {...msg(labelled),manualOnly:true};
  const rows = candidates([old,msg("Gracias",2)]);
  assert.equal(rows[1].fields.street,"Calle de Ensayo 30");
  assert.equal(rows[1].fields.postalCode,"06000");
  assert.ok(rows.every(c=>!c.auto));
  const recent = msg("Calle: Visita 21\nCP: 12345\nColonia: Centro",3);
  assert.deepEqual(candidates([old,recent]).map(c=>c.auto),[true,false]);
  assert.deepEqual(candidates([{...old,hidden:true},{...old,conversationId:"other"}]),[]);
  assert.equal(candidates([{...old,manualOnly:false}])[0].auto,true);
});

// Use the panel's actual initial data selection, stopping before DOM rendering.
async function openDraft(messages, {previous,submitted}={}) {
  const code=readFileSync(new URL("../shipping.js",import.meta.url),"utf8");
  const rows={
    configured:true,
    recipient:previous ? {street:"Domicilio de la guía anterior"} : null,
    shipments:previous ? [{status:"ready",createdAt:previous}] : [],
    form:submitted ? {latest:{id:"form",submittedAt:submitted,address:{street:"Calle del formulario"}}} : null
  };
  const s={conversationId:chat,contact:{name:"Contacto"},api:()=>rows};
  const section=(start,end)=>code.slice(code.indexOf(start),code.indexOf(end,code.indexOf(start)));
  await runInNewContext([
    section("  const addressKeys","  const packageIcon"),
    section("  function selectMessages","  function shortReference"),
    section("    function freshest","    function showForm"),
    section("    function load(s,view)","    // Only poll"),
    'selectMessages(s,messages); load(s,"new");'
  ].join("\n"),{window:browser,s,messages,buying:new Set(),syncRequest:undefined,restoreDraft:async()=>{},run:async(_s,_label,read,success)=>success(await read()),render(){}});
  return s.draft.to.street;
}

test("Una corrección posterior del cliente también descarta sugerencias de guías y formularios anteriores",async()=>{
  const change=msg("Mi dirección cambió, no enviar ahí.",3);
  const previous=msg("",1).at,submitted=msg("",2).at,newer=msg("",4).at;
  assert.equal(await openDraft([change],{previous}),"");
  assert.equal(await openDraft([change],{submitted}),"");
  assert.equal(await openDraft([change],{previous,submitted}),"");
  assert.equal(await openDraft([change],{previous:change.at,submitted:change.at}),"");
  assert.equal(await openDraft([change],{previous:newer}),"Domicilio de la guía anterior");
  assert.equal(await openDraft([change],{previous,submitted:newer}),"Calle del formulario");
  assert.equal(await openDraft([change,msg(labelled,4)],{previous,submitted}),"Calle de Ensayo 30");
  for (const other of [{...change,manualOnly:true},{...change,conversationId:"otro"},{...change,direction:"outbound"},msg("Gracias",3)]) {
    assert.equal(await openDraft([other],{previous,submitted}),"Calle del formulario");
  }
});
