import assert from "node:assert/strict";
import { test } from "node:test";
import {
  androidChromeIntentUrl,
  detectInAppBrowser,
  isCompleteCode,
  isGuestCartRequest,
  normalizeCode,
  normalizeEmail,
  safeNextPath,
  sendCodeErrorMessage,
  verifyCodeErrorMessage,
} from "./login-flow";

test("next interno se conserva y uno externo cae al dashboard", () => {
  assert.equal(safeNextPath("/dashboard?tab=cart"), "/dashboard?tab=cart");
  assert.equal(safeNextPath("/nj/dashboard?tab=cart"), "/dashboard?tab=cart");
  assert.equal(safeNextPath("/nj"), "/");
  for (const bad of [null, "", "https://x.com", "//x.com", "/\\x.com", "/nj//x.com", "/\t/x.com", "javascript:alert(1)"]) {
    assert.equal(safeNextPath(bad), "/dashboard", String(bad));
  }
});

test("solo la pestaña carrito del dashboard se abre sin sesión", () => {
  assert.equal(isGuestCartRequest("/dashboard", "?tab=cart"), true);
  assert.equal(isGuestCartRequest("/dashboard", "?tab=active-order"), false);
  assert.equal(isGuestCartRequest("/dashboard", ""), false);
  assert.equal(isGuestCartRequest("/admin", "?tab=cart"), false);
});

test("detecta Instagram y Facebook, no Chrome", () => {
  assert.equal(detectInAppBrowser("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Instagram 350.0"), "instagram");
  assert.equal(detectInAppBrowser("Mozilla/5.0 (iPhone) [FBAN/FBIOS;FBAV/480]"), "facebook");
  assert.equal(detectInAppBrowser("Mozilla/5.0 (Linux; Android 14) [FB_IAB/FB4A;FBAV/490]"), "facebook");
  assert.equal(detectInAppBrowser("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari"), null);
});

test("link a Chrome conserva la dirección y solo acepta https", () => {
  const url = androidChromeIntentUrl("https://www.fylmoda.com.ar/login?next=%2Fdashboard");
  assert.match(url ?? "", /^intent:\/\/www\.fylmoda\.com\.ar\/login\?next=%2Fdashboard#Intent;scheme=https;/);
  assert.equal(androidChromeIntentUrl("javascript:alert(1)"), null);
});

test("email y código", () => {
  assert.equal(normalizeEmail("  Ana@Gmail.com "), "ana@gmail.com");
  assert.equal(normalizeEmail("ana@gmail"), null);
  assert.equal(normalizeCode("123 456"), "123456");
  assert.equal(isCompleteCode("12345"), false);
  assert.equal(isCompleteCode("123456"), true);
});

test("errores entendibles", () => {
  assert.match(sendCodeErrorMessage({ status: 429 }), /Esperá un minuto/);
  assert.match(verifyCodeErrorMessage({ status: 403, code: "otp_expired" }), /venció/);
});
