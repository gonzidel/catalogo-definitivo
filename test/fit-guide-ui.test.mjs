import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCommercialCurve } from "../admin/fit-analyzer-engine.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("Guía es la pestaña inicial del módulo de talles", () => {
  const html = read("admin/size-charts.html");
  const app = read("admin/size-charts-app.js");
  assert.match(html, /data-fit-tab="guide"/);
  assert.match(html, /id="panel-guide"/);
  assert.match(app, /mountFitGuidePanel/);
  assert.match(app, /"#guide"/);
});

test("preview calce chico marca comercial distinto de fábrica", () => {
  const curve = buildCommercialCurve({
    factorySizes: ["40", "41"],
    profileCode: "B",
    numberingPolicy: "commercial_corrected",
    suggestedShift: -1,
    confirmCorrection: true,
  });
  assert.deepEqual(
    curve.rows.map((row) => [row.factory_size, row.commercial_size]),
    [
      ["40", "39"],
      ["41", "40"],
    ]
  );
});

test("fit-guide-ui enfatiza el talle comercial en negrita", () => {
  const source = read("admin/fit-guide-ui.js");
  assert.match(source, /appendFactoryCommercialLine/);
  assert.match(source, /fit-eq-commercial/);
  assert.match(source, /strong/);
  assert.match(source, /fetchProductThumbUrl/);
});

test("la Guía muestra la tabla de análisis como el Analizador", () => {
  const source = read("admin/fit-guide-ui.js");
  assert.match(source, /className: "fit-table"/);
  assert.match(source, /Tabla \/ perfil a asignar/);
  assert.match(source, /Desvío:/);
  assert.match(source, /scheduleLiveAnalysis/);
  assert.match(source, /\["Talle", "Medida", "Ref\.", "Δ cm", "Origen", "Estado"\]/);
});

test("el estado del producto resalta resultados en negrita y sin política técnica", () => {
  const source = read("admin/fit-guide-ui.js");
  assert.match(source, /const statusLine = \(label, value\)/);
  assert.match(source, /el\("strong", \{ text: value \}\)/);
  assert.doesNotMatch(source, /fit_numbering_policy \|\| "—"/);
});

test("la Guía muestra check verde junto a Asignar si la asignación fue exitosa", () => {
  const source = read("admin/fit-guide-ui.js");
  const html = read("admin/size-charts.html");
  assert.match(source, /fit-assign-ok/);
  assert.match(source, /assignCheck\.hidden = !\(Number\(response\?\.ok\) > 0/);
  assert.match(source, /clearAssignCheck\(\)/);
  assert.match(html, /\.fit-assign-ok\s*\{[^}]*#16a34a/s);
});

test("la Guía usa parseCm().value y no pasa el objeto crudo al motor", () => {
  const source = read("admin/fit-guide-ui.js");
  assert.match(source, /const parsedMeasure = parseCm\(/);
  assert.match(source, /parsedMeasure\.value/);
  assert.match(source, /measure_cm: measureCm/);
  assert.doesNotMatch(source, /measure_cm: parseCm\(/);
  assert.match(source, /replaceAll\(/);
});

test("la Guía permite marcar calzado abierto o cerrado y lo manda al motor", () => {
  const source = read("admin/fit-guide-ui.js");
  assert.match(source, /Abierto \/ cerrado/);
  assert.match(source, /value: "cerrado"/);
  assert.match(source, /value: "abierto"/);
  assert.match(source, /state\.shoeType = shoeTypeSelect\.value/);
  assert.match(source, /shoeType: state\.shoeType/);
  assert.match(source, /shoe_type: state\.shoeType/);
});
