-- Seguimientos internos. No se escriben mensajes, pedidos, conversaciones ni notas.
create schema bormex_seguimiento;
revoke all on schema bormex_seguimiento from public, anon, authenticated;
create table bormex_seguimiento.avisos(
 id uuid primary key default gen_random_uuid(),
 kind text not null check (kind in ('months3','year1','quote3','quote10')),
 ref text not null, nota text not null, due date not null, base date not null,
 clave text not null, payload jsonb not null,
 sent boolean not null default false, done boolean not null default false,
 vigente boolean not null default true, version integer not null default 0,
 sent_at timestamptz, done_at timestamptz,
 unique(kind,ref)
);
create table bormex_seguimiento.cortes(
 dia date primary key, registrado timestamptz not null default now(),
 desde date, fuente text not null
);
alter table bormex_seguimiento.avisos enable row level security;
alter table bormex_seguimiento.cortes enable row level security;
revoke all on all tables in schema bormex_seguimiento from public,anon,authenticated;
create index seguimiento_pendiente on bormex_seguimiento.avisos(due desc) where vigente and not done;

create function bormex_seguimiento.fecha(s text) returns date
language plpgsql stable strict set search_path='' as $$
begin
 if s ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return s::date; end if;
 return (s::timestamptz at time zone 'America/Mexico_City')::date;
exception when data_exception then return null;
end $$;

create function bormex_seguimiento.numeros(s text) returns text[]
language sql immutable set search_path='' as $$
  select case when length(d)=20 then array[left(d,10),right(d,10)]
              when d ~ '^52(1)?[0-9]{10}$' then array[right(d,10)]
              when d='' then array[]::text[] else array[d] end
  from (select regexp_replace(coalesce(s,''),'\D','','g') d) z
$$;

-- Se calcula una sola vez por corte y se reconcilia si cambian los pedidos o notas.
-- Los avisos anteriores continúan pendientes hasta que se atiendan o dejen de aplicar.
create function bormex_seguimiento.actualizar(momento timestamptz default now()) returns void
language plpgsql security definer set search_path='' as $$
declare
 local_time timestamp := momento at time zone 'America/Mexico_City';
 dia_actual date := local_time::date;
 fecha_corte date;
 firma text;
 desde date;
