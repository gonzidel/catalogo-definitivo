import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatPickupDeadlineForMessage,
  formatPickupDeadlineForRetiroReadyMessage,
  buildRetiroLocalCustomerStatusMessage,
} from "./customer-status-message";

const FIXED_NOW = new Date("2026-12-15T15:00:00-03:00").getTime();

test("formatPickupDeadlineForMessage: plazo pasado no dice hoy", () => {
  const past = new Date("2026-12-09T15:00:00-03:00");
  assert.equal(formatPickupDeadlineForMessage(past, FIXED_NOW), null);
  assert.equal(formatPickupDeadlineForRetiroReadyMessage(past, FIXED_NOW), null);
});

test("formatPickupDeadlineForMessage: hoy / mañana / fecha", () => {
  const today = new Date("2026-12-15T15:00:00-03:00");
  const tomorrow = new Date("2026-12-16T15:00:00-03:00");
  const later = new Date("2026-12-18T15:00:00-03:00");
  assert.match(formatPickupDeadlineForMessage(today, FIXED_NOW) || "", /^hoy a las/);
  assert.match(formatPickupDeadlineForMessage(tomorrow, FIXED_NOW) || "", /^mañana a las/);
  assert.match(formatPickupDeadlineForMessage(later, FIXED_NOW) || "", /^el 18\/12 a las/);
});

test("buildRetiroLocalCustomerStatusMessage omite plazo si label null (vencido)", () => {
  const msg = buildRetiroLocalCustomerStatusMessage({
    confirmedCount: 2,
    missingLabels: [],
    pickupDeadlineLabel: null,
    orderNumber: "A60100",
  });
  assert.match(msg, /listo para retirar/);
  assert.doesNotMatch(msg, /Tenés tiempo hasta/);
  assert.doesNotMatch(msg, /hoy a las/);
});
