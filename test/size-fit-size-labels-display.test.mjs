import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFactoryLookup,
  formatSizeWithFactory,
} from "../admin/fit-size-labels-display.js";

test("formatSizeWithFactory distingue talle FYL y fábrica", () => {
  assert.equal(formatSizeWithFactory("39", "41"), "FYL 39 · fábrica 41");
  assert.equal(formatSizeWithFactory("39", "39"), "FYL 39");
  assert.equal(formatSizeWithFactory("39", null), "FYL 39");
  assert.equal(formatSizeWithFactory("", ""), "FYL —");
});

test("buildFactoryLookup agrupa equivalencias por producto y talle comercial", () => {
  const lookup = buildFactoryLookup({
    "product-a": [
      { commercial_size: "39", factory_size: "41", differs: true },
      { commercial_size: "40", factory_size: "40", differs: false },
    ],
    "product-b": [
      { commercial_size: "37/38", factory_size: "39/40", differs: true },
    ],
    empty: null,
  });

  assert.equal(lookup.get("product-a").get("39"), "41");
  assert.equal(lookup.get("product-a").get("40"), "40");
  assert.equal(lookup.get("product-b").get("37/38"), "39/40");
  assert.equal(lookup.has("empty"), false);
});
