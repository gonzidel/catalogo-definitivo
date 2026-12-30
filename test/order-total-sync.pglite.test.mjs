/**
 * Causa A (A60694): cancelar un renglón no se descontaba de orders.total_amount.
 * Corre las funciones desplegadas (fixture) en Postgres local (PGlite), sin y con
 * el SQL 436, por cada camino que cambia renglones.
 *
 *   npm run test:order-totals
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ADMIN, createDb, createOrder as createBaseOrder, totals } from "./helpers/order-totals-db.mjs";

/** Renglones de A60694: $56.500 reales + D360 ($19.900) que la clienta quitó. */
const A60694_LINES = [
  { name: "363", color: "Negro", price: 16000 },
  { name: "363", color: "Chocolate", price: 16000 },
  { name: "MO7", color: "Negro", price: 15000 },
  { name: "B6180", color: "Marrón", price: 9500 },
  { name: "D360", color: "Chocolate", price: 19900 },
];

const createOrder = (db, options = {}) => createBaseOrder(db, { lines: A60694_LINES, ...options });

const D360 = "D360 Chocolate";
const withD360 = (patch) =>
  A60694_LINES.map((line) => (line.name === "D360" ? { ...line, ...patch } : line));

const PATHS = [
  {
    name: "rpc_cancel_order_item: la última cancelación (A60694)",
    run: (db, { items }) => db.query("SELECT public.rpc_cancel_order_item($1)", [items[D360]]),
    expected: 56500,
  },
  {
    name: "rpc_cancel_order_item_units: línea completa",
    run: (db, { items }) => db.query("SELECT public.rpc_cancel_order_item_units($1, 1)", [items[D360]]),
    expected: 56500,
  },
  {
    name: "rpc_cancel_order_item_units: parcial de un apartado",
    order: { lines: withD360({ qty: 3, status: "picked" }) },
    run: (db, { items }) => db.query("SELECT public.rpc_cancel_order_item_units($1, 1)", [items[D360]]),
    expected: 96300,
  },
  {
    name: "rpc_split_order_item_status: parte queda sin stock (A60622)",
    order: { lines: withD360({ qty: 2 }) },
    run: (db, { items }) =>
      db.query("SELECT public.rpc_split_order_item_status($1, 1, 0, 1, $2)", [items[D360], ADMIN]),
    expected: 76400,
  },
  {
    name: "cancelar un renglón sin stock no descuenta dos veces",
    order: { lines: withD360({ status: "missing" }) },
    run: (db, { items }) => db.query("SELECT public.rpc_cancel_order_item($1)", [items[D360]]),
    expected: 56500,
  },
  {
    name: "borrado directo del renglón",
    run: (db, { items }) => db.query("DELETE FROM public.order_items WHERE id = $1", [items[D360]]),
    expected: 56500,
  },
  {
    name: "alta directa de un renglón sin escribir el total",
    run: (db, { orderId }) =>
      db.query(
        `INSERT INTO public.order_items (order_id, product_name, quantity, price_snapshot, status)
         VALUES ($1, 'Extra', 1, 1000, 'picked')`,
        [orderId]
      ),
    expected: 77400,
  },
  {
    name: "cambio de precio del renglón (oferta por color)",
    run: (db, { items }) =>
      db.query("UPDATE public.order_items SET price_snapshot = 10000 WHERE id = $1", [items[D360]]),
    expected: 66500,
  },
  {
    name: "rpc_admin_set_order_extras: envío cargado desde admin",
    run: (db, { orderId }) =>
      db.query("SELECT public.rpc_admin_set_order_extras($1, '{\"shipping\":1000}'::jsonb)", [orderId]),
    expected: 77400,
  },
  {
    name: "cierre con un renglón sin stock (369)",
    order: { lines: withD360({ status: "missing" }) },
    run: (db, { orderId }) =>
      db.query("UPDATE public.orders SET status = 'closed' WHERE id = $1", [orderId]),
    expected: 56500,
  },
  {
    name: "cancelación en un pedido ya cerrado",
    order: { status: "closed" },
    run: (db, { items }) => db.query("SELECT public.rpc_cancel_order_item($1)", [items[D360]]),
    expected: 56500,
  },
];

test("sin 436 se reproduce A60694: la tarjeta queda en $76.400 y el real es $56.500", async () => {
  const db = await createDb({ with436: false });
  const order = await createOrder(db);
  await db.query("SELECT public.rpc_cancel_order_item($1)", [order.items[D360]]);
  assert.deepEqual(await totals(db, order.orderId), { stored: 76400, canonical: 56500 });
  await db.close();
});

test("con 436 cada camino deja la tarjeta igual al total real", async (t) => {
  const db = await createDb({ with436: true });
  for (const path_ of PATHS) {
    await t.test(path_.name, async () => {
      const order = await createOrder(db, path_.order);
      await path_.run(db, order);
      assert.deepEqual(await totals(db, order.orderId), {
        stored: path_.expected,
        canonical: path_.expected,
      });
    });
  }
  await db.close();
});
