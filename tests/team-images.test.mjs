import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../team.js", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const escapeHtml = runInNewContext(app.match(/^function escapeHtml\([^]*?^}/m)[0] + "\nescapeHtml");
const photo = new Blob(["foto"], { type: "image/png" });

function mount(apiBlob) {
  const urls = new Set();
  let serial = 0;
  const node = () => ({ open: true, addEventListener() {}, setAttribute() {} });
  const team = runInNewContext(source.replace("return { start,",
    "return { history, imageResource, loadImage, releaseImage, clearImages, start,"), {
    document: { ...node(), createElement: node, body: { append() {} } },
    window: {}, matchMedia: () => ({ matches: false }), apiBlob, escapeHtml, AbortController,
    URL: {
      createObjectURL() { const url = "blob:" + serial++; urls.add(url); return url; },
      revokeObjectURL(url) { urls.delete(url); },
    },
  });
  return { team, urls };
}

test("El historial de solicitudes muestra cada imagen en la nota y conserva los PDF como archivos", () => {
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
  assert.doesNotMatch(pdf, /<img\b/);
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
  const display = runInNewContext(part.replace(/import\("[^"]+pdf\.min\.mjs"\)/,"mock") + "\ndisplayPdf", {
    URL,document:{baseURI:"https://crm.test/"},mock:lib
  });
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
  const first = team.imageResource("a");
  await Promise.all([first.promise, team.imageResource("a").promise]);
  await team.imageResource("a").promise;
  assert.deepEqual(paths, ["/api/team/files/a"]);
  assert.ok(urls.has(first.url));
  team.releaseImage("a");
  assert.equal(urls.size, 0);
  await team.imageResource("a").promise;
  assert.equal(paths.length, 2);
  team.clearImages();
  assert.equal(urls.size, 0);
});

test("Cambiar de solicitud cancela imágenes pendientes y descarta respuestas tardías", async () => {
  let signal, finish;
  const late = new Promise(resolve => { finish = resolve; });
  const { team, urls } = mount((path, options) => { signal = options.signal; return late; });
  const resource = team.imageResource("pendiente");
  team.clearImages();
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
  team.clearImages();
});
