const paymentReviews = (() => {
  const publicKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRuYWplbGJ5emtyaWZ1a2Znbnh2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0MTQ1ODQsImV4cCI6MjA5MDk5MDU4NH0.uVdTA_AUvI_9B6l3YLcBn0CLNxSb0heCyoUK5VRRzI4";
  const endpoint = "https://tnajelbyzkrifukfgnxv.supabase.co/functions/v1/bormex-confirmaciones";
  const $ = id => document.getElementById(id);
  const gate = $("reviewGate"), workspace = $("reviewWorkspace"), form = $("reviewUpload");
  const message = text => { $("reviewMessage").textContent = text; };
  const labels = {sale:["venta","Ventas"],supplement:["complemento de pago","Complementos de pago"]};
  let key = sessionStorage.getItem("bormex-review-key") || "", role = "";
  let kind = "sale", status = "pending", next = null, version = 0, previewUrl = "";
  let requestId = "", uploading = false, epoch = 0;
  async function request(path, options = {}) {
    const session = epoch;
    const r = await fetch(endpoint + path, {...options,cache:"no-store",headers:{
      authorization:"Bearer "+publicKey, apikey:publicKey, "x-review-key":key
    }});
    if (session !== epoch) throw new Error("El acceso ha cambiado.");
    if (!r.ok) {
      const data = await r.json().catch(()=>({}));
      if (r.status === 401) lock();
      throw new Error(data.error || "No se pudo completar la operación.");
    }
    return r;
  }
  function closePreview() {
    $("reviewDialog").close();
    $("reviewPreview").replaceChildren();
    $("reviewDownload").removeAttribute("href");
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
  }
  function lock() {
    epoch++; version++; role = ""; key = ""; requestId = ""; next = null;
    sessionStorage.removeItem("bormex-review-key");
    closePreview(); form.reset(); $("reviewUnlock").reset();
    $("reviewList").replaceChildren(); workspace.hidden = true; gate.hidden = false;
    message("");
  }
  async function open() {
    if (!key) return;
    const session = epoch;
    try {
      const result = await (await request("/session")).json();
      if (session !== epoch) return;
      role = result.role;
      sessionStorage.setItem("bormex-review-key",key);
      gate.hidden = true; workspace.hidden = false; $("reviewUnlock").reset();
      await list();
    } catch (e) { message(e.message); }
  }
  $("reviewUnlock").onsubmit = async e => {
    e.preventDefault(); key = e.target.elements.key.value.trim(); await open();
  };
  $("reviewLock").onclick = lock;
  function syncFilters() {
    document.querySelectorAll("#reviewsView [data-kind]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.kind===kind)));
    document.querySelectorAll("#reviewsView [data-status]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.status===status)));
    $("reviewUploadTitle").textContent = "Cargar "+labels[kind][0];
    $("reviewListTitle").textContent = labels[kind][1];
    const supplement = kind === "supplement";
    $("saleReviewFilters").hidden = supplement;
    $("supplementReviewFilters").hidden = !supplement;
    if (supplement) $("reviewPaymentFilter").value = status;
    document.querySelector('#reviewsView [data-status="confirmed"]').textContent = "Confirmadas";
  }
  workspace.querySelectorAll("[data-kind],[data-status]").forEach(b=>b.onclick=()=>{
    if (uploading) return;
    if (b.dataset.kind && kind !== b.dataset.kind) {
      kind = b.dataset.kind;
      status = kind === "supplement" ? "all" : "pending";
      $("reviewExcelFilter").value = "all";
      form.reset(); requestId = "";
    }
    if (b.dataset.status) status=b.dataset.status;
    message(""); list();
  });
  $("reviewPaymentFilter").onchange = e => { status = e.target.value; message(""); list(); };
  $("reviewExcelFilter").onchange = () => { message(""); list(); };
  function button(label, action) {
    const b=document.createElement("button"); b.type="button"; b.className="secondary-button"; b.textContent=label;
    b.onclick=async()=>{b.disabled=true; try { await action(); } catch(e){message(e.message);} finally{b.disabled=false;}};
    return b;
  }
  async function preview(row,slot) {
    const session=epoch;
    const blob=await (await request("/records/"+row.id+"/"+slot)).blob();
    if (session!==epoch || document.body.dataset.view!=="reviews") return;
    closePreview(); previewUrl=URL.createObjectURL(blob);
    const name=row[slot+"_name"], area=$("reviewPreview");
    $("reviewFilename").textContent=name; $("reviewDownload").download=name; $("reviewDownload").href=previewUrl;
    if (blob.type==="application/pdf") {
      const frame=document.createElement("iframe");frame.title=name;frame.src=previewUrl;area.append(frame);
    } else if (/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(blob.type)) {
      const img=new Image();img.alt=name;img.src=previewUrl;area.append(img);
    } else area.textContent="Descarga este archivo para revisarlo.";
    $("reviewDialog").showModal();
  }
  $("reviewClose").onclick=closePreview;
  $("reviewDialog").oncancel=e=>{e.preventDefault();closePreview();};
  const date=s=>new Date(s).toLocaleString("es-MX",{dateStyle:"medium",timeStyle:"short"});
  function renderRow(row) {
    const el=document.createElement("article");el.className="review-row";
    const info=document.createElement("div"), title=document.createElement("strong"), detail=document.createElement("small");
    title.textContent="#"+row.sequence_no+" · "+row.note_name;
    detail.textContent=(row.confirmed_at?"Confirmación · "+date(row.confirmed_at):"Pendiente · "+date(row.created_at))+" · "+row.proof_name;
    const supplement = row.kind === "supplement";
    if (supplement) detail.textContent = date(row.created_at)+" · "+row.proof_name;
    info.append(title,detail);el.append(info);
    if (supplement) {
      const marks = document.createElement("div");
      marks.className = "supplement-marks";
      for (const [stamp, done, pending] of [
        [row.confirmed_at, "Pago recibido", "Pago por confirmar"],
        [row.excel_recorded_at, "Cargado al Excel", "Pendiente de cargar al Excel"]
      ]) {
        const mark = document.createElement("span");
        mark.className = stamp ? "review-mark done" : "review-mark";
        mark.textContent = stamp ? done+" · "+date(stamp) : pending;
        marks.append(mark);
      }
      info.append(marks);
    }
    if (role==="reviewer") {
      const actions=document.createElement("div");actions.className="review-row-actions";
      actions.append(button("Ver nota",()=>preview(row,"note")),button("Ver comprobante",()=>preview(row,"proof")));
      const saveMark = async (action, text) => {
        await request("/records/"+row.id+"/"+action,{method:"POST"});
        await list(); message(text+" · Registro #"+row.sequence_no);
      };
      if (!row.confirmed_at) {
        const label = supplement ? "Confirmar pago recibido" : "Confirmar venta";
        actions.append(button(label, () => saveMark("confirm", supplement ? "Pago recibido" : "Venta confirmada")));
      }
      if (supplement && !row.excel_recorded_at) {
        actions.append(button("Marcar cargado al Excel", () => saveMark("record-excel", "Carga al Excel confirmada")));
      }
      el.append(actions);
    }
    return el;
  }
  async function list(more=false) {
    syncFilters();
    $("reviewListPanel").hidden = role === "upload_only";
    if (role === "upload_only") {
      $("reviewList").replaceChildren();
      return;
    }
    const v=++version, area=$("reviewList");
    $("reviewMore").hidden=true;
    if (!more) {next=null;area.textContent="Cargando…";}
    try {
      const filters = new URLSearchParams({kind,status});
      if (kind === "supplement") filters.set("excel", $("reviewExcelFilter").value);
      if (more) filters.set("before", next);
      const data = await (await request("/records?"+filters)).json();
      if (v!==version) return;
      if (!more) area.replaceChildren();
      for (const row of data.items) area.append(renderRow(row));
      if (!area.childNodes.length) area.textContent="Sin registros en esta lista.";
      next=data.next;$("reviewMore").hidden=!next;
    } catch(e) { if(v===version){if(!more)area.textContent="";$("reviewMore").hidden=!next;message(e.message);} }
  }
  $("reviewRefresh").onclick=()=>list();$("reviewMore").onclick=()=>list(true);
  const attachments = Array.from(form.querySelectorAll(".review-attachment"));
  function updateThumbnail(slot, file) {
    const image = slot.querySelector("img");
    if (image.src) URL.revokeObjectURL(image.src);
    image.removeAttribute("src");
    image.hidden = !file?.type.startsWith("image/");
    if (!image.hidden) image.src = URL.createObjectURL(file);
  }
  form.addEventListener("reset", () => {
    attachments.forEach(slot => updateThumbnail(slot, null));
  });
  form.addEventListener("change", event => {
    const slot = event.target.closest(".review-attachment");
    if (!slot) return;
    requestId = "";
    updateThumbnail(slot, event.target.files[0]);
  });
  document.addEventListener("paste", event => {
    if (uploading || !role || workspace.hidden || document.body.dataset.view !== "reviews" ||
        $("reviewDialog").open || $("authGate")) return;
    const clipboard = event.clipboardData;
    const item = Array.from(clipboard?.items || []).find(i => i.kind === "file" && i.type.startsWith("image/"));
    const image = item?.getAsFile() || Array.from(clipboard?.files || []).find(f => f.type.startsWith("image/"));
    if (!image) return;
    event.preventDefault();
    const slot = event.target.closest?.(".review-attachment") ||
      attachments.find(group => !group.querySelector("input").files.length);
    if (!slot) {
      message("Selecciona la nota o el comprobante para reemplazar su imagen.");
      return;
    }
    if (!image.size || image.size > 16777216) {
      message("La imagen debe pesar hasta 16 MB.");
      return;
    }
    const input = slot.querySelector("input");
    const transfer = new DataTransfer();
    transfer.items.add(image);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", {bubbles:true}));
    message(input.name === "note" ? "Imagen pegada en la nota." : "Imagen pegada en el comprobante.");
  });
  form.onsubmit=async e=>{
    e.preventDefault(); if(uploading)return;
    const data=new FormData(form);
    if (["note","proof"].some(k=>!data.get(k)?.size || data.get(k).size>16777216)) {message("Adjunta dos archivos de hasta 16 MB cada uno.");return;}
    uploading=true;requestId ||= crypto.randomUUID();
    data.set("id",requestId);data.set("kind",kind);
    Array.from(form.elements).forEach(el=>el.disabled=true);
    message("Subiendo archivos…");
    try {
      const row=await (await request("/records",{method:"POST",body:data})).json();
      form.reset();requestId="";
      status = kind === "supplement" ? "all" : row.confirmed_at ? "confirmed" : "pending";
      $("reviewExcelFilter").value = "all";
      await list();message("Registro #"+row.sequence_no+" guardado.");
    } catch(e) {message(e.message);}
    finally {uploading=false;Array.from(form.elements).forEach(el=>el.disabled=false);}
  };
  return {open,lock};
})();
