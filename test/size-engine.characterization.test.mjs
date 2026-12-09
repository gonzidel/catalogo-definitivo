/**
 * Caracterización del motor ML actual (Fase 0).
 * Importa copy.ts sin modificarlo. Si falla, el comportamiento cambió: no "arreglar" el motor aquí.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { footLengthCm, mapFootToSizes } from "../supabase/functions/meli-publish/copy.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const fixture = JSON.parse(
  fs.readFileSync(path.join(root, "fixtures", "size-engine-vectors.json"), "utf8"),
);
const standard = fixture.standard;

test("footLengthCm: vectores dorados", () => {
  for (const c of fixture.footLengthCm) {
    assert.equal(
      footLengthCm(c.measureType, c.measureCm, c.insoleToFootCm),
      c.expected,
      c.name,
    );
  }
});

for (const c of fixture.cases) {
  test(`mapFootToSizes: ${c.name}`, () => {
    const result = mapFootToSizes(c.rows, c.measureType, c.allowanceCm, standard);
    if (c.expected.ok === false) {
      assert.equal(result.ok, false, c.name);
      if (c.expected.error) assert.equal(result.error, c.expected.error, c.name);
      if (c.expected.errorPrefix) {
        assert.ok(
          String(result.error || "").startsWith(c.expected.errorPrefix),
          `${c.name}: ${result.error}`,
        );
      }
      return;
    }
    assert.equal(result.ok, true, `${c.name}: ${result.ok === false ? result.error : ""}`);
    assert.equal(result.shift, c.expected.shift, `${c.name} shift`);
    assert.equal(result.rawShift, c.expected.rawShift, `${c.name} rawShift`);
    if (c.expected.sizeMap) {
      assert.deepEqual(result.sizeMap, c.expected.sizeMap, `${c.name} sizeMap`);
    }
    if (c.expected.footRows) {
      assert.deepEqual(result.footRows, c.expected.footRows, `${c.name} footRows`);
    }
  });
}

test("mapFootToSizes: holgura por tabla vs general (mismo pie)", () => {
  const rows = [{ label: "36", cm: 24 }];
  const withTable = mapFootToSizes(rows, "largo_plantilla", 1.0, standard);
  const withGeneral = mapFootToSizes(rows, "largo_plantilla", 1.5, standard);
  assert.equal(withTable.ok, true);
  assert.equal(withGeneral.ok, true);
  assert.equal(withTable.sizeMap["36"], 35);
  // Con 1.5: pie 22.5 -> más cerca de 34 (22.2) que de 35 (22.9)? |22.5-22.2|=0.3, |22.5-22.9|=0.4 -> 34
  assert.equal(withGeneral.sizeMap["36"], 34);
  assert.equal(withTable.shift, -1);
  assert.equal(withGeneral.shift, -2);
});
