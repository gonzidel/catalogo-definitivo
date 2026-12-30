/**
 * NEGOCIO CONFIRMADO (30/12/2026): en un pedido cerrado sin pagar queda fijo el
 * precio del cierre; si cambian los productos se recalcula con las promos que
 * regían al cierre; reabrir libera lo fijado. SQL 438 sobre las funciones
 * desplegadas, en Postgres local (PGlite).
 *
 *   npm run test:order-totals
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDb, createOrder, read, totals } from "./helpers/order-totals-db.mjs";

const SQL_438 = read("supabase/canonical/438_order_close_price_lock.sql");
const ROLLBACK_438 = read("supabase/canonical/438_ROLLBACK_order_close_price_lock.sql");

const BACKFILL = read("supabase/canonical/438b_lock_existing_closed_orders.sql");
const PROMO = "00000000-0000-0000-0000-000000000a01";
/** La promo activa que 438b exige sin cambios. */
const PROD_PROMO = "3a4a995d-4d8a-4589-a55d-026a4c68b623";

/** A60607: 19 unidades de $16.000 en promo 2x$24.000 + $61.800 fuera de promo = $293.800. */
const A60607_LINES = [
  ...Array.from({ length: 19 }, (_, i) => ({ name: `PR${i}`, color: "Negro", price: 16000, promo: true })),
  { name: "2000", color: "Negro", price: 16000, qty: 2 },
  { name: "VIRGI", color: "Negro", price: 29800 },
];

const SIMPLE_LINES = [
  { name: "A", color: "Negro", price: 16000, promo: true },
  { name: "B", color: "Negro", price: 16000, promo: true },
  { name: "C", color: "Negro", price: 10000 },
];

async function lockedDb() {
  const db = await createDb({ with436: true });
  await db.exec(SQL_438);
  await db.query(
    `INSERT INTO public.promotions (id, promo_type, fixed_amount, start_date, end_date, status)
     VALUES ($1, '2xMonto', 24000, current_date - 10, current_date + 10, 'active')`,
    [PROMO]
  );
  return db;
}

async function createPromoOrder(db, lines = SIMPLE_LINES, status = "active") {
  const order = await createOrder(db, { lines, status });
  for (const line of lines.filter((l) => l.promo)) {
    await addToPromo(db, order.items[`${line.name} ${line.color}`]);
  }
  await db.query("UPDATE public.orders SET total_amount = 0 WHERE id = $1", [order.orderId]);
  return order;
}

async function addToPromo(db, itemId) {
  await db.query(
    `INSERT INTO public.promotion_items (promotion_id, variant_id)
     SELECT $1, variant_id FROM public.order_items WHERE id = $2`,
    [PROMO, itemId]
  );
}

const close = (db, id) => db.query("UPDATE public.orders SET status = 'closed' WHERE id = $1", [id]);
const setStatus = (db, id, status) =>
  db.query("UPDATE public.orders SET status = $2 WHERE id = $1", [id, status]);
const deactivate = (db) => db.query("UPDATE public.promotions SET status = 'inactive' WHERE id = $1", [PROMO]);
const activeLocks = async (db, orderId) =>
  (
    await db.query(
      "SELECT total_at_lock FROM public.order_price_locks WHERE order_id = $1 AND released_at IS NULL",
      [orderId]
    )
  ).rows;

/** Obliga a recalcular, como cualquier escritura posterior sobre el pedido. */
const recalc = (db, id) => db.query("UPDATE public.orders SET total_amount = 0 WHERE id = $1", [id]);

test("A60607 cierra en $293.800 (la promo se resta una sola vez) y queda fijo", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db, A60607_LINES);
  await close(db, orderId);
  assert.deepEqual(await totals(db, orderId), { stored: 293800, canonical: 293800 });
  assert.equal(Number((await activeLocks(db, orderId))[0].total_at_lock), 293800);

  await deactivate(db);
  await recalc(db, orderId);
  assert.deepEqual(await totals(db, orderId), { stored: 293800, canonical: 293800 });
  await db.close();
});

test("sin 438, desactivar la promo sube el precio de un pedido ya cerrado", async () => {
  const db = await createDb({ with436: true });
  await db.query(
    `INSERT INTO public.promotions (id, promo_type, fixed_amount, start_date, end_date, status)
     VALUES ($1, '2xMonto', 24000, current_date - 10, current_date + 10, 'active')`,
    [PROMO]
  );
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 34000);
  await deactivate(db);
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 42000);
  await db.close();
});

test("promo editada, borrada o quitada del producto después del cierre no cambia el precio", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);

  await db.query("UPDATE public.promotions SET fixed_amount = 30000 WHERE id = $1", [PROMO]);
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 34000);

  await db.query("DELETE FROM public.promotion_items WHERE promotion_id = $1", [PROMO]);
  await db.query("DELETE FROM public.promotions WHERE id = $1", [PROMO]);
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 34000);
  await db.close();
});

test("una promo creada después del cierre no se aplica al cerrado", async () => {
  const db = await lockedDb();
  await deactivate(db);
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 42000);

  await db.query("UPDATE public.promotions SET status = 'active' WHERE id = $1", [PROMO]);
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 42000);
  await db.close();
});

test("si cambian los productos, recalcula con la promo que regía al cierre aunque ya esté desactivada", async () => {
  const db = await lockedDb();
  const { orderId, items } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);

  await db.query("SELECT public.rpc_cancel_order_item($1)", [items["C Negro"]]);
  assert.deepEqual(await totals(db, orderId), { stored: 24000, canonical: 24000 });

  await db.query("SELECT public.rpc_cancel_order_item($1)", [items["B Negro"]]);
  assert.deepEqual(await totals(db, orderId), { stored: 16000, canonical: 16000 });
  await db.close();
});

