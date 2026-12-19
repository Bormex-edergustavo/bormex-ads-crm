// The source text stays intact for review. Suggestions are derived locally
// from one inbound message at a time, never from the surrounding conversation.
window.BormexShippingAddress = (() => {
  const dates = new Intl.DateTimeFormat("es-MX", {
    day:"numeric", month:"short", year:"numeric", hour:"2-digit", minute:"2-digit", hourCycle:"h23"
  });
  const normalize = s => s.normalize("NFD").replace(/[\u0300-\u036f.]/g,"").toLowerCase()
    .replace(/[^a-z0-9]+/g," ").trim();
  const aliases = new Map();
  for (const [key,names] of Object.entries({
    name:["nombre", "nombre completo", "nombre del destinatario", "nombre de quien recibe", "nombre de la persona que recibe", "destinatario", "quien recibe", "recibe", "a nombre de"],
    company:["empresa", "negocio", "nombre de la empresa", "nombre del negocio", "razon social"],
    interior:["numero interior", "num interior", "interior", "no interior", "depto", "departamento", "int"],
    street:["calle", "calle y numero", "calle y numero exterior", "calle y numero exterior e interior", "calle y no", "calle y num", "calle y num exterior", "calle y", "calle numero", "direccion", "direccion completa", "direccion de entrega", "direccion de envio", "domicilio", "domicilio completo", "domicilio de entrega"],
    postalCode:["cp", "c p", "codigo postal", "cod postal", "cp codigo postal", "codigo postal cp"],
    colony:["col", "colonia", "barrio", "colonia o fraccionamiento", "fraccionamiento"],
    city:["ciudad", "municipio", "alcaldia", "delegacion", "municipio o alcaldia", "municipio alcaldia", "ciudad municipio", "municipio ciudad", "municipio o ciudad", "ciudad o municipio"],
    state:["estado", "edo", "entidad federativa"],
    phone:["tel", "telefono", "tel de contacto", "telefono de contacto", "telefono celular", "celular", "cel", "numero telefonico", "numero de telefono", "numero de contacto", "numero celular", "numero de celular", "num telefonico", "no telefonico", "whatsapp"],
    email:["email", "e mail", "correo", "correo electronico", "correo de contacto"],
    reference:["ref", "referencia", "referencias", "referencias de entrega", "referencia de entrega", "referencias para llegar", "referencia del domicilio", "referencias del domicilio", "referencias de domicilio", "referencias de la direccion", "entre calles"]
  })) {
    for (const name of names) aliases.set(name,key);
  }

  // Keep punctuation in values, including hyphens, colons and email underscores.
  const clean = text => text.trim().replace(/^[*\s]+|\*+$/g,"").trim();
  const phone = value => {
    if (!/^\+?[\d\s().-]+$/.test(value)) return "";
    const digits = value.replace(/\D/g,"").replace(/^521?(?=\d{10}$)/,"");
    return /^\d{10}$/.test(digits) ? digits : "";
  };
  const email = value => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>.]+$/.test(value);
  const district = /^(?:alcald[ií]a|delegaci[oó]n|municipio|mpio\.?|mun\.?)\s*(?::|-)?\s+(?:de\s+)?(.+)$/i;

  function labelled(line) {
    const pair = line.match(/^(.{1,60}?)(?::|：|\s+[-–—]\s+|\s*=\s*)(.*)$/u);
    if (pair) {
      const key = aliases.get(normalize(pair[1].replace(/^\d{1,2}[.\-)]+\s*/,"")));
      if (key) return [key,clean(pair[2])];
    }
    // Unlabelled messages are still visible. Infer only clearly marked lines.
    const cp = line.match(/^(?:c\.?\s*p\.?|c[oó]digo postal)\s*[-#]?\s*(\d{5})$/i);
    if (cp) return ["postalCode",cp[1]];
    const tel = line.match(/^(?:tel(?:[eé]fono)?|cel(?:ular)?|whatsapp)\.?\s+(.+)$/i);
    if (tel) return ["phone",tel[1]];
    const col = line.match(/^col(?:onia)?\.?\s+(.+)$/i);
    if (col) return ["colony",col[1]];
    const city = line.match(district);
    if (city) return ["city",city[1]];
    if (email(line)) return ["email",line];
    if (/^\+52/.test(line) && phone(line)) return ["phone",line];
    if (/^(?:calle|av\.?|avenida|blvd\.?|boulevard|privada|calzada|cerrada)\s+[^,]*\d[^,]*$/i.test(line)) {
      return ["street",line];
    }
  }

  function extract(text) {
    const fields = {};
    let conflict = false, incomplete = false, pending, previous;
    function put(key,value) {
      if (!value || (key !== "reference" &&
          (!/[\p{L}\d]/u.test(value) || /^(?:pendiente|no se|sin datos|por confirmar)$/.test(normalize(value))))) {
        incomplete = true;
        return;
      }
      if (fields[key] && fields[key] !== value) conflict = true;
      else fields[key] = value;
    }
    function assign(key,value) {
      if (key === "phone") return put(key,phone(value));
      if (key === "postalCode") return put(key,/^\d{5}$/.test(value) ? value : "");
      if (key === "email") return put(key,email(value) ? value : "");
      if (key === "name") {
        const parts = value.match(/^([^()]+?)\s*\(([^()]+)\)$/);
        if (parts && !phone(parts[2])) {
          put("name",parts[1].trim());
          put("company",parts[2].trim());
          return;
        }
      }
      if (key === "colony") {
        const parts = value.split(",").map(part => part.trim());
        const city = parts[1]?.match(district);
        if (city && parts.length <= 3) {
          put("colony",parts[0]);
          put("city",city[1]);
          if (parts[2]) put("state",parts[2].replace(/^estado\s*:\s*/i,""));
          return;
        }
      }
      put(key,value);
    }

    for (const raw of text.split(/\r\n?|\n|\u2028|\u2029/)) {
      const line = clean(raw.replace(/^[\s\u200b-\u200f•▪◦●·►‣–—-]+/u,""));
      if (!line) { previous = null; continue; }
      if (/^(?:(?:datos de(?:l)? )?(?:origen|remitente)|direccion de (?:origen|recoleccion))\b/.test(normalize(line))) {
        conflict = true;
      }
      const pair = labelled(line);
      if (pair) {
        const [key,value] = pair;
        pending = value ? null : key;
        previous = value ? key : null;
        if (value) assign(key,value);
      } else if (pending) {
        assign(pending,line);
        previous = pending;
        pending = null;
      } else if (previous === "reference" && fields.reference && !/^[^:]{1,45}:/.test(line)) {
        fields.reference += " " + line;
      } else {
        previous = null;
      }
    }
    // A repeated field with a different value can mean two destinations in
    // one message. Keep it readable, but never suggest a hybrid address.
    const correction = /\b(?:correccion|me equivoque|direccion incorrecta|otra direccion|no enviar|no envies|no es (?:ese|esa|mi)|cambio de (?:domicilio|direccion)|(?:cp|codigo postal|telefono) correcto|(?:domicilio|direccion) cambio)\b/.test(normalize(text));
    const strong = fields.phone || fields.email || fields.colony || fields.city || fields.state;
    return {
      fields:conflict ? {} : fields, correction,
      complete:!!(fields.street && fields.postalCode && strong && !conflict && !incomplete && !correction),
      related:!!(Object.keys(fields).length || conflict || incomplete || correction)
    };
  }

  function candidates(context) {
    if (!context?.conversationId || !Array.isArray(context.messages)) return [];
    const messages = context.messages.filter(m => m?.conversationId === context.conversationId &&
      m.direction === "inbound" && typeof m.text === "string" && m.text.trim() &&
      !m.deleted && !m.revoked && !m.hidden && m.status !== "deleted" &&
      !["revoke","reaction","deleted","system","protocol"].includes(m.type))
      .map(m => {
        const time = Date.parse(m.at);
        return {m,time:Number.isFinite(time) ? time : -Infinity,...extract(m.text)};
      }).sort((a,b) => b.time-a.time);
    // Do not silently choose an old address after a newer correction, or
    // when two messages with shipping details have the same timestamp.
    // A search result may belong to a disconnected slice of the thread.
    // Its fields can be chosen from the bubble, never applied automatically.
    const details = messages.filter(row => row.related);
    const choice = details[0]?.complete && !details[0].m.manualOnly && details[0].time !== details[1]?.time ? details[0] : null;
    return messages.map(row => ({
      id:row.m.id ?? "", at:row.m.at ?? "", text:row.m.text,
      when:Number.isFinite(row.time) ? dates.format(row.time) : "",
      fields:row.fields, auto:row === choice, correction:row.correction && !row.m.manualOnly
    }));
  }

  return {candidates};
})();
