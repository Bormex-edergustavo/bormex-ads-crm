import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../team.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const escapeHtml = runInNewContext(app.match(/^function escapeHtml\([^]*?^}/m)[0] + "\nescapeHtml");
const links = ["vendor/linkify-4.4.0/linkify.min.js", "message-links.js"].map(file =>
  readFileSync(new URL("../" + file, import.meta.url), "utf8")).join("\n");
const renderMessageText = runInNewContext(links + "\nrenderMessageText", {URL, escapeHtml});
const photo = new Blob(["foto"], { type: "image/png" });

function mount(apiBlob, pdfPreviews) {
  const urls = new Set();
  let serial = 0;
  const node = () => ({ open: true, addEventListener() {}, setAttribute() {} });
  const team = runInNewContext(source.replace("return { start,",
    "return { history, fileResource, loadImage, loadPdf, releaseFile, clearFiles, start,"), {
    document: { ...node(), createElement: node, body: { append() {} } },
    window: {}, matchMedia: () => ({ matches: false }), apiBlob, escapeHtml, renderMessageText, AbortController, pdfPreviews,
    URL: {
      createObjectURL() { const url = "blob:" + serial++; urls.add(url); return url; },
      revokeObjectURL(url) { urls.delete(url); },
    },
  });
  return { team, urls };
}

test("Las notas internas muestran imágenes y reservan la vista previa privada de cada PDF", () => {
  const { team } = mount();
  const note = { id: "nota", author: "Diseño", body: "Revisar <logo>" };
  for (const type of ["image/jpeg", "image/png", "image/webp"]) {
    const file = { name: 'marca"<ejemplo>', type, size: 1024 };
    const html = team.history([{ ...note, file }]);
    assert.match(html, /data-team-file="nota"[^>]*>[^]*?<img\b/);
    assert.match(html, /marca&quot;&lt;ejemplo&gt;/);
    assert.match(html, /Revisar &lt;logo&gt;/);
    assert.doesNotMatch(html, /<ejemplo>|<logo>|\/api\/team\/files/);
  }
  const file = { name: "factura.pdf", type: "application/pdf", size: 5000 };
  const pdf = team.history([{ ...note, file }]);
  assert.match(pdf, /data-team-file="nota"/);
  assert.match(pdf, /factura\.pdf/);
  assert.match(pdf, /class="team-pdf-frame"/);
  assert.doesNotMatch(pdf, /<img\b|team-image|\/api\/team\/files/);
  assert.doesNotMatch(team.history([{ ...note, file: { ...file, type: "text/html" } }]), /team-pdf-frame/);
});

test("La miniatura del PDF reintenta el acceso privado y lo comparte con el visor sin crear enlaces en la nota", async () => {
  const reads = [], frame = {};
  const button = {dataset:{teamFile:"e/1"},querySelector:() => frame};
  const pdf = new Blob(["%PDF-1.4"], {type:"application/pdf"});
  let render;
  const {team, urls} = mount(async path => {
    reads.push(path);
    if (reads.length === 1) throw new Error("Sin conexión");
    return pdf;
  }, {
    thumbnail(target, source, {onError}) {
      assert.equal(target, frame);
      render = () => source().catch(onError);
      return () => {};
    }
  });
  team.loadPdf(button);
  assert.equal(reads.length, 0);
  await render();
  assert.ok("retryPdf" in button.dataset);
  assert.match(frame.textContent, /reintentar/);
  team.loadPdf(button);
  const pending = render();
  assert.equal(await team.fileResource("e/1", true).promise, pdf);
  assert.equal(await pending, pdf);
  assert.equal(urls.size, 0);
  assert.deepEqual(reads, Array(2).fill("/api/team/files/e%2F1"));
  assert.ok(!("retryPdf" in button.dataset));
  team.clearFiles();
});

test("Un PDF que no se puede dibujar conserva el acceso a su original", async () => {
  const frame = {}, button = {dataset:{teamFile:"nota"},querySelector:() => frame};
  const pdf = new Blob(["%PDF-1.4"], {type:"application/pdf"});
  let pending;
  const {team} = mount(async () => pdf, {
    thumbnail(target, source, {onError}) {
      pending = source().then(() => onError(new Error("Protegido")));
      return () => {};
    }
  });
  team.loadPdf(button);
  await pending;
  assert.match(frame.textContent, /Abre el PDF/);
  assert.ok(!("retryPdf" in button.dataset));
  assert.equal(await team.fileResource("nota", true).promise, pdf);
  team.clearFiles();
});

