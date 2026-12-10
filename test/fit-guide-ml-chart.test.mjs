import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildMlChartDraft,
  PROFILE_ML_SHIFT,
  chartMatchesSizes,
  compareProfileWithPreview,
  measureTypeForMethod,
  prefilterCompatibleCharts,
  previewChartForMl,
  sizeKeySet,
  sortMatchesByProfile,
  suggestChartName,
} from "../admin/fit-guide-ml-chart.js";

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

test("prefiltro: solo tablas completas, activas, mismo tipo y misma cantidad de talles", () => {
  const overview = [
    { id: "a", is_complete: true, archived_at: null, measure_type: "largo_plantilla", rows_count: 6 },
    { id: "b", is_complete: false, archived_at: null, measure_type: "largo_plantilla", rows_count: 6 },
    { id: "c", is_complete: true, archived_at: "2026-01-01", measure_type: "largo_plantilla", rows_count: 6 },
    { id: "d", is_complete: true, archived_at: null, measure_type: "largo_pie", rows_count: 6 },
    { id: "e", is_complete: true, archived_at: null, measure_type: "largo_plantilla", rows_count: 5 },
  ];
  const got = prefilterCompatibleCharts(overview, { sizeCount: 6, methodCode: "plantilla_interna" });
  assert.deepEqual(got.map((chart) => chart.id), ["a"]);
});

test("coincidencia exacta de talles (ignora orden, espacios y coma/punto)", () => {
  const detail = {
    archived_at: null,
    rows: [
      { size_label: "36", measure_cm: 23 },
      { size_label: "37", measure_cm: 23.7 },
      { size_label: "37,5", measure_cm: 24 },
    ],
  };
  assert.equal(chartMatchesSizes(detail, ["37.5", " 36 ", "37"]), true);
  assert.equal(chartMatchesSizes(detail, ["36", "37"]), false, "faltan talles");
  assert.equal(chartMatchesSizes(detail, ["36", "37", "37.5", "38"]), false, "sobran talles");
  assert.equal(chartMatchesSizes(detail, []), false);
  assert.deepEqual(sizeKeySet(["37 / 38", "37/38"]), ["37/38"]);
});

test("no coincide si la tabla está archivada o tiene medidas vacías", () => {
  const rows = [
    { size_label: "36", measure_cm: 23 },
    { size_label: "37", measure_cm: null },
  ];
  assert.equal(chartMatchesSizes({ archived_at: null, rows }, ["36", "37"]), false);
  assert.equal(
    chartMatchesSizes({ archived_at: "2026-01-01", rows: rows.map((row) => ({ ...row, measure_cm: 20 })) }, ["36", "37"]),
    false
  );
});

test("la Guía sugiere tablas ML por talles y asigna con un botón (sin asignar sola)", () => {
  const ui = read("admin/fit-guide-ui.js");
  assert.match(ui, /Tablas ML que ya coinciden con los talles/);
  assert.match(ui, /Asignar esta tabla/);
  assert.match(ui, /prefilterCompatibleCharts/);
  assert.match(ui, /async function assignExistingChart/);
  // La asignación sigue pasando por assignMlChart (confirmación si ya hay otra tabla).
  assert.match(ui, /await assignMlChart\(\);\s*\n\s*\}/);
});

// ---- Vínculo perfil FYL <-> corrimiento de Mercado Libre ----
const standard = [34, 35, 36, 37, 38, 39, 40].map((size) => ({ size, foot_cm: Math.round((22.5 + (size - 36) * 0.667) * 100) / 100 }));
const chartFor = (cms) => ({
  measure_type: "largo_pie",
  rows: ["36", "37", "38"].map((size_label, i) => ({ size_label, measure_cm: cms[i] })),
});

test("el corrimiento de ML sale de las medidas: perfil A=-2, B=-1, C/D=0", () => {
  assert.deepEqual({ ...PROFILE_ML_SHIFT }, { A: -2, B: -1, C: 0, D: 0 });
  const a = previewChartForMl(chartFor([21.2, 21.8, 22.5]), 0, standard);
  const b = previewChartForMl(chartFor([21.8, 22.5, 23.2]), 0, standard);
  const c = previewChartForMl(chartFor([22.5, 23.2, 23.8]), 0, standard);
  assert.equal(a.shift, -2);
  assert.equal(b.shift, -1);
  assert.equal(c.shift, 0);
  assert.equal(compareProfileWithPreview(a, "A").status, "match");
  assert.equal(compareProfileWithPreview(b, "B").status, "match");
  assert.equal(compareProfileWithPreview(c, "C").status, "match");
  assert.equal(compareProfileWithPreview(c, "D").status, "match");
});

test("avisa cuando el perfil FYL no coincide con el corrimiento de la tabla", () => {
  const b = previewChartForMl(chartFor([21.8, 22.5, 23.2]), 0, standard);
  const result = compareProfileWithPreview(b, "A");
  assert.equal(result.status, "mismatch");
  assert.equal(result.shift, -1);
  assert.equal(result.expectedShift, -2);
  assert.match(result.text, /perfil A/);
});

test("talles dobles o sin referencia no revientan: error o desconocido", () => {
  const doubles = previewChartForMl(
    { measure_type: "largo_pie", rows: [{ size_label: "35/36", measure_cm: 22 }] },
    0,
    standard
  );
  assert.equal(compareProfileWithPreview(doubles, "B").status, "error");
  assert.equal(compareProfileWithPreview(null, "B").status, "unknown");
  assert.equal(compareProfileWithPreview(previewChartForMl(chartFor([22.5, 23.2, 23.8]), 0, standard), "").status, "no_profile");
});

test("las tablas que coinciden con el perfil se ordenan primero", () => {
  const items = [
    { id: "x", preview: previewChartForMl(chartFor([22.5, 23.2, 23.8]), 0, standard) },
    { id: "sin", preview: null },
    { id: "b", preview: previewChartForMl(chartFor([21.8, 22.5, 23.2]), 0, standard) },
  ];
  assert.deepEqual(sortMatchesByProfile(items, "B").map((m) => m.id), ["b", "sin", "x"]);
});

test("la Guía muestra el vínculo con ML y pide confirmar si el perfil no coincide", () => {
  const ui = read("admin/fit-guide-ui.js");
  assert.match(ui, /compareProfileWithPreview/);
  assert.match(ui, /¿Asignar esta tabla igual\?/);
  assert.match(ui, /refreshCurrentLink/);
});