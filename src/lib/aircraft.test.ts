import assert from "node:assert/strict";
import { test } from "node:test";
import { emergencyFromSquawk, isHelicopter, registrationCountry, typeName } from "./aircraft.ts";

test("spots helicopters by category or type code", () => {
  assert.equal(isHelicopter("A7", null), true);
  assert.equal(isHelicopter(null, "EC35"), true);
  assert.equal(isHelicopter(undefined, "A139"), true);
  assert.equal(isHelicopter("A3", "A320"), false);
  assert.equal(isHelicopter(null, null), false);
});

test("names types and reads the registration country", () => {
  assert.equal(typeName("EC35"), "Airbus H135");
  assert.equal(typeName("ZZZZ"), null);
  assert.equal(registrationCountry("G-EUPT"), "GB");
  assert.equal(registrationCountry("N12345"), "US");
  assert.equal(registrationCountry("ZZ664"), "");
  assert.equal(emergencyFromSquawk("7700"), "Emergency (7700)");
  assert.equal(emergencyFromSquawk("7000"), null);
});
