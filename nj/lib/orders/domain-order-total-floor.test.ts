import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeOrderTotalFromItems,
  floorOrderTotalAr,
  formatOrderTotalAr,
} from "./domain";

test("el total del pedido baja a la decena y no deja decimales", () => {
  assert.equal(floorOrderTotalAr(48857), 48850);
  assert.equal(floorOrderTotalAr(86642.86), 86640);
  assert.equal(floorOrderTotalAr(48850), 48850);
  assert.equal(floorOrderTotalAr(9.99), 0);
  assert.equal(formatOrderTotalAr(86642.86), "$86.640");
  assert.equal(formatOrderTotalAr(48857), "$48.850");
});

test("el total calculado desde ítems también baja a la decena", () => {
  const total = computeOrderTotalFromItems(
    [{ price_snapshot: 16000, quantity: 3 }],
    {
      shipping: 0,
      discount: 0,
      extras_amount: 0,
      extras_percentage: 3,
      extras_label: "",
    }
  );
  // 48000 + 3% = 49440, ya es decena.
  assert.equal(total, 49440);

  const withCents = computeOrderTotalFromItems(
    [{ price_snapshot: 11111, quantity: 1 }],
    {
      shipping: 0,
      discount: 0,
      extras_amount: 0,
      extras_percentage: 0,
      extras_label: "",
    }
  );
  assert.equal(withCents, 11110);
});
