// Convert a description into a catalog code without treating a partial
// match (for example "pin" inside "pintura") as a product classification.
window.BormexShippingCatalog = (() => {
  const keys = {consignment:"consignmentNote",package:"packageType"};
  const normalize = text => String(text).normalize("NFD").replace(/[\u0300-\u036f]/g,"")
    .toLowerCase().replace(/\s+/g," ").trim();
  const explicitCode = (kind,text) => (kind === "consignment" ? /^\d{8}$/ : /^\d[A-Z][A-Z0-9]{0,8}$/i)
    .test(text) ? text.toUpperCase() : "";
  const gift = /^(?:llaveros?|im[aá]n(?:es)?|pin(?:es)?)(?:\s|$)/;
  const souvenir = name => normalize(name) === "recuerdos (souvenirs)";
  const plural = word => /[aeiou]$/.test(word) ? word+"s" : word+"es";
  function exact(item,query) {
    const name = normalize(item.name), q = normalize(query);
    if (item.code === query.toUpperCase() || name === q) return true;
    if (souvenir(name) && /^(souvenirs?|recuerdos?)$/.test(q)) return true;
    return /^[a-z]{4,}$/.test(q) && (plural(q) === name || plural(name) === q);
  }

  function matches(kind,query,rows) {
    const seen = new Set();
    const items = [];
    const q = normalize(query);
    for (const row of rows) {
      const code = String(row?.code || "").trim().toUpperCase();
      const name = String(row?.name || "").trim();
      if (!name || seen.has(code) || !(kind==="consignment" ? /^\d{8}$/ : /^[A-Z0-9]{1,10}$/).test(code)) continue;
      seen.add(code);
      const words = normalize(name).split(/[^a-z0-9]+/);
      if (kind === "consignment" && /^(pin(es)?|iman(es)?|llaveros?)$/.test(q) && !souvenir(name) &&
          !words.some(word => word === q || plural(word) === q || plural(q) === word)) continue;
      items.push({code,name});
    }
    const preferred = items.filter(item => exact(item,query));
    const rest = items.filter(item => !preferred.includes(item));
    return {items:[...preferred,...rest],selected:preferred.length===1 ? preferred[0] : null};
  }

  // Use the authenticated CRM endpoint. Cache only inside the open dialog.
  function source(api) {
    const cache = new Map();
    const names = new Map([["package|4G","Caja de cartón"]]);
    async function rows(kind,query) {
      const key = kind+"|"+normalize(query);
      if (cache.has(key)) return cache.get(key);
      const data = await api("catalog",{kind,query});
      if (!Array.isArray(data?.items)) throw new Error("No se pudo leer el catálogo.");
      if (cache.size >= 40) cache.delete(cache.keys().next().value);
      cache.set(key,data.items);
      return data.items;
    }
    async function find(kind,query,active) {
      const q = normalize(query);
      const term = kind==="consignment" && q==="pin" ? "pines" : query;
      const list = await rows(kind,term);
      const direct = matches(kind,query,list);
      if (!active() || kind!=="consignment" || direct.selected || !gift.test(q)) return direct;
      // Bormex also sells these articles as souvenirs. Present that description
      // only as a separate, explicit option. Never infer it from the item.
      let related;
      try { related = (await rows(kind,"souvenirs")).filter(r => souvenir(r.name)); }
      catch { return direct; }
      return {...matches(kind,query,[...related,...list]),selected:null};
    }
    async function search(kind,query,active=()=>true) {
      const result = await find(kind,query,active);
      if (active()) for (const item of result.items) names.set(kind+"|"+item.code,item.name);
      return result;
    }
    search.description = async (kind,code,active) => {
      const name = names.get(kind+"|"+code);
      if (name) return name;
      const result = await search(kind,code,active);
      return result.items.find(row=>row.code===code)?.name;
    };
    return search;
  }

  function markup(kind,esc) {
    const product = kind === "consignment";
    const id = "ship-"+kind;
    const label = product ? "Producto que envías" : "Tipo de empaque";
    const hint = product ? "Ej. souvenirs, gorras o llaveros" : "Ej. caja de cartón";
    const buttons = product ? ["Souvenirs","Llaveros","Imanes","Pines","Gorras"] : ["Caja de cartón","Bolsa","Caja de madera"];
    return '<div class="ship-span-2 ship-catalog" data-catalog="'+kind+'">'+
      '<label for="'+id+'">'+label+'</label>'+
      '<div class="ship-search"><input id="'+id+'" name="parcel.'+keys[kind]+'" placeholder="'+hint+'" '+
      'autocomplete="off" autocapitalize="none" spellcheck="false" required maxlength="120" enterkeyhint="search" '+
      'aria-describedby="'+id+'-hint" aria-controls="'+id+'-results">'+
      '<button type="button" data-ship="lookup" aria-label="Buscar '+(product?"clave SAT":"empaque")+'">Buscar</button></div>'+
      '<div id="'+id+'-hint" class="ship-hint" aria-live="polite"></div>'+
      '<div id="'+id+'-results" data-catalog-results class="ship-options"></div>'+
      '<div class="ship-shortcuts">'+buttons.map(text=>'<button type="button" data-ship="quick">'+esc(text)+'</button>').join("")+'</div>'+
      '</div>';
  }

  function bind(root,{search,valid,dirty,esc,initial,pending,enabled}) {
    const kind = root.dataset.catalog;
    const product = kind === "consignment";
    const label = product ? "Clave SAT" : "Empaque";
    const field = root.querySelector("input");
    const hint = root.querySelector(".ship-hint");
    const results = root.querySelector("[data-catalog-results]");
    const shortcuts = root.querySelector(".ship-shortcuts");
    let job=0, timer, choices=[], selection, typed="", alternatives=[];
    const current = () => root.isConnected && valid();
    function reveal(target) {
      // Keep results above the fixed footer. A late answer in another field
      // must not move the operator away from where they are typing.
      if (root.contains(document.activeElement)) target.scrollIntoView({block:"nearest"});
    }
    function clear() {
      ++job;
      clearTimeout(timer);
      choices=[];
      alternatives=[];
      selection=null;
      results.replaceChildren();
      field.setCustomValidity("");
      shortcuts.hidden=false;
      hint.textContent = product ? "Escribe el producto para buscar su clave SAT." : "Busca el empaque por nombre.";
    }
    function select(item,fill=false,manual=false) {
      clear();
      selection = item;
      if (fill) field.value = item.name || item.code;
      typed = field.value.trim();
      shortcuts.hidden=true;
      hint.innerHTML = '<div class="ship-selected"><span>'+label+' <strong data-selected-code>'+esc(item.code)+'</strong>'+
        (item.name ? " · "+esc(item.name) : manual ? " · Captura manual" : "")+'</span>'+
        '<button type="button" data-ship="replace">Cambiar</button></div>';
    }
    function show(data) {
      if (data.selected) {
        select(data.selected);
        if (data.items.length>1) {
          alternatives=data.items;
          hint.insertAdjacentHTML("beforeend",'<button type="button" data-ship="alternatives" class="ship-text">Ver las '+alternatives.length+' opciones</button>');
        }
        reveal(hint);
        return;
      }
      choices = data.items;
      if (!choices.length) {
        hint.textContent = "Sin coincidencias. Prueba con otra palabra o una descripción más corta.";
        reveal(hint);
        return;
      }
      const related = product && gift.test(normalize(field.value)) && choices.some(x=>souvenir(x.name));
      hint.textContent = related ? "Elige según el contenido. Usa «Recuerdos» solo si son souvenirs." :
        "Elige la descripción que corresponda.";
      results.innerHTML = choices.map((item,i) =>
        '<button type="button" data-ship="choose" data-i="'+i+'"><span>'+esc(item.name)+'</span><b>'+esc(item.code)+'</b></button>'
      ).join("");
      reveal(results);
    }
    function lookup(now=false) {
      const query = field.value.trim();
      clear();
      const code = explicitCode(kind,query);
      if (code) select({code,name:""},false,true);
      if (!query || !enabled || (!now && query.length<3 && !code) || (product && /^\d{1,7}$/.test(query))) return;
      const version=job;
      const active=()=>current() && job===version && field.value.trim()===query;
      async function find() {
        if (!active()) return;
        if (!code) hint.textContent = "Buscando en Skydropx…";
        try {
          const data = await search(kind,query,active);
          if (!active()) return;
          if (code && data.selected?.code!==code) return;
          show(data);
          if (data.selected) dirty();
        } catch {
          if (active() && !code) hint.textContent = "No se pudo consultar Skydropx. Pulsa Buscar para reintentar.";
        }
      }
      if (now) find();
      else timer=setTimeout(find,320);
    }
    function choose(button) {
      const item = choices[Number(button.dataset.i)];
      if (!item) return;
      select(item,true);
      dirty();
      root.querySelector("[data-ship=replace]").focus({preventScroll:true});
      reveal(hint);
    }
    root.addEventListener("click",e=>{
      const button=e.target.closest("button[data-ship]");
      if (!button || !current() || button.disabled) return;
      switch (button.dataset.ship) {
        case "lookup": field.focus(); lookup(true); break;
        case "choose": choose(button); break;
        case "alternatives": {
          const items=alternatives;
          clear();
          dirty();
          field.focus({preventScroll:true});
          show({items});
          break;
        }
        case "replace":
          clear(); field.value=""; dirty(); field.focus(); break;
        case "quick":
          button.focus({preventScroll:true});
          field.value=button.textContent;
          dirty(); lookup(true); break;
      }
    });
    field.addEventListener("input",e=>{
      if (e.isComposing) return clear();
      dirty();
      lookup();
    });
    root.addEventListener("keydown",e=>{
      if(e.isComposing || !current()) return;
      if(e.target===field && e.key==="Enter") {
        e.preventDefault();
        if(!e.repeat) lookup(true);
      } else if (e.key==="ArrowDown" || e.key==="ArrowUp") {
        const buttons=[...results.querySelectorAll("button")];
        const index=buttons.indexOf(e.target);
        if (!buttons.length || (index<0 && e.target!==field)) return;
        e.preventDefault();
        const next=index<0 ? (e.key==="ArrowDown" ? 0 : buttons.length-1) : index+(e.key==="ArrowDown"?1:-1);
        (buttons[next] || field).focus();
      } else if (e.key==="Escape" && choices.length) {
        e.preventDefault(); clear(); field.focus();
      }
    });
    clear();
    if (initial) {
      const name = !product && initial==="4G" ? "Caja de cartón" : "";
      select({code:initial,name},true);
      if (!name && enabled) {
        const version=job;
        const active=()=>current() && version===job;
        search.description(kind,initial,active).then(name=>{
          if(active() && name) select({code:initial,name},true);
        }).catch(()=>{});
      }
    } else if (pending) {
      field.value=pending;
      lookup();
    }
    return {
      code:()=>selection && typed===field.value.trim() ? selection.code : "",
      text:()=>field.value.trim(),
      check() {
        if (this.code()) return true;
        field.scrollIntoView({block:"center"});
        field.focus({preventScroll:true});
        if (field.value.trim() && !choices.length) lookup(true);
        return false;
      },
      dispose:()=>{++job; clearTimeout(timer);}
    };
  }

  return {keys,source,markup,bind,matches};
})();
