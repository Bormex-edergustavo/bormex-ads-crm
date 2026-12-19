import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source = readFileSync(new URL("../shipping-postal.js",import.meta.url),"utf8");
const read = path => readFileSync(new URL("../" + path,import.meta.url),"utf8");
const local = path => new Response(read(path));
function setup(fetch = local) {
  const window = {};
  runInNewContext(source,{window,fetch,AbortController,setTimeout,clearTimeout});
  return cp => window.BormexPostal.lookup(cp).then(result=>structuredClone(result));
}

test("El índice conserva cero inicial, acentos, municipio y estado en las 32 entidades",async()=>{
  const lookup = setup();
  assert.deepEqual(await lookup("06000"),[{colony:"Centro (Área 1)",city:"Cuauhtémoc",state:"Ciudad de México"}]);
  assert.deepEqual(await lookup("01000"),[{colony:"San Ángel",city:"Álvaro Obregón",state:"Ciudad de México"}]);
  assert.deepEqual(await lookup(" 64000 "),["La Finca","Monterrey Centro"].map(colony=>({colony,city:"Monterrey",state:"Nuevo León"})));
  assert.ok((await lookup("85203")).length>200);
  assert.deepEqual(await lookup("17111"),[]);
  const states = new Set();
  let codes = 0, settlements = 0;
  for (let n=1;n<=99;n++) {
    const prefix = String(n).padStart(2,"0");
    const data = JSON.parse(read("postal/"+prefix+".json"));
    for (const [cp,values] of Object.entries(data)) {
      assert.match(cp,/^\d{5}$/);
      assert.equal(cp.slice(0,2),prefix);
      const [state,city,...colonies] = values;
      assert.ok(values.length>=3 && values.every(s=>typeof s==="string" && s.length<=80 && s.trim() && !/[<>\uFFFD]/.test(s)));
      assert.equal(colonies.length,new Set(colonies).size);
      assert.ok(city);
      states.add(state);
      codes++;
      settlements+=colonies.length;
    }
  }
  assert.equal(states.size,32);
  assert.ok(codes>=30000 && settlements>=130000);
  const notice = read("postal/FUENTE.txt");
  assert.match(notice,/GeoNames/);
  assert.match(notice,/CC BY 4\.0/);
  assert.ok(notice.includes(String(codes)) && notice.includes(String(settlements)));
});

test("No se envían el CP completo ni datos del formulario, y dos solicitudes simultáneas comparten la descarga",async()=>{
  const requests = [];
  const lookup = setup((path,options) => {
    requests.push({path,options});
    return local(path);
  });
  for (const invalid of ["","00000","0645","123456","06-00","06a00","../00",null,undefined,6000]) {
    assert.deepEqual(await lookup(invalid),[]);
  }
  assert.equal(requests.length,0);
  const [first,second] = await Promise.all([lookup("01000"),lookup("01010")]);
  first[0].city="Otro municipio";
  assert.equal(second[0].colony,"Los Alpes");
  assert.equal((await lookup("01000"))[0].city,"Álvaro Obregón");
  assert.equal(requests.length,1);
  const [{path,options}] = requests;
  assert.equal(path,"postal/01.json");
  assert.equal(options.credentials,"omit");
  assert.equal(options.referrerPolicy,"no-referrer");
  assert.equal(options.redirect,"error");
  assert.equal(options.mode,"same-origin");
  assert.equal(options.body,undefined);
});

test("Una falla de red o un archivo corrupto no bloquean reintentos ni inyectan texto",async()=>{
  let n = 0;
  const lookup = setup(path=>{
    n++;
    if (n === 1) throw Error("network failure");
    if (n === 2) return new Response("error",{status:503});
    if (n === 3) return new Response("bad json");
    if (n === 4) return Response.json({"06000":["Ciudad de México","Cuauhtémoc","<img src=x>"]});
    return local(path);
  });
  for (let i=0;i<4;i++) await assert.rejects(lookup("06000"),/Puedes escribir el domicilio/);
  assert.equal((await lookup("06000"))[0].city,"Cuauhtémoc");
  assert.equal(n,5);
});
