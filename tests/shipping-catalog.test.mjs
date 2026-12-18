import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const browser={};
runInNewContext(readFileSync(new URL("../shipping-catalog.js",import.meta.url),"utf8"),{window:browser});
const {matches,source,markup}=browser.BormexShippingCatalog;
const gift={name:"Recuerdos (souvenirs)",code:"49101602"};
const cap={name:"Gorras",code:"53102516"};
const sports={name:"Gorras deportivas",code:"49221510"};
const box={name:"Caja de cartón",code:"4G"};
const codes=r=>Array.from(r.items,x=>x.code);

test("A precise name, synonym or simple plural can select a single returned code",()=>{
  for(const q of ["Recuerdos","recuerdo","souvenirs","SOUVENIR","Recuerdos (souvenirs)","49101602"]) {
    assert.equal(matches("consignment",q,[gift]).selected?.code,gift.code);
  }
  for (const q of ["gorra","GORRAS"]) {
    const found=matches("consignment",q,[sports,cap]);
    assert.equal(found.selected.code,cap.code);
    assert.deepEqual(codes(found),[cap.code,sports.code]);
  }
  assert.equal(matches("package","caja DE carton",[box]).selected.code,"4G");
  assert.equal(matches("package","4g",[box]).selected.code,"4G");
});

test("Reject ambiguous codes, unsafe data and misleading substring matches",()=>{
  const malformed=[null,{}, {name:"Gorras",code:"123"}, {name:"",code:"76895000"}, {name:"Gorras",code:"1e000007"}];
  assert.deepEqual(codes(matches("consignment","gorra",malformed)),[]);
  assert.deepEqual(codes(matches("package","caja",[{code:"4?g",name:"caja"}])),[]);
  assert.equal(matches("consignment","gorra",[cap,{...cap,code:"10000000"}]).selected,null);
  assert.equal(matches("consignment","gorra",[sports]).selected,null);
  assert.equal(matches("consignment","gorr",[cap]).selected,null);
  assert.deepEqual(codes(matches("consignment","pin",[{code:"31211500",name:"Pinturas y tapa poros"}])),[]);
  assert.equal(matches("consignment","imán",[{name:"Imán de pesca",code:"20121721"}]).selected,null);
  assert.deepEqual(codes(matches("consignment","souvenir",[gift,gift])),[gift.code]);
  assert.deepEqual(codes(matches("consignment","prueba",[{code:"01234567",name:"Prueba"}])),["01234567"]);
});

test("Bormex product names can suggest souvenirs without silently assigning that classification",async()=>{
  const calls=[];
  const lookup=source(async(action,{kind,query})=>{
    assert.equal(action,"catalog");
    assert.equal(kind,"consignment");
    calls.push(query);
    return {items:query==="souvenirs"?[gift]:[]};
  });
  for(const q of ["llavero","Llaveros","pin","pines","Imán","imanes","imanes de refrigerador"]) {
    const found=await lookup("consignment",q);
    assert.deepEqual(codes(found),[gift.code]);
    assert.equal(found.selected,null);
  }
  assert.equal(calls.filter(q=>q==="souvenirs").length,1);
  assert.equal(calls.includes("pin"),false);
  assert.deepEqual(codes(await lookup("consignment","camisas")),[]);
  assert.equal((await lookup("consignment","Souvenirs")).selected.code,gift.code);
});

test("A real direct match wins. No search for a related term if the operator left the chat",async()=>{
  const calls=[];
  const lookup=source(async(action,{query})=>{
    calls.push(query);
    return {items:query==="llaveros"?[{name:"Llaveros",code:"10000000"}]:[]};
  });
  assert.equal((await lookup("consignment","llaveros")).selected.code,"10000000");
  await lookup("consignment","imanes",()=>false);
  assert.deepEqual(calls,["llaveros","imanes"]);
});

test("Network errors are retryable. Packaging queries have a separate cache",async()=>{
  let count=0;
  const lookup=source(async(action,{kind})=>{
    if(!count++)throw new Error("Catálogo no disponible");
    return {items:kind==="package"?[box]:[]};
  });
  await assert.rejects(lookup("package","caja"),/Catálogo/);
  assert.deepEqual(codes(await lookup("package","caja")),["4G"]);
  assert.deepEqual(codes(await lookup("consignment","caja")),[]);
  assert.equal(count,3);
});

test("Review shows the actual selected description and can resolve saved codes in a new session",async()=>{
  const queries=[];
  const api=async(_action,{query})=>{queries.push(query);return {items:[gift]};};
  const lookup=source(api);
  await lookup("consignment","souvenirs");
  assert.equal(await lookup.description("consignment",gift.code),gift.name);
  assert.equal(await lookup.description("package","4G"),box.name);
  assert.deepEqual(queries,["souvenirs"]);
  const restored=source(api);
  assert.equal(await restored.description("consignment",gift.code),gift.name);
  assert.equal(await restored.description("consignment","01234567"),undefined);
  assert.deepEqual(queries,["souvenirs",gift.code,"01234567"]);
});

test("Both fields accept text directly instead of a numeric-only prompt",()=>{
  for(const kind of ["package","consignment"]) {
    const html=markup(kind,value=>value);
    assert.doesNotMatch(html,/inputmode="numeric"|8 dígitos/);
    assert.match(html,/enterkeyhint="search"/);
    assert.match(html,/data-ship="quick"/);
  }
});
