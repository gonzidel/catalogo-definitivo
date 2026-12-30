/**
 * Tests: columna Vencido — clasificación y cooldown.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  getOrderKanbanColumn,
  matchesExpiredTab,
  isExpiredPendingAdminDisassembly,
  canCloseOrderFromExpiredColumn,
} from "./classification";
import {
  isExpiryWarnCooldownActive,
  isOrderExpiringWithinOneDay,
  EXPIRY_WARN_COOLDOWN_MS,
} from "./deadline";
import type { AdminOrder, AdminOrderItem } from "../../types/orders";

function baseOrder(overrides: Partial<AdminOrder> = {}): AdminOrder {
  const now = Date.now();
  return {
    id: "o1",
    order_number: "A00001",
    status: "active",
    customer_id: "c1",
    total_amount: 1000,
    notes: null,
    source: "customer",
    created_at: new Date(now - 6 * 24 * 60 * 60 * 1000).toISOString(),
    dismantle_at: new Date(now + 12 * 60 * 60 * 1000).toISOString(),
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Prod",
        color: "Negro",
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "picked",
      } as AdminOrderItem,
    ],
    ...overrides,
  };
}

test("status=expired → columna expired", () => {
  const order = baseOrder({
    status: "expired",
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Prod",
        color: null,
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "expired",
      } as AdminOrderItem,
    ],
  });
  assert.equal(matchesExpiredTab(order), true);
  assert.equal(getOrderKanbanColumn(order), "expired");
});

test("status=expired con ítems apartados/reservados (367, stock sin desarmar) → columna expired", () => {
  const item = (id: string, status: string) =>
    ({
      id,
      order_id: "o1",
      variant_id: "v1",
      product_name: "Prod",
      color: "Negro",
      size: "38",
      quantity: 1,
      price_snapshot: 1000,
      status,
    }) as AdminOrderItem;
  const order = baseOrder({
    status: "expired",
    dismantle_at: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
    order_items: [item("i1", "picked"), item("i2", "reserved"), item("i3", "waiting")],
  });
  assert.equal(getOrderKanbanColumn(order), "expired");
});

test("≤1 día para vencer + solo picked → Apartados (amarillo en card)", () => {
  const order = baseOrder();
  assert.equal(isOrderExpiringWithinOneDay(order), true);
  assert.equal(matchesExpiredTab(order), false);
  assert.equal(getOrderKanbanColumn(order), "picked");
});

test("≤1 día + reserved → Activos (no Vencido)", () => {
  const order = baseOrder({
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Picked",
        color: null,
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "picked",
      } as AdminOrderItem,
      {
        id: "i2",
        order_id: "o1",
        variant_id: "v2",
        product_name: "Nuevo",
        color: null,
        size: "40",
        quantity: 1,
        price_snapshot: 1000,
        status: "reserved",
      } as AdminOrderItem,
    ],
  });
  assert.equal(isOrderExpiringWithinOneDay(order), true);
  assert.equal(matchesExpiredTab(order), false);
  assert.equal(getOrderKanbanColumn(order), "active");
});

test("≤1 día + waiting (sin reserved) → Espera (no Vencido)", () => {
  const order = baseOrder({
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Picked",
        color: null,
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "picked",
      } as AdminOrderItem,
      {
        id: "i2",
        order_id: "o1",
        variant_id: "v2",
        product_name: "Espera",
        color: null,
        size: "40",
        quantity: 1,
        price_snapshot: 1000,
        status: "waiting",
      } as AdminOrderItem,
    ],
  });
  assert.equal(isOrderExpiringWithinOneDay(order), true);
  assert.equal(matchesExpiredTab(order), false);
  assert.equal(getOrderKanbanColumn(order), "waiting");
});

test("ya vencido + reserved → expired (hard; desarme pendiente)", () => {
  const past = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const order = baseOrder({
    created_at: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
    dismantle_at: past,
    status: "active",
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Nuevo tarde",
        color: null,
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "reserved",
      } as AdminOrderItem,
    ],
  });
  assert.equal(isExpiredPendingAdminDisassembly(order), true);
  assert.equal(matchesExpiredTab(order), true);
  assert.equal(getOrderKanbanColumn(order), "expired");
});

test("cancelación real con stock pendiente → cancelled (no expired si no vence)", () => {
  const far = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
  const order = baseOrder({
    dismantle_at: far,
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Prod",
        color: null,
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "cancelled",
        cancelled_from_status: "picked",
        order_item_stock_sources: [{ warehouse_id: "w1", qty: 1 }],
      } as AdminOrderItem,
    ],
  });
  assert.equal(matchesExpiredTab(order), false);
  assert.equal(getOrderKanbanColumn(order), "cancelled");
});

test("missing→cancelled no manda a Cancelados si el resto está picked", () => {
  const far = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
  const order = baseOrder({
    dismantle_at: far,
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "A",
        color: null,
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "picked",
      } as AdminOrderItem,
      {
        id: "i2",
        order_id: "o1",
        variant_id: "v2",
        product_name: "B",
        color: null,
        size: "40",
        quantity: 1,
        price_snapshot: 1000,
        status: "cancelled",
        cancelled_from_status: "missing",
        order_item_stock_sources: [{ warehouse_id: "w1", qty: 1 }],
      } as AdminOrderItem,
    ],
  });
  assert.equal(getOrderKanbanColumn(order), "picked");
});

test("vencido pendiente de desarme → expired", () => {
  const past = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const order = baseOrder({
    created_at: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
    dismantle_at: past,
    status: "active",
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Prod",
        color: null,
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "picked",
      } as AdminOrderItem,
    ],
  });
  assert.equal(isExpiredPendingAdminDisassembly(order), true);
  assert.equal(getOrderKanbanColumn(order), "expired");
});

test("≤1 día + picked → se puede cerrar (helper; card ya no está en Vencido)", () => {
  const order = baseOrder(); // dismantle_at ~+12h, solo picked
  assert.equal(getOrderKanbanColumn(order), "picked");
  assert.equal(canCloseOrderFromExpiredColumn(order), true);
});

test("≤1 día + reserved → no cerrar (hay que apartar)", () => {
  const order = baseOrder({
    order_items: [
      {
        id: "i1",
        order_id: "o1",
        variant_id: "v1",
        product_name: "Prod",
        color: "Negro",
        size: "38",
        quantity: 1,
        price_snapshot: 1000,
        status: "reserved",
      } as AdminOrderItem,
    ],
  });
  assert.equal(canCloseOrderFromExpiredColumn(order), false);
});

const HOUR = 60 * 60 * 1000;

test("dentro de las 24 h posteriores al plazo → se puede cerrar", () => {
  const now = Date.now();
  const at = (h: number) => new Date(now - h * HOUR).toISOString();
  assert.equal(canCloseOrderFromExpiredColumn(baseOrder({ dismantle_at: at(1) }), now), true);
  assert.equal(canCloseOrderFromExpiredColumn(baseOrder({ dismantle_at: at(23) }), now), true);
  assert.equal(canCloseOrderFromExpiredColumn(baseOrder({ dismantle_at: at(24) }), now), false);
});

test("retiro diferido (36 h) → sin gracia", () => {
  const now = Date.now();
  const order = baseOrder({
    local_deferred_pickup: true,
    dismantle_at: new Date(now - HOUR).toISOString(),
  });
  assert.equal(canCloseOrderFromExpiredColumn(order, now), false);
});

test("retiro común con cierre pedido → se puede cerrar aunque pasen días", () => {
  const now = Date.now();
  const dismantle_at = new Date(now - 72 * HOUR).toISOString();
  const notes = JSON.stringify({ customer_requested_close: true });
  const transportName = "Retira Local";
  assert.equal(
    canCloseOrderFromExpiredColumn(baseOrder({ dismantle_at, notes, transportName }), now),
    true
  );
  assert.equal(canCloseOrderFromExpiredColumn(baseOrder({ dismantle_at, transportName }), now), false);
  assert.equal(canCloseOrderFromExpiredColumn(baseOrder({ dismantle_at, notes }), now), false);
});

test("status=expired → no cerrar (Desarmar / reopen)", () => {
  const order = baseOrder({ status: "expired" });
  assert.equal(canCloseOrderFromExpiredColumn(order), false);
});

test("cooldown activo dentro de 24h", () => {
  const sentAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  assert.equal(isExpiryWarnCooldownActive(sentAt), true);
});

test("cooldown expirado después de 24h", () => {
  const sentAt = new Date(Date.now() - EXPIRY_WARN_COOLDOWN_MS - 1000).toISOString();
  assert.equal(isExpiryWarnCooldownActive(sentAt), false);
});

test("cooldown null/invalid → false", () => {
  assert.equal(isExpiryWarnCooldownActive(null), false);
  assert.equal(isExpiryWarnCooldownActive("no-date"), false);
});
