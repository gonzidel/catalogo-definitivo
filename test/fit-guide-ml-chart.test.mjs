import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildMlChartDraft, measureTypeForMethod, suggestChartName } from "../admin/fit-guide-ml-chart.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

const curve = [
  { factory_size: "36", commercial_size: "35" },
  { factory_size: "37", commercial_size: "36" },
  { factory_size: "38", commercial_size: "37" },
];

test("solo el talle medido lleva medida y la tabla queda en borrador", () => {
  const draft = buildMlChartDraft({
    productName: "2001",
    methodCode: "plantilla_interna",
    curveRows: curve,
    measuredFactorySize: "37",
    measureCm: 24,
  });
  assert.equal(draft.ok, true);
  assert.equal(draft.isComplete, false);
  assert.equal(draft.measuredCommercial, "36");
  assert.deepEqual(
    draft.payload.rows.map((row) => [row.size_label, row.measure_cm]),
    [
      ["35", null],
      ["36", 24],
      ["37", null],
    ]
  );
  assert.equal(draft.payload.measureType, "largo_plantilla");
});

test("la tabla queda completa solo si todos los talles tienen medida", () => {
  const draft = buildMlChartDraft({
    productName: "Solo uno",
    methodCode: "plantilla_interna",
    curveRows: [{ factory_size: "37", commercial_size: "37" }],
    measuredFactorySize: "37",
    measureCm: 24,
  });
  assert.equal(draft.ok, true);
  assert.equal(draft.isComplete, true);
});

test("sin curva no se arma tabla", () => {
  const draft = buildMlChartDraft({
    productName: "X",
    methodCode: "plantilla_interna",
    curveRows: [],
    measuredFactorySize: "37",
    measureCm: 24,
  });
  assert.equal(draft.ok, false);
});

test("nombre sugerido respeta 80 caracteres y evita choques", () => {
  assert.ok(suggestChartName("A".repeat(200)).length <= 80);
  assert.match(suggestChartName("2001", 2), /\(2\)$/);
  assert.equal(measureTypeForMethod("otro"), "largo_plantilla");
});

test("la Guía crea la tabla ML como borrador y asigna solo si está completa", () => {
  const ui = read("admin/fit-guide-ui.js");
  const api = read("admin/fit-module-api.js");
  assert.match(ui, /Crear tabla ML a partir de esta curva/);
  assert.match(ui, /Asignar tabla ML al producto/);
  assert.match(ui, /if \(state\.mlChart\.isComplete\) await assignMlChart\(\)/);
  assert.match(ui, /La tabla sigue incompleta/);
  assert.match(api, /assignProductSizeChart/);
  assert.match(api, /update\(\{ size_chart_id: chartId \}\)/);
});
