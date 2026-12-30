import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// publications.js toca el DOM al importarse: se evalúa solo la función del link.
const source = readFileSync(new URL("../admin/publications.js", import.meta.url), "utf8");
const origin = source.match(/const FYL_PUBLIC_WEB_ORIGIN = "[^"]+";/)[0];
const fn = source.match(/function buildPublicProductUrl\(item\) \{[\s\S]*?\r?\n\}/)[0];
const buildPublicProductUrl = new Function(`${origin}\n${fn}\nreturn buildPublicProductUrl;`)();

test("arma el link actual con artículo y color", () => {
  assert.equal(
    buildPublicProductUrl({ productName: "192", color: "Chocolate" }),
    "https://www.fylmoda.com.ar/producto/192?color=Chocolate"
  );
});

test("codifica espacios, ñ y barras", () => {
  assert.equal(
    buildPublicProductUrl({ productName: "RIÑO1", color: "Verde Agua" }),
    "https://www.fylmoda.com.ar/producto/RI%C3%91O1?color=Verde%20Agua"
  );
  assert.match(buildPublicProductUrl({ productName: "X", color: "Print/Blan" }), /color=Print%2FBlan$/);
});

test("sin color va a la ficha; sin artículo queda vacío", () => {
  assert.equal(buildPublicProductUrl({ productName: "192", color: "" }), "https://www.fylmoda.com.ar/producto/192");
  assert.equal(buildPublicProductUrl({}), "");
});

test("no queda el link viejo en Publicaciones", () => {
  assert.doesNotMatch(source, /catalogo#|\/pdp\//);
});
