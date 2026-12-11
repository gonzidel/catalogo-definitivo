import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ENGINE_ID,
  BUSINESS_CASES,
  analyzeFit,
  catalogFromFemaleSeed,
} from "../admin/fit-analyzer-engine.js";
import {
  isFootwearCategory,
  productHasFylTable,
  QA_SAMPLE_PRODUCTS,
} from "../admin/fit-analyzer-ui.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("helpers: solo calzado y tabla FYL por fit_profile_code (no size_chart_id)", () => {
  assert.equal(isFootwearCategory("Calzado"), true);
  assert.equal(isFootwearCategory("calzado"), true);
  assert.equal(isFootwearCategory("Indumentaria"), false);

  const sinTabla = QA_SAMPLE_PRODUCTS.find((p) => p.id === "qa-sample-sin-tabla");
  const conTabla = QA_SAMPLE_PRODUCTS.find((p) => p.id === "qa-sample-con-tabla");
  const apparel = QA_SAMPLE_PRODUCTS.find((p) => p.id === "qa-sample-apparel");

  assert.equal(productHasFylTable(sinTabla), false);
  assert.ok(sinTabla.size_chart_id, "tiene guía ML de ejemplo");
  assert.equal(productHasFylTable(conTabla), true);
  assert.equal(isFootwearCategory(apparel.category), false);

  const footwearOnly = QA_SAMPLE_PRODUCTS.filter((p) => isFootwearCategory(p.category));
  assert.equal(footwearOnly.length, 2);
  assert.ok(!footwearOnly.some((p) => p.category === "Indumentaria"));
});

test("analizador operativo: buscador, abierto/cerrado sin default, asignar keep_original", () => {
  const ui = read("admin/fit-analyzer-ui.js");
  assert.match(ui, /searchProductsForFit/);
  assert.match(ui, /assignProductFit/);
  assert.match(ui, /numbering_policy: "keep_original"/);
  assert.match(ui, /shoeType: null/);
  assert.match(ui, /Asignar tabla al producto/);
  assert.match(ui, /Sin tabla asignada/);
  assert.match(ui, /product_fit_assignments/);
  assert.doesNotMatch(ui, /size_chart_id para determinar/);
  assert.match(ui, /allow_overwrite/);
  assert.match(ui, /Motivo del reemplazo/);
  assert.match(ui, /getProductFit/);
  assert.doesNotMatch(ui, /36 \/ 22\.3/);
});

test("QA: casos predefinidos solo en sección técnica", () => {
  const qa = read("admin/fit-module-qa.html");
  assert.match(qa, /Herramientas técnicas QA/);
  assert.match(qa, /applyQaCase/);
  assert.match(qa, /BUSINESS_CASES/);
  assert.doesNotMatch(qa, /id="qa-cases"><\/div>\s*<div id="panel-analyzer"/);
  // Los botones de casos viven dentro de details técnicos, no arriba del flujo.
  assert.match(qa, /<details class="fit-advanced" id="qa-tech"/);
});

test("motor V2.2 intacto: casos de negocio siguen clasificando igual", () => {
  assert.equal(ENGINE_ID, "fitAnalyze@v2.2");
  const catalog = catalogFromFemaleSeed();
  for (const c of BUSINESS_CASES) {
    if (c.base_type === "compartida") continue;
    const result = analyzeFit(
      {
        familyCode: "femenino",
        shoeType: c.shoe_type || "cerrado",
        baseType: c.base_type || "individual",
        measurements: [{ size_label: c.size_label, measure_cm: c.measure_cm }],
      },
      catalog
    );
    const expected = c.expect_profile_in;
    if (!expected) continue;
    assert.ok(
      expected.includes(result.auto_profile_code),
      `${c.id}: esperado ${expected.join("|")}, obtuvo ${result.auto_profile_code}`
    );
  }
});
