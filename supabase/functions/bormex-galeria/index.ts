// Sólo el CRM comprueba los códigos de Ventas y Administración. El servidor
// de imágenes recibe un permiso temporal, nunca la contraseña ni el chat.
const crm = "https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm/api/config";
const headers = {
  "access-control-allow-origin": "https://bormex-edergustavo.github.io",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "authorization",
  "access-control-max-age": "600",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};
async function sign(key: string, message: string) {
  const encoder = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", encoder.encode(key),
    {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", k, encoder.encode(message));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
}

Deno.serve(async (req: Request) => {
  const refuse = (status: number) => new Response(null, {status, headers});
  if (req.method === "OPTIONS") return refuse(204);
  if (req.method !== "GET") return refuse(405);
  const authorization = req.headers.get("authorization") || "";
  if (!/^Basic [A-Za-z0-9+/]{4,1024}={0,2}$/.test(authorization)) return refuse(401);
  try {
    const key = Deno.env.get("BORMEX_MEDIOS20") || "";
    if (!/^[0-9a-f]{64}$/.test(key)) return refuse(503);
    const r = await fetch(crm, {
      headers:{authorization}, redirect:"error", signal:AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      await r.body?.cancel();
      return refuse([401,403].includes(r.status) ? 401 : 503);
    }
    const config = await r.json();
    if (config.panelAuthConfigured !== true || config.teamEnabled !== true ||
        !["sales","ads"].includes(config.role)) return refuse(403);
    const expiry = Math.floor(Date.now()/1000) + 300;
    const scopedKey = await sign(key, "bormex-galeria-crm:v1");
    const token = expiry + "." + await sign(scopedKey, "gallery:" + expiry);
    return Response.json({token}, {headers});
  } catch {
    return refuse(503);
  }
});
