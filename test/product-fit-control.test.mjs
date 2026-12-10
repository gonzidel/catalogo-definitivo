import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "admin/product-fit-control.js"), "utf8");
const html = readFileSync(join(root, "admin/products.html"), "utf8");

test("product-fit-control: solo familia, perfil A–D y política (sin config reutilizable)", () => {
  assert.match(source, /text: "Familia"/);
  assert.match(source, /text: "Perfil A–D"/);
  assert.match(source, /text: "Política de numeración"/);
  assert.doesNotMatch(
    source,
    /text: "Configuración reutilizable \(opcional\)"/,
    "no debe exponer el label de config reutilizable en la ficha"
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

test("product-fit-control: estado rojo sin asignar, verde asignado, ámbar sin guardar", () => {
  assert.match(source, /text: "Sin asignar"/);
  assert.match(source, /stateName = "assigned"/);
  assert.match(source, /stateName = "pending"/);
  assert.match(source, /section\.dataset\.state = stateName/);
  assert.match(html, /\.product-fit-control\{[^}]*#fef2f2/, "rojo por defecto");
  assert.match(html, /\.product-fit-control\[data-state="assigned"\]\{[^}]*#f0fdf4/, "verde asignado");
  assert.match(html, /\.product-fit-control\[data-state="pending"\]\{[^}]*#fffbeb/, "ámbar sin guardar");
});

test("product-fit-control: layout compacto de tres columnas", () => {
  assert.match(html, /\.product-fit-control \.fit-row\{display:grid;grid-template-columns:repeat\(3/);
  assert.match(html, /@media \(max-width:640px\)\{\.product-fit-control \.fit-row\{grid-template-columns:1fr\}\}/);
});
