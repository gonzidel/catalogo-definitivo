/**
 * NEGOCIO CONFIRMADO (30/12/2026): en un pedido cerrado sin pagar queda fijo el
 * precio del cierre; si cambian los productos sin reabrirlo se recalcula con las
 * promos del cierre; al reabrirlo lo que tenía conserva el descuento y lo que se
 * agrega va al precio del día, sin formar par con lo anterior.
 * Paquete 438 sobre las funciones desplegadas, en Postgres local (PGlite).
 *
 *   npm run test:order-totals
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { ADMIN, createDb, createOrder, read, totals } from "./helpers/order-totals-db.mjs";

const SQL_438 = read("supabase/canonical/438_order_close_price_lock.sql");
const ROLLBACK_438 = read("supabase/canonical/438_ROLLBACK_order_close_price_lock.sql");

/** La promo activa que el paquete exige sin cambios. */
const PROD_PROMO = "3a4a995d-4d8a-4589-a55d-026a4c68b623";
const PROMO = PROD_PROMO;

/** El paquete con otra lista de pedidos ya cerrados. */
function packageWith(list) {
  const [head, rest] = SQL_438.split(/-- >>> LISTA[^\n]*\n/);
  const tail = rest.slice(rest.indexOf("-- <<< FIN DE LA LISTA"));
  const rows = list.map(([number, total]) => `('${number}', ${total})`).join(", ");
  return `${head}INSERT INTO _lock_expected VALUES ${rows};\n${tail}`;
}

/** A60607: 19 unidades de $16.000 en promo 2x$24.000 + $61.800 fuera de promo = $293.800. */
const A60607_LINES = [
  ...Array.from({ length: 19 }, (_, i) => ({ name: `PR${i}`, color: "Negro", price: 16000, promo: true })),
  { name: "2000", color: "Negro", price: 16000, qty: 2 },
  { name: "VIRGI", color: "Negro", price: 29800 },
];

/** Un par (A+B) a $24.000 y C fuera de promo: $34.000. */
const SIMPLE_LINES = [
  { name: "A", color: "Negro", price: 16000, promo: true },
  { name: "B", color: "Negro", price: 16000, promo: true },
  { name: "C", color: "Negro", price: 10000 },
];

/** Un par y una unidad de promo sin pareja: $40.000. */
const ODD_LINES = [
  { name: "A", color: "Negro", price: 16000, promo: true },
  { name: "B", color: "Negro", price: 16000, promo: true },
  { name: "C", color: "Negro", price: 16000, promo: true },
];

async function insertPromo(db, id = PROMO, fixed = 24000) {
  await db.query(
    `INSERT INTO public.promotions (id, promo_type, fixed_amount, start_date, end_date, status, updated_at)
     VALUES ($1, '2xMonto', $2, current_date - 10, current_date + 10, 'active', '2026-12-19 14:38:25+00')`,
    [id, fixed]
  );
}

async function lockedDb() {
  const db = await createDb({ with436: true, withReopen: true });
  await db.exec(SQL_438);
  await insertPromo(db);
  return db;
}

async function addToPromo(db, itemId, promo = PROMO) {
  await db.query(
    `INSERT INTO public.promotion_items (promotion_id, variant_id)
     SELECT $1, variant_id FROM public.order_items WHERE id = $2`,
    [promo, itemId]
  );
}

async function createPromoOrder(db, lines = SIMPLE_LINES, status = "active") {
  const order = await createOrder(db, { lines, status });
  for (const line of lines.filter((l) => l.promo)) {
    await addToPromo(db, order.items[`${line.name} ${line.color}`]);
  }
  await db.query("UPDATE public.orders SET total_amount = 0, customer_id = $2 WHERE id = $1", [
    order.orderId,
    ADMIN,
  ]);
  return order;
}

/** Variante nueva, opcionalmente en promo. */
async function newVariant(db, promo = PROMO) {
  const { rows } = await db.query(
    "INSERT INTO public.product_variants (id, product_id) VALUES (gen_random_uuid(), gen_random_uuid()) RETURNING id"
  );
  if (promo) {
    await db.query("INSERT INTO public.promotion_items (promotion_id, variant_id) VALUES ($1, $2)", [
      promo,
      rows[0].id,
    ]);
  }
  return rows[0].id;
}

