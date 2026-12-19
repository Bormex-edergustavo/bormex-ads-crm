import test from "node:test";
import assert from "node:assert/strict";
import {validateAddress} from "../envio.js";

const data = {
  name: "Ana García", phone: "5500000001", email: "prueba@example.test",
  postalCode: "06000", colony: "Centro", city: "Cuauhtémoc", state: "Ciudad de México",
  street: "Calle de ejemplo S/N", reference: "Portón verde"
};

test("The customer can omit company and interior only", () => {
  const result = validateAddress({...data, conversationId:"not-allowed", amount:10});
  assert.deepEqual(result.errors, {});
  assert.deepEqual(result.address, {...data, company:"", interior:""});
  for (const field of Object.keys(data)) {
    for (const value of [undefined, null, "   "]) {
      assert.deepEqual(Object.keys(validateAddress({...data, [field]:value}).errors), [field]);
    }
  }
});

test("Normalizes copied Mexican numbers, preserves the leading postal zero and rejects malformed fields", () => {
  for (const phone of ["(55) 0000-0001", "+52 55 0000 0001", "+5215500000001", "525500000001"]) {
    const {address,errors} = validateAddress({...data,phone,postalCode:" 06000 "});
    assert.deepEqual(errors, {});
    assert.equal(address.phone, data.phone);
    assert.equal(address.postalCode, data.postalCode);
  }
  const bad = {phone:"55x0000001", name:"123", street:"#1", postalCode:"1234", email:"a@b"};
  for (const [field,value] of Object.entries(bad)) {
    assert.deepEqual(Object.keys(validateAddress({...data, [field]:value}).errors), [field]);
  }
});

test("A long address or reference is flagged before sending and never silently truncated", () => {
  const fields = {name:30,company:60,street:45,reference:40,city:80,colony:80,state:80,interior:20};
  for (const [field,max] of Object.entries(fields)) {
    const value = "á".repeat(max);
    const input = {...data,street:"A 1",[field]:value};
    assert.deepEqual(validateAddress(input).errors, {});
    const result = validateAddress({...input,[field]:value+"B"});
    assert.deepEqual(Object.keys(result.errors), [field]);
    assert.equal(result.address[field], value+"B");
  }
  const street = "C".repeat(37);
  assert.deepEqual(validateAddress({...data,street,interior:"4B"}).errors,{});
  assert.ok(validateAddress({...data,street,interior:"40B"}).errors.interior);
});
