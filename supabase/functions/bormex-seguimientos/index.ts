// El CRM valida la sesión en cada solicitud. La clave de servicio se usa
// únicamente para las dos operaciones de seguimiento, nunca para mensajería.
const panelOrigin = "https://bormex-edergustavo.github.io";
const crmConfig = "https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm/api/config";
const headers = {
  "access-control-allow-origin": panelOrigin,
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "600",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "vary": "Origin",
};
const failure = (status: number, error: string) => Response.json({ error }, { status, headers });

function validBasic(header: string) {
  if (!/^Basic [A-Za-z0-9+/]{4,1024}={0,2}$/.test(header)) return false;
  try {
    const pair = atob(header.slice(6));
    const separator = pair.indexOf(":");
    return separator > 0 && separator < pair.length - 1 && !/\p{Cc}/u.test(pair);
  } catch {
    return false;
  }
}

async function authorize(authorization: string) {
  const response = await fetch(crmConfig, {
    headers: { authorization }, redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return failure([401, 403].includes(response.status) ? 401 : 503, "auth");
  }
  const config = await response.json();
  if (config?.panelAuthConfigured !== true || config?.teamEnabled !== true ||
      !["sales", "ads"].includes(config.role)) return failure(403, "access");
  return null;
}

async function change(req: Request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers.get("content-type") || "")) {
    return failure(415, "content_type");
  }
  const limit = 2048;
  if (Number(req.headers.get("content-length")) > limit) return failure(413, "size");
  const reader = req.body?.getReader();
  if (!reader) return failure(400, "invalid");
  const buffer = new Uint8Array(limit);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > limit) {
      await reader.cancel();
      return failure(413, "size");
    }
    buffer.set(value, offset);
    offset += value.length;
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset)));
  } catch {
    return failure(400, "invalid");
  }
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).sort().join(",") !== "field,id,value,version" ||
      typeof body.id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(body.id) ||
      !Number.isInteger(body.version) || body.version < 0 || body.version > 2147483647 ||
      !["sent", "done"].includes(body.field) || typeof body.value !== "boolean") {
    return failure(400, "invalid");
  }
  return { p_id: body.id, p_version: body.version, p_field: body.field, p_value: body.value };
}

async function rpc(name: "bormex_seguimientos_listar" | "bormex_seguimientos_marcar", args: object) {
  const base = Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key || base !== "https://tnajelbyzkrifukfgnxv.supabase.co") return failure(503, "unavailable");
  const response = await fetch(base + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { apikey: key, authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify(args),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return failure(503, "unavailable");
  }
  const result = await response.json();
  if (!result || typeof result !== "object" || Array.isArray(result)) return failure(503, "unavailable");
  if (Object.hasOwn(result, "error")) {
    if (result.error === "conflict") return failure(409, "conflict");
    if (result.error === "missing") return failure(404, "missing");
    return failure(400, "invalid");
  }
  return Response.json(result, { headers });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (origin !== null && origin !== panelOrigin) return failure(403, "origin");
  const url = new URL(req.url);
  if (url.pathname !== "/" && !/^\/(?:functions\/v1\/)?bormex-seguimientos\/?$/.test(url.pathname)) {
    return failure(404, "missing");
  }
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (!["GET", "POST"].includes(req.method)) return failure(405, "method");
  const authorization = req.headers.get("authorization") || "";
  if (!validBasic(authorization)) return failure(401, "auth");
  if (url.search && !(req.method === "GET" && /^\?count=[01]$/.test(url.search))) {
    return failure(400, "invalid");
  }
  try {
    const denied = await authorize(authorization);
    if (denied) return denied;
    if (req.method === "GET") {
      return await rpc("bormex_seguimientos_listar", { p_count: url.searchParams.get("count") === "1" });
    }
    const args = await change(req);
    if (args instanceof Response) return args;
    return await rpc("bormex_seguimientos_marcar", args);
  } catch {
    return failure(503, "unavailable");
  }
});