async function addItem(db, orderId, variantId, price = 16000, qty = 1) {
  const { rows } = await db.query(
    `INSERT INTO public.order_items
       (order_id, variant_id, product_name, color, size, quantity, price_snapshot, status, created_at)
     VALUES ($1, $2, 'N', 'Negro', '38', $3, $4, 'picked', now() + interval '1 minute') RETURNING id`,
    [orderId, variantId, qty, price]
  );
  return rows[0].id;
}

const variantOf = async (db, itemId) =>
  (await db.query("SELECT variant_id FROM public.order_items WHERE id = $1", [itemId])).rows[0].variant_id;

const setStatus = (db, id, status) =>
  db.query("UPDATE public.orders SET status = $2 WHERE id = $1", [id, status]);
const close = async (db, id) => {
  await db.query("UPDATE public.orders SET status = 'closed', closed_at = now() WHERE id = $1", [id]);
};
const reopen = (db, id) => db.query("SELECT public.rpc_customer_reopen_order_for_editing($1)", [id]);
const deactivate = (db, promo = PROMO) =>
  db.query("UPDATE public.promotions SET status = 'inactive' WHERE id = $1", [promo]);
const lockOf = async (db, orderId) =>
  (
    await db.query(
      "SELECT * FROM public.order_price_locks WHERE order_id = $1 AND released_at IS NULL",
      [orderId]
    )
  ).rows[0];
/** Obliga a recalcular, como cualquier escritura posterior sobre el pedido. */
const recalc = (db, id) => db.query("UPDATE public.orders SET total_amount = 0 WHERE id = $1", [id]);
const stored = async (db, id) => {
  await recalc(db, id);
  return (await totals(db, id)).stored;
};

test("A60607 cierra en $293.800 (la promo se resta una sola vez) y queda fijo", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db, A60607_LINES);
  await close(db, orderId);
  assert.deepEqual(await totals(db, orderId), { stored: 293800, canonical: 293800 });
  assert.equal(Number((await lockOf(db, orderId)).total_at_lock), 293800);
  await deactivate(db);
  assert.equal(await stored(db, orderId), 293800);
  await db.close();
});

test("sin 438, desactivar la promo sube el precio de un pedido ya cerrado", async () => {
  const db = await createDb({ with436: true });
  await insertPromo(db);
  const order = await createOrder(db, { lines: SIMPLE_LINES });
  for (const name of ["A Negro", "B Negro"]) await addToPromo(db, order.items[name]);
  await setStatus(db, order.orderId, "closed");
  assert.equal(await stored(db, order.orderId), 34000);
  await deactivate(db);
  assert.equal(await stored(db, order.orderId), 42000);
  await db.close();
});

test("promo editada o borrada después del cierre no cambia el precio; una nueva no se aplica", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await db.query("UPDATE public.promotions SET fixed_amount = 30000 WHERE id = $1", [PROMO]);
  assert.equal(await stored(db, orderId), 34000);
  await db.query("DELETE FROM public.promotion_items");
  await db.query("DELETE FROM public.promotions");
  assert.equal(await stored(db, orderId), 34000);

  const later = await createPromoOrder(db, [{ name: "Z", color: "Negro", price: 16000, qty: 2 }]);
  await close(db, later.orderId);
  await insertPromo(db);
  await addToPromo(db, later.items["Z Negro"]);
  assert.equal(await stored(db, later.orderId), 32000);
  await db.close();
});

test("cerrado sin reabrir: quitar y agregar usa las promos del cierre", async () => {
  const db = await lockedDb();
  const { orderId, items } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);
  await db.query("SELECT public.rpc_cancel_order_item($1)", [items["B Negro"]]);
  assert.equal(await stored(db, orderId), 26000);
  await addItem(db, orderId, await variantOf(db, items["B Negro"]));
  assert.equal(await stored(db, orderId), 34000);
  await db.close();
});

