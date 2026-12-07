import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyFreshPrices,
  describePriceChange,
  diffCartPrices,
  reconcileOfferFlags,
  type FreshPriceByVariant,
  type PricedCartLine,
} from "./cart-price-changes";

function line(over: Partial<PricedCartLine> & { size?: string } = {}): PricedCartLine & { size: string } {
  return {
    variant_id: "var-1",
    product_name: "Zapatilla X",
    color: "Negro",
    size: "38",
    price_snapshot: 20000,
    is_offer: true,
    synced: true,
    ...over,
  };
}

function fresh(entries: Array<[string, number, boolean, number?]>): FreshPriceByVariant {
  return new Map(
    entries.map(([id, effective, isOffer, list]) => [
      id,
      { effective_price: effective, is_offer: isOffer, list_price: list ?? 25000 },
    ])
  );
}

test("oferta terminada: avisa de 20000 a 25000 y el motivo", () => {
  const changes = diffCartPrices([line()], fresh([["var-1", 25000, false]]));
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.oldPrice, 20000);
  assert.equal(changes[0]?.newPrice, 25000);
  assert.equal(changes[0]?.direction, "up");
  assert.equal(describePriceChange(changes[0]!), "Terminó la oferta");
});

test("oferta nueva: baja de precio y se avisa", () => {
  const changes = diffCartPrices(
    [line({ price_snapshot: 25000, is_offer: false })],
    fresh([["var-1", 20000, true]])
  );
  assert.equal(changes[0]?.direction, "down");
  assert.equal(describePriceChange(changes[0]!), "Ahora está en oferta");
});

test("cambio de lista sin oferta: Subió el precio", () => {
  const changes = diffCartPrices(
    [line({ price_snapshot: 25000, is_offer: false })],
    fresh([["var-1", 27000, false]])
  );
  assert.equal(describePriceChange(changes[0]!), "Subió el precio");
});

test("mismo precio o diferencia menor a la tolerancia: sin aviso", () => {
  assert.deepEqual(diffCartPrices([line()], fresh([["var-1", 20000, true]])), []);
  assert.deepEqual(diffCartPrices([line()], fresh([["var-1", 20000.3, true]])), []);
});

test("un aviso por color aunque haya varios talles", () => {
  const changes = diffCartPrices(
    [line({ size: "38" } as never), line({ size: "39" } as never)],
    fresh([["var-1", 25000, false]])
  );
  assert.equal(changes.length, 1);
});

test("variante ausente o precio vigente inválido: no hay cambio que avisar", () => {
  assert.deepEqual(diffCartPrices([line()], fresh([])), []);
  assert.deepEqual(diffCartPrices([line()], fresh([["var-1", 0, false]])), []);
  assert.deepEqual(diffCartPrices([line()], fresh([["var-1", Number.NaN, false]])), []);
});

test("applyFreshPrices actualiza precio y 🔥 y marca synced=false solo si cambió el precio", () => {
  const items = [
    line({ variant_id: "var-1" }),
    line({ variant_id: "var-2", price_snapshot: 10000, is_offer: false }),
  ];
  const next = applyFreshPrices(
    items,
    fresh([
      ["var-1", 25000, false],
      ["var-2", 10000, false],
    ])
  );
  assert.equal(next[0]?.price_snapshot, 25000);
  assert.equal(next[0]?.is_offer, false);
  assert.equal(next[0]?.synced, false);
  assert.equal(next[1], items[1]); // intacto: misma referencia
});

test("applyFreshPrices deja la línea intacta si no hay precio vigente utilizable", () => {
  const items = [line()];
  const next = applyFreshPrices(items, fresh([]));
  assert.equal(next[0], items[0]);
});

test("reconcileOfferFlags corrige solo la marca de oferta con el precio igual", () => {
  const items = [line({ is_offer: false })]; // otro dispositivo: precio de oferta sin marca
  const next = reconcileOfferFlags(items, fresh([["var-1", 20000, true]]));
  assert.notEqual(next, items);
  assert.equal(next[0]?.is_offer, true);
  assert.equal(next[0]?.price_snapshot, 20000);
});

test("reconcileOfferFlags devuelve la misma referencia si no hay nada que corregir", () => {
  const items = [line()];
  assert.equal(reconcileOfferFlags(items, fresh([["var-1", 20000, true]])), items);
  // is_offer ausente equivale a false
  const noFlag = [line({ is_offer: undefined, price_snapshot: 25000 })];
  assert.equal(reconcileOfferFlags(noFlag, fresh([["var-1", 25000, false]])), noFlag);
});

test("reconcileOfferFlags no toca líneas con cambio de precio pendiente de aceptar", () => {
  const items = [line()];
  assert.equal(reconcileOfferFlags(items, fresh([["var-1", 25000, false]])), items);
});
