/** Postgres local (PGlite) con las funciones de pedidos desplegadas (fixture). */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const PROD_FUNCTIONS = read("test/fixtures/order-totals/prod-functions-2026-12-30.sql");
const SQL_436 = read("supabase/canonical/436_order_total_sync_on_items.sql");

export const ADMIN = "00000000-0000-0000-0000-0000000000ad";

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${ADMIN}'::uuid $$;
CREATE TABLE public.admins (user_id uuid PRIMARY KEY);
INSERT INTO public.admins VALUES ('${ADMIN}');
CREATE TABLE public.customers (id uuid PRIMARY KEY, full_name text, customer_number text);
CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text, customer_id uuid,
  status text, total_amount numeric, notes text, closed_at timestamptz,
  payment_confirmed_at timestamptz, invoice_status text, correo_shipping_cost numeric,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.admin_order_payment_pending (order_id uuid, confirmed_at timestamptz);
CREATE TABLE public.product_variants (id uuid PRIMARY KEY, product_id uuid, reserved_qty int DEFAULT 0);
CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid REFERENCES public.orders ON DELETE CASCADE,
  variant_id uuid, product_name text, color text, size text, quantity int,
  price_snapshot numeric, imagen text, status text, checked_by uuid, checked_at timestamptz,
  admin_confirmed_missing boolean NOT NULL DEFAULT false,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.order_item_stock_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_item_id uuid REFERENCES public.order_items ON DELETE CASCADE,
  warehouse_id uuid, qty int
);
CREATE TABLE public.warehouses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text);
INSERT INTO public.warehouses (code) VALUES ('general'), ('venta-publico');
CREATE TABLE public.variant_warehouse_stock (
  variant_id uuid, warehouse_id uuid, stock_qty int, updated_at timestamptz,
  PRIMARY KEY (variant_id, warehouse_id)
);
CREATE TABLE public.variant_size_warehouse_stock (
  variant_id uuid, warehouse_id uuid, size text, stock_qty int, updated_at timestamptz,
  UNIQUE (variant_id, warehouse_id, size)
);
CREATE TABLE public.variant_sizes (variant_id uuid, size text);
CREATE TABLE public.admin_notifications (
  order_id uuid, order_number text, item_id uuid, product_name text, color text, size text,
  quantity int, customer_name text, customer_number text, notification_type text, message text
);
CREATE TABLE public.promotions (
  id uuid PRIMARY KEY, promo_type text, fixed_amount numeric,
  start_date date, end_date date, status text, updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.promotion_items (promotion_id uuid, product_id uuid, variant_id uuid);
CREATE FUNCTION public.has_all_items_picked(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.order_items WHERE order_id = p AND status <> 'picked')
$$;
`;

const REOPEN_SCHEMA = `
ALTER TABLE public.orders ADD COLUMN dismantle_at timestamptz, ADD COLUMN closed_fulfillment_status text;
CREATE SCHEMA fyl_private;
CREATE FUNCTION fyl_private.admin_order_payload_sha256(j jsonb) RETURNS text LANGUAGE sql AS $$ SELECT md5(j::text) $$;
CREATE FUNCTION fyl_private.normalize_size_admin_order(t text) RETURNS text LANGUAGE sql AS $$ SELECT trim(coalesce(t, '')) $$;
CREATE FUNCTION fyl_private.admin_order_item_qualifies_deduction(j jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE public.admin_order_edit_idempotency (
  idempotency_key uuid PRIMARY KEY, admin_user_id uuid, order_id uuid, payload_hash text,
  status text, response_jsonb jsonb, completed_at timestamptz
);
CREATE TABLE public.admin_order_message_notifications (
  order_id uuid, kind text, dismissed_at timestamptz, copied_at timestamptz
);
CREATE FUNCTION public.fn_compute_order_deadline(t timestamptz, d integer) RETURNS timestamptz
  LANGUAGE sql AS $$ SELECT t + make_interval(days => d) $$;
`;

export async function createDb({ with436, withReopen = false }) {
  const db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(PROD_FUNCTIONS);
  if (with436) await db.exec(SQL_436);
  if (withReopen) {
    await db.exec(REOPEN_SCHEMA);
    await db.exec(read("test/fixtures/order-totals/prod-reopen-functions-2026-12-30.sql"));
  }
  return db;
}

export async function createOrder(db, { status = "active", lines }) {
  const { rows } = await db.query(
    "INSERT INTO public.orders (order_number, status, total_amount) VALUES ('A-TEST', $1, 0) RETURNING id",
    [status]
  );
  const orderId = rows[0].id;
  const items = {};
  for (const [index, line] of lines.entries()) {
    const { rows: variant } = await db.query(
      "INSERT INTO public.product_variants (id, product_id, reserved_qty) VALUES (gen_random_uuid(), gen_random_uuid(), 10) RETURNING id"
    );
    const { rows: item } = await db.query(
      `INSERT INTO public.order_items
         (order_id, variant_id, product_name, color, size, quantity, price_snapshot, status, created_at)
       VALUES ($1, $2, $3, $4, '38', $5, $6, $7, now() + ($8 || ' seconds')::interval)
       RETURNING id`,
      [orderId, variant[0].id, line.name, line.color, line.qty ?? 1, line.price, line.status ?? "reserved", String(index)]
    );
    items[`${line.name} ${line.color}`] = item[0].id;
  }
  // Escribir la columna dispara el trigger que la deja en el canónico.
  await db.query("UPDATE public.orders SET total_amount = 0 WHERE id = $1", [orderId]);
  return { orderId, items };
}

export async function totals(db, orderId) {
  const { rows } = await db.query(
    `SELECT total_amount, public.fn_order_canonical_total(id, notes) AS canonical
       FROM public.orders WHERE id = $1`,
    [orderId]
  );
  return { stored: Number(rows[0].total_amount), canonical: Number(rows[0].canonical) };
}
