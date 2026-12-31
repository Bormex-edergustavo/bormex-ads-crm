# Bormex Ads CRM

Dashboard para registrar ventas de WhatsApp y atribuirlas a anuncios por numero de telefono.

## Produccion

- Panel publico: https://bormex-edergustavo.github.io/bormex-ads-crm/
- Backend Supabase Edge Function: https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm
- Webhook WhatsApp: https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm/webhooks/whatsapp
- Webhook Messenger/Instagram: https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm/webhooks/meta
- Token extra para proveedores COEX: `POST /api/meta/webhook-token` guarda un verify token adicional en `bormex_settings` para que un Tech Provider como Dualhook pueda verificar el webhook sin exponer secretos en el repo.
- El panel pide un codigo configurado en los secretos del backend.
- La sincronizacion de Meta Ads corre cada 15 minutos con `pg_cron` en Supabase.
- Las ventas, leads, mensajes, anuncios y gasto se guardan en tablas `bormex_*` dentro de Supabase.

## Enlaces en conversaciones y notas

En el chat y en las notas de Previas y Compras, pulsa una dirección subrayada
para abrirla en otra pestaña. Se reconocen direcciones HTTP y HTTPS, con o sin
`www.`. Se usa HTTPS cuando se omite el protocolo. La detección se hace en el
navegador al mostrar el historial y conserva el texto original. El CRM no
solicita vistas previas de esas páginas. En modo Reenviar, pulsar el texto
selecciona el mensaje.

## Estatus y adjuntos en la bandeja

La barra superior filtra clientes por estatus y canal. Arrastra un chat a una
etapa o usa el selector de la lista o del encabezado. El botón **Editar** permite
cambiar nombres, colores y orden, agregar estatus o retirarlos. Los cambios son
compartidos por el equipo. Retirar un estatus deja sus chats en **Sin asignar**.
Los chats existentes se conservan sin clasificar. Los que se crean después de
habilitar la barra usan el estatus inicial con ID `new` mientras exista.

Las migraciones `crm_inbox_stages` y `crm_stage_search_contacts` deben estar
aplicadas antes de actualizar la función `bormex-crm`. La configuración y las
asignaciones se guardan aparte del historial, las etiquetas y las ventas.
`tests/sql/inbox-stages.sql` verifica el modelo inicial dentro de una transacción
que se revierte. Para probar una instalación ya personalizada usa una base de
prueba con las seis etapas iniciales.

Usa **+**, pega o arrastra archivos al chat. La vista previa admite comentarios
por archivo, quitar o agregar elementos y escuchar notas de voz. Al pulsar
**Enviar**, los archivos se mandan en orden al mismo contacto. Los comentarios de
audio salen en un mensaje aparte. Una respuesta incierta detiene la cola para
revisar el historial. Los borradores se conservan por chat en la pestaña actual
hasta que se recargue la página o se cierre la sesión.

Los PDF muestran la primera página al adjuntar y en los mensajes enviados
y recibidos. Toca la miniatura para ampliar, cambiar de página o descargar
el original. En el chat, los PDF de más de 16 MiB se abren al tocarlos para
evitar transferencias pesadas al recorrer el historial. Los documentos con
contraseña se pueden descargar y abrir en un lector compatible.

Las miniaturas de **Previas**, **Compras** y **Confirmaciones** usan el
mismo lector local de PDF. Los archivos se leen con los permisos de cada
sección. El visor funciona en el navegador sin enviar el contenido a terceros.

En **+ → Galería de productos**, los accesos **Imán**, **Llavero** y **Pin**
abren el muestrario de Ventas. Busca por destino o diseño, filtra fotos o
videos y toca una miniatura para ampliarla. Los círculos numeran la
selección, incluso al cambiar de producto. **Ver selección** reúne lo
marcado y **Adjuntar** lo deja en el borrador del chat de origen. Si se
interrumpe la descarga, el borrador se conserva. Al cambiar de chat se
cancela el selector abierto.