test("agregar desde admin sin reabrir (RPC atómica): promos del cierre y sigue cerrado", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db, ODD_LINES);
  const variant = await newVariant(db);
  await close(db, orderId);
  await deactivate(db);
  const { rows } = await db.query(
    "SELECT public.rpc_admin_add_order_items_atomic($1, $2::jsonb, $3) AS r",
    [
      orderId,
      JSON.stringify({
        expected_status: "closed",
        items: [{ variant_id: variant, product_name: "D", quantity: 1, price_snapshot: 16000 }],
      }),
      randomUUID(),
    ]
  );
  assert.equal(rows[0].r.order_status, "closed");
  // C (sin pareja) + D forman el par con la promo del cierre: 2 x $24.000.
  assert.equal(Number(rows[0].r.total_amount), 48000);
  assert.deepEqual(await totals(db, orderId), { stored: 48000, canonical: 48000 });
  const lock = await lockOf(db, orderId);
  assert.deepEqual(lock.kept, []);
  assert.equal(lock.reopened_at, null);
  await db.close();
});

const REOPEN_PATHS = {
  "editar (clienta)": reopen,
  "rpc_reopen_order": (db, id) => db.query("SELECT public.rpc_reopen_order($1)", [id]),
  "volver a apartados (admin)": (db, id) => db.query("SELECT public.rpc_revert_order_to_picked($1)", [id]),
  "UPDATE directo (enviar al local sin RPC)": (db, id) => setStatus(db, id, "active"),
};

for (const [name, path] of Object.entries(REOPEN_PATHS)) {
  test(`reabrir por ${name}: conserva el descuento aunque la promo haya terminado`, async () => {
    const db = await lockedDb();
    const { orderId } = await createPromoOrder(db);
    await close(db, orderId);
    await deactivate(db);
    await path(db, orderId);
    assert.deepEqual(await totals(db, orderId), { stored: 34000, canonical: 34000 });
    assert.equal(await stored(db, orderId), 34000);
    assert.ok((await lockOf(db, orderId)).reopened_at);
    await db.close();
  });
}

test("reabierto: lo agregado va al precio del día y no forma par con lo anterior", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db, ODD_LINES);
  await close(db, orderId);
  await reopen(db, orderId);
  assert.equal(await stored(db, orderId), 40000);

  // La promo sigue: D no se empareja con C (viejo sin pareja).
  await addItem(db, orderId, await newVariant(db));
  assert.equal(await stored(db, orderId), 56000);
  // E sí se empareja con D, que también es nuevo.
  await addItem(db, orderId, await newVariant(db));
  assert.equal(await stored(db, orderId), 64000);
  // Si la promo termina mientras sigue abierto, los nuevos pierden el 2x y los viejos no.
  await deactivate(db);
  assert.equal(await stored(db, orderId), 72000);
  await db.close();
});

test("reabierto: otra unidad del mismo producto ya no conserva precio de la promo terminada", async () => {
  const db = await lockedDb();
  const { orderId, items } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);
  await reopen(db, orderId);
  const variant = await variantOf(db, items["A Negro"]);
  await addItem(db, orderId, variant);
  await addItem(db, orderId, variant);
  assert.equal(await stored(db, orderId), 66000);
  await db.close();
});

test("reabierto: quitar un producto viejo y volver a agregarlo lo cobra al precio del día", async () => {
  const db = await lockedDb();
  const { orderId, items } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);
  await reopen(db, orderId);
  const variant = await variantOf(db, items["B Negro"]);
  await db.query("SELECT public.rpc_cancel_order_item($1)", [items["B Negro"]]);
  assert.equal(await stored(db, orderId), 26000);
  await addItem(db, orderId, variant);
  assert.equal(await stored(db, orderId), 42000);
  await db.close();
});

test("reabierto: separar unidades (borra y crea renglones) no pierde el descuento", async () => {
  const db = await lockedDb();
  const { orderId, items } = await createPromoOrder(db, [
    { name: "A", color: "Negro", price: 16000, qty: 2, promo: true },
    { name: "C", color: "Negro", price: 10000 },
  ]);
  await close(db, orderId);
  await deactivate(db);
  await reopen(db, orderId);
  await db.query("SELECT public.rpc_split_order_item_status($1, 1, 1, 0, $2)", [items["A Negro"], ADMIN]);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM public.order_items WHERE order_id = $1", [
    orderId,
  ]);
  assert.equal(rows[0].n, 3);
  assert.equal(await stored(db, orderId), 34000);
  const lock = await lockOf(db, orderId);
  assert.equal(lock.kept[0].items.reduce((n, i) => n + Number(i.qty), 0), 3);
  await db.close();
});

