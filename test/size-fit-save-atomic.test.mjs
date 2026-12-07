import test from "node:test";
import assert from "node:assert/strict";
import { finalizeFitBundleOrDemote } from "../admin/fit-save-atomic.js";

test("commercial_corrected sin labels demota a draft antes de intentar bundle", async () => {
  let demotedTo = null;
  let bundleCalled = false;
  const result = await finalizeFitBundleOrDemote({
    productId: "p1",
    numberingPolicy: "commercial_corrected",
    labels: [],
    assignment: { profile_code: "A" },
    saveBundle: async () => {
      bundleCalled = true;
      return { ok: true };
    },
    demoteProductStatus: async (status) => {
      demotedTo = status;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.demoted, true);
  assert.equal(demotedTo, "draft");
  assert.equal(bundleCalled, false);
});

test("fallo del bundle con commercial_corrected demota y no deja ok", async () => {
  let demotedTo = null;
  const result = await finalizeFitBundleOrDemote({
    productId: "p1",
    numberingPolicy: "commercial_corrected",
    labels: [{ commercial_size: "34", factory_size: "36" }],
    assignment: { profile_code: "A", numbering_policy: "commercial_corrected" },
    saveBundle: async () => {
      throw new Error("FIT_MODULE_INCOMPLETE: simulated labels failure");
    },
    demoteProductStatus: async (status) => {
      demotedTo = status;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.demoted, true);
  assert.equal(demotedTo, "draft");
  assert.match(result.error, /Falló el guardado atómico|FIT_MODULE_INCOMPLETE|simulated/i);
});

test("keep_original con fallo de bundle no demota", async () => {
  let demotedTo = null;
  const result = await finalizeFitBundleOrDemote({
    productId: "p1",
    numberingPolicy: "keep_original",
    labels: [],
    assignment: { profile_code: "C" },
    saveBundle: async () => {
      throw new Error("rpc unavailable");
    },
    demoteProductStatus: async (status) => {
      demotedTo = status;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.demoted, false);
  assert.equal(demotedTo, null);
});

test("bundle exitoso con commercial_corrected no demota", async () => {
  let demotedTo = null;
  const result = await finalizeFitBundleOrDemote({
    productId: "p1",
    numberingPolicy: "commercial_corrected",
    labels: [
      { commercial_size: "34", factory_size: "36" },
      { commercial_size: "35", factory_size: "37" },
    ],
    assignment: { profile_code: "A" },
    saveBundle: async (payload) => {
      assert.equal(payload.require_complete, true);
      assert.equal(payload.labels.length, 2);
      return { complete: true };
    },
    demoteProductStatus: async (status) => {
      demotedTo = status;
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.demoted, false);
  assert.equal(demotedTo, null);
});
