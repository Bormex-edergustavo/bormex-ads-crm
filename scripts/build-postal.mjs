// Build manually from the *GeoNames* MX.txt, not the restricted SEPOMEX export.
//   curl -fsSL https://download.geonames.org/export/zip/MX.zip -o /tmp/MX.zip
//   unzip -p /tmp/MX.zip MX.txt | node scripts/build-postal.mjs
// Review changes, then run the postal tests and rebuild the static site.
import {readFileSync, mkdirSync, writeFileSync} from "node:fs";
import {createHash} from "node:crypto";

const source = readFileSync(process.argv[2] || 0);
const hash = createHash("sha256").update(source).digest("hex");
const rows = new TextDecoder("utf-8", {fatal:true}).decode(source).trimEnd().split(/\r?\n/);
const byCode = new Map();
const states = new Set();
const clean = text => text?.normalize("NFC").trim().replace(/\s+/g," ");

for (const [i, line] of rows.entries()) {
  // GeoNames admin name 2 gives the municipio/alcaldía, not the locality.
  const [country,cp,place,region,,municipio] = line.split("\t");
  const state = clean(region) === "Distrito Federal" ? "Ciudad de México" : clean(region);
  const city = clean(municipio), colony = clean(place);
  if (country !== "MX" || !/^(?!00)\d{5}$/.test(cp) ||
      [state,city,colony].some(value => !value || value.length>80 || /[\x00-\x1f\x7f<>]/.test(value))) {
    throw new Error(`Invalid address at source line ${i+1}`);
  }
  states.add(state);
  if (!byCode.has(cp)) byCode.set(cp,{state,city,colonies:new Set()});
  const entry = byCode.get(cp);
  if (entry.state !== state || entry.city !== city) throw new Error(`Multiple municipalities for ${cp}. Review before updating.`);
  entry.colonies.add(colony);
}
if (states.size !== 32 || byCode.size < 30000 || rows.length < 130000) throw new Error("Incomplete Mexican postal data");

// Each prefix has a tiny standalone index. Keep codes as strings to retain leading zeros.
const parts = Array.from({length:100}, () => []);
const collator = new Intl.Collator("es-MX", {numeric:true});
let count = 0;
for (const cp of [...byCode.keys()].sort()) {
  const {state,city,colonies} = byCode.get(cp);
  const values = [state,city,...[...colonies].sort(collator.compare)];
  parts[Number(cp.slice(0,2))].push(`"${cp}":${JSON.stringify(values)}`);
  count += colonies.size;
}
const dir = new URL("../postal/",import.meta.url);
mkdirSync(dir,{recursive:true});
for (let i=1;i<=99;i++) {
  const prefix = String(i).padStart(2,"0");
  writeFileSync(new URL(prefix + ".json",dir),"{\n"+parts[i].join(",\n")+"\n}\n");
}
const credit = `Códigos postales de México

Datos de GeoNames, https://www.geonames.org/
Descarga original https://download.geonames.org/export/zip/MX.zip
Licencia Creative Commons Atribución 4.0 Internacional (CC BY 4.0)
https://creativecommons.org/licenses/by/4.0/

Bormex conservó el código postal, el asentamiento, el municipio o alcaldía y el estado.
Actualizó el nombre de Distrito Federal a Ciudad de México, normalizó el texto,
ordenó las opciones y agrupó los datos por código postal.

Se incluyen ${byCode.size} códigos postales y ${count} asentamientos en las 32 entidades.
Estas sugerencias pueden estar incompletas o desactualizadas. Verifica la dirección antes de enviarla.
SHA-256 de MX.txt  ${hash}
`;
writeFileSync(new URL("FUENTE.txt",dir),credit);
console.log({codes:byCode.size,settlements:count,states:states.size,hash});
