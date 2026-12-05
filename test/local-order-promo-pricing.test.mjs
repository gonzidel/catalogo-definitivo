import test from "node:test";
import assert from "node:assert/strict";
import { computeLocalOrderPromoPricing } from "../admin/orders-domain.js";

const PROMO_2X24 = {
  promotion_id: "p-2x24",
  promo_type: "2xMonto",
  fixed_amount: 24000,
  start_date: "2026-11-30",
  end_date: null,
  variant_ids: ["v1", "v2"],
};

const item = (key, variantId, quantity, price, loadedOn = "2026-12-02") => ({
  key,
  variant_id: variantId,
  quantity,
  price,
  loaded_on: loadedOn,
});

test("2xMonto: 4 unidades de la promo -> 2 ofertas, descuento = lista - monto fijo", () => {
  const r = computeLocalOrderPromoPricing([item("0", "v1", 2, 15000), item("1", "v2", 2, 15000)], [PROMO_2X24]);
  assert.equal(r.discount, 60000 - 48000);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].label, "2 ofertas 2x$24.000");
  assert.equal(r.lines[0].amount, 48000);
  assert.deepEqual(r.coveredQtyByKey, { 0: 2, 1: 2 });
});

test("2xMonto: unidad impar -> el sobrante paga lista y no entra en la oferta", () => {
  const r = computeLocalOrderPromoPricing([item("0", "v1", 3, 15000)], [PROMO_2X24]);
  assert.equal(r.discount, 30000 - 24000);
  assert.equal(r.lines[0].label, "1 oferta 2x$24.000");
  assert.equal(r.coveredQtyByKey["0"], 2);
});

test("una sola unidad no arma oferta", () => {
  const r = computeLocalOrderPromoPricing([item("0", "v1", 1, 15000)], [PROMO_2X24]);
  assert.equal(r.discount, 0);
  assert.deepEqual(r.lines, []);
  assert.deepEqual(r.coveredQtyByKey, {});
});

test("2x1: el par paga el precio promedio de una unidad", () => {
  const promo = { promotion_id: "p-2x1", promo_type: "2x1", start_date: "2026-11-01", end_date: null, variant_ids: ["v1"] };
  const r = computeLocalOrderPromoPricing([item("0", "v1", 2, 10000)], [promo]);
  assert.equal(r.discount, 10000);
  assert.equal(r.lines[0].label, "1 oferta 2x1");
  assert.equal(r.lines[0].amount, 10000);
});

test("unidades cargadas antes del inicio de la promo no entran", () => {
  const r = computeLocalOrderPromoPricing(
    [item("0", "v1", 1, 15000, "2026-11-29"), item("1", "v1", 1, 15000, "2026-11-29")],
    [PROMO_2X24]
  );
  assert.equal(r.discount, 0);
});

test("unidades cargadas despues del fin de la promo no entran; el ultimo dia es inclusivo", () => {
  const promo = { ...PROMO_2X24, end_date: "2026-12-03" };
  const late = computeLocalOrderPromoPricing([item("0", "v1", 2, 15000, "2026-12-04")], [promo]);
  assert.equal(late.discount, 0);
  const lastDay = computeLocalOrderPromoPricing([item("0", "v1", 2, 15000, "2026-12-03")], [promo]);
  assert.equal(lastDay.discount, 6000);
});

test("variantes fuera de la promo y precios <= 0 (devoluciones) no participan", () => {
  const r = computeLocalOrderPromoPricing(
    [item("0", "v9", 2, 15000), item("1", "v1", 2, -15000), item("2", null, 2, 15000), item("3", "v1", 1, 15000)],
    [PROMO_2X24]
  );
  assert.equal(r.discount, 0);
  assert.deepEqual(r.lines, []);
});

test("cada unidad entra en una sola promo", () => {
  const other = { ...PROMO_2X24, promotion_id: "p-b", start_date: "2026-12-01", fixed_amount: 20000 };
  const r = computeLocalOrderPromoPricing([item("0", "v1", 2, 15000)], [other, PROMO_2X24]);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].promotion_id, "p-2x24");
  assert.equal(r.coveredQtyByKey["0"], 2);
});

test("promo que no baja el precio de lista no se aplica", () => {
  const caro = { ...PROMO_2X24, fixed_amount: 40000 };
  const r = computeLocalOrderPromoPricing([item("0", "v1", 2, 15000)], [caro]);
  assert.equal(r.discount, 0);
  assert.deepEqual(r.coveredQtyByKey, {});
});

test("sin promos o sin items devuelve vacio", () => {
  assert.equal(computeLocalOrderPromoPricing([], [PROMO_2X24]).discount, 0);
  assert.equal(computeLocalOrderPromoPricing([item("0", "v1", 2, 15000)], []).discount, 0);
  assert.equal(computeLocalOrderPromoPricing(null, null).discount, 0);
});