begin
 select max(dia) into fecha_corte from bormex_seguimiento.cortes;
 if extract(isodow from dia_actual) between 1 and 6 and local_time::time>=time '09:00' then
   fecha_corte:=dia_actual;
 end if;
 if fecha_corte is null then return; end if;
 select concat_ws('|',(select max(updated_at) from public.bormex_notes),
      (select max(updated_at) from public.bormex_orders),
      (select count(*) from public.bormex_notes),(select count(*) from public.bormex_orders)) into firma;
 if exists (select from bormex_seguimiento.cortes where dia=fecha_corte and fuente=firma) then return; end if;
 perform pg_advisory_xact_lock(813343,90401);
 if exists (select from bormex_seguimiento.cortes where dia=fecha_corte and fuente=firma) then return; end if;
 if exists (select from bormex_seguimiento.cortes where dia>fecha_corte) then return; end if;

 select min(bormex_seguimiento.fecha(data->>'createdAt')) into desde from public.bormex_notes;
 with datos as materialized (
   select true es_nota,id,data from public.bormex_notes
   union all select false,id,data from public.bormex_orders
 ), base as materialized (
   select es_nota,id, data->>'estatus' estado,
     bormex_seguimiento.fecha(nullif(data->>'fechaEntrega','')) envio,
     bormex_seguimiento.fecha(data->>'createdAt') alta,
     bormex_seguimiento.numeros(data->>'clienteTelefono') tels
   from datos where data->>'estatus' not in ('Cancelada','Cancelado','CANCELLED')
 ), ultimos as (
   select tel,max(alta) pedido,max(envio) filter(where es_nota and estado='Pagada y entregada') ultima
   from base cross join lateral unnest(tels) tel where estado <> 'Cotización' group by tel
 ), elegibles as materialized (
   select b.*, coalesce(b.tels[1],'id:'||b.id) clave
   from base b
   where es_nota and alta<=dia_actual and (
     (estado='Cotización' and fecha_corte-alta>=3)
     or (estado='Pagada y entregada' and envio>=alta and envio<=fecha_corte
       and not exists (select from ultimos u where u.tel=any(b.tels) and (u.pedido>b.envio or u.ultima>b.envio)))
   )
 ), candidatos as (
   select 'months3'::text kind,clave||'/'||envio::text ref,envio evento,e.*
   from elegibles e where estado='Pagada y entregada' and envio=(fecha_corte-interval '3 months')::date
     and extract(day from envio)=extract(day from fecha_corte)
   union all
   select 'year1',clave||'/'||envio::text,envio,e.* from elegibles e
   where estado='Pagada y entregada' and envio=(fecha_corte-interval '1 year')::date
     and extract(day from envio)=extract(day from fecha_corte)
   union all
   select case when fecha_corte-alta=3 then 'quote3' else 'quote10' end,id,alta,e.*
   from elegibles e where estado='Cotización' and (fecha_corte-alta=3 or fecha_corte-alta>10)
   union all
   select a.kind,a.ref,a.base,e.* from bormex_seguimiento.avisos a
     join elegibles e on (case when a.kind='quote3' then a.nota=e.id and e.estado='Cotización'
            and a.base=e.alta and fecha_corte-e.alta between 3 and 10
          when a.kind in ('months3','year1') then e.estado='Pagada y entregada' and a.clave=e.clave and a.base=e.envio
          else false end)
     where a.vigente and not a.done and a.due<fecha_corte
 ), unicos as (
   select distinct on (kind,ref,id) * from candidatos order by kind,ref,id
 ), filas as (
   select c.kind,c.ref,c.evento,c.clave,c.id,c.alta,
     trim(d.data->>'clienteNombre') nombre,trim(d.data->>'clienteTelefono') tel,
     nullif(trim(d.data->>'folio'),'') folio,
     case when c.estado='Cotización' and d.data->>'total' ~ '^[0-9]+([.][0-9]+)?$'
           then (d.data->>'total')::numeric end importe,
     (select string_agg(nullif(trim(concat_ws(' ',p->>'cantidad',regexp_replace(p->>'nombre','\s+',' ','g'))),''),', ')
        from jsonb_array_elements(case when jsonb_typeof(d.data->'productos')='array'
        then d.data->'productos' else '[]'::jsonb end) p) productos
   from unicos c join datos d on d.es_nota and d.id=c.id
 ), actuales as materialized (
   select kind,ref,evento,clave,(array_agg(id order by alta desc,id))[1] nota,
     jsonb_build_object('name',(array_agg(nombre order by alta desc,id))[1],
       'phone',(array_agg(tel order by alta desc,id))[1],'folio',string_agg(distinct folio,' · '),
       'products',string_agg(productos,' · ' order by id),'amount',max(importe),
       'noteDate',evento,'created',min(alta)) contenido
   from filas group by kind,ref,evento,clave
 ), retirados as (
   update bormex_seguimiento.avisos a set vigente=false, version=a.version+1
   where a.vigente and not a.done and not exists(select from actuales n where n.kind=a.kind and n.ref=a.ref)
 )
 insert into bormex_seguimiento.avisos as a(kind,ref,nota,due,base,clave,payload)
   select kind,ref,nota,fecha_corte,evento,clave,contenido from actuales
 on conflict(kind,ref) do update set payload=excluded.payload, nota=excluded.nota,
   vigente=true, clave=excluded.clave,base=excluded.base,version=a.version+1
   where not a.done and (not a.vigente or a.payload is distinct from excluded.payload);
 insert into bormex_seguimiento.cortes(dia,desde,fuente)
 values(fecha_corte,desde,firma) on conflict(dia) do update set fuente=excluded.fuente,desde=excluded.desde;
end $$;

