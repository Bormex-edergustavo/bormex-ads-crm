// Protected static assets. Only the gallery ticket is accepted here, and
// the asset binding never receives the ticket, a cookie or a panel code.
const host = "bormex-galeria-crm.bormex-lab-b647d41a.workers.dev";
const headers = {
  "access-control-allow-origin": "https://bormex-edergustavo.github.io",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "authorization, x-gallery-file",
  "access-control-max-age": "600",
  "cache-control": "private, no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
  "vary": "Authorization, X-Gallery-File",
};

async function allowed(header, secret) {
  const match = /^Bearer (\d{10})\.([a-f0-9]{64})$/.exec(header || "");
  if (!match || !/^[a-f0-9]{64}$/.test(secret || "")) return false;
  const now = Math.floor(Date.now()/1000);
  if (+match[1] <= now || +match[1] > now + 310) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret),
    {name:"HMAC", hash:"SHA-256"}, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key,
    Uint8Array.from(match[2].match(/../g), b => parseInt(b,16)), enc.encode("gallery:" + match[1]));
}

export default {
  async fetch(req, env) {
    const deny = status => new Response(null, {status, headers});
    try {
      if (req.url !== "https://" + host + "/read") return deny(404);
      if (req.method === "OPTIONS") return deny(204);
      if (req.method !== "GET") return deny(405);
      if (!await allowed(req.headers.get("authorization"), env.GALLERY_KEY)) return deny(401);
      const file = req.headers.get("x-gallery-file") || "";
      if (!/^(?:catalog\.json|t-[a-f0-9]{64}\.webp|[a-f0-9]{64}\.(?:jpg|mp4))$/.test(file)) return deny(404);
      const asset = await env.ASSETS.fetch(new Request("https://" + host + "/" + file));
      if (asset.status !== 200) {
        await asset.body?.cancel();
        return deny(404);
      }
      const mime = {json:"application/json", webp:"image/webp", jpg:"image/jpeg", mp4:"video/mp4"};
      return new Response(asset.body, {headers:{...headers, "content-type":mime[file.split(".")[1]]}});
    } catch {
      return deny(503);
    }
  },
};
