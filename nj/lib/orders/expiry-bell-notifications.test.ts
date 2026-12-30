import assert from "node:assert/strict";
import { test } from "node:test";
import { orderQualifiesForExpiryBell } from "./expiry-bell-notifications";
import type { AdminOrder, AdminOrderItem } from "@/types/orders";

function orderExpiringToday(overrides: Partial<AdminOrder> = {}, quantity = 1): AdminOrder {
  const now = Date.now();
  return {
    id: "o1",
    order_number: "A1",
    status: "closing_soon",
    customer_id: "c1",
    total_amount: 1000,
    notes: null,
    source: "customer",
    created_at: new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString(),
    dismantle_at: new Date(now + 60 * 1000).toISOString(),
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Prod",
        color: "Negro",
        size: "38",
        quantity,
        price_snapshot: 1000,
        status: "picked",
      } as AdminOrderItem,
    ],
    ...overrides,
  };
}

test("la campana avisa desde 1 producto, igual que el mínimo para cerrar", () => {
  assert.equal(orderQualifiesForExpiryBell(orderExpiringToday()), true);
  assert.equal(orderQualifiesForExpiryBell(orderExpiringToday({}, 4)), true);
});

test("la campana no avisa pedidos vacíos ni cargados por el equipo", () => {
  assert.equal(orderQualifiesForExpiryBell(orderExpiringToday({ order_items: [] })), false);
  assert.equal(orderQualifiesForExpiryBell(orderExpiringToday({ source: "admin" })), false);
});
