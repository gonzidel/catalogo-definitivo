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

test("product-fit-control: curva comercial solo con corrección habilitada", () => {
  assert.match(source, /function canShowCommercialCurve/);
  assert.match(source, /commercialCorrectionAllowed\(\) && !getProductId\(\) && !hasVariants\(\)/);
  assert.match(source, /newProductBox\.hidden = !canShowCommercialCurve\(\)/);
});