El catálogo, las miniaturas y los originales están fuera de Git y Pages.
La función `bormex-galeria` verifica el acceso con la configuración del CRM
y entrega un permiso de lectura de cinco minutos. El servicio de archivos
en `gallery/` valida ese permiso antes de cada lectura. El directorio privado
`gallery/assets/` se prepara por separado. Debe contener sólo `catalog.json`,
las fotos y videos identificados por SHA-256 y sus miniaturas WebP.
Mantén `run_worker_first` activo para proteger también las rutas directas.
El selector verifica tamaño, tipo y huella antes de crear el adjunto.

La conexión oficial de WhatsApp admite imágenes de hasta 5 MiB, audio y video
de hasta 16 MiB y documentos compatibles de hasta 100 MiB. El navegador prepara
copias si hace falta. Para video incompatible dentro del límite se solicita
confirmación antes de convertir. Si WhatsApp no admite un documento de hasta
50 MiB, el usuario puede elegir **Usar enlace de 7 días** antes de enviar.
Quien reciba o copie el enlace puede descargar el archivo hasta su vencimiento.
El archivo archivado en el CRM sigue siendo privado. No se crea el enlace al
seleccionar un archivo ni durante su preparación.

## Bandeja con distribución de WhatsApp Web (28-oct-2026)

La sección CRM ocupa la ventana: lista de chats y filtros a la izquierda,
conversación al centro y respuesta fija abajo. En pantallas pequeñas se alternan
lista y conversación con la flecha de regreso. El encabezado del contacto abre
su panel de nombre, etiquetas, anuncio de origen y registro de venta.
El menú de Chats conserva la carga de Messenger/Instagram, la exportación según
el rol y la salida. El botón + del mensaje abre archivos y el acceso a WhatsApp;
los límites y las rutas de envío se mantienen. Las marcas de entrega/lectura se
muestran únicamente cuando el estado guardado de Meta las acredita.

El buscador de la lista de chats consulta todos los estatus y muestra el
estatus de cada coincidencia. Respeta los filtros de canal y lectura. Borrar
la búsqueda vuelve a mostrar el estatus seleccionado. La búsqueda de cada
vista previa sigue limitada a su propio estatus.

**Buscar chats y mensajes** muestra por separado los chats y los fragmentos
de mensajes enviados o recibidos. Admite de 2 a 160 caracteres para mensajes,
con o sin acentos. Al elegir una coincidencia abre su conversación por ID y
resalta el texto aun cuando esté fuera del historial reciente. Se puede cargar
el tramo intermedio o ir al más reciente. Los borradores siguen en su chat.
El buscador usa el texto guardado, sin transcribir audios ni leer archivos.

Los POST privados `/api/inbox/search` y `/api/inbox/context` requieren
las migraciones `crm_message_search` y `crm_search_inbox_text`. En bases
pobladas crear primero los dos índices de la segunda migración usando
`CREATE INDEX CONCURRENTLY` fuera de una transacción y comprobar `indisvalid`.
Las consultas frecuentes o cortas avanzan por fecha e ID en bloques. Seguir
`nextCursor` cuando exista, incluso si los filtros dejan el bloque vacío.
Las palabras poco frecuentes usan el índice de trigramas. Las pruebas SQL en
`tests/sql/inbox-search.sql` revierten los datos al terminar.

Las transiciones de la bandeja, Guías y Confirmaciones respetan la preferencia
del sistema para reducir el movimiento. Una actualización de fondo conserva
el punto de lectura y no repite la entrada del historial.

La barra de estatus muestra el total de contactos y cuántos están por atender
en todos los canales. Cada chat con uno o más mensajes sin contestar cuenta
una vez. En la vista previa, la fila de cada contacto conserva el número de
mensajes sin contestar.