test("reabrir, agregar y volver a cerrar: cada tanda conserva lo suyo en la reapertura siguiente", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db, ODD_LINES);
  await close(db, orderId);
  await reopen(db, orderId);
  await addItem(db, orderId, await newVariant(db));
  await addItem(db, orderId, await newVariant(db));
  await close(db, orderId);
  assert.equal(await stored(db, orderId), 64000);
  await deactivate(db);
  assert.equal(await stored(db, orderId), 64000);

  await reopen(db, orderId);
  assert.equal(await stored(db, orderId), 64000);
  assert.equal((await lockOf(db, orderId)).kept.length, 2);
  await db.close();
});

test("reabierto y vuelto a cerrar: lo que se agrega sin reabrir no se empareja con la tanda vieja", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db, ODD_LINES);
  await close(db, orderId);
  await reopen(db, orderId);
  const [d, e] = [await newVariant(db), await newVariant(db)];
  await close(db, orderId);
  await addItem(db, orderId, d);
  assert.equal(await stored(db, orderId), 56000);
  await addItem(db, orderId, e);
  assert.equal(await stored(db, orderId), 64000);
  await db.close();
});

test("reabierto y enviado sin volver a cerrar: queda fijo lo nuevo con las promos de ese momento", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await reopen(db, orderId);
  await addItem(db, orderId, await newVariant(db));
  await addItem(db, orderId, await newVariant(db));
  await setStatus(db, orderId, "sent");
  await deactivate(db);
  assert.equal(await stored(db, orderId), 58000);
  assert.equal((await lockOf(db, orderId)).reopened_at, null);
  await db.close();
});

test("pasar de cerrado a enviado conserva lo fijado", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);
  await setStatus(db, orderId, "sent");
  assert.equal(await stored(db, orderId), 34000);
  await db.close();
});

test("cerrado cobrado antes del paquete (sin fila): al reabrirlo conserva el descuento", async () => {
  const db = await createDb({ with436: true, withReopen: true });
  await insertPromo(db);
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await db.query("UPDATE public.orders SET invoice_status = 'approved', order_number = 'A-PAGO' WHERE id = $1", [
    orderId,
  ]);
  await db.exec(SQL_438);
  assert.equal(await lockOf(db, orderId), undefined);
  await reopen(db, orderId);
  await deactivate(db);
  assert.equal(await stored(db, orderId), 34000);
  await db.close();
});

test("rpc_order_promo_detail informa el descuento y las unidades cubiertas", async () => {
  const db = await lockedDb();
  const { orderId, items } = await createPromoOrder(db);
  await close(db, orderId);
  await reopen(db, orderId);
  await deactivate(db);
  const { rows } = await db.query("SELECT public.rpc_order_promo_detail($1) AS d", [orderId]);
  assert.equal(Number(rows[0].d.discount), 8000);
  assert.equal(rows[0].d.lines.length, 1);
  assert.equal(Number(rows[0].d.lines[0].pairs), 1);
  assert.equal(Number(rows[0].d.covered[items["A Negro"]]), 1);
  assert.equal(Number(rows[0].d.covered[items["B Negro"]]), 1);
  await db.close();
});

/** Pedido que ya existía antes de aplicar el paquete, con la promo de producción. */
async function existingOrder(db, orderNumber, status = "closed", lines = A60607_LINES) {
  const order = await createPromoOrder(db, lines);
  await db.query("UPDATE public.orders SET order_number = $2 WHERE id = $1", [order.orderId, orderNumber]);
  if (status !== "active") {
    await close(db, order.orderId);
    if (status !== "closed") await setStatus(db, order.orderId, status);
  }
  await recalc(db, order.orderId);
  return order;
}