test("El visor de PDF cancela la lectura al cerrar y ofrece la descarga si falla", async () => {
  const part = source.slice(source.indexOf("async function displayPdf("), source.indexOf("async function viewFile("));
  let destroyCount = 0, ready;
  const opened = new Promise(resolve => { ready = resolve; });
  const lib = {GlobalWorkerOptions:{}, getDocument() {
    let reject;
    const promise = new Promise((_,fail) => { reject = fail; });
    ready();
    return {promise,async destroy() { destroyCount++; reject(new Error("closed")); }};
  }};
  const shared = readFileSync(new URL("../pdf-previews.js", import.meta.url), "utf8");
  const reader = shared.match(/^  async function readPdf\([^]*?^  }/m)[0];
  const readPdf = runInNewContext(reader.replace(/import\("[^"]+pdf\.min\.mjs"\)/,"mock") + "\nreadPdf", {
    URL, Blob, document:{baseURI:"https://crm.test/"}, mock:lib
  });
  const display = runInNewContext(part + "\ndisplayPdf", {pdfPreviews:{readPdf}});
  const view = {innerHTML:"Sin cambios"}, controller = new AbortController();
  const pdf = new Blob(["%PDF-1.4"],{type:"application/pdf"});
  const pending = display(pdf,view,controller.signal);
  await opened;
  controller.abort();
  await pending;
  assert.equal(destroyCount,1);
  assert.equal(view.innerHTML,"Sin cambios");
  lib.getDocument = () => { throw new Error("PDF inválido"); };
  await display(pdf,view,new AbortController().signal);
  assert.match(view.innerHTML,/Abrir PDF.*descarga/);
});

test("La miniatura y el visor comparten la descarga privada hasta liberar la imagen", async () => {
  const paths = [];
  const { team, urls } = mount(async path => { paths.push(path); return photo; });
  const first = team.fileResource("a");
  await Promise.all([first.promise, team.fileResource("a").promise]);
  await team.fileResource("a").promise;
  assert.deepEqual(paths, ["/api/team/files/a"]);
  assert.ok(urls.has(first.url));
  team.releaseFile("a");
  assert.equal(urls.size, 0);
  await team.fileResource("a").promise;
  assert.equal(paths.length, 2);
  team.clearFiles();
  assert.equal(urls.size, 0);
});

test("Cambiar de solicitud cancela imágenes pendientes y descarta respuestas tardías", async () => {
  let signal, finish;
  const late = new Promise(resolve => { finish = resolve; });
  const { team, urls } = mount((path, options) => { signal = options.signal; return late; });
  const resource = team.fileResource("pendiente");
  team.clearFiles();
  assert.ok(signal.aborted);
  finish(photo);
  await Promise.allSettled([resource.promise]);
  assert.equal(urls.size, 0);
});

test("El reintento de una imagen fallida la muestra dentro de la misma nota", async () => {
  let attempts = 0;
  const { team, urls } = mount(async () => {
    if (++attempts === 1) throw new Error("Sin conexión");
    return photo;
  });
  const img = { hidden: true, removeAttribute(key) { delete this[key]; } };
  const status = {};
  const button = {
    dataset: { teamFile: "nota" }, isConnected: true,
    querySelector: selector => selector === "img" ? img : status,
  };
  await team.loadImage(button);
  assert.match(status.textContent, /reintentar/i);
  assert.ok("retryImage" in button.dataset);
  assert.equal(img.src, undefined);
  await team.loadImage(button);
  assert.equal(attempts, 2);
  assert.ok(urls.has(img.src));
  img.onload();
  assert.equal(img.hidden, false);
  assert.equal(status.hidden, true);
  assert.ok(!("retryImage" in button.dataset));
  team.clearFiles();
});

test("Los links de Previas y Compras se abren sólo desde la nota y no desde los nombres o archivos", () => {
  const {team} = mount();
  const html = team.history([{id:"a",author:"autor.mx",body:"Diseño en ejemplo.mx/a",file:{name:"archivo.mx", type:"image/png",size:42}}]);
  assert.equal(html.match(/<a /g).length,1);
  assert.match(html, /href="https:\/\/ejemplo.mx\/a" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /data-team-file="a"/);
});
