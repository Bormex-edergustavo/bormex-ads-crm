// The CRM's legacy panel codes are embedded in its public frontend. Document
// access therefore requires an independent, randomly provisioned private key.
const base = Deno.env.get("SUPABASE_URL");
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const bucket = "crm-payment-reviews";
const limit = 16 * 1024 * 1024;
const publicFields = "id,sequence_no,kind,created_at,confirmed_at,excel_recorded_at,system_recorded_at,is_archived,note_name,proof_name,note_type,proof_type";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, x-review-key, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};
class Problem extends Error {
  constructor(public status: number, message: string) { super(message); }
}
function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers });
}
function internal(path: string, options: RequestInit = {}) {
  return fetch(base + path, { ...options, headers: {
    apikey: service, authorization: "Bearer " + service, ...options.headers
  } });
}
async function rows(query: URLSearchParams, table = "crm_payment_reviews") {
  const r = await internal("/rest/v1/" + table + "?" + query);
  if (!r.ok) throw new Problem(502, "No se pudo consultar el registro.");
  return r.json();
}
async function roleOf(req: Request) {
  const key = req.headers.get("x-review-key");
  if (!key || !/^[A-Za-z0-9_-]{6,100}$/.test(key)) throw new Problem(401, "Ingresa tu clave privada de confirmaciones.");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const digest = Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,"0")).join("");
  const [entry] = await rows(new URLSearchParams({select:"access_role",digest:"eq."+digest}), "crm_review_access");
  if (!entry || (key.length < 32 && entry.access_role !== "uploader")) throw new Problem(401, "La clave de confirmaciones es incorrecta.");
  return key.length < 32 ? "upload_only" : entry.access_role;
}
function getKind(kind: unknown) {
  if (kind !== "sale" && kind !== "supplement") throw new Problem(400, "Selecciona venta o complemento.");
  return kind;
}
function getFile(form: FormData, name: string) {
  const f = form.get(name);
  if (!(f instanceof File) || !f.size) throw new Problem(400, "Adjunta la nota y el comprobante de pago.");
  if (f.size > limit) throw new Problem(413, "Cada archivo puede pesar hasta 16 MB.");
  return f;
}
async function fileType(f: File) {
  const b = new Uint8Array(await f.slice(0,32).arrayBuffer());
  const s = String.fromCharCode(...b);
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (s.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (s.startsWith("GIF87a") || s.startsWith("GIF89a")) return "image/gif";
  if (s.startsWith("RIFF") && s.slice(8,12) === "WEBP") return "image/webp";
  if (s.slice(4,8) === "ftyp" && /^(heic|heix|hevc|hevx|mif1|msf1|avif|avis)$/.test(s.slice(8,12))) return /avi/.test(s.slice(8,12)) ? "image/avif" : "image/heic";
  if (s.startsWith("BM")) return "image/bmp";
  if (s.startsWith("II*\0") || s.startsWith("MM\0*")) return "image/tiff";
  if (s.startsWith("%PDF-")) return "application/pdf";
  return "application/octet-stream";
}
function lookup(id: string, select = publicFields) {
  return rows(new URLSearchParams({select,id:"eq."+id}));
}
const storage = "/storage/v1/object/";
async function removeAttempt(folder: string) {
  const r = await internal(storage + bucket, {method:"DELETE", headers:{"content-type":"application/json"},
    body:JSON.stringify({prefixes:[folder+"/note",folder+"/proof"]})});
  if (!r.ok) console.error("review storage cleanup failed", r.status);
}
async function submit(req: Request, select: string) {
  if (Number(req.headers.get("content-length")) > limit * 2 + 16384) throw new Problem(413,"Cada archivo puede pesar hasta 16 MB.");
  const f = await req.formData();
  const id = String(f.get("id"));
  const kind = getKind(f.get("kind"));
  if (!uuid.test(id)) throw new Problem(400,"Identificador inválido.");
  const note = getFile(f,"note"), proof = getFile(f,"proof");
  const [note_type,proof_type] = await Promise.all([fileType(note),fileType(proof)]);
  if (!note_type.startsWith("image/")) throw new Problem(400,"La nota debe ser una imagen.");
  const [previous] = await lookup(id, select);
  if (previous) return json(previous);
  const folder = crypto.randomUUID();
  const entry = {id,kind,folder,note_name:note.name.slice(0,255),proof_name:proof.name.slice(0,255),note_type,proof_type};
  try {
    for (const [slot,file] of [["note",note],["proof",proof]] as const) {
      const r = await internal(storage + bucket + "/" + folder + "/" + slot, {method:"POST",headers:{"content-type":"application/octet-stream"},body:file});
      if (!r.ok) throw new Problem(502,"Falló la carga. Puedes volver a intentarlo.");
    }
  } catch (e) { await removeAttempt(folder); throw e; }
  const saved = await internal("/rest/v1/crm_payment_reviews?select="+select, {method:"POST",
    headers:{"content-type":"application/json",prefer:"return=representation"},body:JSON.stringify(entry)});
  if (saved.ok) return json((await saved.json())[0],201);
  // A competing retry has its own folder. Remove only this failed attempt.
  if (saved.status < 500) await removeAttempt(folder);
  if (saved.status === 409) {
    const [existing] = await lookup(id, select);
    if (existing) return json(existing);
  }
  throw new Problem(502,"No se pudo guardar el registro. Reintenta con los mismos archivos.");
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers});
  try {
    const role = await roleOf(req);
    const u = new URL(req.url);
    const path = u.pathname.replace(/^.*\/bormex-confirmaciones(?=\/|$)/,"");
    if (path === "/session" && req.method === "GET") return json({role});
    if (path === "/records" && req.method === "POST") {
      return await submit(req, role === "upload_only" ? "id,kind,sequence_no,confirmed_at" : publicFields);
    }
    if (role === "upload_only") throw new Problem(403, "Esta clave solo permite cargar documentos.");
    if (path === "/records" && req.method === "GET") {
      const kind = getKind(u.searchParams.get("kind"));
      const state = u.searchParams.get("status");
      const scope = u.searchParams.get("scope") || "active";
      if (scope !== "active" && scope !== "archived") throw new Problem(400, "Lista inválida.");
      const q = new URLSearchParams({
        select:publicFields, kind:"eq."+kind, is_archived:scope === "archived" ? "eq.true" : "eq.false",
        order:"sequence_no.desc", limit:"31"
      });
      if (state === "pending" || state === "confirmed") {
        q.set("confirmed_at", state === "pending" ? "is.null" : "not.is.null");
      } else if (state !== "all") {
        throw new Problem(400, "Estado de pago inválido.");
      }
      const excel = u.searchParams.get("excel") || "all";
      if (excel !== "all") {
        if (kind !== "supplement" || !["pending","recorded"].includes(excel)) throw new Problem(400, "Estado de Excel inválido.");
        q.set("excel_recorded_at", excel === "pending" ? "is.null" : "not.is.null");
      }
      const system = u.searchParams.get("system") || "all";
      if (system !== "all") {
        if (kind !== "sale" || !["pending","recorded"].includes(system)) throw new Problem(400, "Estado de sistema inválido.");
        q.set("system_recorded_at", system === "pending" ? "is.null" : "not.is.null");
      }
      const before = u.searchParams.get("before");
      if (before && /^\d+$/.test(before)) q.set("sequence_no","lt."+before);
      const items = await rows(q);
      return json({items:items.slice(0,30),next:items.length>30?items[29].sequence_no:null});
    }
    const [, , id, action] = path.split("/");
    if (!path.startsWith("/records/") || !uuid.test(id)) throw new Problem(404,"Registro no encontrado.");
    if (role !== "reviewer") throw new Problem(403,"Se requiere la clave del responsable de confirmar.");
    if (req.method === "GET" && path === "/records/"+id) {
      const [record] = await lookup(id);
      if (!record) throw new Problem(404,"Registro no encontrado.");
      return json(record);
    }
    const marks: Record<string, {column:string, kind?:string}> = {
      confirm:{column:"confirmed_at"},
      "record-excel":{column:"excel_recorded_at", kind:"supplement"},
      "record-system":{column:"system_recorded_at", kind:"sale"}
    };
    const undo = action?.startsWith("undo-");
    const markName = undo ? action.slice(5) : action;
    if (Object.hasOwn(marks, markName) && req.method === "POST") {
      const {column, kind} = marks[markName];
      let previous = "is.null";
      if (undo) {
        const body = await req.json().catch(() => null);
        const stamp = body?.marked_at;
        if (typeof stamp !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) || !Number.isFinite(Date.parse(stamp))) {
          throw new Problem(400, "Selecciona la marca actual que quieres deshacer.");
        }
        previous = "eq."+stamp;
      }
      const query = new URLSearchParams({id:"eq."+id, [column]:previous});
      if (kind) query.set("kind", "eq."+kind);
      const r = await internal("/rest/v1/crm_payment_reviews?"+query, {
        method:"PATCH", headers:{"content-type":"application/json"},
        body:JSON.stringify({[column]:undo ? null : new Date().toISOString()})
      });
      if (!r.ok) throw new Problem(502,"No se pudo guardar la confirmación.");
      const [record] = await lookup(id);
      if (!record) throw new Problem(404,"Registro no encontrado.");
      if (kind && record.kind !== kind) throw new Problem(400,"La marca no corresponde a este tipo de registro.");
      if (undo && record[column]) throw new Problem(409,"La marca cambió. Revisa el estado actualizado.");
      return json(record);
    }
    if ((action === "note" || action === "proof") && req.method === "GET") {
      const [item] = await lookup(id,"folder,note_type,proof_type");
      if (!item) throw new Problem(404,"Registro no encontrado.");
      const r = await internal(storage+"authenticated/"+bucket+"/"+item.folder+"/"+action);
      if (!r.ok) throw new Problem(502,"No se pudo abrir el archivo.");
      return new Response(r.body,{headers:{...headers,"content-type":item[action+"_type"],"content-disposition":"attachment"}});
    }
    throw new Problem(404,"Ruta no encontrada.");
  } catch (e) {
    return json({error:e instanceof Problem?e.message:"No se pudo completar la operación. Intenta de nuevo."},e instanceof Problem?e.status:500);
  }
});
