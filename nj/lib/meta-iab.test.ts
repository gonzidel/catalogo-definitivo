import assert from "node:assert/strict";
import { test } from "node:test";
import { isMetaInAppBrowser } from "./meta-iab";

test("detecta Facebook e Instagram IAB", () => {
  assert.equal(
    isMetaInAppBrowser(
      "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 [FBAN/FBIOS;FBAV/450.0]"
    ),
    true
  );
  assert.equal(
    isMetaInAppBrowser(
      "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Instagram 312.0.0.0.0"
    ),
    true
  );
  assert.equal(
    isMetaInAppBrowser(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1"
    ),
    false
  );
});
