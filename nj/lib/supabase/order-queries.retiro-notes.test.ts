import assert from "node:assert/strict";
import { test } from "node:test";
import { RETIRO_NOTES_ILIKE_PATTERNS } from "./order-queries";

/** ILIKE con comodines % al inicio y al final: equivale a contains, sin distinguir mayúsculas. */
function matchesAnyPattern(notes: string): boolean {
  const haystack = notes.toLowerCase();
  return RETIRO_NOTES_ILIKE_PATTERNS.some((pattern) =>
    haystack.includes(pattern.replace(/^%|%$/g, "").toLowerCase())
  );
}

test("candidato Retiro incluye notes compactas del front", () => {
  assert.equal(
    matchesAnyPattern(
      '{"kanban_scope":"local_pickup","retiro_origin":"moved_from_orders"}'
    ),
    true
  );
});

test("candidato Retiro incluye notes reescritas por jsonb::text (A59969)", () => {
  const notes =
    '{"discount": 0, "shipping": 0, "pau_source": true, "kanban_scope": "local_pickup", "extras_amount": 0, "retiro_origin": "moved_from_orders", "extras_percentage": 0, "moved_to_local_at": "2026-12-22T12:14:57.783Z"}';
  assert.equal(matchesAnyPattern(notes), true);
});

test("candidato Retiro incluye espejo y cobro local con espacio", () => {
  assert.equal(matchesAnyPattern('{"mirrored_from_local_order": true}'), true);
  assert.equal(
    matchesAnyPattern('{"local_pickup_fulfilled_at": "2026-12-22T12:00:00Z"}'),
    true
  );
  assert.equal(matchesAnyPattern('{"retiro_origin": "public_sales"}'), true);
});

test("pedido de Pedidos sin señal de local no entra por estos patrones", () => {
  assert.equal(
    matchesAnyPattern('{"pau_source": true, "kanban_scope": "shipping"}'),
    false
  );
  assert.equal(matchesAnyPattern('{"pau_source": true}'), false);
});
