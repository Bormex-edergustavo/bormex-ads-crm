import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const fnDir = join(root, "supabase", "functions", "bormex-crm");

const embedded = ["styles.css", "stages.css", "thread-media.css", "message-actions.css", "message-tools.css", "message-tools.js", "composer-reply.css", "inbox-search.css", "vendor/linkify-4.4.0/linkify.min.js", "message-links.js", "inbox-search.js", "crm-motion.css", "reviews-motion.css", "review-chat-picker.css", "review-chat-picker.js", "team.css", "team.js", "shipping.css", "shipping-postal.js", "shipping-address.js", "shipping-catalog.js", "shipping.js", "crm-motion.js", "panel-motion.css", "workspace-design.css", "panels-design.css", "reviews-design.css", "panel-motion.js", "message-actions.js", "stages.js", "thread-media.js", "pdf-previews.js", "pdf-previews.css", "product-gallery.js", "product-gallery.css", "seguimiento.js", "seguimiento.css", "composer.js", "payment-reviews.js", "app.js"];
let bundled = await readFile(join(root, "index.html"), "utf8");
for (const file of embedded) {
  const contents = await readFile(join(root, file), "utf8");
  const match = file.replace(".", "\\.");
  const css = file.endsWith(".css");
  const pattern = css ? new RegExp(`<link rel="stylesheet" href="${match}[^"]*"\\s*\\/?>`)
    : new RegExp(`<script src="${match}[^"]*"></script>`);
  if (!pattern.test(bundled)) throw new Error(`Missing ${file} in index.html`);
  bundled = bundled.replace(pattern, () => css ? `<style>\n${contents}\n</style>` : `<script>\n${contents}\n</script>`);
}

await mkdir(fnDir, { recursive: true });
await writeFile(join(fnDir, "index.static.html"), bundled);
await writeFile(
  join(fnDir, "static-html.ts"),
  `export const STATIC_HTML = ${JSON.stringify(bundled)};\n`,
);
console.log("Edge frontend bundled into supabase/functions/bormex-crm/static-html.ts");
