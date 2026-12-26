import assert from "node:assert/strict";
import { test } from "node:test";
import { formatPosterTitle, promoPosterTitle } from "./promo-posters";

test("2x1 se titula 2x1", () => {
  assert.equal(promoPosterTitle("2x1", null), "2x1");
});

test("2xMonto formatea el monto", () => {
  assert.equal(promoPosterTitle("2xMonto", 10000), "2x $10.000");
  assert.equal(promoPosterTitle("2xMonto", "28000"), "2x $28.000");
});

test("un monto escrito sin punto se muestra con punto y el resto no cambia", () => {
  assert.equal(formatPosterTitle("$9500"), "$9.500");
  assert.equal(formatPosterTitle("Sandalias $ 21000"), "Sandalias $21.000");
  assert.equal(formatPosterTitle("$21.000"), "$21.000");
  assert.equal(formatPosterTitle("Perfectas Para las Fiestas"), "Perfectas Para las Fiestas");
});