En el menú **⋮** de cada chat, **Marcar como leído** retira el aviso de
lectura y quita al contacto de los pendientes del estatus para todo el equipo.
Abrir el chat conserva los pendientes. Agregar o cambiar una reacción propia
en el último mensaje recibido aplica esa misma lectura cuando el CRM confirma
el emoji. Se verifica que la conversación no haya recibido mensajes nuevos
desde que se eligió la reacción. Una reacción entrante, retirada, rechazada
o sobre un mensaje anterior no resuelve una pregunta posterior. Si falla
la lectura, usar **Marcar como leído** sin repetir el envío del emoji.
La lectura es interna, conserva el historial, el borrador y la etapa, y no
envía un recibo de lectura a Meta.
Aplicar la migración `20261219145027_crm_mark_chat_read.sql` antes de publicar
la función. La prueba `tests/sql/mark-read.sql` utiliza una transacción con
datos temporales y revierte sus cambios al terminar.

Las confirmaciones `sent`, `delivered`, `read` y `failed` de WhatsApp se guardan
desde el webhook `messages`, comprobando firma HMAC, teléfono y WABA. Aplicar
`supabase/migrations/20261029163401_whatsapp_delivery_receipts.sql` antes del
backend: su RPC privado serializa escrituras por ID, conserva medios y texto y
acepta confirmaciones anteriores a la respuesta de envío. Sólo `service_role`
puede ejecutarlo. Un rechazo posterior aparece en la burbuja del mensaje.
`tests/whatsapp-delivery.sql` comprueba las secuencias en Postgres dentro de una
transacción que termina en rollback; no envía mensajes ni deja datos de prueba.
La actualización de la bandeja conserva las burbujas y reproductores existentes;
las marcas de entrega se actualizan sin reiniciar el video o audio del chat.

## Videos grandes y nombres de WhatsApp (28-oct-2026)

Al seleccionar un video de WhatsApp de más de 16 MiB (hasta 100 MiB), el CRM
prepara una copia MP4 H.264/AAC en el dispositivo, antes de la subida. Conserva
el original, muestra progreso, permite cancelar y ofrece guardar la copia.
La herramienta se descarga sólo cuando hace falta. Los adjuntos de más de 2 MiB
y hasta 50 MiB se suben en partes privadas de 1 MiB, con progreso y reintentos.
El servidor comprueba todas las partes antes de aceptar el archivo, elimina las
partes temporales y reutiliza el resultado de una finalización ya completada al reintentar. Para reconstruir sus archivos:
`npm ci && npm run build:video && npm run build:static`.
Las licencias y los enlaces al código fuente están en `vendor/`.

El receptor admite el formato oficial `state_sync[].contact` y distingue el nombre
de la agenda comercial del perfil público. Los mensajes numéricos o ecos no
reemplazan el nombre guardado. Los cambios de contacto no alteran la última
actividad, las etiquetas ni los no leídos. La recepción real de esos eventos
depende de la conexión Coexistence; no se da por probada por las pruebas locales.

La conexión oficial no sincroniza las etiquetas/listas ni los grupos existentes
de la app WhatsApp Business. No se copiaron listas manualmente. Se mantiene la API oficial por instrucción del propietario; no se activa
un conector de sesión alternativo.
Referencia: https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users

## Fotos, videos y bandejas de Meta (28-oct-2026)

El formulario admite archivos del dispositivo en WhatsApp, Messenger e Instagram.
Los originales enviados se conservan en el bucket privado `bormex-crm-media`,
que se prepara en la primera subida. El acceso desde la conversación exige el
código del CRM; Meta recibe un enlace temporal de una hora para enviar adjuntos.
Las descargas admiten Range para reproducir videos. Los enlaces de archivos
recibidos por Messenger/Instagram se actualizan con Meta si han vencido.

El botón **Cargar Messenger e Instagram** importa una página de 15 conversaciones,
hasta 100 mensajes por conversación. Ofrece continuar cuando hay más páginas y
avisa cuando una conversación tiene más historial en Meta. No representa una
recuperación completa de todos los mensajes históricos. El filtro de canal
consulta el servidor para incluir conversaciones fuera de las 300 más recientes.

