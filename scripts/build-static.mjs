import { mkdir, readFile, rm, writeFile, cp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "dist");
const docsDir = join(root, "docs");
const apiBase =
  process.env.BORMEX_API_BASE ||
  "https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm";

const [html, css, js, privacy, shippingForm] = await Promise.all([
  readFile(join(root, "index.html"), "utf8"),
  readFile(join(root, "styles.css"), "utf8"),
  readFile(join(root, "app.js"), "utf8"),
  readFile(join(root, "privacy.html"), "utf8"),
  readFile(join(root, "envio.html"), "utf8"),
]);

const withApiBase = source => source.replace(
  /<meta name="bormex-api-base" content="[^"]*"\s*\/?>/,
  `<meta name="bormex-api-base" content="${apiBase}" />`,
);

async function writeStaticFiles(targetDir) {
  await rm(targetDir, { recursive: true, force: true });
  await mkdir(targetDir, { recursive: true });
  await Promise.all([
    writeFile(join(targetDir, "index.html"), withApiBase(html)),
    writeFile(join(targetDir, "envio.html"), withApiBase(shippingForm)),
    cp(join(root, "postal"), join(targetDir, "postal"), {recursive:true}),
    writeFile(join(targetDir, "styles.css"), css),
    writeFile(join(targetDir, "app.js"), js),
    writeFile(join(targetDir, "privacy.html"), privacy),
    ...["cierre65.js","cierre65.css","revisar65.js","revisar65.css","barra65.css","nota-pdf65.js","envio.css", "envio.js", "stages.css", "thread-media.css", "message-actions.css", "message-tools.css", "message-tools.js", "composer-reply.css", "inbox-search.css", "message-links.js", "inbox-search.js", "crm-motion.css", "reviews-motion.css", "review-chat-picker.css", "review-chat-picker.js", "team.css", "team.js", "shipping.css", "shipping-postal.js", "shipping-address.js", "shipping-catalog.js", "shipping.js", "crm-motion.js", "panel-motion.css", "workspace-design.css", "panels-design.css", "reviews-design.css", "panel-motion.js", "message-actions.js", "stages.js", "thread-media.js", "pdf-previews.js", "pdf-previews.css", "product-gallery.js", "product-gallery.css", "seguimiento.js", "seguimiento.css", "composer.js", "media-tools.js", "video-tools.js", "upload-tools.js", "payment-reviews.js"]
      .map(file => cp(join(root, file), join(targetDir, file))),
    cp(join(root, "vendor"), join(targetDir, "vendor"), { recursive: true }),
  ]);
}

await Promise.all([writeStaticFiles(outDir), writeStaticFiles(docsDir)]);

console.log(`Static frontend built in dist/ and docs/ with API ${apiBase}`);
