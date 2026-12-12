import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseClosedOrderPricingExtras } from "../admin/orders-domain.js";

describe("parseClosedOrderPricingExtras — Correo Argentino", () => {
  it("usa correo_shipping_cost cuando notes no trae envío", () => {
    const extras = parseClosedOrderPricingExtras({
      notes: null,
      correo_shipping_cost: 15000,
    });
    assert.equal(extras.shippingAmount, 15000);
  });

  it("usa correo_shipping_cost aunque notes.shipping esté vacío", () => {
    const extras = parseClosedOrderPricingExtras({
      notes: JSON.stringify({ shipping: 0, discount: 0 }),
      correo_shipping_cost: 18500,
    });
    assert.equal(extras.shippingAmount, 18500);
  });

  it("toma el mayor entre notes.shipping y correo_shipping_cost", () => {
    const extras = parseClosedOrderPricingExtras({
      notes: JSON.stringify({ shipping: 5000 }),
      correo_shipping_cost: 12000,
    });
    assert.equal(extras.shippingAmount, 12000);
  });

  it("sigue leyendo notes.shipping cuando no hay costo Correo", () => {
    const extras = parseClosedOrderPricingExtras({
      notes: JSON.stringify({ shipping: 9000, discount: 1000 }),
    });
    assert.equal(extras.shippingAmount, 9000);
    assert.equal(extras.discountAmount, 1000);
  });
});
