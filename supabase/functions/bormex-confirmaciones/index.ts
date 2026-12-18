// The CRM's legacy panel codes are embedded in its public frontend. Document
// access therefore requires an independent, randomly provisioned private key.
const base = Deno.env.get("SUPABASE_URL");
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const bucket = "crm-payment-reviews";
const limit = 16 * 1024 * 1024;
const publicFields = "id,sequence_no,kind,created_at,confirmed_at,excel_recorded_at,system_recorded_at,is_archived,note_name,proof_name,note_type,proof_type";
const extrasTable = "crm_review_extra_proofs";
const extraOrder = "linked_at.asc,position.asc";
const detailFields = publicFields + ",extra_proofs:crm_review_extra_proofs(id,name,type,linked_at,position)";
function reviewQuery(select: string) {
  const query = new URLSearchParams({select});
  if (select === detailFields) query.set("extra_proofs.order", extraOrder);
  return query;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, x-review-key, content-type",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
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
// Private provenance on the review itself. The existing public projections
// deliberately leave these values out, even for callers using a review key.
function reviewSource(form: FormData, kind: string) {
  const chat = form.get("sourceConversationId"), ad = form.get("adId");
  if (chat === null && ad === null) return {};
  if (typeof chat !== "string" || !chat || chat.length > 512 || /[\s\x00-\x1f\x7f]/.test(chat)
      || form.getAll("sourceConversationId").length !== 1) {
    throw new Problem(400,"Selecciona una conversación de origen válida.");
  }
  if (ad !== null && (kind !== "sale" || typeof ad !== "string" || !/^\d{8,32}$/.test(ad)
      || form.getAll("adId").length !== 1)) {
    throw new Problem(400,"La referencia del anuncio no corresponde al registro.");
  }
  return {source_conversation_id:chat, source_ad_id:ad};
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
function lookup(id: string, select = detailFields) {
  const query = reviewQuery(select);
  query.set("id","eq."+id);
  query.set("removed_files","is.null");
  return rows(query);
}
const storage = "/storage/v1/object/";
async function removeObjects(paths: string[]) {
  const r = await internal(storage + bucket, {method:"DELETE", headers:{"content-type":"application/json"},
    body:JSON.stringify({prefixes:paths})});
  if (!r.ok) console.error("review storage cleanup failed", r.status);
  return r.ok;
}
async function cleanRemovedReview(id: string, paths: string[]) {
  if (!paths.length) return;
  for (let start=0; start<paths.length; start+=500) {
    if (!await removeObjects(paths.slice(start,start+500))) throw new Error("Storage cleanup pending");
  }
  const query = new URLSearchParams({id:"eq."+id,removed_files:"not.is.null"});
  const ack = await internal("/rest/v1/crm_payment_reviews?"+query, {
    method:"PATCH", headers:{"content-type":"application/json"}, body:JSON.stringify({removed_files:[]})
  });
  if (!ack.ok) throw new Error("Storage cleanup acknowledgement pending");
}
async function retryRemovedReviews() {
  const waiting = await rows(new URLSearchParams({select:"id,removed_files",removed_files:"not.eq.{}",order:"sequence_no.asc",limit:"5"}));
  await Promise.all(waiting.map((item:{id:string,removed_files:string[]})=>cleanRemovedReview(item.id,item.removed_files)));
}
async function removeReview(req: Request, id: string) {
  const confirmation = await req.json().catch(()=>null);
  if (confirmation?.confirmed !== true || !Number.isSafeInteger(confirmation.folio) || confirmation.folio < 1 ||
      !Number.isSafeInteger(confirmation.proofs) || confirmation.proofs < 1 ||
      !Array.isArray(confirmation.marks) || confirmation.marks.length !== 3 ||
      !confirmation.marks.every((value:unknown)=>value===null || (typeof value==="string" && Number.isFinite(Date.parse(value))))) {
    throw new Problem(400,"Confirma el folio que deseas eliminar.");
  }
  const response = await internal("/rest/v1/rpc/remove_crm_review", {
    method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({
      p_id:id, p_kind:getKind(confirmation.kind), p_folio:confirmation.folio,
      p_proofs:confirmation.proofs, p_marks:confirmation.marks
    })
  });
  if (!response.ok) {
    const error = await response.json().catch(()=>({}));
    if (error.code==="P0002") throw new Problem(404,"Registro no encontrado.");
    if (error.code==="22023") throw new Problem(409,"El folio cambió. Revísalo y vuelve a confirmar la eliminación.");
    throw new Problem(502,"No se pudo eliminar el folio. Puedes reintentar.");
  }
  const paths: string[] = await response.json();
  try {
    await cleanRemovedReview(id,paths);
  } catch {
    throw new Problem(503,"El folio se retiró de las listas. Reintenta para terminar de borrar sus archivos.");
  }
  return json({removed:true});
}
function removeAttempt(folder: string) {
  return removeObjects([folder+"/note",folder+"/proof"]);
}
async function discardOldUploads() {
  const cutoff = new Date(Date.now() - 2 * 86400000).toISOString();
  const filter = {review_id:"is.null",created_at:"lt."+cutoff};
  const stale = await rows(new URLSearchParams({...filter,select:"id",order:"created_at.asc",limit:"12"}),extrasTable);
  if (!stale.length) return;
  const ids = (items: {id:string}[]) => "in.("+items.map(item=>item.id).join(",")+")";
  // Claim before touching Storage so a concurrent commit either wins or rolls back.
  const claim = await internal("/rest/v1/"+extrasTable+"?"+new URLSearchParams({...filter,id:ids(stale),select:"id"}), {
    method:"PATCH",headers:{"content-type":"application/json",prefer:"return=representation"},body:JSON.stringify({discarded:true})
  });
  if (!claim.ok) return;
  const claimed = await claim.json();
  if (claimed.length && await removeObjects(claimed.map((item:{id:string})=>"extras/"+item.id))) {
    await internal("/rest/v1/"+extrasTable+"?"+new URLSearchParams({id:ids(claimed),review_id:"is.null",discarded:"eq.true"}),{method:"DELETE"});
  }
}
function batchInfo(id: unknown, count: unknown) {
  const size = Number(count);
  if (typeof id !== "string" || !uuid.test(id) || !Number.isSafeInteger(size) || size < 1 || size > 2147483647)
    throw new Problem(400,"Selección de comprobantes inválida.");
  return {id,count:size};
}
async function stageProof(req: Request) {
  if (Number(req.headers.get("content-length")) > limit + 16384) throw new Problem(413,"Cada archivo puede pesar hasta 16 MB.");
  const form = await req.formData();
  const target = String(form.get("id"));
  if (!uuid.test(target)) throw new Problem(400,"Identificador inválido.");
  const {id:batch, count:position} = batchInfo(form.get("batch"),form.get("position"));
  const file = getFile(form,"proof");
  const hash = await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
  const digest = Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
  const name = file.name.slice(0,255);
  const query = new URLSearchParams({select:"target_id,digest,name,discarded",batch_id:"eq."+batch,position:"eq."+position});
  const sameUpload = async () => {
    const [item] = await rows(query,extrasTable);
    if (!item) return false;
    if (item.discarded || item.target_id !== target || item.digest !== digest || item.name !== name)
      throw new Problem(409,"La selección cambió. Vuelve a elegir los comprobantes.");
    return true;
  };
  if (await sameUpload()) return json({ok:true});
  const id = crypto.randomUUID(), path = "extras/"+id;
  const written = await internal(storage+bucket+"/"+path,{method:"POST",headers:{"content-type":"application/octet-stream"},body:file});
  if (!written.ok) throw new Problem(502,"No se pudo subir el comprobante. Puedes reintentar.");
  const entry = {id,target_id:target,batch_id:batch,position,digest,name,type:await fileType(file)};
  const saved = await internal("/rest/v1/"+extrasTable,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(entry)});
  if (!saved.ok) {
    if (saved.status < 500) await removeObjects([path]);
    if (saved.status === 409 && await sameUpload()) return json({ok:true});
    throw new Problem(502,"No se pudo guardar el comprobante. Puedes reintentar.");
  }
  if (position === 1) {
    const cleanup = discardOldUploads().catch(()=>console.error("review cleanup deferred"));
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(cleanup);
    else await cleanup;
  }
  return json({ok:true},201);
}
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };
async function finishProofs(id: string, batch: {id:string,count:number}, entry: object|null) {
  const r = await internal("/rest/v1/rpc/finish_crm_review_proofs",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({p_id:id,p_batch:batch.id,p_count:batch.count,p_new:entry})
  });
  if (!r.ok) {
    const error = await r.json().catch(()=>({}));
    if (error.code === "22023") throw new Problem(409,"Falta un comprobante. Reintenta con la misma selección.");
    if (error.code === "P0002") throw new Problem(404,"Registro no encontrado.");
    throw new Problem(502,"No se pudo guardar la selección. Puedes reintentar.");
  }
  return await r.json() as boolean;
}
async function submit(req: Request, select: string) {
  if (Number(req.headers.get("content-length")) > limit * 2 + 16384) throw new Problem(413,"Cada archivo puede pesar hasta 16 MB.");
  const f = await req.formData();
  const id = String(f.get("id"));
  const kind = getKind(f.get("kind"));
  const source = reviewSource(f,kind);
  if (!uuid.test(id)) throw new Problem(400,"Identificador inválido.");
  const batch = f.has("batch") ? batchInfo(f.get("batch"),f.get("count")) : null;
  const note = getFile(f,"note"), proof = getFile(f,"proof");
  // Both slots accept documents. Only a recognized image or PDF signature
  // enables a preview. Everything else is served as a binary download.
  const [note_type,proof_type] = await Promise.all([fileType(note),fileType(proof)]);
  const [previous] = await lookup(id, select);
  if (previous) return json(previous);
  const folder = crypto.randomUUID();
  const entry = {id,kind,folder,note_name:note.name.slice(0,255),proof_name:proof.name.slice(0,255),note_type,proof_type,...source};
  try {
    for (const [slot,file] of [["note",note],["proof",proof]] as const) {
      const r = await internal(storage + bucket + "/" + folder + "/" + slot, {method:"POST",headers:{"content-type":"application/octet-stream"},body:file});
      if (!r.ok) throw new Problem(502,"Falló la carga. Puedes volver a intentarlo.");
    }
  } catch (e) { await removeAttempt(folder); throw e; }
  if (batch) {
    let created;
    try { created = await finishProofs(id,batch,entry); }
    catch (e) {
      if (e instanceof Problem && e.status < 500) await removeAttempt(folder);
      throw e;
    }
    if (!created) await removeAttempt(folder);
    const [record] = await lookup(id,select);
    if (!record) throw new Problem(410,"Este folio fue eliminado.");
    return json(record,created ? 201 : 200);
  }
  const saved = await internal("/rest/v1/crm_payment_reviews?select="+select, {method:"POST",
    headers:{"content-type":"application/json",prefer:"return=representation"},body:JSON.stringify(entry)});
  if (saved.ok) return json((await saved.json())[0],201);
  // A competing retry has its own folder. Remove only this failed attempt.
  if (saved.status < 500) await removeAttempt(folder);
  if (saved.status === 409) {
    const [existing] = await lookup(id, select);
    if (existing) return json(existing);
    throw new Problem(410,"Este folio fue eliminado.");
  }
  throw new Problem(502,"No se pudo guardar el registro. Reintenta con los mismos archivos.");
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers});
  try {
    const role = await roleOf(req);
    const u = new URL(req.url);
    const path = u.pathname.replace(/^.*\/bormex-confirmaciones(?=\/|$)/,"");
    if (path === "/session" && req.method === "GET") {
      if (role === "reviewer") {
        const cleanup = retryRemovedReviews().catch(()=>console.error("review file cleanup deferred"));
        if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(cleanup);
        else await cleanup;
      }
      return json({role});
    }
    if (path === "/proof-uploads" && req.method === "POST") return await stageProof(req);
    if (path === "/records" && req.method === "POST") {
      return await submit(req, role === "upload_only" ? "id,kind,sequence_no,confirmed_at" : role === "reviewer" ? detailFields : publicFields);
    }
    if (role === "upload_only") throw new Problem(403, "Esta clave solo permite cargar documentos.");
    if (path === "/records" && req.method === "GET") {
      const kind = getKind(u.searchParams.get("kind"));
      const state = u.searchParams.get("status");
      const scope = u.searchParams.get("scope") || "active";
      if (scope !== "active" && scope !== "archived") throw new Problem(400, "Lista inválida.");
      const q = new URLSearchParams({
        kind:"eq."+kind, removed_files:"is.null", is_archived:scope === "archived" ? "eq.true" : "eq.false",
        order:"sequence_no.desc", limit:"31"
      });
      for (const [key,value] of reviewQuery(role === "reviewer" ? detailFields : publicFields)) q.set(key,value);
      if (state === "pending" || state === "confirmed") {
        q.set("confirmed_at", state === "pending" ? "is.null" : "not.is.null");
      } else if (state !== "all") {
        throw new Problem(400, "Estado de pago inválido.");
      }
      const excel = u.searchParams.get("excel") || "all";
      if (excel !== "all") {
        if (!["pending","recorded"].includes(excel)) throw new Problem(400, "Estado de Excel inválido.");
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
    if (req.method === "DELETE" && path === "/records/"+id) return await removeReview(req,id);
    if (path === "/records/"+id+"/proofs" && req.method === "POST") {
      const body = await req.json();
      await finishProofs(id,batchInfo(body.batch,body.count),null);
      return json({ok:true});
    }
    if (action === "proofs" && req.method === "GET") {
      const proof = path.split("/")[4];
      if (!uuid.test(proof || "") || path !== "/records/"+id+"/proofs/"+proof) throw new Problem(404,"Comprobante no encontrado.");
      const [item] = await rows(new URLSearchParams({select:"id,type",id:"eq."+proof,review_id:"eq."+id}),extrasTable);
      if (!item) throw new Problem(404,"Comprobante no encontrado.");
      const r = await internal(storage+"authenticated/"+bucket+"/extras/"+item.id);
      if (!r.ok) throw new Problem(502,"No se pudo abrir el archivo.");
      return new Response(r.body,{headers:{...headers,"content-type":item.type,"content-disposition":"attachment"}});
    }
    if (req.method === "GET" && path === "/records/"+id) {
      const [record] = await lookup(id);
      if (!record) throw new Problem(404,"Registro no encontrado.");
      return json(record);
    }
    const marks: Record<string, {column:string, kind?:string}> = {
      confirm:{column:"confirmed_at"},
      "record-excel":{column:"excel_recorded_at"},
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
      const query = new URLSearchParams({id:"eq."+id, removed_files:"is.null", [column]:previous});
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
