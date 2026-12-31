// Lista privada de cierres. El backend conserva las autorizaciones, las versiones,
// los comprobantes y la única cola de salida. Esta vista no ofrece reenvíos.
(() => {
  'use strict';
  const pesos=new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'});
  const precio=n=>Number.isSafeInteger(n)&&n>0?pesos.format(n/100):'—';
  const canal=new Map([['instagram','Instagram'],['whatsapp','WhatsApp'],['messenger','Messenger'],['facebook','Messenger']]);
  const estados=new Map([
    ['verificar','Comprobante recibido'],['revision','Borrador de nota'],['impresion','Nota aprobada'],
    ['incidencia','Requiere atención'],['pausa','En pausa'],['espera_nota','Esperando confirmación'],
    ['espera_pago','Esperando anticipo'],['enviando_pago','Enviando datos de pago'],
    ['enviando_nota','Enviando nota'],['pagado','Pago confirmado'],['manual','Atención del equipo'],
    ['sustituido','Nota sustituida'],['cancelado','Cancelado']
  ]);
  const accion=new Map([['manual','Ver pedido'],['revision','Revisar nota'],['impresion','Preparar PDF'],['verificar','Confirmar pago']]);
  const incidencias=new Map([
    ['intervencion','El equipo escribió desde el teléfono o el CRM. El seguimiento automático se detuvo.'],
    ['fuera_etapa','El chat cambió de etapa o pasó al equipo. Revisa el último acuerdo.'],
    ['tomado_equipo','Un integrante del equipo tomó el pedido.'],
    ['volumen65','Pedido de 1,000 piezas o más. Cotización a cargo del equipo.'],
    ['asistencia','El cliente pidió atención del equipo.'],
    ['confirmacion_pendiente','El cliente aún debe confirmar los datos y el importe.'],
    ['cambio_con_comprobante','El cliente envió cambios junto con un comprobante. Revisa ambos.'],
    ['mensaje_durante_revision','Se recibió un mensaje mientras se revisaba la nota.'],
    ['revisar_adjunto','Revisa el último archivo de la conversación.'],
    ['validar_datos','Falta aclarar los datos para elaborar la nota.'],
    ['duda_pago','El cliente necesita ayuda con el pago.'],
    ['pago_sin_nota','Se informó un pago antes de confirmar la nota.'],
    ['duda_cliente','Quedó una consulta del cliente por resolver.'],
    ['revisar_cambio_tras_aceptacion','El cliente solicitó cambios después de aceptar la nota.'],
    ['revisar_reenvio','El cliente solicita un reenvío. Comprueba el historial del chat.'],
    ['cliente_pospone','El cliente pidió esperar.'],
    ['pedir_comprobante','Se solicitó el comprobante.'],
    ['falta_comprobante','El cliente indicó que pagó. Aún falta el comprobante.'],
    ['ventana_cerrada','Venció el plazo para enviar mensajes automáticos.']
  ]);
  const urgentes=new Set(['manual','revision','impresion','incidencia','verificar']);
  const manuales=new Set(['impresion','incidencia','pausa','espera_nota','espera_pago','verificar','enviando_pago','enviando_nota']);
  const selector=p=>({id:p.id,version:p.version});
  // Los campos llegan de JSONB, cuyo orden de llaves puede diferir del navegador.
  const ordenar=x=>Array.isArray(x)?x.map(ordenar):x&&typeof x==='object'?
    Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordenar(x[k])])):x;
  const equivalente=(a,b)=>JSON.stringify(ordenar(a))===JSON.stringify(ordenar(b));
  const lectura=signal=>typeof AbortSignal.any==='function'?{signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])}:{};
  const texto=t=>typeof t==='string'?t.trim():'';
  const cliente=p=>texto(p.nombre)||texto(p.nota?.clienteNombre)||'Cliente sin nombre';
  const subtitulo=p=>[canal.get(texto(p.canal).toLowerCase()),texto(p.folio)].filter(Boolean).join(' · ');
  function elemento(p,t,clase,txt){
    const n=document.createElement(t);
    if(clase)n.className='ce-'+clase;
    if(txt!==undefined)n.textContent=String(txt);
    p?.append(n);return n;
  }
  function boton(p,txt,clase,fn){
    const b=elemento(p,'button',clase,txt);
    b.type='button';b.addEventListener('click',fn);return b;
  }
  function montos(p){
    return Number.isSafeInteger(p.totalCentavos)&&p.totalCentavos>0&&p.anticipoCentavos===Math.ceil(p.totalCentavos/2);
  }
  function importe(entrada){
    const n=/^(0|[1-9]\d{0,8}|[1-9]\d{0,2}(?:,\d{3}){1,2})(?:\.(\d{1,2}))?$/.exec(entrada.trim());
    return n?Number(n[1].replaceAll(',',''))*100+Number((n[2]||'').padEnd(2,'0')):0;
  }
  const errorIncierto=mensaje=>Object.assign(Error(mensaje),{incierto:true});
  const mensaje=(e,defecto='No se pudo consultar el pedido. Actualiza la lista.')=>
    e instanceof Error&&!(e instanceof TypeError)&&!(e instanceof DOMException)&&texto(e.message)?e.message:defecto;
  let instancia;
  function abrir({api,imagen,abrirChat,actualizar}={}){
    if(instancia)return instancia.inicio;
    if(typeof api!=='function'||typeof abrirChat!=='function')throw Error('Falta conectar los pedidos con el CRM.');
    const panel=elemento(null,'dialog');panel.id='bxCierre65';panel.setAttribute('aria-labelledby','ceTitle65');
    const arriba=elemento(panel,'header','head');
    const encabezado=elemento(arriba,'div','heading');
    const titulo=elemento(encabezado,'h2','','Notas y anticipos');titulo.id='ceTitle65';
    const resumen=elemento(encabezado,'p','caption');
    const refrescar=boton(arriba,'Actualizar','refresh',()=>lista());
    const x=boton(arriba,'×','close',()=>{if(!escritura)cerrar()});x.setAttribute('aria-label','Cerrar pedidos');
    const estado=elemento(panel,'div','status');estado.setAttribute('role','status');
    const contenido=elemento(panel,'div','content');
    const acciones=elemento(panel,'div','footer');
    let controlador,escritura=false,cerrado=false,volverLista=null,confirmando=null,enRevision=false;
    const sigue=s=>!cerrado&&!s.aborted;
    const verificar=s=>{if(!sigue(s))throw new DOMException('Cancelado','AbortError')};
    const vigilar=()=>{
      controlador?.abort();
      controlador=new AbortController();
      return controlador.signal;
    };
    function alerta(msg='',mal=false){
      estado.textContent=msg;estado.hidden=!msg;
      estado.classList.toggle('ce-bad',mal);estado.setAttribute('role',mal?'alert':'status');
    }
    function bloquear(on){
      escritura=on;contenido.inert=acciones.inert=on;
      x.disabled=refrescar.disabled=on;
      panel.setAttribute('aria-busy',String(on));
    }
    function cerrar(){
      if(cerrado)return;
      cerrado=true;controlador?.abort();
      if(enRevision)window.BormexRevisar65?.cerrar();
      if(panel.open)panel.close();
      panel.remove();instancia=null;
    }
    function pagina(tit,txt=''){
      const signal=vigilar();
      contenido.replaceChildren();acciones.replaceChildren();
      panel.classList.remove('ce-payment');
      contenido.scrollTop=0;titulo.textContent=tit;resumen.textContent=txt;
      refrescar.hidden=true;acciones.hidden=true;
      volverLista=null;confirmando=null;alerta();bloquear(false);
      return signal;
    }
    function regresar(){
      acciones.hidden=false;volverLista=()=>lista();
      boton(acciones,'Volver a pedidos','back',volverLista);
    }
    function notificar(){
      if(!cerrado&&typeof actualizar==='function')Promise.resolve().then(()=>actualizar()).catch(()=>{});
    }
    async function consultar(op,body,s){
      verificar(s);
      const r=await api(op,body,lectura(s));
      verificar(s);
      if(r?.ok!==true)throw Error('No se pudo cargar el pedido. Actualiza la lista.');
      return r;
    }
    async function guardar(op,body,s,opciones){
      verificar(s);
      const r=await api(op,body,opciones);
      verificar(s);
      if(r?.ok!==true)throw errorIncierto('Actualiza para comprobar el resultado.');
      return r;
    }
    function recuperar(e,s,defecto){
      if(!sigue(s))return;
      const incierto=e?.incierto||e instanceof TypeError||e instanceof DOMException||!(e instanceof Error);
      pagina('Comprobar pedido');
      alerta(incierto?'No se pudo confirmar el resultado. Actualiza el estado antes de continuar.':mensaje(e,defecto),true);
      elemento(contenido,'p','empty','Al recuperar el estado solo se consulta la lista de pedidos.');
      acciones.hidden=false;volverLista=()=>lista();
      boton(acciones,'Recuperar estado','primary',volverLista).focus();notificar();
    }
    async function chat(p,s){
      if(escritura||!sigue(s))return;
      bloquear(true);
      try{
        const resultado=await abrirChat(p.cid);
        if(resultado===false)throw Error('No se pudo abrir el chat.');
        if(sigue(s))cerrar();
      }catch(e){
        if(sigue(s)){bloquear(false);alerta(mensaje(e,'No se pudo abrir el chat.'),true)}
      }
    }
    function identidad(p,n){
      const fila=elemento(n,'div','name');
      elemento(fila,'strong','',cliente(p));elemento(fila,'span','',subtitulo(p));
      const importes=elemento(n,'div','amounts');
      elemento(importes,'span','','Total '+precio(p.totalCentavos));
      elemento(importes,'strong','','Anticipo del 50 % · '+precio(p.anticipoCentavos));
    }
    function atender(p,s){
      if(escritura||confirmando||!sigue(s))return;
      const previo=document.activeElement;
      const caja=elemento(panel,'div','confirm');
      const cuerpo=elemento(caja,'div','box');cuerpo.setAttribute('role','alertdialog');cuerpo.setAttribute('aria-labelledby','ceManual65');
      elemento(cuerpo,'h3','','¿Dejar este pedido en manos del equipo?').id='ceManual65';
      elemento(cuerpo,'p','',cliente(p)+' · '+(p.folio||'Sin folio'));
      elemento(cuerpo,'p','','El equipo seguirá la conversación y revisará el pago. El bot dejará de dar seguimiento a este pedido.');
      const pie=elemento(cuerpo,'div','buttons');
      const cerrarPregunta=()=>{
        caja.remove();confirmando=null;contenido.inert=acciones.inert=arriba.inert=false;previo?.focus();
      };
      const cancelar=boton(pie,'Volver','back',cerrarPregunta);
      boton(pie,'Sí, atender manualmente','primary',async()=>{
        if(escritura||!sigue(s)||!confirmando)return;
        cerrarPregunta();bloquear(true);alerta('Cambiando la atención del pedido…');
        try{
          await guardar('detener',selector(p),s);
          if(sigue(s))await lista('El equipo retomará la conversación.');
        }catch(e){recuperar(e,s)}
      });
      confirmando=cerrarPregunta;contenido.inert=acciones.inert=arriba.inert=true;cancelar.focus();
    }
    function fila(n,p,s){
      const tarjeta=elemento(n,'article','card');
      const tag=elemento(tarjeta,'span','badge',p.seguimiento59&&p.estado==='espera_nota'?'Cotización entregada · Sin anticipo registrado':estados.get(p.estado)||'Consultar estado');
      if(p.estado==='incidencia'||p.estado==='pausa')tag.classList.add('ce-warn');
      if(p.estado==='verificar')tag.classList.add('ce-pay');
      identidad(p,tarjeta);
      if(p.estado==='revision')elemento(tarjeta,'p','caption','Revisa el destino y la fecha de envío con los datos del chat. El texto de la placa puede ser distinto del destino.');
      if(p.seguimiento59&&p.estado==='espera_nota')elemento(tarjeta,'p','caption','El equipo ya entregó la nota y los datos de pago. El bot atenderá dudas y podrá enviar un solo recordatorio.');
      if(p.estado==='manual')elemento(tarjeta,'p','caption',incidencias.get(p.motivo)||'Seguimiento manual. Consulta el chat y la nota.');
      if(p.estado==='incidencia'||p.estado==='pausa')elemento(tarjeta,'p','caption',incidencias.get(p.motivo)||'Revisa el chat antes de continuar.');
      const a=elemento(tarjeta,'div','buttons');
      boton(a,'Ver chat','link',()=>chat(p,s));
      if(manuales.has(p.estado))boton(a,'Atender manualmente','secondary',()=>atender(p,s));
      if(accion.has(p.estado))
        boton(a,p.estado==='revision'&&(p.cambio===true||p.edicion>0)?'Revisar cambios':accion.get(p.estado),'primary',()=>detalle(p,s));
    }
    function vincular(){
      const s=pagina('Vincular cotización entregada','Solo para WhatsApp, dentro de las últimas 24 horas.');
      regresar();
      const caja=elemento(contenido,'div','card');
      const campo=elemento(elemento(caja,'label','','Folio de la cotización'),'input');
      campo.placeholder='BM…';campo.maxLength=14;campo.autocomplete='off';
      const consulta=boton(caja,'Comprobar entrega','secondary',async()=>{
        if(escritura||!sigue(s))return;
        const folio=campo.value.trim().toUpperCase();
        if(!/^BM[1-9]\d{0,11}$/.test(folio)){alerta('Escribe el folio completo que empieza con BM.',true);campo.focus();return}
        bloquear(true);alerta('Comprobando la nota, el chat y los archivos entregados…');
        try{
          const r=await consultar('consultar_vinculo',{folio},s);
          if(r.folio!==folio||!r.cid||!r.sello||!r.proximo||!r.total||!r.anticipo)throw Error('Faltan datos de la nota.');
          const hora=new Intl.DateTimeFormat('es-MX',{timeZone:'America/Mexico_City',dateStyle:'medium',timeStyle:'short'}).format(new Date(r.proximo));
          campo.disabled=true;consulta.remove();alerta();
          elemento(caja,'strong','',folio+' · '+r.cliente+' · '+r.piezas+' piezas');
          elemento(caja,'p','',r.destino+' · Envío programado para el '+r.fecha);
          elemento(caja,'p','','Total '+precio(r.total)+' · Anticipo '+precio(r.anticipo));
          elemento(caja,'p','caption','El chat quedará en Posibles Ventas. Si sigue pendiente, se enviará un recordatorio a partir del '+hora+' (CDMX). El bot no reenviará los archivos ni registrará un pago.');
          boton(caja,'Ver chat','link',()=>chat(r,s));
          const l=elemento(caja,'label','check'),check=elemento(l,'input');check.type='checkbox';
          elemento(l,'span','','Revisé en el chat la versión de la nota y la ficha de pago entregadas. El anticipo sigue pendiente y autorizo el seguimiento.');
          const aceptar=boton(acciones,'Activar seguimiento','primary',async()=>{
            if(escritura||!sigue(s)||!check.checked)return;
            bloquear(true);alerta('Guardando el seguimiento…');
            try{
              const datos=await guardar('vincular',{folio,sello:r.sello,confirmar:true},s);
              if(!datos.activo||datos.folio!==folio)throw errorIncierto('Verifica el estado.');
              await lista('Seguimiento activo para '+folio+'.');
            }catch(e){recuperar(e,s)}
          });
          aceptar.disabled=true;check.onchange=()=>{aceptar.disabled=!check.checked};
        }catch(e){if(sigue(s))alerta(mensaje(e,'Revisa la cotización y el chat.'),true)}
        finally{if(sigue(s))bloquear(false)}
      });
      campo.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();consulta.click()}};
      campo.focus();
    }
    async function lista(aviso=''){
      if(cerrado)return;
      const s=pagina('Notas y anticipos');
      refrescar.hidden=false;refrescar.disabled=true;
      alerta('Consultando pedidos…');
      try{
        const r=await consultar('lista',{},s);
        verificar(s);
        if(!Array.isArray(r.pedidos))throw Error('No se pudo leer la lista de pedidos.');
        const pendientes=r.pedidos.filter(p=>urgentes.has(p.estado));
        const otros=r.pedidos.filter(p=>!urgentes.has(p.estado));
        const avisos=Array.isArray(r.avisos)?r.avisos:[];
        resumen.textContent=(pendientes.length+avisos.length)+' por revisar · '+otros.length+' en seguimiento';
        alerta(aviso);
        const enlaces=elemento(contenido,'div','buttons');
        boton(enlaces,'Vincular cotización entregada','secondary',vincular);
        if(avisos.length){
          const grupo=elemento(contenido,'section','section');
          elemento(grupo,'h3','','WhatsApp sin contenido legible');
          elemento(grupo,'p','caption','Revisa cada chat antes de responder. El canal no permitió leer el mensaje y podría no admitir una respuesta.');
          for(const a of avisos){
            const item=elemento(grupo,'article','card');
            const hora=new Date(a.hora);
            elemento(item,'strong','','WhatsApp · …'+String(a.cid).slice(-4)+(Number.isFinite(hora.getTime())?' · '+hora.toLocaleString('es-MX',{timeZone:'America/Mexico_City',dateStyle:'short',timeStyle:'short'})+' CDMX':''));
            boton(item,'Ver chat','link',()=>chat(a,s));
          }
        }
        if(!r.pedidos.length&&!avisos.length)elemento(contenido,'p','empty','No hay pedidos pendientes de revisión o seguimiento.');
        for(const [nombre,grupo] of [['Por revisar',pendientes],['En seguimiento',otros]]){
          if(!grupo.length)continue;
          const sec=elemento(contenido,'section','section');
          elemento(sec,'h3','',nombre);
          for(const p of grupo)fila(sec,p,s);
        }
        if(aviso)notificar();
      }catch(e){if(sigue(s)){alerta(mensaje(e),true);if(aviso)notificar()}}
      finally{if(sigue(s))refrescar.disabled=false}
    }
    function manual(p,s){
      const n=elemento(contenido,'article','card');
      identidad(p,n);
      elemento(n,'p','caption',incidencias.get(p.motivo)||'Seguimiento a cargo del equipo.');
      elemento(n,'p','','Datos al detener el bot. Comprueba en el chat si hubo cambios.');
      const nota=p.nota||{};
      for(const t of [nota.clienteTelefono,nota.destino,p.observacion,...(p.revision||[])])if(texto(t))elemento(n,'p','caption',t);
      for(const r of nota.productos||[]){
        elemento(n,'strong','',r.cantidad+' × '+r.nombre+' · '+precio(Math.round(r.total*100)));
        const d=r.detallePedido||{};
        for(const t of d.disenosTracking||[])elemento(n,'p','caption',t.cantidadEsperada+' piezas · '+t.nombre);
        const placa=[d.placaTexto,d.placaTexto2,d.placaColor,d.placaColorTexto,d.placaObservacion].filter(Boolean);
        if(placa.length)elemento(n,'p','caption','Plaquita · '+placa.join(' · '));
        if(d.observaciones)elemento(n,'p','caption',d.observaciones);
      }
      boton(n,'Ver chat','link',()=>chat(p,s));
      elemento(n,'p','','Para retirar el seguimiento, registra el folio del administrativo o cancela el seguimiento manual. La nota y el pago se conservan sin cambios.');
      const campo=elemento(n,'input','input');campo.type='text';campo.placeholder='Folio BM';campo.setAttribute('aria-label','Folio registrado');campo.maxLength=15;campo.value=p.folio||'';
      const fila=elemento(n,'div','buttons');
      const terminar=async registrada=>{
        if(escritura||!sigue(s))return;
        const folio=campo.value.trim().toUpperCase();
        if(registrada&&!/^BM[1-9]\d{0,12}$/.test(folio))return alerta('Escribe el folio BM de la nota registrada.',true);
        if(!window.confirm((registrada?'¿Cerrar el seguimiento con el folio '+folio:'¿Cancelar el seguimiento manual')+' de '+cliente(p)+'? La nota y el pago no cambian.'))return;
        bloquear(true);
        try{
          await guardar(registrada?'registrada':'cerrar_manual',{...selector(p),folio:registrada?folio:'',confirmar:true},s);
          if(sigue(s))await lista('Seguimiento manual cerrado.');
        }catch(e){recuperar(e,s)}
      };
      boton(fila,'Registrar folio','primary',()=>terminar(true));
      boton(fila,'Cancelar seguimiento','secondary',()=>terminar(false));
    }
    async function detalle(p,s){
      if(escritura||!sigue(s)||enRevision)return;
      const signal=pagina(accion.get(p.estado),cliente(p));
      regresar();alerta('Consultando la versión actual del pedido…');
      try{
        const {pedido:d}=await consultar('detalle',selector(p),signal);
        verificar(signal);
        if(d?.id!==p.id||d.version!==p.version||d.estado!==p.estado||d.cid!==p.cid||d.canal!==p.canal)
          throw Error('El pedido cambió. Actualiza la lista.');
        alerta();
        if(d.estado==='manual')manual(d,signal);
        else if(d.estado==='revision')await revisar(d,signal);
        else if(d.estado==='impresion')await recuperarNota(d,signal);
        else if(d.estado==='verificar')pago(d,signal);
      }catch(e){if(sigue(signal))alerta(mensaje(e),true)}
    }
    async function preparar(p,s,fuente=imagen,ver=false){
      verificar(s);
      if(p?.estado!=='impresion'||p.nota?.id!==p.id||!/^BM[1-9]\d*$/.test(p.folio)||p.folio!==p.nota.folio||
          !/^[a-zA-Z0-9]{8}$/.test(p.referenciaPDF||'')||p.nota.estatus!=='en proceso sin anticipos'||
          !montos(p)||Math.round(p.nota.total*100)!==p.totalCentavos||!canal.has(p.canal))
        throw Error('Vuelve a consultar la versión aprobada de la nota.');
      if(!window.BormexNotaPDF65)await import('./nota-pdf65.js');
      verificar(s);
      const generador=window.BormexNotaPDF65;
      const pdf=await generador.generar(p.nota,{imagen:fuente,referencias:p.referencias,referencia:p.referenciaPDF,signal:s});
      verificar(s);
      const form=new FormData();
      form.append('id',p.id);form.append('version',String(p.version));
      form.append('pdf',pdf,'Nota_'+p.folio+'.pdf');
      let paginas=[];
      if(p.canal==='instagram'||ver){
        paginas=await generador.paginas(pdf,{signal:s});verificar(s);
        if(!paginas.length||paginas.length>12)throw Error('No se completaron las páginas de la nota.');
        if(p.canal==='instagram')paginas.forEach((b,i)=>form.append('pagina',b,p.folio+'-'+(i+1)+'.jpg'));
      }
      return {form,paginas};
    }
    async function recuperarNota(p,s){
      const bloque=elemento(contenido,'article','card');
      identidad(p,bloque);
      elemento(bloque,'p','caption','La nota ya está aprobada. Comprueba el PDF antes de continuar con el envío.');
      alerta('Preparando el PDF de la nota…');
      const {form,paginas}=await preparar(p,s,imagen,true);
      verificar(s);
      const hojas=elemento(contenido,'div','resume');
      await Promise.all(paginas.map((blob,i)=>new Promise((ok,no)=>{
        const img=elemento(hojas,'img','');
        const url=URL.createObjectURL(blob);
        s.addEventListener('abort',()=>URL.revokeObjectURL(url),{once:true});
        img.draggable=false;img.alt='Página '+(i+1)+' de '+paginas.length;
        img.onload=ok;img.onerror=()=>no(Error('No se pudo mostrar la nota completa.'));
        img.src=url;
      })));
      verificar(s);alerta();
      boton(acciones,'Preparar y enviar nota','primary',async()=>{
        if(escritura||!sigue(s))return;
        bloquear(true);alerta('Guardando la nota en la cola de envío…');
        try{
          await guardar('archivo',form,s);
          if(sigue(s))await lista('La nota quedó en la cola de envío.');
        }catch(e){recuperar(e,s,'Recupera el pedido para preparar el documento.')}
      });
    }
    async function revisar(p,s){
      enRevision=true;
      // Conservar en memoria solo las fotos vistas por el vendedor durante
      // esta aprobación. No volver a descargar fotos entre aprobar y encolar.
      const vistas=new Map();
      const resolver=async(mid,op)=>{
        const blob=await imagen(mid,op);
        if(!op.signal?.aborted&&sigue(s))vistas.set(mid,blob);
        return blob;
      };
      try{
        const resultado=await window.BormexRevisar65.abrir({
          pedido:p,imagen:resolver,recargar:async()=>{await lista();notificar()},detener:async()=>{await guardar('detener',selector(p),s)},
          aprobar:async(nota,motivo)=>{
            const {pedido:a}=await guardar('aprobar',{...selector(p),nota,motivo},s);
            try{
              if(a?.id!==p.id||a.cid!==p.cid||a.canal!==p.canal||a.version<=p.version||
                a?.totalCentavos!==Math.round(nota.total*100)||
                !equivalente({...a.nota,folio:''},nota)||!equivalente(a.referencias||[],p.referencias||[]))
                throw Error('Recupera la nota aprobada.');
              const {form}=await preparar(a,s,mid=>vistas.get(mid));
              await guardar('archivo',form,s);
            }catch{throw errorIncierto('Comprueba si la nota aprobada sigue pendiente de PDF.')}
          }
        });
        if(sigue(s))await lista(resultado==='aprobado'?'La nota quedó en la cola de envío.':resultado==='manual'?'El equipo retomará la conversación.':'');
      }finally{vistas.clear();enRevision=false;if(sigue(s))notificar()}
    }
    function pago(p,s){
      if(!montos(p)||!p.folio||!Array.isArray(p.comprobantes)||!p.comprobantes.length)
        throw Error('Falta el folio, el importe o el comprobante. Revisa el chat con el equipo.');
      panel.classList.add('ce-payment');
      titulo.textContent='Confirmar pago';resumen.textContent=cliente(p)+' · '+subtitulo(p);
      function sesion(){try{return sessionStorage.getItem('bormex-review-key')||''}catch{return ''}}
      let clave=sesion(),usarSesion=!!clave;
      function vigente(){
        if(!usarSesion||clave===sesion())return true;
        clave='';usarSesion=false;
        limpiar();acceso.hidden=false;
        alerta('La sesión de revisión cambió. Vuelve a identificarte para continuar.',true);
        return false;
      }
      let seleccionado=null,control=null,documento=null,paginaActual=0;
      const hoja=elemento(contenido,'div','proof');
      const herramientas=elemento(hoja,'div','tools');
      const adjuntos=elemento(herramientas,'select','files');
      adjuntos.setAttribute('aria-label','Comprobante');
      adjuntos.disabled=p.comprobantes.length===1;
      p.comprobantes.forEach((_,i)=>{
        const option=elemento(adjuntos,'option','','Comprobante '+(i+1)+' de '+p.comprobantes.length);option.value=String(i);
      });
      const zoom=boton(herramientas,'Ampliar','secondary',()=>{
        const on=marco.classList.toggle('ce-wide');zoom.textContent=on?'Ajustar':'Ampliar';
        if(!on)marco.scrollLeft=0;
      });
      const marco=elemento(hoja,'div','frame');marco.tabIndex=0;
      const navega=elemento(hoja,'div','tools');
      const anterior=boton(navega,'Anterior','secondary',()=>dibujar(paginaActual-1));
      const contador=elemento(navega,'span','caption');
      const siguiente=boton(navega,'Siguiente','secondary',()=>dibujar(paginaActual+1));
      const datos=elemento(contenido,'div','details');
      const nums=elemento(datos,'div','totals');
      for(const [txt,n] of [['Total MXN',p.totalCentavos],['Anticipo del 50 %',p.anticipoCentavos]]){
        const item=elemento(nums,'div','');elemento(item,'span','caption',txt);elemento(item,'strong','',precio(n));
      }
      const acceso=elemento(datos,'div','key');
      const et=elemento(acceso,'label','','Clave de revisión');
      const password=elemento(et,'input','');password.type='password';password.autocomplete='off';password.spellcheck=false;
      const cargar=boton(acceso,'Ver comprobante','secondary',async()=>{
        if(!password.value||escritura||!sigue(s))return;
        clave=password.value;usarSesion=false;password.value='';await leer();
      });
      elemento(datos,'p','caption','Verifica en la cuenta que el dinero se recibió y que corresponde a este pedido.');
      const label=elemento(datos,'label','','Monto recibido en pesos');
      const monto=elemento(label,'input','');monto.type='text';monto.inputMode='decimal';monto.maxLength=16;monto.autocomplete='off';
      monto.placeholder='Ej. 1250.00';
      const aviso=elemento(datos,'p','warning');aviso.setAttribute('role','status');
      const check=elemento(datos,'label','check');
      const validar=elemento(check,'input','');validar.type='checkbox';validar.autocomplete='off';
      elemento(check,'span','','Verifiqué el depósito en la cuenta y coincide con este comprobante.');
      const confirmar=boton(acciones,'Confirmar pago','primary',registrar);
      boton(datos,'Atender manualmente','secondary',()=>atender(p,s));
      function validarMonto(){
        const cent=importe(monto.value);
        const invalido=!cent||cent<p.anticipoCentavos||cent>p.totalCentavos;
        aviso.textContent=!monto.value?'':!cent?'Escribe el importe en pesos con hasta dos decimales.':
          cent<p.anticipoCentavos?'El abono es menor al anticipo. Atiende el pedido manualmente.':
          cent>p.totalCentavos?'El monto supera el total. Atiende el pedido manualmente.':
          'Saldo después de confirmar '+pesos.format((p.totalCentavos-cent)/100);
        aviso.hidden=!aviso.textContent;
        aviso.classList.toggle('ce-bad',invalido);
        validar.disabled=!seleccionado||invalido;
        if(validar.disabled)validar.checked=false;
        confirmar.disabled=escritura||!seleccionado||validar.disabled||!validar.checked;
      }
      function limpiar(){
        control?.abort();control=null;
        seleccionado=documento=null;paginaActual=0;
        marco.replaceChildren();marco.classList.remove('ce-wide');
        zoom.textContent='Ampliar';zoom.disabled=true;
        monto.value='';monto.disabled=true;validar.checked=false;
        navega.hidden=true;validarMonto();
      }
      s.addEventListener('abort',()=>{clave=password.value='';limpiar()},{once:true});
      monto.addEventListener('input',()=>{validar.checked=false;validarMonto()});
      validar.addEventListener('change',validarMonto);
      adjuntos.addEventListener('change',leer);
      async function dibujar(n){
        const actual=documento;
        if(escritura||!actual||!control||!sigue(s)||n<1||n>actual.numPages)return;
        const signal=control.signal;
        anterior.disabled=siguiente.disabled=true;
        confirmar.disabled=true;
        try{
          const lienzo=await pdfPreviews.draw(actual,n,1920,signal);
          if(!sigue(signal))return;
          paginaActual=n;marco.replaceChildren(lienzo);marco.scrollTo(0,0);
          contador.textContent=n+' de '+actual.numPages;
          anterior.disabled=n===1;siguiente.disabled=n===actual.numPages;
          navega.hidden=actual.numPages<=1;
          validarMonto();
        }catch(e){
          if(!sigue(signal))return;
          limpiar();errorArchivo();
        }
      }
      function errorArchivo(){
        clave='';usarSesion=false;acceso.hidden=false;cargar.disabled=false;
        elemento(marco,'p','empty','Comprobante no disponible.');
        alerta('No se pudo mostrar el comprobante. Revisa el acceso o vuelve a consultar el pedido.',true);
      }
      async function leer(){
        if(escritura||!sigue(s))return;
        if(!vigente())return;
        limpiar();alerta();acceso.hidden=!!clave;
        if(!clave){elemento(marco,'p','empty','Ingresa la clave de revisión para ver el comprobante.');return}
        control=new AbortController();
        const signal=control.signal,indice=Number(adjuntos.value);
        elemento(marco,'p','empty','Cargando comprobante…');
        try{
          const blob=await api('comprobante',{...selector(p),indice},{reviewKey:clave,...lectura(signal)});
          verificar(signal);
          if(!(blob instanceof Blob)||!blob.size||blob.size>16*1024*1024)throw Error();
          const huella=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('');
          verificar(signal);
          if(blob.type==='application/pdf'){
            const pdf=await pdfPreviews.readPdf(blob,signal);
            verificar(signal);documento=pdf;
            if(!pdf.numPages)throw Error();
            await dibujar(1);verificar(signal);
          }else if(/^image\/(?:png|jpeg|webp)$/.test(blob.type)){
            const url=URL.createObjectURL(blob);
            signal.addEventListener('abort',()=>URL.revokeObjectURL(url),{once:true});
            const image=elemento(null,'img','');image.alt='Comprobante '+(indice+1);image.draggable=false;
            await new Promise((ok,no)=>{image.onload=ok;image.onerror=no;image.src=url});
            verificar(signal);
            if(!image.naturalWidth||!image.naturalHeight)throw Error();
            marco.replaceChildren(image);marco.scrollTo(0,0);
          }else throw Error();
          if(!vigente())return;
          seleccionado={indice,huella};
          zoom.disabled=monto.disabled=false;validarMonto();
        }catch(e){if(sigue(signal)){limpiar();errorArchivo()}}
      }
      async function registrar(){
        if(!sigue(s)||escritura||confirmar.disabled||!validar.checked||!seleccionado||!clave)return;
        if(!vigente())return;
        const montoCentavos=importe(monto.value);
        if(!montoCentavos||montoCentavos<p.anticipoCentavos||montoCentavos>p.totalCentavos||seleccionado.indice!==Number(adjuntos.value))return;
        bloquear(true);confirmar.disabled=true;
        alerta('Guardando la confirmación del pago…');
        try{
          const r=await guardar('pago',{...selector(p),montoCentavos,...seleccionado},s,{reviewKey:clave});
          if(!sigue(s))return;
          if((r.estado&&r.estado!=='pagado')||(r.montoCentavos!==undefined&&r.montoCentavos!==montoCentavos))throw errorIncierto('Comprueba la confirmación.');
          await lista('Pago confirmado por '+precio(montoCentavos)+' MXN para la nota '+p.folio+'.');
        }catch(e){recuperar(e,s,'Consulta el estado del pago.')}
      }
      leer();
    }
    panel.addEventListener('cancel',e=>{
      e.preventDefault();if(escritura)return;
      if(confirmando)confirmando();
      else if(volverLista)volverLista();
      else cerrar();
    });
    panel.addEventListener('keydown',e=>e.stopPropagation());
    panel.addEventListener('close',cerrar);
    document.body.append(panel);
    try{panel.showModal()}catch(e){cerrar();throw e}
    instancia={cerrar,inicio:lista()};
    x.focus({preventScroll:true});
    return instancia.inicio;
  }
  window.BormexCierre65=Object.freeze({abrir,cerrar:()=>instancia?.cerrar()});
})();