create function public.bormex_seguimientos_listar(p_count boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 hoy date:=(now() at time zone 'America/Mexico_City')::date;
 ultimo date; desde date; pendientes integer; salida jsonb;
begin
 perform bormex_seguimiento.actualizar();
 select count(*) into pendientes from bormex_seguimiento.avisos where vigente and not done;
 if p_count then return jsonb_build_object('pending',pendientes); end if;
 select c.dia,c.desde into ultimo,desde from bormex_seguimiento.cortes c order by c.dia desc limit 1;
 with avisos as (
   select a.*, case when length(a.clave)=10 then '52'||a.clave
     when a.clave~'^[0-9]{11,15}$' then a.clave end numero
   from bormex_seguimiento.avisos a where a.vigente or a.done
 ), lista as (
   select a.id,a.due,a.done,a.kind,
     (a.payload-'created')||jsonb_build_object('id',a.id,'kind',a.kind,'due',a.due,
     'days',hoy-a.base,'sent',a.sent,'done',a.done,'version',a.version,
     'chatId',c.id,'reply',r.respuesta,'replyDate',r.dia,'guideDate',g.dia) item
   from avisos a
   left join lateral (
     select cc.id from public.bormex_conversations cc
     where cc.id in ('whatsapp_'||a.numero,case when length(a.clave)=10 then 'whatsapp_521'||a.clave end)
       and cc.data->>'channel'='whatsapp' and a.clave=any(bormex_seguimiento.numeros(cc.data->>'phone'))
     order by cc.data->>'lastAt' desc nulls last limit 1
   ) c on true
   left join lateral (
     select bormex_seguimiento.fecha(data->>'at') dia, left(trim(regexp_replace(data->>'text','\s+',' ','g')),180) respuesta
     from public.bormex_messages m
     where m.data->>'conversationId'=c.id and m.data->>'direction' in ('inbound','in')
       and coalesce(m.data->>'type','text') not in ('system','reaction','revoked','unsupported','deleted')
       and coalesce(m.data->>'status','') not in ('revoked','deleted','failed')
       and nullif(trim(data->>'text'),'') is not null and trim(data->>'text') !~ '^\[.*\]$'
       and m.data->>'at'>=(a.payload->>'created')||'T06:00:00'
       and m.data->>'text' !~ '([0-9][ -]?){12}'
     order by m.data->>'at' desc limit 1
   ) r on true
   left join lateral (
     select bormex_seguimiento.fecha(data->>'at') dia from public.bormex_messages m
     where a.kind in ('months3','year1') and m.data->>'conversationId'=c.id
       and m.data->>'direction' in ('outbound','out') and coalesce(m.data->>'status','') not in ('failed','deleted','revoked')
       and m.data->>'at'>=(a.payload->>'created')||'T06:00:00'
       and m.data->>'text' ~* '(n[uú]mero de (rastreo|gu[ií]a)|le hacemos llegar su gu[ií]a|su pedido ha sido enviado)'
     order by m.data->>'at' desc limit 1
   ) g on true
 )
 select coalesce(jsonb_agg(item order by done,due desc,item->>'name',id),'[]'::jsonb) into salida from lista;
 return jsonb_build_object('today',hoy,'lastRun',ultimo,'historyFrom',desde,
   'pending',(select count(*) from jsonb_array_elements(salida) elem where elem->>'done'='false'),'items',salida);
end $$;

create function public.bormex_seguimientos_marcar(p_id uuid,p_version int,p_field text,p_value boolean)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare a bormex_seguimiento.avisos; pendientes integer;
begin
 if p_id is null or p_version is null or p_field is null or p_field not in ('sent','done') or p_value is null then
   return jsonb_build_object('error','invalid'); end if;
 perform bormex_seguimiento.actualizar();
 select * into a from bormex_seguimiento.avisos where id=p_id and vigente for update;
 if not found then return jsonb_build_object('error','missing'); end if;
 if a.version<>p_version then return jsonb_build_object('error','conflict'); end if;
 update bormex_seguimiento.avisos t set
   sent=case when p_field='sent' then p_value else t.sent end,
   done=case when p_field='done' then p_value else t.done end,
   sent_at=case when p_field='sent' then case when p_value then now() end else t.sent_at end,
   done_at=case when p_field='done' then case when p_value then now() end else t.done_at end,
   version=t.version+1
 where id=p_id returning t.* into a;
 if p_field='done' and not p_value then
   update bormex_seguimiento.cortes set fuente='' where dia=(select max(dia) from bormex_seguimiento.cortes);
 end if;
 select count(*) into pendientes from bormex_seguimiento.avisos where vigente and not done;
 return jsonb_build_object('id',a.id,'version',a.version,'sent',a.sent,'done',a.done,'pending',pendientes);
end $$;
revoke all on all functions in schema bormex_seguimiento from public,anon,authenticated,service_role;
revoke all on function public.bormex_seguimientos_listar(boolean),public.bormex_seguimientos_marcar(uuid,int,text,boolean) from public,anon,authenticated;
grant execute on function public.bormex_seguimientos_listar(boolean),public.bormex_seguimientos_marcar(uuid,int,text,boolean) to service_role;
-- pg_cron de este proyecto utiliza GMT. 15:00 UTC equivale a 09:00 de CDMX.
select cron.schedule('bormex-seguimientos-0900-cdmx','0 15 * * 1-6',$job$select bormex_seguimiento.actualizar();$job$);
select bormex_seguimiento.actualizar();
notify pgrst,'reload schema';
