// GeoNames MX (CC BY 4.0). See postal/FUENTE.txt. Only the two-digit
// prefix goes to this site's static host. Never include a chat or form key.
window.BormexPostal = (() => {
  const cache = new Map();
  const unavailable = () => new Error("No se pudieron consultar las colonias. Puedes escribir el domicilio.");
  async function load(prefix) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    try {
      const response = await fetch("postal/" + prefix + ".json", {
        mode:"same-origin", redirect:"error", credentials:"omit", referrerPolicy:"no-referrer",
        signal:controller.signal
      });
      if (!response.ok) throw unavailable();
      const index = await response.json();
      if (!index || typeof index !== "object" || Array.isArray(index)) throw unavailable();
      return index;
    } catch {
      throw unavailable();
    } finally {
      clearTimeout(timer);
    }
  }
  async function lookup(value) {
    const cp = typeof value === "string" ? value.trim() : "";
    if (!/^(?!00)\d{5}$/.test(cp)) return [];
    const prefix = cp.slice(0,2);
    if (!cache.has(prefix)) {
      cache.set(prefix, load(prefix).catch(error => {
        cache.delete(prefix);
        throw error;
      }));
    }
    const index = await cache.get(prefix);
    if (!Object.hasOwn(index,cp)) return [];
    const row = index[cp];
    if (!Array.isArray(row) || row.length < 3 ||
        row.some(s => typeof s !== "string" || !s.trim() || s.length > 80 || /[\x00-\x1f\x7f<>]/.test(s))) {
      cache.delete(prefix);
      throw unavailable();
    }
    const [state,city,...colonies] = row;
    return colonies.map(colony => ({colony,city,state}));
  }
  return {lookup};
})();
