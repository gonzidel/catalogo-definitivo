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

  it("A60451: con el mismo created_at cubre por id, no por el orden del array", () => {
    // PostgREST devolvió primero el 16000 (a90d…) y después el 16500 (10d6…).
    // SQL ordena created_at, id: el 16500 entra al par y el sobrante es 16000.
    const items = [
      line("75070c03-7638-487e-bfba-fec0e9ec8ef8", "b120", 12000, "2026-12-19T20:33:56Z"),
      line("75b965e7-9572-4d2c-89ba-5f9442fb44db", "regi", 11000, "2026-12-19T20:33:56Z"),
      line("c5b4066f-f081-4bad-a9fb-4e448de4e12e", "v1", 16000, "2026-12-19T20:33:56Z"),
      line("78173dd6-907b-45a2-a74f-abc42ff2bc33", "v2", 16000, "2026-12-19T20:33:56Z"),
      line("7c227000-615b-49e7-99c3-4954bc4a5204", "v3", 16000, "2026-12-19T20:33:56Z"),
      line("f7789027-0caa-4bb7-8592-7701afba541c", "v4", 16000, "2026-12-21T15:34:32Z"),
      line("99054b46-99d1-48d4-a71c-a6b39ec246fd", "v5", 16000, "2026-12-21T15:34:32Z"),
      line("a90d41a2-ebc0-45cd-9be6-c0ae020ef17c", "v6", 16000, "2026-12-21T15:36:05Z"),
      line("10d6c367-33ea-4274-b517-a3618f69f871", "v7", 16500, "2026-12-21T15:36:05Z"),
    ];
    const discount = computeOrderItemsPromoDiscount(items, [promoA], (item) => item.price_snapshot);
    assert.equal(discount, 24500);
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
