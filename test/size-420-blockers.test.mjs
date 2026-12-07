import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mig = fs.readFileSync(
  path.join(root, "supabase/canonical/420_size_charts_guide_identity.sql"),
  "utf8",
);
const rollback = fs.readFileSync(
  path.join(root, "supabase/canonical/420_ROLLBACK_size_charts_guide_identity.sql"),
  "utf8",
);

test("420 dropea UNIQUE por definición (nombre largo de fyl-core), no solo domain_uniq", () => {
  assert.match(mig, /pg_get_constraintdef\(c\.oid\)\s*=\s*'UNIQUE \(size_chart_id, size_chart_version, gender, brand, domain_id\)'/);
  assert.match(mig, /drop constraint %I/);
  // No debe quedar un drop aislado que solo mire el nombre corto sin el loop por definición.
  const onlyShort =
    /alter table public\.meli_size_charts\s+drop constraint if exists meli_size_charts_domain_uniq\s*;\s*\n\s*create unique index if not exists ux_meli_size_charts_legacy_version/s;
  assert.equal(onlyShort.test(mig), false, "no debe dropear solo domain_uniq sin buscar por definición");
});

test("420 no deja UNIQUE version completa incompatible tras el drop (índices parciales/hash)", () => {
  assert.match(mig, /ux_meli_size_charts_legacy_version/);
  assert.match(mig, /where guide_content_hash is null/);
  assert.match(mig, /ux_meli_size_charts_guide_reuse/);
  assert.match(mig, /ux_meli_size_charts_guide_pending/);
});

test("420 activa pausa antes de que operen triggers con publicación", () => {
  const hardPause = mig.indexOf("-- 0) Pausa dura inmediata");
  const flagSection = mig.indexOf("-- 13) Flag de pausa");
  const firstHttpPost = mig.indexOf("net.http_post");
  assert.ok(hardPause >= 0, "debe existir pausa dura paso 0");
  assert.ok(flagSection > hardPause, "flag section después de pausa dura");
  assert.ok(firstHttpPost > flagSection, "http_post solo después del flag (paso 13), no en paso 0");

  const step13 = mig.slice(flagSection);
  const updatePause = step13.indexOf("set pause_guide_and_publish = true");
  const triggerWithCheck = step13.indexOf("if public.fn_meli_guide_publish_paused()");
  assert.ok(updatePause >= 0, "debe setear pause=true en paso 13");
  assert.ok(triggerWithCheck > updatePause, "triggers con flag después de pause=true");
  assert.match(mig, /pause_guide_and_publish boolean not null default true/);
});

test("rollback documenta el UNIQUE real de fyl-core", () => {
  assert.match(
    rollback,
    /meli_size_charts_chart_version_gender_brand_domain_key/,
  );
  assert.match(
    rollback,
    /add constraint meli_size_charts_chart_version_gender_brand_domain_key/,
  );
});