Para habilitar canales se necesitan los casos de uso correspondientes en Meta,
el webhook `/webhooks/meta`, su suscripción y los permisos aprobados de la página
y cuenta. Configure `MESSENGER_PAGE_ID`, `MESSENGER_PAGE_ACCESS_TOKEN`,
`INSTAGRAM_ACCOUNT_ID` y `INSTAGRAM_ACCESS_TOKEN` en el servidor. Para Instagram
con Facebook Login, configure también la página vinculada. Solo para tokens de
Instagram Login configure `INSTAGRAM_LOGIN_MODE=instagram`. No se selecciona una
página ajena automáticamente. El token de anuncios no acredita acceso a mensajes.
El webhook acepta únicamente el ID comercial configurado para cada canal;
ignora eventos de otras páginas o cuentas, aunque tengan acceso a la app.

Para tokens de WhatsApp que exigen `appsecret_proof`, configure el secreto de
la misma app en `WHATSAPP_SEND_APP_SECRET`. La prueba de envío queda separada
del secreto global de firmas y del par de lectura de archivos. No activar
`META_APP_SECRET` para resolver el envío: puede bloquear webhooks de otro emisor.
Si el propietario selecciona expresamente el par de medios ya verificado,
`WHATSAPP_SEND_CREDENTIALS_SOURCE=paired_media` usa conjuntamente
`WHATSAPP_MEDIA_ACCESS_TOKEN` y `WHATSAPP_MEDIA_APP_SECRET`; falla si falta uno.
Para Messenger/Instagram, use `MESSENGER_APP_SECRET`/`INSTAGRAM_APP_SECRET`.
Solo si sus tokens pertenecen a la misma app del par de medios verificado,
`META_MESSAGING_APP_SECRET_SOURCE=paired_whatsapp_media` permite reutilizar
ese secreto para sus pruebas. La firma global del webhook sigue independiente.

`GET /api/meta/credentials/status` permite al administrador comprobar vigencia,
app emisora, permisos e identidad comercial sin devolver las credenciales.
La comprobación de las credenciales existentes se hace con la identidad ya
verificada de la app; nunca se elige otra credencial automáticamente por tener
un permiso en su lista. Cada envío incluye `messaging_account_id` con el
`WHATSAPP_BUSINESS_ACCOUNT_ID` configurado para resolver expresamente la cuenta
de Bormex, según la [referencia de Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/account-model-evolution/messaging/).
El rechazo `100/33` indica que la credencial no pudo acceder al objeto emisor;
se presenta como un problema de acceso y conserva el borrador.

