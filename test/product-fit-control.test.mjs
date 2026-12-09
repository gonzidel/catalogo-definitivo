import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "admin/product-fit-control.js"), "utf8");

test("product-fit-control: ficha mínima sin política ni config visibles", () => {
  assert.match(source, /text: "Familia"/);
  assert.match(source, /text: "Perfil A–D"/);
  assert.doesNotMatch(
    source,
    /text: "Configuración reutilizable \(opcional\)"/,
    "no debe exponer el label de config reutilizable en la ficha"
  );
  assert.doesNotMatch(
    source,
    /text: "Política de numeración"/,
    "no debe exponer el label de política en la ficha"
  );
  assert.match(source, /href: "\.\/size-charts\.html#guide"/);
  assert.match(source, /text: "Abrir Guía de calce"/);
});

test("product-fit-control: sin curva comercial en Productos", () => {
  assert.doesNotMatch(source, /Curva comercial para producto nuevo/);
  assert.doesNotMatch(source, /Talles de fábrica/);
  assert.doesNotMatch(source, /Aplicar talles comerciales/);
  assert.doesNotMatch(source, /buildCommercialCurve/);
  assert.match(source, /function getCurveLabelMap[\s\S]*return null/);
});
