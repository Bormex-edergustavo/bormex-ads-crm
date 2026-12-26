import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const app = read("app.js");
const functions = ["escapeHtml", "renderMessageBody", "renderMessageAttachments"].map(name =>
  app.match(new RegExp("^function " + name + "\\([^]*?^}", "m"))[0]
).join("\n");
const renderer = read("message-links.js") + "\n" + functions;
const ctx = {URL};
runInNewContext(read("vendor/linkify-4.4.0/linkify.min.js") + "\n" + renderer, ctx);
const {escapeHtml, renderMessageText, renderMessageBody, renderMessageAttachments, sharedWebLink} = ctx;
const labels = html => [...html.matchAll(/<a [^>]+>(.*?)<\/a>/gs)].map(m => m[1]);
const hrefs = html => [...html.matchAll(/ href="([^"]+)"/g)].map(m => m[1]);

test("Detecta varios sitios, acortadores y mapas en mensajes antiguos y nuevos", () => {
  const text = "📍 Aquí (https://maps.app.goo.gl/Prueba?zona=1&tipo=2#entrada).\nFotos en www.ejemplo.com.mx/hoy, wa.me/521123 y ejemplo.mx";
  const html = renderMessageText(text);
  assert.deepEqual(labels(html), ["https://maps.app.goo.gl/Prueba?zona=1&amp;tipo=2#entrada", "www.ejemplo.com.mx/hoy", "wa.me/521123", "ejemplo.mx"]);
  assert.deepEqual(hrefs(html), ["https://maps.app.goo.gl/Prueba?zona=1&amp;tipo=2#entrada", "https://www.ejemplo.com.mx/hoy", "https://wa.me/521123", "https://ejemplo.mx/"]);
  assert.equal(html.replace(/<[^>]*>/g,""), escapeHtml(text));
  assert.equal(html.match(/target="_blank" rel="noopener noreferrer"/g).length, 4);
  assert.deepEqual(labels(renderMessageText("https://a.mx/x,https://b.mx/y;https://c.mx/z\u200e")), ["https://a.mx/x","https://b.mx/y","https://c.mx/z"]);
  for (const direction of ["inbound", "outbound"]) for (const channel of ["whatsapp","instagram","messenger"]) {
    const row = Object.freeze({id:"anterior", direction, channel, text});
    assert.equal(renderMessageBody(row), "<p>" + html + "</p>");
  }
});

test("Respeta paréntesis, signos y énfasis de WhatsApp, IDN, puertos, parámetros y fragmentos", () => {
  const url = "HTTP://Mañana.mx:8080/niño_(uno)?a=1%2F2&b=3#título";
  for (const [left, right] of [["(", ")."], ["«", "»"], ["“", "”"], ["*", "*"], ["_", "_"], ["<", ">"], ["¿", "?"], ["", "…"]]) {
    const html = renderMessageText(left + url + right);
    assert.deepEqual(labels(html), [escapeHtml(url)], html);
    assert.deepEqual(hrefs(html), [escapeHtml(new URL(url).href)]);
  }
  for (const link of ["https://maps.google.com/maps/@19.2,-98.1,16z/data=!1m2!3e0", "https://drive.google.com/file/d/X_A-b/view?usp=sharing", "https://ejemplo.mx/Pedido?ref=hola%20mundo&sig=ab_C==", "https://ejemplo.mx/" + "x".repeat(1500)]) {
    assert.deepEqual(labels(renderMessageText(link)), [escapeHtml(link)]);
  }
});