async function beforeDb() {
  const db = await createDb({ with436: true, withReopen: true });
  await insertPromo(db);
  return db;
}

test("paquete: fija los cerrados de la lista en el valor aprobado sin mover totales; no toca enviados", async () => {
  const db = await beforeDb();
  const listed = await existingOrder(db, "A60607");
  const sent = await existingOrder(db, "A-ENVIADO", "sent", SIMPLE_LINES);
  await db.exec(packageWith([["A60607", 293800]]));
  assert.equal(Number((await lockOf(db, listed.orderId)).total_at_lock), 293800);
  assert.equal(await lockOf(db, sent.orderId), undefined);
  assert.equal((await totals(db, listed.orderId)).stored, 293800);
  assert.equal((await totals(db, sent.orderId)).stored, 34000);
  await deactivate(db);
  assert.equal(await stored(db, listed.orderId), 293800);
  await db.close();
});

test("paquete: se puede correr dos veces", async () => {
  const db = await beforeDb();
  const { orderId } = await existingOrder(db, "A60607");
  await db.exec(packageWith([["A60607", 293800]]));
  await db.exec(packageWith([["A60607", 293800]]));
  const { rows } = await db.query("SELECT count(*)::int AS n FROM public.order_price_locks");
  assert.equal(rows[0].n, 1);
  assert.equal((await totals(db, orderId)).stored, 293800);
  await db.close();
});

async function assertNothingApplied(db) {
  const { rows } = await db.query(
    `SELECT to_regclass('public.order_price_locks') AS t,
            (SELECT count(*)::int FROM pg_trigger
              WHERE tgname IN ('trg_orders_a_price_lock', 'trg_order_items_price_layers')) AS triggers`
  );
  assert.deepEqual(rows[0], { t: null, triggers: 0 });
}

for (const [name, setup, list, error] of [
  ["un total ya no da lo aprobado", null, [["A60607", 76400]], /totales distintos de lo aprobado/],
  [
    "hay un cerrado sin cobro fuera de la lista",
    (db) => existingOrder(db, "A-NUEVO", "closed", SIMPLE_LINES),
    [["A60607", 293800]],
    /no están en la lista aprobada: A-NUEVO/,
  ],
  [
    "las promos cambiaron",
    (db) => db.query("UPDATE public.promotions SET updated_at = now()"),
    [["A60607", 293800]],
    /las promos cambiaron/,
  ],
  [
    "la función desplegada cambió",
    (db) =>
      db.exec(`CREATE OR REPLACE FUNCTION public.fn_order_promo_discount(p_order_id uuid)
               RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric $$`),
    [["A60607", 293800]],
    /cambió en la base/,
  ],
]) {
  test(`paquete: no aplica nada si ${name}`, async () => {
    const db = await beforeDb();
    await existingOrder(db, "A60607");
    await setup?.(db);
    await assert.rejects(db.exec(packageWith(list)), error);
    await db.exec("ROLLBACK");
    await assertNothingApplied(db);
    await db.close();
  });
}

test("rollback: vuelve el cálculo con las promos de hoy y conserva las filas, liberadas", async () => {
  const db = await lockedDb();
  const { orderId } = await createPromoOrder(db);
  await close(db, orderId);
  await deactivate(db);
  await db.exec(ROLLBACK_438);
  assert.equal(await stored(db, orderId), 42000);
  assert.equal(await lockOf(db, orderId), undefined);
  const { rows } = await db.query(
    `SELECT (SELECT count(*)::int FROM public.order_price_locks) AS locks,
            to_regprocedure('public.fn_order_promo_detail(uuid)') AS detail`
  );
  assert.deepEqual(rows[0], { locks: 1, detail: null });
  await reopen(db, orderId);
  await db.close();
});

test("rollback deja la función desplegada byte a byte", async () => {
  const db = await createDb({ with436: true });
  const source = async () =>
    (await db.query("SELECT md5(prosrc) AS h FROM pg_proc WHERE proname = 'fn_order_promo_discount'")).rows[0].h;
  const before = await source();
  await db.exec(SQL_438);
  await db.exec(ROLLBACK_438);
  assert.equal(await source(), before);
  await db.close();
});
