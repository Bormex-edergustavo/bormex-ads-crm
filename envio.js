const limits = {
  name: 30, phone: 10, email: 120, company: 60, postalCode: 5,
  colony: 80, city: 80, state: 80, street: 45, interior: 20, reference: 40
};

const requiredMessage = {
  name:"Escribe el nombre de quien recibe.", phone:"Escribe el teléfono de quien recibe.",
  email:"Escribe un correo electrónico.", postalCode:"Escribe los 5 dígitos de tu código postal.",
  colony:"Elige o escribe tu colonia.", city:"Escribe tu ciudad o municipio.",
  state:"Escribe tu estado.", street:"Escribe tu calle y número, o S/N si no tiene número.",
  reference:"Escribe una referencia para encontrar el domicilio."
};

function validEmail(value) {
  const [local, domain, ...extra] = value.split("@");
  if (!local || !domain || extra.length || /[\s<>,;:"()[\]\\]/.test(value) ||
      local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  const labels = domain.split(".");
  return labels.length > 1 && labels.every(label =>
    /^[\p{L}\d](?:[\p{L}\d-]{0,61}[\p{L}\d])?$/u.test(label)) && /^\p{L}{2,63}$/u.test(labels.at(-1));
}

export function validateAddress(values) {
  const address = {}, errors = {};
  for (const [field, max] of Object.entries(limits)) {
    let value = String(values[field] ?? "").trim();
    if (field === "phone") {
      value = value.replace(/[ ().-]/g, "").replace(/^\+?521?(?=\d{10}$)/, "");
    }
    address[field] = value;
    if (!value && requiredMessage[field]) errors[field] = requiredMessage[field];
    else if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value)) errors[field] = "Quita los saltos de línea y los caracteres de control.";
    else if (field === "phone" && !/^\d{10}$/.test(value)) errors[field] = "Usa 10 dígitos, con lada y sin extensión.";
    else if (field === "postalCode" && !/^(?!00)\d{5}$/.test(value)) errors[field] = "Escribe 5 dígitos. Un código postal de México no comienza con 00.";
    else if (value.length > max) errors[field] = "Usa hasta " + max + " caracteres. Llevas " + value.length + ".";
    else if (field === "email" && !validEmail(value)) errors[field] = "Revisa tu correo. Usa un formato como nombre@ejemplo.com.";
    else if (field === "name" && (!/\p{L}/u.test(value) || !/^[\p{L}\p{M} '’\-]+$/u.test(value))) {
      errors.name = "Escribe tu nombre completo sin puntos, números ni la ubicación del chat.";
    } else if (field === "street" && !/\p{L}/u.test(value) && !/^\d+\s*#\s*\d+$/.test(value)) {
      errors.street = "Escribe la calle y el número, por ejemplo Calle Juárez 10 o 5 # 31.";
    } else if (field === "city" && !/\p{L}/u.test(value)) errors.city = "Incluye el nombre de tu ciudad o municipio.";
    else if (field === "state" && !/\p{L}/u.test(value)) errors.state = "Escribe el nombre de tu estado.";
    else if (field === "colony" && !/[\p{L}\d]/u.test(value)) errors.colony = "Escribe el nombre de tu colonia.";
    else if (field === "reference" && !/[\p{L}\d]/u.test(value)) errors.reference = "Describe una señal para encontrar la dirección, por ejemplo un portón verde.";
  }
  if (address.interior && !errors.street && !errors.interior && (address.street + " Int. " + address.interior).length > 45) {
    const message = "Abrevia la calle o el interior. Entre los dos campos puedes usar hasta 39 caracteres.";
    errors.street = errors.interior = message;
  }
  return { address, errors };
}

// The local directory is advisory. Different spellings, abbreviations or
// a missing postal directory must not prevent a manual correction.
const states = new Map([
  "Aguascalientes", "Baja California", "Baja California Sur", "Campeche", "Chiapas",
  "Chihuahua", "Ciudad de México|CDMX|Distrito Federal|DF", "Coahuila|Coahuila de Zaragoza",
  "Colima", "Durango", "Guanajuato", "Guerrero", "Hidalgo", "Jalisco", "México|Estado de México|Edomex",
  "Michoacán|Michoacán de Ocampo", "Morelos", "Nayarit", "Nuevo León", "Oaxaca", "Puebla",
  "Querétaro|Querétaro de Arteaga", "Quintana Roo", "San Luis Potosí", "Sinaloa", "Sonora",
  "Tabasco", "Tamaulipas", "Tlaxcala", "Veracruz|Veracruz de Ignacio de la Llave", "Yucatán", "Zacatecas"
].flatMap((group, i) => group.split("|").map(name => [stateKey(name), i])));
function stateKey(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f.\s]/g, "").toLowerCase();
}
export function stateWarning(state, places) {
  const expected = places[0]?.state;
  if (!expected || !places.every(p => p.state === expected)) return "";
  const a = states.get(stateKey(expected)), b = states.get(stateKey(state));
  return a !== undefined && b !== undefined && a !== b ?
    "El código postal aparece en " + expected + ". Revisa el código y el estado antes de enviar." : "";
}

