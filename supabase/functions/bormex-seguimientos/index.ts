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

async function leerCuerpo(req: Request) {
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
  return {body};
}

function change(body:any) {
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

// Sólo para Ventas y Administración, al abrir una ficha de Posibles Ventas.
// No se escribe en el historial ni se preparan mensajes, adjuntos o seguimientos.
import postgres from "npm:postgres@3.4.7";
type Canal59 = "whatsapp" | "messenger" | "instagram";
type Fuente59 = {mid:string; dir:"inbound"|"outbound"; texto:string|null; imagen:boolean};
type Datos59 = {ficha:any; evento:string; telefono:string|null; contacto:string|null; fecha:string; mensajes:Fuente59[]};
let cliente59:ReturnType<typeof postgres>|undefined;

function mostrar59(row:Datos59, chat:string, canal:Canal59) {
  const f=row?.ficha;
  if(!f||f.version!==59||!Array.isArray(f.fuentes)||!Array.isArray(row.mensajes)||
     !f.fuentes.length||f.fuentes.length>160||f.fuentes.length!==row.mensajes.length||
     !f.fuentes.includes(row.evento)||new Set(f.fuentes).size!==f.fuentes.length||
     !Array.isArray(f.lineas)||!f.lineas.length||f.lineas.length>12)return;
  const map = new Map(row.mensajes.map(m=>[m.mid,m]));
  if(map.size!==f.fuentes.length||f.fuentes.some((k:unknown)=>typeof k!=="string"||!map.has(k))||
    !row.mensajes.some(m=>m.dir==="outbound")||map.get(row.evento)?.dir!=="inbound")return;
  const limpio=(x:unknown,limite=300)=>typeof x==="string"&&x.length<=limite&&!/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(x)?x.trim():"";
  const literal=(x:any)=>{
    const r=map.get(x?.mid);
    if(!r||r.dir!=="inbound"||!r.texto||!Number.isInteger(x.inicio)||x.inicio<0||
      !Number.isInteger(x.fin)||x.fin>r.texto.length||x.fin<=x.inicio)return "";
    return limpio(r.texto.slice(x.inicio,x.fin),140);
  };
  const titular=literal(f.titular);
  if(!titular||!/\p{L}/u.test(titular))return;
  let contacto="";
  if(canal==="whatsapp"){
    const numero=chat.slice(9);
    if(f.contacto!=="whatsapp"||!/^\d{7,15}$/.test(numero)||row.telefono&&row.telefono!==numero||
       row.contacto&&row.contacto!==numero)return;
    contacto=numero;
  }else{
    contacto=literal(f.contacto);
    if(!/^\+?[\d\s().-]+$/.test(contacto)||!/^\d{7,15}$/.test(contacto.replace(/\D/g,"")))return;
  }
  const entero=(x:unknown)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0&&x<=9999;
  const cent=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=10000000&&Math.round(x*100)/100===x?Math.round(x*100):-1;
  const lineas=[];
  let base=0;
  for(const l of f.lineas){
    if(!l||!["llavero","iman","pin"].includes(l.p)||!entero(l.n)||l.n<1||cent(l.unitario)<1||
       cent(l.importe)!==cent(l.unitario)*l.n||!Array.isArray(l.disenos)||!l.disenos.length||
       l.disenos.length>l.n||!limpio(l.empaque)||!Array.isArray(l.observaciones)||
       l.observaciones.length>20||l.observaciones.some((x:unknown)=>!limpio(x,600)))return;
    const disenos=[];
    let piezas=0;
    for(const d of l.disenos){
      if(!d||!entero(d.cantidad)||!d.cantidad||!limpio(d.referencia,600)&&!d.foto)return;
      const foto=map.get(d.foto);
      if(d.foto&&(!foto?.imagen||foto.dir!=="inbound"))return;
      disenos.push({cantidad:d.cantidad,referencia:limpio(d.referencia,600),foto:!!d.foto});
      piezas+=d.cantidad;
    }
    if(piezas!==l.n)return;
    let placa,exhibidor;
    if(l.p==="llavero"&&!l.placa)return;
    if(l.placa){
      const x=l.placa;
      if(l.p!=="llavero"||typeof x.aplica!=="boolean"||x.aplica&&(!limpio(x.texto)||!limpio(x.color)||!limpio(x.colorTexto)))return;
      placa=x.aplica?{aplica:true,texto:limpio(x.texto),texto2:limpio(x.texto2),color:limpio(x.color),colorTexto:limpio(x.colorTexto)}:{aplica:false};
    }
    if(l.exhibidor){
      if(!entero(l.exhibidor.plano)||!entero(l.exhibidor.mesa))return;
      exhibidor={plano:l.exhibidor.plano,mesa:l.exhibidor.mesa};
    }
    base+=cent(l.importe);
    lineas.push({p:l.p,n:l.n,unitario:l.unitario,importe:l.importe,disenos,placa,exhibidor,empaque:limpio(l.empaque),
       observaciones:l.observaciones.map((x:string)=>limpio(x,600))});
  }
  const iva=f.iva===null?0:cent(f.iva);
  if(cent(f.subtotal)!==base||iva<0||cent(f.total)!==base+iva||!Number.isFinite(Date.parse(row.fecha)))return;
  return {version:59,canal,fecha:row.fecha,titular,contacto,lineas,subtotal:f.subtotal,iva:f.iva,total:f.total};
}


// La consulta filtra el último turno ANTES de comprobar la existencia de una
// ficha. Nunca se busca en transferencias anteriores si la última ya no sirve.
async function fichaPrivada59(p:any) {
  if(!p||Object.keys(p).sort().join(",")!=="canal,chatId"||
     !["whatsapp","messenger","instagram"].includes(p.canal)||
     typeof p.chatId!=="string"||!p.chatId.startsWith(p.canal+"_")||
     !/^(whatsapp|messenger|instagram)_\d{5,30}$/.test(p.chatId))return failure(400,"invalid");
  const url=Deno.env.get("SUPABASE_DB_URL");
  if(!url||Deno.env.get("SUPABASE_URL")?.replace(/\/$/,"")!=="https://tnajelbyzkrifukfgnxv.supabase.co")return failure(503,"unavailable");
  const db=cliente59??=postgres(url,{max:1,prepare:false,idle_timeout:5,connect_timeout:5});
  const [row]=await db<Datos59[]>`
    with turno as (
      select t.cid,t.canal,t.estado,t.motivo,t.fecha,t.cambio,t.evento,t.decision
      from bormex_ventas20.turnos t where t.cid=${p.chatId}
      order by t.fecha desc,t.seq desc limit 1
    ), pedido as (
      select t.*,t.decision->'ficha59' as ficha,c.data->>'phone' telefono,c.data->>'contactId' contacto
      from turno t
      join bormex_inbox.membership c on c.id=t.cid and c.stage_id='interested' and c.data->>'channel'=t.canal
      join public.bormex_messages e on e.id=t.evento and e.data->>'conversationId'=t.cid and e.data->>'channel'=t.canal
      where t.canal=${p.canal} and t.estado='derivado' and t.motivo='nota'
        and t.decision->'ficha59'->>'version'='59'
        and jsonb_typeof(t.decision->'sellos59')='array'
        and e.data->>'direction'='inbound' and e.data->>'status'='received'
        and not exists(select 1 from public.bormex_messages posterior
          where posterior.data->>'conversationId'=t.cid
            and posterior.data->>'channel'=t.canal and posterior.id<>t.evento
            and posterior.data->>'direction' in ('inbound','outbound')
            and (posterior.created_at>e.created_at or posterior.data->>'at'>e.data->>'at')
            and coalesce(posterior.data->>'type','') not in ('reaction','protocol','status','system')
            and (posterior.data->>'direction'='inbound' and posterior.data->>'status'='received'
              and posterior.data->>'type'='text'
              and coalesce(posterior.data->'attachments','[]'::jsonb)='[]'::jsonb
              and lower(btrim(posterior.data->>'text')) ~ '^¡?(muchas )?gracias[!. ]*$') is not true)
    )
    select t.evento,t.ficha,t.telefono,t.contacto,t.cambio::text fecha,
      (select jsonb_agg(jsonb_build_object(
         'mid',m.id,'dir',m.data->>'direction',
         'texto',case when m.id in (t.ficha->'titular'->>'mid',t.ficha->'contacto'->>'mid') then m.data->>'text' end,
         'imagen',coalesce(m.data->>'type'='image',false) or coalesce(m.data->'attachments' @> '[{"type":"image"}]'::jsonb,false)))
        from jsonb_to_recordset(t.decision->'sellos59') as s(id text,f text)
        join public.bormex_messages m on m.id=s.id
        where m.data->>'conversationId'=t.cid and m.data->>'channel'=t.canal
          and m.data->>'deleted' is distinct from 'true' and m.data->>'private' is distinct from 'true'
          and m.data->>'failedAt' is null and m.data->>'deliveryError' is null
          and ((m.data->>'direction'='inbound' and m.data->>'status'='received') or
               (m.data->>'direction'='outbound' and m.data->>'status' in ('delivered','read')))
          and md5(jsonb_build_array(m.data->>'text',m.data->'attachments',m.data->>'type',
               m.data->>'replyToId',m.data->>'at',m.data->>'direction',m.data->>'from',m.data->>'to')::text)=s.f
          and not exists(select from bormex_inbox.revocations r where r.target_id=m.id)) mensajes
    from pedido t
    where jsonb_array_length(t.decision->'sellos59')=jsonb_array_length(t.ficha->'fuentes')
  `;
  const ficha=row&&mostrar59(row,p.chatId,p.canal);
  return ficha?Response.json({ficha},{headers}):failure(404,"missing");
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
  const ficha = req.method === "POST" && url.search === "?ficha=59";
  if (url.search && !ficha && !(req.method === "GET" && /^\?count=[01]$/.test(url.search))) {
    return failure(400, "invalid");
  }
  try {
    const denied = await authorize(authorization);
    if (denied) return denied;
    if (req.method === "GET") {
      return await rpc("bormex_seguimientos_listar", { p_count: url.searchParams.get("count") === "1" });
    }
    const parsed=await leerCuerpo(req);
    if (parsed instanceof Response) return parsed;
    if (ficha) return await fichaPrivada59(parsed.body);
    const args=change(parsed.body);
    if (args instanceof Response) return args;
    return await rpc("bormex_seguimientos_marcar", args);
  } catch {
    return failure(503, "unavailable");
  }
});