Cuando el número ya está conectado mediante Dualhook, el servidor también admite
su [Runtime API oficial](https://dualhook.com/docs/runtime-api-reference).
Este transporte permanece desactivado hasta configurar
`WHATSAPP_SEND_TRANSPORT=dualhook` y `DUALHOOK_RUNTIME_API_KEY` en los secretos del
servidor. La clave debe pertenecer a la conexión del mismo número y WABA; no
sirve un token de Meta. No crear otra cuenta ni volver a dar de alta el número
para resolver un fallo de permisos.

El transporte usa exclusivamente `api.dualhook.com/v25.0` para enviar, subir y
descargar archivos; Dualhook aporta internamente su token y prueba de Meta.
La clave nunca se manda a Graph, a un enlace de medios ni al navegador. Los
archivos guardados con la app anterior se envían mediante un enlace temporal
del almacenamiento privado, en lugar de reutilizar su ID entre aplicaciones.
Si falta la clave, el envío falla sin cambiar automáticamente a otro token.
La recepción conserva sus webhooks actuales. Una respuesta de envío con ID
confirma aceptación; comprobar también el estado de entrega antes de declarar
reparada una prueba real.

Validación: `npm test`. Las pruebas simulan Meta y Storage; no envían mensajes
a clientes. La función del servidor es la implementación productiva de Supabase.

### Servidor local

Para abrirlo en la Mac:

```bash
npm run check
npm run build:static
node server.mjs
```

Luego abre `http://127.0.0.1:4173`.

## Flujo

1. Los leads deben entrar automaticamente desde WhatsApp Cloud API en modo Coexistence cuando se use el mismo numero de WhatsApp Business App.
2. Los anuncios y el gasto deben entrar automaticamente desde Meta Marketing API.
3. Messenger e Instagram entran por el webhook general de Meta y el CRM responde con los identificadores PSID/IGSID.
4. Cuando el vendedor cierre una venta, captura numero, productos vendidos y monto.
5. El panel cruza la venta contra los leads por numero normalizado y calcula CPA, ROAS y recomendaciones.

## WhatsApp mixto sin desconectar app/web

Para conservar WhatsApp Business App y WhatsApp Web, no registres el numero con el alta normal de Cloud API. Usa el flujo oficial de Coexistence (`whatsapp_business_app_onboarding`) y suscribe tambien los campos `history`, `smb_app_state_sync` y `smb_message_echoes`. El CRM ya procesa esos eventos para reflejar mensajes enviados desde la app.

Despues de completar Coexistence, ejecuta `POST /api/meta/coexistence/sync` desde el panel Ads o presiona **Revisar Meta**. Esa ruta llama a `/<WHATSAPP_PHONE_NUMBER_ID>/smb_app_data` con `sync_type=smb_app_state_sync` y `sync_type=history`; el backend guarda el ultimo intento para evitar repetir una sincronizacion que Meta documenta como de una sola vez.

## Variables principales

- `META_ADS_ACCESS_TOKEN`: token permanente con permisos de lectura/administracion de anuncios.
- `WHATSAPP_ACCESS_TOKEN`: token permanente con permisos de WhatsApp Business Platform para mensajes/webhooks.
- `META_PAGE_ACCESS_TOKEN`: token de pagina opcional para Messenger/Instagram si se comparte.
- `MESSENGER_PAGE_ACCESS_TOKEN`: token de pagina con permiso `pages_messaging`.
- `MESSENGER_PAGE_ID`: pagina de Facebook conectada a Messenger.
- `INSTAGRAM_ACCESS_TOKEN`: token de cuenta profesional de Instagram con permiso de mensajes.
- `INSTAGRAM_ACCOUNT_ID`: cuenta profesional de Instagram que recibe/responde DMs.
- `META_ACCESS_TOKEN`: token heredado opcional; se usa como respaldo si no existen los dos tokens separados.
- `META_APP_ID`: app de Meta usada para abrir el flujo de Coexistence.
- `META_EMBEDDED_SIGNUP_CONFIG_ID`: configuracion de Facebook Login for Business para `whatsapp_business_app_onboarding`.
- `META_AD_ACCOUNT_ID`: cuenta publicitaria, por ejemplo `act_...`.
- `META_WEBHOOK_VERIFY_TOKEN`: token privado opcional para verificar webhooks de Meta; si no existe usa `WHATSAPP_VERIFY_TOKEN`.
- `META_APP_SECRET`: secreto de la app de Meta para validar `X-Hub-Signature-256` en webhooks entrantes.
- `WHATSAPP_VERIFY_TOKEN`: token privado para verificar el webhook de Meta.
- `WHATSAPP_PHONE_NUMBER_ID`: numero de WhatsApp Business Platform.
- `WHATSAPP_BUSINESS_ACCOUNT_ID`: cuenta de WhatsApp Business.
- `PANEL_PASSWORD`: codigo del panel.
- `SALES_PANEL_PASSWORD`: codigo opcional para el acceso de ventas; si no existe usa `1234`.
- `CRON_SECRET`: secreto privado que protege la ruta programada `/api/cron/sync`.

## Pendiente pro

- Reemplazar el token temporal de Graph Explorer por un token permanente de System User en Meta Business Manager.
- Activar Conversions API cuando ya haya volumen suficiente de ventas registradas.

## Guías por conversación

El camión del chat y **Guías de envío con Skydropx** en la ficha abren
el mismo panel para WhatsApp, Messenger e Instagram. Cada captura se guarda automáticamente por chat
y perfil en el navegador autorizado. Espera a ver **Borrador guardado en este
navegador** antes de cerrar la pestaña. Al regresar, abre el mismo chat y
entra en **Guías**. Si borras los datos del sitio perderás los borradores.
Una captura pendiente de autorización permanece solo en la pestaña.
Las sugerencias de domicilio requieren selección del
operador. Verificar el nombre del destinatario, teléfono, domicilio, contenido
y medidas antes de confirmar. La referencia de pedido es opcional.

En administración, vincular una sola vez la aplicación de producción de
Skydropx desde Conexiones → API, con permiso Default. Solo usar el formulario
del CRM autenticado. El servidor comprueba las credenciales y las conserva
en Vault. Para rotarlas, actualizar la entrada bormex_crm_skydropx_production
en Vault manteniendo las propiedades clientId y clientSecret de la misma
cuenta. Alternativamente, los secretos de Edge SKYDROPX_CLIENT_ID y
SKYDROPX_CLIENT_SECRET juntos tienen prioridad. Nunca incluir sus valores
en el sitio estático, el historial, los registros ni los archivos de pruebas.

- Administración puede cotizar y autorizar la compra. Ventas con contraseña
  propia configurada puede cotizar y consultar guías. La entrada pública y
  la clave de reserva por sí sola no otorgan acceso a los envíos.
- Si Ventas utiliza el acceso de reserva, al abrir Guías se muestra un número
  de ocho dígitos y se permite preparar el formulario. En Administración,
  abrir Guías → Equipos desde cualquier chat, comparar ese número con el del
  navegador de Ventas y pulsar Autorizar. Las solicitudes vencen a los 15
  minutos. El formulario se activa sin recargar. El número solo identifica
  la solicitud. Cada navegador conserva su permiso para todos los chats hasta
  que Administración lo retire o se borren los datos del sitio. Para una PC
  compartida o perdida, usar Retirar acceso. Cerrar sesión no revoca el equipo.
- Ejecutar la migración shipping_authorized_browsers antes de publicar la
  función y la interfaz. El registro privado solo acepta llamadas del servidor.
  Verificar el recorrido de solicitud, aprobación, consulta, PDF y revocación
  en dos navegadores separados, incluidos el bloqueo de compra y vinculación.
- Para el domicilio mexicano, el CP sugiere colonia, ciudad y estado editables.
  **Pedir datos por chat** prepara el enlace individual del formulario.
  Revisar y pulsar Enviar. El enlace acepta una sola respuesta en 72 horas.
  Si hay un borrador editado, elegir **Usar datos** para cargar la respuesta.
- Se cotiza un bulto en MXN. El seguro es opcional y requiere declarar el
  valor de la mercancía. Antes de comprar, comprobar la opción de protección,
  la tarifa y el total de la cotización guardada. Los cambios requieren una
  nueva cotización. El formulario y la protección requieren la migración
  `20261219174643_shipping_recipient_forms.sql`.
- La reserva atómica antecede al único POST de compra. Si la respuesta es
  incierta, comprobar en Mis envíos y en los movimientos de Skydropx antes
  de intentar otra compra. Para una guía en proceso usar Actualizar. El
  historial presenta las últimas 100 compras del chat. La descarga es
  privada. No se envían mensajes ni se modifican ventas o estatus del chat.
- Desplegar la migración bormex_shipping antes de bormex-crm con index.ts,
  shipping.mjs y skydropx.mjs. Verificar con npm run check, npm test y
  npm run build:static. Las pruebas de compra usan únicamente dobles locales.