function start() {
  const el = id => document.getElementById(id);
  const form = el("details"), review = el("review"), notice = el("notice");
  const endpoint = document.querySelector('meta[name="bormex-api-base"]').content.replace(/\/$/, "") + "/api/shipping/form";
  // The personal link is never a query parameter or part of the API URL.
  const token = location.hash.slice(1);
  if (location.hash) history.replaceState(null, "", location.pathname);
  window.addEventListener("hashchange", () => location.reload());
  const colonies = el("colonies");
  const fields = Object.keys(limits);
  let pendingAddress, busy = false, lookupId = 0, currentCode = "", places = [];

  let attempted = false, rejected;
  const touched = new Set();

  function show(view, title) {
    form.hidden = view !== form;
    review.hidden = view !== review;
    notice.hidden = view !== notice;
    el("steps").hidden = view === notice;
    el("steps").classList.toggle("complete", view === review);
    el("step").textContent = view === review ? "Paso 2 de 2" : "Paso 1 de 2";
    const h1 = view.querySelector("h1");
    if (title) h1.textContent = title;
    h1.focus({preventScroll:true});
    window.scrollTo(0, 0);
  }

  function inform(title, message, retry = null) {
    el("message").textContent = message;
    el("retry").hidden = !retry;
    el("retry").onclick = retry;
    el("icon").setAttribute("d", retry ? "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 5v5m0 3h.01" : "m4 12 5 5L20 6");
    show(notice, title);
  }

  function finish(received) {
    lookupId++;
    pendingAddress = rejected = null;
    el("reviewWarning").textContent = el("stateWarning").textContent = "";
    review.querySelector("dl").replaceChildren();
    form.reset();
    if (received === "used") {
      inform("Este enlace ya se usó", "Bormex ya recibió una respuesta. Si necesitas cambiar los datos, avísanos en el chat.");
    } else if (received) {
      inform("¡Datos recibidos!", "Bormex recibió tus datos de envío. Si necesitas corregir algo, avísanos en el chat. Ya puedes cerrar esta ventana.");
    } else {
      inform("Enlace no disponible", "Vuelve a abrir el enlace original desde el chat. Si ya venció o se usó, pide uno nuevo a Bormex.");
      el("icon").setAttribute("d", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2");
    }
  }

  for (const key of fields) {
    const error = document.createElement("small");
    error.className = "error";
    error.setAttribute("aria-live", "polite");
    error.id = key + "Error";
    const input = el(key);
    input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), error.id].filter(Boolean).join(" "));
    input.closest(".fields > div").append(error);
  }
  colonies.setAttribute("aria-describedby", "colonyError");

  function fieldError(key, error) {
    const note = el(key + "Error");
    if (note.textContent !== (error || "")) note.textContent = error || "";
    const control = key === "colony" && !colonies.hidden ? colonies : el(key);
    control.setAttribute("aria-invalid", String(Boolean(error)));
    return control;
  }

  function validate() {
    const { address, errors } = validateAddress(Object.fromEntries(fields.map(key => [key, el(key).value])));
    // A rejected value must not become sendable just because another field
    // was edited. Re-evaluate a joint constraint when either side changes.
    if (rejected) {
      for (const key of fields) {
        const reason = rejected.errors[key];
        if (typeof reason !== "string" || !reason.trim()) continue;
        const group = ["street", "interior"].includes(key) ? ["street", "interior"] :
          ["city", "state", "colony"].includes(key) ? [key, "postalCode"] : [key];
        if (group.every(k => address[k] === rejected.address[k])) errors[key] ||= reason;
      }
    }
    return { address, errors };
  }

  function refresh(focus = false) {
    const { address, errors } = validate();
    let first;
    for (const key of fields) {
      if (address[key].length > limits[key]) touched.add(key);
      if (!attempted && !touched.has(key)) continue;
      const control = fieldError(key, errors[key]);
      if (errors[key] && !first) first = control;
    }
    const count = Object.keys(errors).length;
    const message = !attempted || !count ? "" : count === 1 ?
      "Corrige el campo marcado para continuar." : "Corrige los " + count + " campos marcados para continuar.";
    if (el("problems").textContent !== message) el("problems").textContent = message;
    const warning = errors.state || errors.postalCode || address.postalCode !== currentCode ?
      "" : stateWarning(address.state, places);
    if (el("stateWarning").textContent !== warning) el("stateWarning").textContent = warning;
    if (focus && first) first.focus();
    return first ? null : address;
  }

  function mode(select) {
    (select ? el("colony") : colonies).removeAttribute("aria-invalid");
    colonies.hidden = !select;
    colonies.required = select;
    el("colony").hidden = select;
    el("colony").disabled = select;
    el("colonyLabel").htmlFor = select ? "colonies" : "colony";
    el("switchColony").hidden = places.length < 2;
    el("switchColony").textContent = select ? "Mi colonia no aparece" : "Elegir de la lista";
  }

  function applyPlace(place, selected = false) {
    for (const key of ["colony", "city", "state"]) {
      if (place[key] && (selected || !el(key).value.trim())) {
        el(key).value = place[key];
        touched.add(key);
      }
    }
  }

  function choose() {
    if (colonies.value === "") {
      el("colony").value = "";
    } else {
      applyPlace(places[Number(colonies.value)], true);
    }
    touched.add("colony");
    refresh();
  }
  colonies.addEventListener("change", choose);
  el("switchColony").addEventListener("click", () => {
    mode(colonies.hidden);
    if (colonies.hidden) {
      refresh();
      el("colony").focus();
      el("colony").select();
    } else {
      choose();
      colonies.focus();
    }
  });

  const defaultHint = el("postalHint").textContent;
  async function lookup() {
    const cp = el("postalCode").value.trim();
    if (cp === currentCode) return;
    const id = ++lookupId;
    if (/^\d{5}$/.test(currentCode)) {
      for (const key of ["colony", "city", "state"]) el(key).value = "";
    }
    places = [];
    currentCode = cp;
    mode(false);
    refresh();
    el("postalHint").textContent = defaultHint;
    if (!/^(?!00)\d{5}$/.test(cp)) return;
    el("postalHint").textContent = "Buscando colonias…";
    let options;
    try { options = await window.BormexPostal.lookup(cp); }
    catch { options = []; }
    if (id !== lookupId || cp !== el("postalCode").value.trim()) return;
    if (form.hidden) {
      // A manual address can reach review before the directory responds.
      // Show advice without rewriting the address the customer reviewed.
      if (pendingAddress?.postalCode === cp) {
        places = options;
        const warning = stateWarning(pendingAddress.state, places);
        el("stateWarning").textContent = el("reviewWarning").textContent = warning;
        el("postalHint").textContent = "Revisa el domicilio que escribiste.";
      }
      return;
    }
    if (!options.length) {
      el("postalHint").textContent = "No encontramos colonias. Verifica el código postal o escribe los datos a mano.";
      return;
    }
    places = options;
    if (places.length === 1) {
      applyPlace(places[0]);
      refresh();
      el("postalHint").textContent = "Revisa la colonia, la ciudad y el estado. Puedes corregirlos.";
      return;
    }
    const shared = {};
    for (const key of ["city", "state"]) {
      if (places.every(p => p[key] === places[0][key])) shared[key] = places[0][key];
    }
    applyPlace(shared);
    colonies.replaceChildren(new Option("Selecciona la colonia", ""));
    places.forEach((p, i) => colonies.add(new Option(p.colony + (shared.city ? "" : " · " + p.city), String(i))));
    const manual = el("colony").value.trim() || document.activeElement === el("colony");
    mode(!manual);
    refresh();
    el("postalHint").textContent = "Hay varias colonias para este código postal. Verifica la tuya.";
  }

  el("postalCode").addEventListener("input", lookup);
  el("postalCode").addEventListener("change", lookup);
  form.addEventListener("input", e => {
    if (fields.includes(e.target.id)) refresh();
  });
  form.addEventListener("focusout", e => {
    if (form.hidden || !fields.includes(e.target.id) || e.relatedTarget?.type === "submit") return;
    touched.add(e.target.id);
    refresh();
  });
  el("phone").addEventListener("blur", () => {
    const { errors, address } = validate();
    if (!errors.phone) el("phone").value = address.phone;
  });

  function edit() {
    pendingAddress = null;
    review.querySelector("dl").replaceChildren();
    show(form);
  }
  el("edit").addEventListener("click", edit);

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (busy || form.hidden) return;
    attempted = true;
    const address = refresh(true);
    if (!address) return;
    el("reviewWarning").textContent = el("stateWarning").textContent;
    const list = review.querySelector("dl");
    for (const key of fields) {
      if (!address[key]) continue;
      const label = document.createElement("dt"), data = document.createElement("dd");
      label.textContent = (key === "colony" ? el("colonyLabel") : el(key).labels[0]).firstChild.textContent.trim();
      data.textContent = (key === "phone" ? "+52 " : "") + address[key];
      list.append(label, data);
    }
    pendingAddress = address;
    show(review);
  });

  async function request(action) {
    if (busy || (action === "submit" && (!pendingAddress || review.hidden))) return;
    busy = true;
    el("retry").disabled = el("edit").disabled = el("send").disabled = true;
    el("send").textContent = "Enviando…";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(endpoint, {
        method:"POST", credentials:"omit", cache:"no-store", redirect:"error", referrerPolicy:"no-referrer",
        headers:{"content-type":"application/json"}, signal:controller.signal,
        body:JSON.stringify({token, action, ...(action === "submit" ? {address:pendingAddress} : {})})
      });
      if ([404, 410].includes(response.status)) return finish(false);
      if (response.status === 409) return finish("used");
      const result = await response.json();
      if (action === "submit" && [400, 422].includes(response.status)) {
        rejected = {address:pendingAddress, errors:result.fieldErrors || {}};
        edit();
        if (refresh(true)) {
          el("problems").textContent = result.error || "Revisa los datos de envío.";
          el("problems").scrollIntoView({block:"center"});
        }
        return;
      }
      if (!response.ok) throw new Error();
      if (result.status === "submitted") return finish(action === "submit" || pendingAddress ? true : "used");
      if (result.status !== "pending" || action !== "status") throw new Error();
      show(pendingAddress ? review : form);
    } catch {
      // Never repeat a submission automatically if its acknowledgement was lost.
      const verify = Boolean(pendingAddress);
      inform(verify ? "Falta confirmar la recepción" : "No pudimos abrir tu enlace",
        verify ? "Verifica si Bormex recibió tus datos antes de volver a enviarlos." : "Revisa tu conexión e inténtalo de nuevo.",
        () => request("status"));
      el("retry").textContent = verify ? "Verificar recepción" : "Reintentar";
    } finally {
      clearTimeout(timer);
      busy = false;
      el("retry").disabled = el("edit").disabled = el("send").disabled = false;
      el("send").textContent = "Confirmar y enviar";
    }
  }

  el("send").addEventListener("click", () => request("submit"));
  if (/^[a-f0-9]{64}$/.test(token)) request("status");
  else finish(false);
}

if (typeof document !== "undefined") start();
