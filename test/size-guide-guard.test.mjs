import test from "node:test";
import assert from "node:assert/strict";
import {
  sizeGridIdFromMlResponse,
  guideNeedsManualVerify,
  evaluateGuideGate,
} from "../supabase/functions/_shared/guide-guard.ts";

test("sizeGridIdFromMlResponse lee attributes SIZE_GRID_ID", () => {
  assert.equal(
    sizeGridIdFromMlResponse({
      attributes: [{ id: "BRAND", value_name: "FYL" }, { id: "SIZE_GRID_ID", value_name: "9048106" }],
    }),
    "9048106",
  );
  assert.equal(sizeGridIdFromMlResponse(null), null);
  assert.equal(sizeGridIdFromMlResponse({ attributes: [] }), null);
});

test("guideNeedsManualVerify: pending/incompatible/sin hash", () => {
  assert.equal(guideNeedsManualVerify({ hash_status: "pending_verify", guide_content_hash: null }, "abc"), true);
  assert.equal(guideNeedsManualVerify({ hash_status: "verified", guide_content_hash: "abc" }, "abc"), false);
  assert.equal(guideNeedsManualVerify({ hash_status: "verified", guide_content_hash: "old" }, "abc"), true);
});

test("evaluateGuideGate: sin publicaciones permite crear", () => {
  const r = evaluateGuideGate(
    { listingCount: 0, meliSizeChartIds: [], mlChartIds: [], guides: [], unresolvedGridIds: [] },
    "hash1",
  );
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.reason, "no_published");
});

test("evaluateGuideGate: pending_verify bloquea sin recrear", () => {
  const r = evaluateGuideGate(
    {
      listingCount: 2,
      meliSizeChartIds: ["g1"],
      mlChartIds: ["9048106"],
      guides: [{
        id: "g1",
        ml_chart_id: "9048106",
        guide_content_hash: null,
        hash_status: "pending_verify",
        status: "created",
        size_chart_id: "c1",
      }],
      unresolvedGridIds: [],
    },
    "hash-actual",
  );
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.kind, "guia_historica_pendiente_verificar");
});

test("evaluateGuideGate: grid sin fila local → indeterminada", () => {
  const r = evaluateGuideGate(
    {
      listingCount: 1,
      meliSizeChartIds: [],
      mlChartIds: ["999"],
      guides: [],
      unresolvedGridIds: ["999"],
    },
    "hash1",
  );
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.kind, "guia_publicada_indeterminada");
});

test("evaluateGuideGate: verified alineada OK", () => {
  const r = evaluateGuideGate(
    {
      listingCount: 1,
      meliSizeChartIds: ["g1"],
      mlChartIds: ["1"],
      guides: [{
        id: "g1",
        ml_chart_id: "1",
        guide_content_hash: "h",
        hash_status: "verified",
        status: "created",
        size_chart_id: "c1",
      }],
      unresolvedGridIds: [],
    },
    "h",
  );
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.reason, "compatible_verified");
    assert.equal(r.reuseGuideId, "g1");
  }
});
