const limits = {
  name: 30, phone: 10, email: 120, company: 60, postalCode: 5,
  colony: 80, city: 80, state: 80, street: 45, interior: 20, reference: 40
};

export function validateAddress(values) {
  const address = {}, errors = {};
  for (const [field, max] of Object.entries(limits)) {
    let value = String(values[field] ?? "").trim();
    if (field === "phone") {
      value = value.replace(/[\s().-]/g, "").replace(/^\+?521?(?=\d{10}$)/, "");
    }
    address[field] = value;
    if (!value && !["company", "interior"].includes(field)) errors[field] = "Completa este campo.";
    else if (/[\x00-\x1f\x7f]/.test(value)) errors[field] = "Revisa los caracteres de este campo.";
    else if (field === "phone" && !/^\d{10}$/.test(value)) errors[field] = "Escribe un teléfono de 10 dígitos.";
    else if (field === "postalCode" && !/^\d{5}$/.test(value)) errors[field] = "El código postal debe tener 5 dígitos.";
    else if (value.length > max) errors[field] = "Usa un máximo de " + max + " caracteres.";
    else if (field === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) errors[field] = "Escribe un correo válido.";
    else if (["street", "name"].includes(field) && !/\p{L}/u.test(value)) errors[field] = "Incluye el nombre con letras.";
  }
  if (address.interior && !errors.street && !errors.interior && (address.street + " Int. " + address.interior).length > 45) {
    errors.interior = "Abrevia la calle o el interior. Juntos admiten 39 caracteres, más la abreviatura «Int.».";
  }
  return { address, errors };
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
    pendingAddress = null;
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
    error.id = key + "Error";
    const input = el(key);
    input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), error.id].filter(Boolean).join(" "));
    input.closest(".fields > div").append(error);
  }
  colonies.setAttribute("aria-describedby", "colonyError");

  function fieldError(key, error) {
    el(key + "Error").textContent = error || "";
    const control = key === "colony" && !colonies.hidden ? colonies : el(key);
    control.setAttribute("aria-invalid", String(Boolean(error)));
    return control;
  }

  function validate() {
    return validateAddress(Object.fromEntries(fields.map(key => [key, el(key).value])));
  }

  function mode(select) {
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
        fieldError(key, "");
      }
    }
  }

  function choose() {
    if (colonies.value === "") {
      el("colony").value = "";
    } else {
      applyPlace(places[Number(colonies.value)], true);
    }
  }
  colonies.addEventListener("change", choose);
  el("switchColony").addEventListener("click", () => {
    mode(colonies.hidden);
    if (colonies.hidden) {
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
    el("postalHint").textContent = defaultHint;
    if (!/^\d{5}$/.test(cp)) return;
    el("postalHint").textContent = "Buscando colonias…";
    let options;
    try { options = await window.BormexPostal.lookup(cp); }
    catch { options = []; }
    if (id !== lookupId || cp !== el("postalCode").value.trim() || form.hidden) return;
    if (!options.length) {
      el("postalHint").textContent = "No encontramos colonias. Verifica el código postal o escribe los datos a mano.";
      return;
    }
    places = options;
    if (places.length === 1) {
      applyPlace(places[0]);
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
    el("postalHint").textContent = "Hay varias colonias para este código postal. Verifica la tuya.";
  }

  el("postalCode").addEventListener("input", lookup);
  el("postalCode").addEventListener("change", lookup);
  form.addEventListener("input", e => {
    el("problems").textContent = "";
    const key = e.target.id;
    if (!fields.includes(key)) return;
    const { errors } = validate();
    if (el(key).getAttribute("aria-invalid") === "true" || el(key).value.trim().length > limits[key]) fieldError(key, errors[key]);
    if (["street", "interior"].includes(key)) fieldError("interior", errors.interior);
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
    const { address, errors } = validate();
    let first;
    for (const key of fields) {
      const control = fieldError(key, errors[key]);
      if (errors[key] && !first) first = control;
    }
    if (first) {
      el("problems").textContent = "Revisa los campos marcados para continuar.";
      first.focus();
      return;
    }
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
      if (action === "submit" && response.status === 400) {
        edit();
        el("problems").textContent = result.error || "Revisa los datos de envío.";
        el("problems").scrollIntoView({block:"center"});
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
