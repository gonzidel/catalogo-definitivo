import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  tableContentCanonical,
  guideContentCanonical,
  referenceFingerprintCanonical,
  SIZE_ENGINE_ALGORITHM_ID,
} from "../supabase/functions/_shared/size-engine.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("admin/size-engine.js coincide en hash con _shared (ignorando encabezado GENERADO)", () => {
  const shared = fs.readFileSync(path.join(root, "supabase/functions/_shared/size-engine.js"), "utf8");
  const admin = fs.readFileSync(path.join(root, "admin/size-engine.js"), "utf8");
  // admin = encabezado GENERADO + body idéntico a shared
  const norm = (s) => s.replace(/\r\n/g, "\n");
  const adminBody = norm(admin).replace(/^\/\*\*[\s\S]*?\*\/\n/, "");
  assert.equal(adminBody, norm(shared));
  assert.equal(
    createHash("sha256").update(adminBody).digest("hex"),
    createHash("sha256").update(norm(shared)).digest("hex"),
  );
});

test("tableContentCanonical es estable y distingue null de 1.0", () => {
  const rows = [
    { label: "37", cm: 24 },
    { label: "36", cm: 23.5 },
  ];
  const a = tableContentCanonical({ measureType: "largo_plantilla", footAllowanceCm: null, rows });
  const b = tableContentCanonical({ measureType: "largo_plantilla", footAllowanceCm: 1, rows });
  assert.notEqual(a, b);
  assert.match(a, /allowance:null/);
  assert.match(b, /allowance:1\.0/);
  // orden por size_key
  assert.match(a, /rows:36=/);
});

test("guideContentCanonical incluye algoritmo, holgura efectiva y ref", () => {
  const table = tableContentCanonical({
    measureType: "largo_pie",
    footAllowanceCm: null,
    rows: [{ label: "36", cm: 23.5 }],
  });
  const ref = createHash("md5")
    .update(referenceFingerprintCanonical([{ size: 36, foot_cm: 23.5 }]))
    .digest("hex");
  const g = guideContentCanonical(table, 0, ref);
  assert.match(g, new RegExp(`algo:${SIZE_ENGINE_ALGORITHM_ID}`));
  assert.match(g, /eff_allowance:0\.0/);
  assert.match(g, new RegExp(`ref:${ref}`));
});

test("restauración A→B→A: mismo guide canonical", () => {
  const rowsA = [{ label: "36", cm: 24 }];
  const rowsB = [{ label: "36", cm: 24.5 }];
  const mk = (rows, all) => {
    const table = tableContentCanonical({
      measureType: "largo_plantilla",
      footAllowanceCm: all,
      rows,
    });
    const ref = "abc";
    return guideContentCanonical(table, all, ref);
  };
  const a1 = mk(rowsA, 1);
  const b = mk(rowsB, 1);
  const a2 = mk(rowsA, 1);
  assert.notEqual(a1, b);
  assert.equal(a1, a2);
});
