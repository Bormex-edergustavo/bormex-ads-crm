import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const script = read("pdf-previews.js"), media = read("thread-media.js"), app = read("app.js");
const api = "https://crm.test/base";
const url = api + "/api/media/whatsapp/123/nota.pdf?ticket=9999999999.abc";
const anchor = () => ({href:url, isConnected:true, closest:() => true});
const tick = () => new Promise(resolve => setImmediate(resolve));

function mount(fetch) {
  const el = {querySelectorAll:() => [], addEventListener() {}, querySelector() { return el; }, contains:node => node.isConnected};
  const doc = {baseURI:"https://site.test/", getElementById:() => el, createElement:() => ({setAttribute(){}})};
  let intersect, removed;
  const context = {
    document:doc, API_BASE:api, URL, Blob, AbortController, fetch, queueMicrotask,
    formatBytes:n => n + " B", requests:[],
    async api(path) { context.requests.push(path); return {ticket:"9999999999.fresh"}; },
    IntersectionObserver:class {constructor(fn){intersect ||= fn} observe(){} unobserve(){}},
    MutationObserver:class {constructor(fn){removed=fn} observe(){} disconnect(){}},
    ResizeObserver:class {observe(){}}
  };
  const h = runInNewContext([
    app.match(/^function escapeHtml\([^]*?^}/m)[0], script,
    media.replace("return { preview, leave, observe };", "return { preview, leave, observe, readPdfFile };"),
    "({ ...pdfPreviews, ...threadMedia })"
  ].join("\n"),context);
  return {...h, requests:context.requests,
    show:els => intersect(els.map(target => ({target,isIntersecting:true}))),
    remove:node => { node.isConnected=false; removed([{removedNodes:[node]}]); }};
}

test("El tipo PDF se reconoce sin extensión, con parámetros o con nombre en mayúsculas", () => {
  const {isPdf, preview} = mount();
  assert.ok(isPdf("Documento", "Application/Pdf; charset=binary"));
  assert.ok(isPdf("Nota.PDF ", "application/octet-stream"));
  assert.ok(!isPdf("nota.pdf.exe", "application/pdfx"));
  const markup = preview(url,"document", 'nota"><script>', {mimeType:"application/pdf"});
  assert.match(markup, /data-pdf-open/);
  assert.match(markup, /data-save-file/);
  assert.doesNotMatch(markup, /<script>/);
  assert.doesNotMatch(preview(url, "document", "nota.docx"), /data-pdf-open/);
  assert.match(preview(url,"document","grande.pdf",{size:17*1024*1024}),/data-large-pdf/);
});

test("La miniatura no sigue URL externas ni renueva accesos fuera de las rutas privadas", async () => {
  const h = mount(() => { throw Error("No debería consultar la red"); });
  for (const href of ["https://?incorrecto",url.replace("crm.test","otro.test"), api+"/api/otra/nota.pdf",url.replace("base/", "base2/")]) {
    assert.doesNotMatch(h.preview(href,"document","nota.pdf"), /data-pdf-open/);
    await assert.rejects(h.readPdfFile({...anchor(),href}));
  }
  assert.equal(h.requests.length,0);
});

test("Un acceso rechazado se renueva una vez y se comparten los bytes solo en el mensaje correcto", async () => {
  let count=0;
  const h = mount(async (href, options) => {
    assert.equal(options.redirect,"error");
    assert.equal(options.referrerPolicy,"no-referrer");
    if (++count===1) return new Response(null,{status:401});
    return new Response("original " + count);
  });
  const a = anchor();
  const [thumb, viewer] = await Promise.all([h.readPdfFile(a,null,true),h.readPdfFile(a)]);
  assert.equal(thumb,viewer);
  assert.equal(await (await h.readPdfFile(a)).text(),"original 2");
  assert.equal(h.requests.length,1);
  assert.match(a.href,/ticket=9999999999.fresh/);
  assert.equal(await (await h.readPdfFile(anchor())).text(),"original 3");
  h.leave();
  assert.equal(await (await h.readPdfFile(a)).text(),"original 4");
});

test("Un archivo grande espera la apertura manual y un mensaje retirado descarta su respuesta", async () => {
  const h = mount(() => new Response("bytes",{headers:{"content-length":"20000000"}}));
  const a = anchor();
  await assert.rejects(h.readPdfFile(a,null,true),e => e.manual === true);
  assert.equal((await h.readPdfFile(a)).size,5);
  const late = anchor(), result = h.readPdfFile(late);
  late.isConnected = false;
  await assert.rejects(result);
});

test("Una respuesta sin tamaño corta la carga automática al rebasar 16 MiB", async () => {
  let cancelled=false;
  const h = mount(() => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { cancelled=true; }
  })));
  await assert.rejects(h.readPdfFile(anchor(),null,true),e => e.manual === true);
  assert.ok(cancelled);
});

test("La cola limita el trabajo a dos miniaturas, cancela las retiradas y conserva el aviso ante fallo", async () => {
  const h = mount();
  const frames = Array.from({length:4},() => ({isConnected:true}));
  const loads = [], failures = [];
  for (const frame of frames) {
    h.thumbnail(frame, signal => new Promise(resolve => loads.push({resolve,signal})), {
      onError:() => failures.push(frame)
    });
  }
  assert.equal(loads.length,0);
  h.show(frames);
  assert.equal(loads.length,2);
  h.remove(frames[0]);
  h.remove(frames[2]);
  assert.ok(loads[0].signal.aborted);
  loads[0].resolve(new Blob(["simulado"]));
  loads[1].resolve(new Blob(["<html>"]));
  await tick();
  assert.equal(loads.length,3);
  loads[2].resolve(new Blob([]));
  await tick();
  assert.deepEqual(failures,[frames[1],frames[3]]);
});

test("Se renderiza la página solicitada sin superar el lado máximo y se libera al terminar", async () => {
  const h = mount();
  let cleaned = false;
  const doc = {numPages:3, async getPage(n) {
    assert.equal(n,2);
    return {
      getViewport:({scale}) => ({width:4000*scale,height:8000*scale}),
      render:() => ({promise:Promise.resolve()}),
      cleanup() { cleaned=true; }
    };
  }};
  const canvas = await h.draw(doc,2,420,new AbortController().signal);
  assert.equal(canvas.width,210);
  assert.equal(canvas.height,420);
  assert.ok(cleaned);
});