test("un producto agregado después del cierre entra con las promos del cierre", async () => {
  const db = await lockedDb();
  await db.query("UPDATE public.promotions SET end_date = current_date WHERE id = $1", [PROMO]);
  const { orderId, items } = await createPromoOrder(db);
  await close(db, orderId);
  await db.query("SELECT public.rpc_cancel_order_item($1)", [items["B Negro"]]);
  assert.equal((await totals(db, orderId)).stored, 26000);

  const { rows } = await db.query(
    `INSERT INTO public.order_items (order_id, variant_id, product_name, color, quantity, price_snapshot, status, created_at)
     SELECT order_id, variant_id, 'B', 'Negro', 1, 16000, 'picked', now() + interval '5 days'
     FROM public.order_items WHERE id = $1 RETURNING id`,
    [items["B Negro"]]
  );
  assert.equal(rows.length, 1);
  assert.deepEqual(await totals(db, orderId), { stored: 34000, canonical: 34000 });
  await db.close();
});

test("reabrir libera lo fijado y recalcula con las promos de hoy; volver a cerrar fija de nuevo", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);

  await setStatus(db, orderId, "active");
  assert.equal((await activeLocks(db, orderId)).length, 0);
  assert.deepEqual(await totals(db, orderId), { stored: 42000, canonical: 42000 });

  await close(db, orderId);
  assert.equal(Number((await activeLocks(db, orderId))[0].total_at_lock), 42000);
  await db.close();
});

test("pasar de cerrado a enviado conserva lo fijado", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);
  await setStatus(db, orderId, "sent");
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 34000);
  assert.equal((await activeLocks(db, orderId)).length, 1);
  await db.close();
});

test("rollback: vuelve el cálculo con las promos de hoy y conserva las filas, liberadas", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);
  await db.exec(ROLLBACK_438);
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 42000);
  assert.equal((await activeLocks(db, orderId)).length, 0);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM public.order_price_locks");
  assert.equal(rows[0].n, 1);
  await db.close();
});

test("reaplicar 438 después del rollback no revive el precio de un pedido reabierto", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await db.exec(ROLLBACK_438);
  await setStatus(db, orderId, "active");
  await deactivate(db);
  await db.exec(SQL_438);
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 42000);
  await db.close();
});

/** Pedido cerrado antes de 438: sin lock, con la promo de producción. */
async function closedBeforeMigration(db, orderNumber) {
  await db.query(
    `INSERT INTO public.promotions (id, promo_type, fixed_amount, start_date, end_date, status, updated_at)
     VALUES ($1, '2xMonto', 24000, current_date - 10, current_date + 10, 'active', '2026-12-19 14:38:25+00')`,
    [PROD_PROMO]
  );
  const order = await createOrder(db, { lines: A60607_LINES });
  await db.query(
    `INSERT INTO public.promotion_items (promotion_id, variant_id)
     SELECT $1, variant_id FROM public.order_items WHERE order_id = $2 AND product_name LIKE 'PR%'`,
    [PROD_PROMO, order.orderId]
  );
  await db.query(
    "UPDATE public.orders SET order_number = $2, status = 'closed', closed_at = now() WHERE id = $1",
    [order.orderId, orderNumber]
  );
  await db.query("UPDATE public.orders SET total_amount = 0 WHERE id = $1", [order.orderId]);
  await db.exec(SQL_438);
  return order;
}

test("438b fija los cerrados existentes en el valor aprobado (A60607 $293.800)", async () => {
  const db = await createDb({ with436: true });
  const { orderId } = await closedBeforeMigration(db, "A60607");
  assert.equal((await activeLocks(db, orderId)).length, 0);
  await db.exec(BACKFILL);
  assert.equal(Number((await activeLocks(db, orderId))[0].total_at_lock), 293800);
  await db.query("UPDATE public.promotions SET status = 'inactive'");
  await recalc(db, orderId);
  assert.equal((await totals(db, orderId)).stored, 293800);
  await db.close();
});

test("438b no fija nada si un total ya no da lo aprobado", async () => {
  const db = await createDb({ with436: true });
  const { orderId } = await closedBeforeMigration(db, "A60694");
  await assert.rejects(db.exec(BACKFILL), /totales distintos de lo aprobado/);
  await db.exec("ROLLBACK");
  assert.equal((await activeLocks(db, orderId)).length, 0);
  await db.close();
});

test("438b no fija nada si hay un cerrado sin cobro fuera de la lista", async () => {
  const db = await createDb({ with436: true });
  const { orderId } = await closedBeforeMigration(db, "A60607");
  await db.query("INSERT INTO public.orders (order_number, status, total_amount) VALUES ('A-NUEVO', 'active', 0)");
  await db.query("ALTER TABLE public.orders DISABLE TRIGGER trg_orders_a_price_lock");
  await db.query("UPDATE public.orders SET status = 'closed' WHERE order_number = 'A-NUEVO'");
  await assert.rejects(db.exec(BACKFILL), /no están en la lista aprobada: A-NUEVO/);
  await db.exec("ROLLBACK");
  assert.equal((await activeLocks(db, orderId)).length, 0);
  await db.close();
});

test("438 aborta sin tocar nada si la función desplegada cambió", async () => {
  const db = await createDb({ with436: true });
  await db.exec(
    `CREATE OR REPLACE FUNCTION public.fn_order_promo_discount(p_order_id uuid)
     RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$`
  );
  await assert.rejects(db.exec(SQL_438), /cambió en la base/);
  await db.exec("ROLLBACK");
  const { rows } = await db.query("SELECT to_regclass('public.order_price_locks') AS t");
  assert.equal(rows[0].t, null);
  await db.close();
});
