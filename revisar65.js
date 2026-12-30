// Bormex · Generado por work/pdf65/compilar-revision.mjs. Editar el fuente, no este archivo.
(() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
    get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
  }) : x)(function(x) {
    if (typeof require !== "undefined") return require.apply(this, arguments);
    throw Error('Dynamic require of "' + x + '" is not supported');
  });
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));

  // bot/cierre41.ts
  function precio41(producto, cantidad) {
    if (!Number.isInteger(cantidad) || cantidad < 50 || cantidad >= 1e3) return 0;
    if (producto === "llavero") return cantidad * (cantidad < 100 ? 30 : cantidad < 500 ? 28 : 25);
    if (producto === "iman") return cantidad * (cantidad < 100 ? 42 : cantidad < 500 ? 39 : 35);
    if (producto === "pin" && cantidad <= 500) return cantidad * (cantidad < 100 ? 29 : cantidad < 200 ? 24 : cantidad < 500 ? 22 : 19.5);
    return 0;
  }

  // bot/nota65.ts
  var etiquetas = {
    llavero: ["llaveros", "Llavero 3D", "llavero"],
    iman: ["imanes", "Imán bordado", "imán"],
    pin: ["pines", "Pin de resina", "pin"]
  };
  var cargos = {
    llavero: { diseno: 15e3, plano: 25e3, mesa: 45e3 },
    iman: { diseno: 25e3, plano: 35e3, mesa: 45e3 },
    pin: { diseno: 15e3, plano: 0, mesa: 0 }
  };
  var conceptos = { diseno: "Diseño adicional", plano: "Exhibidor plano adicional", mesa: "Exhibidor de mesa adicional" };
  var volumen = "Los pedidos de 1,000 piezas o más requieren atención del equipo de Posibles Ventas.";
  var reenviar = "Cambió el pedido o su importe. Vuelve a cotizar y confirma la opción elegida.";
  var revisar = "Revisa los datos de la ficha con el equipo antes de emitir la nota.";
  var guia = "El envío se cotiza por separado.";
  var entero = (v, min = 1, max = 9999) => Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;
  var cent = (v) => Number.isFinite(v) && v >= 0 && v <= 1e8 && Math.round((v + Number.EPSILON) * 100) / 100 === v ? Math.round((v + Number.EPSILON) * 100) : -1;
  var impuesto = (b) => Math.round(b * 16 / 100);
  var fechaValida = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));
  var idValido = (v) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(v);
  var telefono = (v) => typeof v === "string" && /^\+?[\d\s().-]+$/.test(v) && /^\d{7,15}$/.test(v.replace(/\D/g, ""));
  var noPublicar = /(?:https?:|www\.|data:|javascript:|[<>]|[\p{Cc}\u202a-\u202e\u2066-\u2069]|\b(?:bearer|clabe|contrase[ñn]a|cvv|token|transferencia|cuenta bancaria|api[_ -]?key|sk-[a-z\d]{12})\b|(?:\d[\s().-]*){10})/iu;
  var Revision = class extends Error {
  };
  function verificar(ok, mensaje = revisar) {
    if (!ok) throw new Revision(mensaje);
  }
  function texto(v, max = 240, vacio = false) {
    verificar(
      typeof v === "string" && v.length <= max && (vacio || v.trim()) && !noPublicar.test(v),
      "Revisa el texto del cliente. No se incorporan enlaces, claves o datos de cobro en la nota."
    );
    return v.trim();
  }
  var pendiente = (v) => !v || /^(?:por (?:definir|confirmar|acordar)|a elecci[oó]n del taller|pendiente)$/iu.test(v.trim());
  function fallo(e) {
    return {
      nota: null,
      revision: [e instanceof Revision ? e.message : revisar],
      referencias: [],
      cotizacion: null,
      totalCentavos: 0,
      anticipoCentavos: 0,
      requiereAceptacion: true
    };
  }
  function adicionales(p, n, d) {
    verificar(entero(n) && precio41(p, n) > 0 && entero(d, 1, n), reenviar);
    const incluidos = n >= 500 ? 10 : p === "pin" ? n >= 200 ? 8 : n >= 100 ? 6 : 4 : n >= 100 ? 4 * Math.floor(n / 100) : 3;
    const mas = Math.max(0, d - incluidos);
    verificar(!mas || n >= 100 && d * 20 <= n, "Verifica el mínimo de piezas por diseño adicional y cotiza de nuevo.");
    return mas;
  }
  function extra(id, p, k, n) {
    const unidad = cargos[p][k];
    verificar(entero(n) && unidad > 0, reenviar);
    return {
      id: id + "-" + k,
      nombre: conceptos[k] + " · " + etiquetas[p][1],
      extra: k === "diseno" ? "otro" : "exhibidor",
      cantidad: n,
      precio: unidad / 100,
      total: n * unidad / 100
    };
  }
  function modelo(x) {
    verificar(idValido(x.id) || /^[\w-]{1,160}$/.test(x.id));
    return { id: x.id, textoPrincipal: texto(x.textoPrincipal), ...x.observaciones ? { observaciones: texto(x.observaciones, 400) } : {} };
  }
  function mismoCargo(r, esperado) {
    verificar(r && r.id === esperado.id && r.nombre === esperado.nombre && r.precio === esperado.precio && r.total === esperado.total && r.cantidad === esperado.cantidad && r.extra === esperado.extra && !r.detallePedido, reenviar);
  }
  function calcular(n, original) {
    verificar(
      n?.capturaPedido === true && idValido(n.id) && n.folio === "" && fechaValida(n.createdAt) && fechaValida(n.updatedAt) && n.estatus === "en proceso sin anticipos" && n.anticipo === 0 && n.linkedOrderId === null && !Object.hasOwn(n, "originalValues"),
      "La revisión de un borrador no registra pagos, no asigna folio y no envía el pedido a producción."
    );
    verificar(n.descuento === 0 && Array.isArray(n.productos) && n.productos.length > 0 && n.productos.length <= 12, reenviar);
    verificar(n.productos.reduce((a, p) => a + (p.extra ? 0 : p.cantidad), 0) < 1e3, volumen);
    verificar(telefono(n.clienteTelefono) && typeof n.factura?.requiere === "boolean" && n.clienteEmail === "" && Array.isArray(n.imagenes) && n.imagenes.length === 0);
    const clienteNombre = texto(n.clienteNombre, 140);
    verificar(new RegExp("\\p{L}", "u").test(clienteNombre), "Verifica el nombre para la nota.");
    const destino = texto(n.destino, 240, true);
    const fecha = n.fechaEntrega, hora = n.horaEntrega;
    verificar(
      fecha === "" || /^\d{4}-\d{2}-\d{2}$/.test(fecha) && fechaValida(fecha) && (/* @__PURE__ */ new Date(fecha + "T00:00:00Z")).toISOString().slice(0, 10) === fecha,
      "Revisa la fecha de envío, sin prometer una fecha de entrega."
    );
    verificar(hora === "" || typeof hora === "string" && /^([0-1]\d|2[0-3]):[0-5]\d$/.test(hora), "Revisa la hora de envío.");
    verificar(n.descripcionGeneral === guia, "La guía de envío se cotiza por separado.");
    const revision = [], productos = [];
    const vistos = /* @__PURE__ */ new Set();
    const modelos = [];
    const idsDiseno = /* @__PURE__ */ new Set();
    for (let i = 0; i < n.productos.length; i++) {
      const r = n.productos[i], d = r.detallePedido;
      verificar(d && !r.extra, "Vuelve a cotizar los cargos adicionales del pedido.");
      const p = d.tipo === "imán" ? "iman" : d.tipo;
      verificar(Object.hasOwn(etiquetas, p) && !vistos.has(p) && r.id === n.id + "-" + p && d.id === r.id && r.nombre === etiquetas[p][1] && r.cantidad === d.piezas && d.noAplicaExhibidor === true && d.exhibidorMesa === 0 && d.exhibidorPlano === 0 && d.distribucionEspecial === true && Array.isArray(d.disenosTracking) && d.disenosTracking.length === d.disenos, reenviar);
      vistos.add(p);
      const mas = adicionales(p, r.cantidad, d.disenos);
      const piezas = cent(precio41(p, r.cantidad));
      verificar(cent(r.precio) * r.cantidad === piezas && cent(r.total) === piezas, reenviar);
      const disenosTracking = d.disenosTracking.map((x, j) => {
        verificar(x.id === r.id + "-d" + (j + 1) && !idsDiseno.has(x.id) && entero(x.cantidadEsperada, mas ? 20 : 1, d.piezas) && !Object.hasOwn(x, "imageUrl") && x.piezasImpresas === 0 && x.terminado === false && x.mandadoAImprimir === false, reenviar);
        idsDiseno.add(x.id);
        return { id: x.id, nombre: texto(x.nombre, 200), cantidadEsperada: x.cantidadEsperada, piezasImpresas: 0, terminado: false, mandadoAImprimir: false };
      });
      verificar(disenosTracking.reduce((s, x) => s + x.cantidadEsperada, 0) === d.piezas, reenviar);
      const detalle = {
        id: d.id,
        tipo: d.tipo,
        piezas: d.piezas,
        disenos: d.disenos,
        distribucionEspecial: true,
        disenosTracking,
        exhibidorPlano: 0,
        exhibidorMesa: 0,
        noAplicaExhibidor: true,
        observaciones: texto(d.observaciones, 600, true)
      };
      if (p === "llavero") {
        const sin = d.placaObservacion === "Sin plaquita";
        if (sin) {
          verificar(
            !d.placaTexto && !d.placaTexto2 && !d.placaColor && !d.placaColorTexto && !d.usarPlacaTexto2,
            "Aclara si lleva plaquita antes de aprobar."
          );
          detalle.placaObservacion = "Sin plaquita";
        } else {
          detalle.placaTexto = texto(d.placaTexto ?? "", 200, true);
          detalle.placaTexto2 = texto(d.placaTexto2 ?? "", 200, true);
          detalle.usarPlacaTexto2 = !!detalle.placaTexto2;
          detalle.placaColor = texto(d.placaColor ?? "", 60, true);
          detalle.placaColorTexto = texto(d.placaColorTexto ?? "", 60, true);
          if (d.placaObservacion) detalle.placaObservacion = texto(d.placaObservacion, 240);
          if ([detalle.placaTexto, detalle.placaColor, detalle.placaColorTexto].some(pendiente) || d.usarPlacaTexto2 === true && !detalle.placaTexto2)
            revision.push("Completa el texto y los colores de la plaquita o confirma que el pedido va sin plaquita.");
        }
      } else verificar(
        !d.placaObservacion && !d.placaTexto && !d.placaTexto2 && !d.placaColor && !d.placaColorTexto && !d.usarPlacaTexto2,
        "Solo los llaveros admiten plaquita."
      );
      productos.push({ id: r.id, nombre: r.nombre, cantidad: r.cantidad, precio: r.precio, total: piezas / 100, detallePedido: detalle });
      if (mas) {
        const cargo = extra(r.id, p, "diseno", mas);
        mismoCargo(n.productos[++i], cargo);
        productos.push(cargo);
      }
      for (const k of ["plano", "mesa"]) {
        const siguiente = n.productos[i + 1];
        if (siguiente?.id !== r.id + "-" + k) continue;
        const cargo = extra(r.id, p, k, siguiente.cantidad);
        mismoCargo(siguiente, cargo);
        productos.push(cargo);
        modelos.push(cargo.id + "-modelo");
        i++;
      }
    }
    verificar(n.empaques.length === 1 && n.empaques[0].id === n.id + "-empaque" && n.exhibidoresTrackers.length === modelos.length && n.exhibidoresTrackers.every((x, i) => x.id === modelos[i]), reenviar);
    const empaques = n.empaques.map(modelo), exhibidoresTrackers = n.exhibidoresTrackers.map(modelo);
    const factura = {
      requiere: n.factura.requiere,
      razonSocial: texto(n.factura.razonSocial, 240, true),
      rfc: texto(n.factura.rfc, 16, true),
      direccionFiscal: texto(n.factura.direccionFiscal, 400, true)
    };
    const subtotal = productos.reduce((acc, r) => acc + cent(r.total), 0);
    const iva = factura.requiere ? impuesto(subtotal) : 0, total = subtotal + iva;
    verificar(entero(total, 1, 1e10), reenviar);
    let requiereAceptacion = false;
    if (original) {
      verificar(original.id === n.id && original.createdAt === n.createdAt && original.updatedAt === n.updatedAt && original.clienteTelefono === n.clienteTelefono && original.productos.length === productos.length && original.anticipo === 0 && original.descuento === 0 && original.folio === "" && original.linkedOrderId === null && original.estatus === "en proceso sin anticipos" && original.capturaPedido === true, reenviar);
      for (const [i, r] of productos.entries()) {
        const antes = original.productos[i], d = r.detallePedido;
        verificar(antes.id === r.id && antes.nombre === r.nombre && antes.cantidad === r.cantidad && antes.precio === r.precio && antes.total === r.total && antes.extra === r.extra && d?.tipo === antes.detallePedido?.tipo && d?.disenos === antes.detallePedido?.disenos, reenviar);
        if (d) verificar(d.disenosTracking.every((x, j) => x.id === antes.detallePedido?.disenosTracking[j].id && x.cantidadEsperada === antes.detallePedido?.disenosTracking[j].cantidadEsperada), reenviar);
      }
      const anteriorIVA = original.factura.requiere ? impuesto(subtotal) : 0;
      verificar(cent(original.subtotal) === subtotal && cent(original.iva) === anteriorIVA && cent(original.total) === subtotal + anteriorIVA && original.restante === original.total, reenviar);
      requiereAceptacion = original.factura.requiere !== factura.requiere;
      verificar(cent(n.subtotal) === subtotal && (n.total === original.total && n.iva === original.iva && n.restante === original.restante || cent(n.iva) === iva && cent(n.total) === total && cent(n.restante) === total), reenviar);
    }
    const nota = {
      id: n.id,
      folio: "",
      capturaPedido: true,
      clienteNombre,
      clienteTelefono: n.clienteTelefono,
      clienteEmail: "",
      destino,
      productos,
      empaques,
      exhibidoresTrackers,
      subtotal: subtotal / 100,
      descuento: 0,
      iva: iva / 100,
      total: total / 100,
      anticipo: 0,
      restante: total / 100,
      factura,
      estatus: "en proceso sin anticipos",
      fechaEntrega: fecha,
      horaEntrega: hora,
      descripcionGeneral: guia,
      imagenes: [],
      linkedOrderId: null,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt
    };
    return { nota, revision, referencias: [], cotizacion: null, totalCentavos: total, anticipoCentavos: Math.floor((total + 1) / 2), requiereAceptacion };
  }
  function recalcularNota65(nota, original) {
    try {
      verificar(original, "Recupera la ficha original para validar los cambios antes de emitir la nota.");
      return calcular(nota, original);
    } catch (e) {
      return fallo(e);
    }
  }

  // work/pdf65/revisar65.src.js
  var dinero = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
  var valor = (centavos) => centavos > 0 ? dinero.format(centavos / 100) : "—";
  var visible = (n, show) => {
    n.hidden = !show;
  };
  var el = (tag, cls = "", text) => {
    const n = document.createElement(tag);
    if (cls) n.className = "rv-" + cls;
    if (text !== void 0) n.textContent = String(text);
    return n;
  };
  function agregar(p, tag, cls, text) {
    const n = el(tag, cls, text);
    p.append(n);
    return n;
  }
  function boton(p, label, cls, click) {
    const b = agregar(p, "button", cls, label);
    b.type = "button";
    b.addEventListener("click", click);
    return b;
  }
  var canales = /* @__PURE__ */ new Map([["whatsapp", "WhatsApp"], ["instagram", "Instagram"], ["messenger", "Messenger"], ["facebook", "Messenger"]]);
  var limpio = (s) => typeof s === "string" ? s.trim() : "";
  var mensajes = (arr) => Array.isArray(arr) ? [...new Set(arr.map(limpio).filter(Boolean))] : [];
  var mismo = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  var activa;
  function abrir({ pedido: entrada, imagen, aprobar, detener, recargar } = {}) {
    if (activa) return Promise.reject(Error("Ya hay una nota abierta. Cierra esa revisión antes de continuar."));
    if (!entrada || typeof aprobar !== "function" || typeof detener !== "function")
      return Promise.reject(Error("Faltan datos para abrir la revisión."));
    const pedido = structuredClone(entrada), original = pedido.nota;
    const inicio = recalcularNota65(original, original);
    const nota = structuredClone(inicio.nota);
    const imposible = !nota || inicio.totalCentavos !== pedido.totalCentavos || inicio.anticipoCentavos !== pedido.anticipoCentavos;
    const observar = mensajes(pedido.revision);
    const ajenas = observar.filter((r) => !inicio.revision.includes(r));
    const raiz = el("dialog");
    raiz.id = "bxRevisar65";
    raiz.setAttribute("aria-labelledby", "rv65Title");
    let terminar;
    const fin = new Promise((resolve) => {
      terminar = resolve;
    });
    const movil = matchMedia("(max-width: 800px)");
    let ocupado = false, incierto = false, confirmado = "", vista = "", render, borrador, timer, cerrado = false;
    const urls = /* @__PURE__ */ new Set(), fotos = /* @__PURE__ */ new Map();
    const detenerVista = () => {
      clearTimeout(timer);
      render?.abort();
      render = null;
      borrador = null;
      hojas.replaceChildren();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
    function salir(estado) {
      if (cerrado) return;
      cerrado = true;
      detenerVista();
      fotos.clear();
      movil.removeEventListener("change", adaptar);
      if (raiz.open) raiz.close();
      raiz.remove();
      activa = null;
      terminar(estado);
    }
    function cambio() {
      return !imposible && !mismo(recalcularNota65(nota, original).nota, inicio.nota);
    }
    const requiereMotivo = () => pedido.cambio === true || pedido.edicion > 0 || cambio();
    const cerrar = () => {
      if (ocupado) return;
      if (!incierto && (cambio() || limpio(razon.value))) preguntar("cerrar");
      else salir("cerrado");
    };
    const arriba = agregar(raiz, "header", "top");
    const titulo = agregar(arriba, "div", "title");
    agregar(titulo, "h2", "", "Revisar nota").id = "rv65Title";
    agregar(titulo, "p", "who", [canales.get(limpio(pedido.canal).toLowerCase()), limpio(original?.clienteNombre)].filter(Boolean).join(" · "));
    const x = boton(arriba, "×", "x", cerrar);
    x.setAttribute("aria-label", "Cerrar revisión");
    const tabs = agregar(raiz, "div", "tabs");
    const datosTab = boton(tabs, "Datos del pedido", "tab", () => mostrar("datos"));
    const pdfTab = boton(tabs, "Vista previa", "tab", () => mostrar("nota"));
    const area = agregar(raiz, "div", "main");
    const datos = agregar(area, "section", "data");
    datos.setAttribute("aria-label", "Datos del pedido");
    if (observar.length || limpio(pedido.observacion)) {
      const alert = agregar(datos, "div", "obs");
      agregar(alert, "strong", "", "Para revisar");
      if (limpio(pedido.observacion)) agregar(alert, "p", "", pedido.observacion);
      for (const txt of observar) agregar(alert, "p", "", txt);
    }
    const motivo = agregar(datos, "label", "reason");
    agregar(motivo, "span", "", "Motivo del cambio");
    const razon = agregar(motivo, "textarea", "");
    razon.required = true;
    razon.autocomplete = "off";
    razon.spellcheck = false;
    razon.rows = 2;
    razon.placeholder = "Escribe el motivo para el equipo";
    razon.addEventListener("input", actualizarAcciones);
    agregar(motivo, "small", "", "Queda en el historial interno de la nota.");
    const aviso = agregar(datos, "p", "tax", "Cambió el IVA. El cliente deberá aceptar el nuevo total.");
    const previa = agregar(area, "section", "preview");
    previa.setAttribute("aria-label", "Vista previa de la nota");
    const visor = agregar(previa, "div", "tools");
    const paginas = agregar(visor, "strong", "", "Vista previa");
    const zoom = boton(visor, "Ampliar", "zoom", () => {
      zoom.textContent = agregarZoom(!previa.classList.contains("rv-wide")) ? "Ajustar" : "Ampliar";
    });
    function agregarZoom(on) {
      previa.classList.toggle("rv-wide", on);
      zoom.setAttribute("aria-pressed", String(on));
      if (!on) hojas.scrollLeft = 0;
      return on;
    }
    const fondo = agregar(previa, "div", "waiting");
    const avisoVista = agregar(fondo, "p", "");
    const reintentar = boton(fondo, "Volver a cargar la vista", "retry", () => validar(0));
    const hojas = agregar(previa, "div", "pages");
    hojas.tabIndex = 0;
    const pie = agregar(raiz, "footer", "bottom");
    const alerta = agregar(pie, "div", "status");
    alerta.setAttribute("role", "status");
    const importes = agregar(pie, "div", "totals");
    const suma = agregar(importes, "div", "amount");
    agregar(suma, "span", "", "Total MXN");
    const total = agregar(suma, "strong", "");
    const mitad = agregar(importes, "div", "amount");
    agregar(mitad, "span", "", "Anticipo a solicitar · 50 %");
    const anticipo = agregar(mitad, "strong", "");
    agregar(importes, "p", "explain", "El bot enviará los datos de pago solo cuando el cliente confirme la nota.");
    const acciones = agregar(pie, "div", "actions");
    const manual = boton(acciones, "Atender manualmente", "manual", () => preguntar("manual"));
    const ir = boton(acciones, "Ver nota", "primary", () => mostrar("nota"));
    const volver = boton(acciones, "Revisar datos", "primary", () => {
      mostrar("datos");
      if (faltaMotivo()) {
        razon.focus();
        razon.scrollIntoView({ block: "center" });
      }
    });
    const aprobarBtn = boton(acciones, "Aprobar y enviar nota", "primary", () => operar("aprobado"));
    const recuperar = boton(acciones, "Recuperar estado", "primary", () => operar("recuperar"));
    const consulta = agregar(raiz, "div", "confirm");
    const caja = agregar(consulta, "div", "box");
    caja.setAttribute("role", "alertdialog");
    caja.setAttribute("aria-labelledby", "rv65Question");
    const pregunta = agregar(caja, "h3", "");
    pregunta.id = "rv65Question";
    const detalle = agregar(caja, "p", "");
    const contestar = agregar(caja, "div", "answers");
    const cancelar = boton(contestar, "Volver", "secondary", () => preguntar(""));
    const ok = boton(contestar, "", "primary", () => {
      if (confirmado === "cerrar") salir("cerrado");
      else if (confirmado === "manual") {
        preguntar("");
        operar("manual");
      }
    });
    function preguntar(op) {
      if (ocupado || incierto) return;
      const anterior = confirmado;
      confirmado = op;
      visible(consulta, !!op);
      for (const n of [arriba, area, pie, tabs]) n.inert = !!op;
      if (!op) {
        if (anterior) (anterior === "cerrar" ? x : manual).focus();
        return;
      }
      pregunta.textContent = op === "manual" ? "¿Atender este pedido manualmente?" : "¿Descartar tus cambios?";
      detalle.textContent = op === "manual" ? "El equipo retomará la conversación. No se enviará la nota y se descartarán los cambios sin guardar." : "El borrador original seguirá pendiente de revisión.";
      ok.textContent = op === "manual" ? "Sí, atender manualmente" : "Descartar cambios";
      cancelar.focus();
    }
    function campo(p, obj, k, titulo2, opts = {}) {
      const { tipo = "text", max = 240, amplio = false, alCambiar } = opts;
      const check = tipo === "checkbox";
      const label = agregar(p, "label", check ? "check" : amplio ? "full" : "field");
      const txt = el("span", "", titulo2);
      const input = el("input");
      input.type = tipo;
      input.autocomplete = "off";
      input.spellcheck = false;
      if (check) {
        input.checked = !!obj[k];
        label.append(input, txt);
      } else {
        input.value = obj[k] ?? "";
        if (tipo === "text") input.maxLength = max;
        label.append(txt, input);
      }
      input.addEventListener("input", () => {
        if (cerrado || ocupado || incierto) return;
        obj[k] = check ? input.checked : input.value;
        alCambiar?.(obj[k]);
        validar(430);
      });
      return input;
    }
    function seccion(titulo2, sub, abierta = false) {
      const sec = agregar(datos, "details", "section");
      const resumen = agregar(sec, "summary", "");
      const d = agregar(resumen, "div", "summary");
      agregar(d, "strong", "", titulo2);
      if (sub) agregar(d, "span", "", sub);
      sec.open = abierta;
      return agregar(sec, "div", "fields");
    }
    function campos() {
      const cliente = seccion("Cliente y envío", nota.clienteTelefono, !inicio.revision.length);
      campo(cliente, nota, "clienteNombre", "Nombre para la nota", { max: 140, amplio: true });
      campo(cliente, nota, "destino", "Destino", { amplio: true });
      campo(cliente, nota, "fechaEntrega", "Fecha de envío", { tipo: "date" });
      campo(cliente, nota, "horaEntrega", "Hora de envío", { tipo: "time" });
      agregar(cliente, "small", "full", nota.descripcionGeneral);
      for (const prod of nota.productos) {
        if (prod.extra) continue;
        const d = prod.detallePedido;
        const c = seccion(prod.nombre, prod.cantidad + " pzas. × " + dinero.format(prod.precio) + " · " + dinero.format(prod.total), true);
        for (const [i, x2] of d.disenosTracking.entries()) {
          campo(c, x2, "nombre", "Diseño " + (i + 1) + " · " + x2.cantidadEsperada + " pzas.", { max: 200, amplio: true });
        }
        if (d.tipo === "llavero") {
          let pintar = function() {
            visible(pl, !obj.sin);
            for (const [k, inp] of Object.entries(v)) {
              d[k] = obj.sin ? k === "placaObservacion" ? "Sin plaquita" : "" : inp.value;
            }
            d.usarPlacaTexto2 = !!d.placaTexto2;
          };
          const obj = { sin: d.placaObservacion === "Sin plaquita" };
          const pl = el("div", "subset");
          const v = {};
          campo(c, obj, "sin", "Sin plaquita", { tipo: "checkbox", alCambiar: pintar });
          c.append(pl);
          for (const [k, t, max, amplio] of [
            ["placaTexto", "Texto de la plaquita", 200, true],
            ["placaTexto2", "Segundo texto opcional", 200, true],
            ["placaColor", "Color de la placa", 60],
            ["placaColorTexto", "Color del texto", 60],
            ["placaObservacion", "Detalle de la plaquita", 240, true]
          ]) {
            const inp = campo(pl, d, k, t, { max, amplio, alCambiar: () => {
              d.usarPlacaTexto2 = !!d.placaTexto2;
            } });
            if (obj.sin) inp.value = "";
            v[k] = inp;
          }
          visible(pl, !obj.sin);
        }
        campo(c, d, "observaciones", "Observaciones del producto", { amplio: true, max: 600 });
      }
      const extras = nota.productos.filter((p) => p.extra);
      const m = seccion("Empaque y adicionales", extras.length ? extras.length + " " + (extras.length === 1 ? "cargo extra" : "cargos extra") : "Empaque incluido");
      for (const p of extras) agregar(m, "p", "full", p.nombre + " · " + p.cantidad + " × " + dinero.format(p.precio) + " · " + dinero.format(p.total));
      for (const [i, item] of [...nota.empaques, ...nota.exhibidoresTrackers].entries()) {
        campo(m, item, "textoPrincipal", i === 0 ? "Empaque incluido" : "Exhibidor " + i, { amplio: true });
        campo(m, item, "observaciones", "Observaciones", { max: 400, amplio: true });
      }
      const f = nota.factura;
      const fact = seccion("Factura", f.requiere ? "Con IVA del 16 %" : "Sin IVA");
      const fiscal = el("div", "subset");
      const cambioFactura = () => {
        visible(fiscal, f.requiere);
        fact.parentElement.querySelector("summary span").textContent = f.requiere ? "Con IVA del 16 %" : "Sin IVA";
        for (const [k, inp] of Object.entries(fiscales)) f[k] = f.requiere ? inp.value : "";
      };
      campo(fact, f, "requiere", "Incluir factura e IVA del 16 %", { tipo: "checkbox", alCambiar: cambioFactura });
      fact.append(fiscal);
      visible(fiscal, f.requiere);
      const fiscales = {
        razonSocial: campo(fiscal, f, "razonSocial", "Razón social", { amplio: true }),
        rfc: campo(fiscal, f, "rfc", "RFC", { amplio: true, max: 16 }),
        direccionFiscal: campo(fiscal, f, "direccionFiscal", "Domicilio fiscal", { amplio: true, max: 400 })
      };
      agregar(datos, "p", "fine", "Para cambiar piezas, precios o reparto de diseños, atiende el pedido manualmente.");
    }
    let errorDatos = "", errorVista = "", errorAccion = "", preparando = false;
    function mostrar(nueva) {
      vista = nueva;
      datosTab.setAttribute("aria-pressed", String(vista === "datos"));
      pdfTab.setAttribute("aria-pressed", String(vista === "nota"));
      raiz.dataset.vista = vista;
      actualizarAcciones();
    }
    function adaptar() {
      mostrar(vista);
    }
    function textoMotivo() {
      if (!requiereMotivo()) return "";
      return razon.value;
    }
    const motivoInvalido = () => /[\p{Cc}<>]|\d{10}|(?:https?:|cuenta bancaria|clabe)/iu.test(razon.value);
    function faltaMotivo() {
      return requiereMotivo() && (razon.value.trim().length < 3 || razon.value.length > 300 || motivoInvalido());
    }
    function actualizarAcciones() {
      const necesita = requiereMotivo(), invalido = faltaMotivo();
      visible(motivo, necesita);
      const bloqueado = incierto || ocupado;
      const soloDatos = movil.matches && vista === "datos";
      const soloPDF = movil.matches && vista === "nota";
      const irVista = soloDatos && !errorDatos && !invalido;
      const editar = !imposible && (soloPDF && (!!errorDatos || invalido || !!errorVista) || soloDatos && invalido);
      volver.textContent = soloDatos && invalido ? "Indicar motivo" : "Revisar datos";
      datos.inert = bloqueado;
      x.disabled = ocupado;
      visible(ir, !incierto && irVista);
      visible(volver, !incierto && editar);
      visible(aprobarBtn, !incierto && !irVista && !editar && !imposible);
      visible(manual, !incierto);
      visible(recuperar, incierto);
      manual.disabled = recuperar.disabled = volver.disabled = ir.disabled = ocupado;
      aprobarBtn.disabled = bloqueado || !borrador || !!errorDatos || !!errorVista || invalido || soloDatos;
      const requerido = !invalido ? "" : motivoInvalido() ? "Escribe el motivo en una línea, sin enlaces ni datos bancarios." : "Indica el motivo del cambio en 3 a 300 caracteres.";
      const msg = errorAccion || errorDatos || errorVista || requerido;
      alerta.textContent = ocupado ? incierto ? "Recuperando el estado de la nota…" : "Guardando la decisión…" : msg;
      alerta.classList.toggle("rv-bad", !!msg && !ocupado);
      alerta.setAttribute("role", msg ? "alert" : "status");
      visible(alerta, !!alerta.textContent);
      const retry = !!errorVista && !incierto;
      visible(reintentar, retry && !ocupado);
      avisoVista.textContent = incierto ? "Vuelve a consultar el estado antes de continuar." : errorDatos || errorVista || "Preparando la vista previa…";
      visible(fondo, !borrador);
      visible(hojas, !!borrador);
      zoom.disabled = !borrador;
      previa.setAttribute("aria-busy", String(preparando));
    }
    async function foto(mid, opciones) {
      if (fotos.has(mid)) return fotos.get(mid);
      if (typeof imagen !== "function") throw Error("No se pudo obtener la foto del diseño.");
      const blob = await imagen(mid, opciones);
      if (!cerrado && !opciones.signal.aborted && blob instanceof Blob && blob.size > 0 && /^image\/(png|jpeg|webp)$/i.test(blob.type))
        fotos.set(mid, blob);
      return blob;
    }
    async function generar(candidato, control) {
      const { signal } = control;
      try {
        if (!window.BormexNotaPDF65) await import("./nota-pdf65.js");
        if (signal.aborted) return;
        const api = window.BormexNotaPDF65;
        const pdf = await api.previsualizar(candidato, { signal, referencias: pedido.referencias, imagen: foto });
        if (signal.aborted) return;
        const imgs = await api.paginas(pdf, { signal });
        if (signal.aborted) return;
        if (!imgs.length) throw Error("La vista previa está vacía.");
        const pages = await Promise.all(imgs.map((blob, i) => new Promise((resolve, reject) => {
          const src = URL.createObjectURL(blob);
          urls.add(src);
          const img = el("img");
          img.draggable = false;
          img.alt = "Vista previa de la nota, página " + (i + 1) + " de " + imgs.length;
          img.onload = () => resolve(img);
          img.onerror = () => reject(Error("No se pudo mostrar una de las páginas."));
          img.src = src;
        })));
        if (signal.aborted) return;
        hojas.replaceChildren(...pages);
        hojas.scrollTop = hojas.scrollLeft = 0;
        paginas.textContent = "Borrador · " + pages.length + (pages.length === 1 ? " página" : " páginas");
        borrador = candidato;
      } catch (error) {
        if (signal.aborted) return;
        fotos.clear();
        errorVista = error instanceof Error && !(error instanceof TypeError) && !(error instanceof DOMException) && limpio(error.message) ? error.message : "No se pudo cargar la nota completa. Vuelve a intentarlo.";
      } finally {
        if (!signal.aborted) {
          preparando = false;
          actualizarAcciones();
        }
      }
    }
    function validar(demora) {
      if (cerrado || incierto || ocupado) return;
      detenerVista();
      const actual = recalcularNota65(nota, original);
      const pendientes = mensajes([...ajenas, ...actual.revision]);
      errorDatos = imposible ? inicio.revision[0] || "Los importes del pedido cambiaron. Vuelve a abrir la ficha." : pendientes.join(" ") || (!actual.nota ? "Verifica los datos del pedido." : "");
      errorVista = errorAccion = "";
      const base = imposible ? null : actual.nota ? actual : inicio;
      total.textContent = valor(base?.totalCentavos);
      anticipo.textContent = valor(base?.anticipoCentavos);
      visible(aviso, !imposible && !!actual.nota && actual.requiereAceptacion);
      paginas.textContent = "Vista previa";
      preparando = !errorDatos;
      if (preparando) {
        render = new AbortController();
        const control = render;
        timer = setTimeout(() => generar(actual.nota, control), demora);
      }
      actualizarAcciones();
    }
    async function operar(tipo) {
      if (cerrado || ocupado || confirmado || incierto !== (tipo === "recuperar")) return;
      const motivoTexto = textoMotivo();
      let notaEditada;
      if (tipo === "aprobado") {
        if (aprobarBtn.disabled || aprobarBtn.hidden || !borrador || faltaMotivo() || pedido.estado !== "revision") return;
        const v = recalcularNota65(nota, original);
        if (!v.nota || v.revision.length || !mismo(v.nota, borrador)) {
          validar(0);
          return;
        }
        notaEditada = structuredClone(borrador);
      }
      ocupado = true;
      errorAccion = "";
      actualizarAcciones();
      try {
        if (tipo === "manual") await detener();
        else if (tipo === "aprobado") await aprobar(notaEditada, motivoTexto);
        else if (typeof recargar === "function") await recargar();
        else window.location.reload();
        salir(tipo === "recuperar" ? "cerrado" : tipo);
      } catch (error) {
        if (cerrado) return;
        incierto = incierto || !!error?.incierto || error instanceof TypeError || error instanceof DOMException || !(error instanceof Error);
        if (incierto) {
          detenerVista();
          fotos.clear();
          errorAccion = "No se pudo confirmar el resultado. Recupera el estado sin volver a enviar la nota.";
        } else errorAccion = limpio(error.message) || "No se pudo guardar la decisión. Revisa el pedido.";
        ocupado = false;
        actualizarAcciones();
        if (incierto) recuperar.focus();
      }
    }
    if (pedido.edicion > 0) titulo.querySelector("h2").textContent = "Revisar corrección";
    if (pedido.estado !== "revision") {
      incierto = true;
      errorAccion = pedido.estado === "impresion" ? "La nota ya fue aprobada. Recupera su PDF desde la lista de pendientes." : "Actualiza el estado del pedido antes de continuar.";
    }
    visible(consulta, false);
    razon.maxLength = 300;
    razon.minLength = 3;
    if (!imposible && !incierto) campos();
    if (incierto) {
      visible(aviso, false);
      visible(motivo, false);
    }
    mostrar(imposible || incierto || observar.length || pedido.cambio === true || pedido.edicion > 0 || inicio.revision.length || limpio(pedido.observacion) ? "datos" : "nota");
    validar(0);
    raiz.addEventListener("keydown", (e) => e.stopPropagation());
    raiz.addEventListener("cancel", (e) => {
      e.preventDefault();
      if (confirmado) preguntar("");
      else cerrar();
    });
    raiz.addEventListener("close", () => salir("cerrado"));
    document.body.append(raiz);
    try {
      raiz.showModal();
    } catch (err) {
      salir("cerrado");
      throw err;
    }
    movil.addEventListener("change", adaptar);
    x.focus({ preventScroll: true });
    activa = { cerrar: () => salir("cerrado") };
    return fin;
  }
  window.BormexRevisar65 = Object.freeze({ abrir, cerrar: () => activa?.cerrar() });
})();
