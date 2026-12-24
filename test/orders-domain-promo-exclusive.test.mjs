import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeOrderItemsPromoDiscount,
  floorOrderTotalAr,
} from "../admin/orders-domain.js";

const promoA = {
  promotion_id: "promo-a",
  promo_type: "2xMonto",
  fixed_amount: 24000,
  start_date: "2026-11-30",
  end_date: "2027-01-21",
  variant_ids: ["v1", "v2", "v3", "v4", "v5", "v6", "v7"],
};

const promoB = {
  ...promoA,
  promotion_id: "promo-b",
};

function line(id, variant, price, createdAt, quantity = 1) {
  return { id, variant_id: variant, quantity, price_snapshot: price, created_at: createdAt };
}

describe("computeOrderItemsPromoDiscount", () => {
  it("A60451: 7 unidades, 3 pares y el sobrante a su precio", () => {
    const items = [
      line("1", "b120", 12000, "2026-12-19T20:33:56Z"),
      line("2", "regi", 11000, "2026-12-19T20:33:56Z"),
      line("3", "v1", 16000, "2026-12-19T20:33:56Z"),
      line("4", "v2", 16000, "2026-12-19T20:33:56Z"),
      line("5", "v3", 16000, "2026-12-19T20:33:56Z"),
      line("6", "v4", 16000, "2026-12-21T15:34:32Z"),
      line("7", "v5", 16000, "2026-12-21T15:34:32Z"),
      line("8", "v6", 16500, "2026-12-21T15:36:05Z"),
      line("9", "v7", 16000, "2026-12-21T15:36:05Z"),
    ];
    const discount = computeOrderItemsPromoDiscount(items, [promoA], (item) => item.price_snapshot);
    assert.equal(discount, 24500);
    assert.equal(floorOrderTotalAr(135500 - discount), 111000);
  });

  it("no suma dos promos sobre las mismas unidades", () => {
    const items = [
      line("1", "v1", 16000, "2026-12-19T20:33:56Z"),
      line("2", "v2", 16000, "2026-12-19T20:33:56Z"),
    ];
    const discount = computeOrderItemsPromoDiscount(
      items,
      [promoA, promoB],
      (item) => item.price_snapshot
    );
    assert.equal(discount, 8000);
  });

  it("el sobrante no se promedia", () => {
    const items = [
      line("1", "v1", 16000, "2026-12-19T20:33:56Z"),
      line("2", "v2", 16000, "2026-12-19T20:33:56Z"),
      line("3", "v6", 16500, "2026-12-21T15:36:05Z"),
    ];
    const discount = computeOrderItemsPromoDiscount(items, [promoA], (item) => item.price_snapshot);
    assert.equal(discount, 8000);
  });
});

describe("computeOrderItemsPromoDiscount — sin created_at (PAU, borrador)", () => {
  it("conserva el orden original del array con más de 9 ítems elegibles", () => {
    // Regresión: ordenar por índice como string ("idx:10" < "idx:2") ponía el
    // ítem #10 tercero en vez de último, cubriéndolo con la promo cuando debía
    // quedar como sobrante. El ítem #10 tiene un precio bien distinto (99999)
    // para que el resultado delate el orden incorrecto.
    const items = [];
    for (let i = 0; i < 10; i += 1) {
      items.push({ variant_id: "v1", quantity: 1, price_snapshot: 16000 });
    }
    items.push({ variant_id: "v1", quantity: 1, price_snapshot: 99999 });
    const discount = computeOrderItemsPromoDiscount(
      items,
      [{ ...promoA, variant_ids: ["v1"] }],
      (item) => item.price_snapshot
    );
    // Orden correcto: los primeros 10 (todos a 16000) cubren 5 pares; el último
    // (99999) queda sin descuento, como sobrante.
    assert.equal(discount, 5 * (32000 - 24000));
  });
});

describe("floorOrderTotalAr", () => {
  it("baja a la decena", () => {
    assert.equal(floorOrderTotalAr(48857), 48850);
    assert.equal(floorOrderTotalAr(111071.43), 111070);
    assert.equal(floorOrderTotalAr(111000), 111000);
  });
});