test("El HTML sigue siendo texto y los protocolos, credenciales y direcciones dudosas no generan enlaces", () => {
  const text = '<img src=x onerror="alert(1)"> \'Hola\' & "https://ejemplo.mx/x?a=1&b=2"';
  const html = renderMessageText(text);
  assert.equal(html.replace(/<[^>]*>/g,""), escapeHtml(text));
  assert.doesNotMatch(html, /<(img|script|iframe)\b/i);
  assert.deepEqual(hrefs(html), ["https://ejemplo.mx/x?a=1&amp;b=2"]);
  for (const value of [
    "correo@ejemplo.com", "mailto:ventas@ejemplo.mx", "tel:+525531234567", "123.45", "nota.pdf foto.png pedido.zip video.mov bordado.emb",
    "www.ejemplo.com.pdf", "javascript:alert(1)", "javascript://ejemplo.mx", "javascript:alert('https://ejemplo.com')",
    "vbscript:ejemplo.com", "file:///tmp/ejemplo.com", "data:text/html,https://ejemplo.com", "ftp://ejemplo.mx",
    "https://", "https:///ejemplo.com", "https://user:pwd@ejemplo.com", "https://bueno.mx@otro.mx/",
    "https://ejemplo.com:99999/a", "https://ejemplo.com\\@otro.com", "https://ejemplo.com/a\u202eprueba"
  ]) assert.equal(renderMessageText(value), escapeHtml(value), value);
});

test("Una búsqueda dentro o a través de un enlace marca sólo el texto y mantiene el destino", () => {
  const text = "😊 Aquí ejemplo.mx/ver?x=1&y=2, por favor";
  const start = text.indexOf("ejemplo.mx");
  const html = renderMessageText(text, {start:start-5,end:start+7});
  assert.match(html, /<mark>Aquí <\/mark><a [^>]+><mark>ejemplo<\/mark>\.mx/);
  assert.deepEqual(hrefs(html), ["https://ejemplo.mx/ver?x=1&amp;y=2"]);
  assert.equal(html.replace(/<[^>]*>/g,""), escapeHtml(text));
  const end = text.indexOf(",");
  assert.match(renderMessageText(text,{start:end-5,end:end+2}), /<mark>1&amp;y=2<\/mark><\/a><mark>, <\/mark>/);
});

test("El pie de foto se muestra una sola vez incluso si sólo se guardó en el adjunto", () => {
  const caption = "Muestra www.ejemplo.com/abc";
  const attachments = [{type:"image", caption}];
  for (const text of ["", "[image]", caption]) {
    assert.deepEqual(labels(renderMessageBody({text, attachments})), ["www.ejemplo.com/abc"]);
  }
  assert.equal(renderMessageBody({text:"[image]",attachments:[{type:"image"}]}), "");
});

test("Los enlaces compartidos abren su destino sin divulgar el ticket del archivo ni sustituir medios privados", () => {
  for (const type of ["link","share"]) {
    const a = {type, url:"https://www.instagram.com/p/ejemplo/?a=1&b=2", ticket:"privado", title:"Otro sitio"};
    const msg = {channel:"instagram",text:"[" + type + "]", attachments:[a]};
    const html = renderMessageAttachments(msg.attachments, msg);
    assert.deepEqual(labels(html), [escapeHtml(a.url)]);
    assert.doesNotMatch(html, /privado|Otro sitio|download|src=/);
    assert.equal(renderMessageBody(msg), "");
    const duplicate = {...msg, text:a.url};
    const joined = renderMessageAttachments(duplicate.attachments, duplicate) + renderMessageBody(duplicate);
    assert.deepEqual(labels(joined), [escapeHtml(a.url)]);
    assert.equal(sharedWebLink({...a,type:"image"}), "");
    assert.equal(sharedWebLink({...a,storagePath:"fotos/privada"}), "");
    for (const url of ["javascript:alert(1)", "https://foo.fbcdn.net/f", "https://cdninstagram.com/media", "https://a.supabase.co/file", "https://ejemplo.com/?ticket=abc"]) {
      assert.equal(sharedWebLink({...a,url}), "");
      assert.deepEqual(hrefs(renderMessageAttachments([{...a,url}])), []);
    }
  }
});

test("Si falta la biblioteca local, el hilo y las coincidencias siguen legibles y escapados", () => {
  const isolated = {URL};
  runInNewContext(renderer, isolated);
  assert.equal(isolated.renderMessageText("<abc> ejemplo.com", {start:6,end:13}), "&lt;abc&gt; <mark>ejemplo</mark>.com");
});
