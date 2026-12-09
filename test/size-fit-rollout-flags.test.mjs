import test from "node:test";
import assert from "node:assert/strict";
import {
  FIT_COMMERCIAL_CORRECTION_ENABLED,
  commercialCorrectionAllowed,
  commercialCorrectionSource,
  isFitCommercialTestMode,
  setFitCommercialTestMode,
} from "../admin/fit-rollout-flags.js";

test("flag global permanece false en cutover", () => {
  assert.equal(FIT_COMMERCIAL_CORRECTION_ENABLED, false);
});

test("sin window/localStorage el modo prueba queda off y commercial allowed es false", () => {
  assert.equal(isFitCommercialTestMode(), false);
  assert.equal(commercialCorrectionAllowed(), false);
  assert.equal(commercialCorrectionSource(), "off");
});

test("setFitCommercialTestMode no rompe si no hay localStorage", () => {
  assert.equal(setFitCommercialTestMode(true), false);
  assert.equal(setFitCommercialTestMode(false), false);
});
