import assert from "node:assert/strict";
import { test } from "node:test";
import { countLiveOrderItems, describeExistingOrder, describeMoveDestination } from "./existing-order-hint";
import type { AdminOrder, AdminOrderItem } from "@/types/orders";

function item(partial: Partial<AdminOrderItem>): AdminOrderItem {
  return {
    id: "i1",
    order_id: "o1",
    variant_id: "v1",
    product_name: "PR2",
    color: "Negro",
    size: "37",
    quantity: 1,
    price_snapshot: 16000,
    status: "picked",
    ...partial,
  } as AdminOrderItem;
}

function order(partial: Partial<AdminOrder>): AdminOrder {
  return {
    id: "o1",
    order_number: "A59569",
    status: "closed",
    customer_id: "c1",
    total_amount: 0,
    notes: JSON.stringify({ kanban_scope: "local_pickup", retiro_origin: "moved_from_orders" }),
    source: "customer",
    created_at: "2026-11-27T20:50:10Z",
    local_deferred_pickup: false,
    payment_method: "Contra Reembolso",
    transportName: "SEDE",
    order_items: [],
    ...partial,
  } as AdminOrder;
}

test("A59569: cerrado, en Retiro, con todo cancelado → closed_empty en Retiro → Cerrados", () => {
  const o = order({
    order_items: [
      item({ id: "a", status: "cancelled" }),
      item({ id: "b", status: "cancelled" }),
      item({ id: "c", status: "cancelled" }),
      item({ id: "d", status: "cancelled" }),
    ],
  });
  const hint = describeExistingOrder(o);
  assert.equal(hint.kind, "closed_empty");
  assert.equal(hint.boardTitle, "Retiro");
  assert.equal(hint.columnLabel, "Cerrados");
  assert.equal(hint.location, "Retiro → Cerrados");
});

test("cerrado con productos vigentes → closed_with_products", () => {
  const o = order({
    notes: null,
    order_items: [item({ status: "picked" }), item({ id: "x", status: "cancelled" })],
  });
  const hint = describeExistingOrder(o);
  assert.equal(hint.kind, "closed_with_products");
  assert.equal(hint.boardTitle, "Pedidos");
  assert.equal(hint.location, "Pedidos → Cerrados");
});

test("cerrado sin ninguna línea → closed_empty", () => {
  const hint = describeExistingOrder(order({ order_items: [] }));
  assert.equal(hint.kind, "closed_empty");
});

test("pedido activo con productos → open, aunque tenga cancelados", () => {
  const o = order({
    status: "active",
    notes: null,
    order_items: [item({ status: "picked" }), item({ id: "x", status: "cancelled" })],
  });
  assert.equal(describeExistingOrder(o).kind, "open");
});

test("countLiveOrderItems ignora cancelados, vencidos y cantidad 0", () => {
  const o = order({
    order_items: [
      item({ id: "1", status: "cancelled" }),
      item({ id: "2", status: "expired" }),
      item({ id: "3", status: "picked", quantity: 0 }),
      item({ id: "4", status: "missing" }),
    ],
  });
  assert.equal(countLiveOrderItems(o), 1);
});

test("describeMoveDestination: Pedidos → Retiro de un pedido cerrado cae en Retiro → Cerrados", () => {
  const o = order({
    notes: null,
    transportName: "SEDE",
    order_items: [item({ status: "picked" })],
  });
  const dest = describeMoveDestination(o, "shipping");
  assert.equal(dest.title, "Retiro");
  assert.equal(dest.columnLabel, "Cerrados");
  assert.equal(dest.location, "Retiro → Cerrados");
});

test("describeMoveDestination: Retiro → Pedidos nombra el tablero de Pedidos", () => {
  const o = order({ order_items: [item({ status: "picked" })] });
  const dest = describeMoveDestination(o, "local_pickup");
  assert.equal(dest.title, "Pedidos");
  assert.ok(dest.location.startsWith("Pedidos"));
});

