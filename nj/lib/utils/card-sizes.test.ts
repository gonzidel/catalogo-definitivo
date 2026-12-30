import assert from "node:assert/strict";
import test from "node:test";
import { formatCardSizes } from "./card-sizes";

test("rango solo si no hay huecos", () => {
  assert.equal(formatCardSizes(["38", "36", "35", "37"]), "35 al 38");
  assert.equal(formatCardSizes(["35", "36", "38", "40"]), "35 · 36 · 38 · 40");
});

test("dos talles se listan", () => {
  assert.equal(formatCardSizes(["39", "38"]), "38 · 39");
});

test("ropa, talles dobles y recorte", () => {
  assert.equal(formatCardSizes(["XL", "S", "M"]), "S · M · XL");
  assert.equal(formatCardSizes(["35/36", "37/38"]), "35/36 · 37/38");
  assert.equal(
    formatCardSizes(["1", "3", "5", "7", "9", "11", "13", "15"]),
    "1 · 3 · 5 · 7 · 9 · 11 +2"
  );
});

test("sin talles o talle único no muestra nada", () => {
  assert.equal(formatCardSizes([]), "");
  assert.equal(formatCardSizes(["Único"]), "");
});
