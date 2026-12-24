import assert from "node:assert/strict";
import test from "node:test";
import {
  attributionSignature,
  mergeAttribution,
  readAttributionFromSearch,
  type AttributionPayload,
} from "./attribution-core";

function fromSearch(search: string): AttributionPayload {
  return readAttributionFromSearch({
    search,
    origin: "https://www.fylmoda.com.ar",
    pathname: "/producto/950",
    referrer: "",
    fbcCookie: null,
    fbpCookie: null,
    now: "2026-12-21T12:00:00.000Z",
  });
}

test("lee UTM, fbclid y los identificadores de Google", () => {
  const data = fromSearch(
    "?utm_source=google&utm_medium=cpc&utm_campaign=mayorista&fbclid=fb1&gclid=g1&gbraid=gb1&wbraid=wb1"
  );
  assert.equal(data.utm_source, "google");
  assert.equal(data.utm_campaign, "mayorista");
  assert.equal(data.fbclid, "fb1");
  assert.equal(data.gclid, "g1");
  assert.equal(data.gbraid, "gb1");
  assert.equal(data.wbraid, "wb1");
  assert.equal(data.landing_url, "https://www.fylmoda.com.ar/producto/950");
});

test("una navegación sin campaña conserva la campaña guardada", () => {
  const ad = fromSearch("?utm_source=facebook&utm_campaign=promo&fbclid=abc");
  const later = fromSearch("");
  assert.deepEqual(mergeAttribution(ad, later), ad);
});

test("un clic publicitario posterior reemplaza una visita directa", () => {
  const direct = fromSearch("");
  const ad = fromSearch("?gclid=google-click&utm_source=google&utm_campaign=busqueda");
  assert.equal(mergeAttribution(direct, ad).gclid, "google-click");
});

test("otra campaña reemplaza la campaña anterior en el navegador", () => {
  const first = fromSearch("?utm_source=facebook&utm_campaign=uno&fbclid=a");
  const second = fromSearch("?utm_source=google&utm_campaign=dos&gclid=b");
  const merged = mergeAttribution(first, second);
  assert.equal(merged.utm_campaign, "dos");
  assert.equal(merged.gclid, "b");
  assert.equal(merged.fbclid, null);
});

test("la firma cambia cuando cambia la campaña, para volver a enviarla", () => {
  const first = fromSearch("?utm_campaign=uno");
  const second = fromSearch("?utm_campaign=dos");
  assert.notEqual(attributionSignature(first), attributionSignature(second));
});

test("abrir la app instalada no borra la campaña guardada", () => {
  const ad = fromSearch("?utm_source=google&utm_medium=cpc&utm_campaign=mayorista&gclid=g1");
  const app = fromSearch("?utm_source=app_android");
  assert.deepEqual(mergeAttribution(ad, app), ad);
  assert.deepEqual(mergeAttribution(app, ad), ad);
});
