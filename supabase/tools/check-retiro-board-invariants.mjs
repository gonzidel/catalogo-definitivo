#!/usr/bin/env node
/**
 * Guardas del tablero Retiro (incidente A60172 / canónica docs/08_RETIRO_LOCAL.md).
 *
 * 1) Estático: el código de membresía NO debe volver a espejar Pedidos→Retiro
 *    por waiting (`orderHasPedidosLocalWaiting` en board-scope / classification /
 *    order-queries; ni `fetchOrderIdsWithWaitingItems` en order-queries).
 * 2) Prod (lectura): lista pedidos operativos con waiting venta-publico sin
 *    señal de Retiro — deben vivir solo en /admin/orders.
 *
 * Uso:
 *   npm run check:retiro-board
 *   FYL_RETIRO_BOARD_SKIP_PROD=1 npm run check:retiro-board   # solo estático
 *
 * Credencial prod: supabase/tools/prod-access.mjs (carpeta base). No imprime claves.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

const MEMBERSHIP_FILES = [
  "nj/lib/orders/board-scope.ts",
  "nj/lib/orders/classification.ts",
  "nj/lib/supabase/order-queries.ts",
];

const FORBIDDEN_IN_MEMBERSHIP = [
  {
    re: /\borderHasPedidosLocalWaiting\b/,
    why: "espejo Pedidos→Retiro por waiting (A60172)",
  },
  {
    re: /\bfetchOrderIdsWithWaitingItems\b/,
    why: "pool waiting metía SEDE/envíos en fetchRetiroOrdersDirect",
  },
];

function checkStatic() {
  const failures = [];
  for (const rel of MEMBERSHIP_FILES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      failures.push(`falta archivo ${rel}`);
      continue;
    }
    const txt = fs.readFileSync(abs, "utf8");
    for (const { re, why } of FORBIDDEN_IN_MEMBERSHIP) {
      if (re.test(txt)) {
        failures.push(`${rel}: usa ${re.source} — ${why}`);
      }
    }
  }

  // A59969: al agregar productos, Postgres reescribe notes con espacio tras ":".
  // La consulta de candidatos de Retiro debe aceptar esa forma.
  const orderQueries = fs.readFileSync(
    path.join(ROOT, "nj/lib/supabase/order-queries.ts"),
    "utf8"
  );
  for (const spaced of [
    `'%"kanban_scope": "local_pickup"%'`,
    `'%"retiro_origin": "%'`,
    `'%"mirrored_from_local_order": true%'`,
    `'%"local_pickup_fulfilled_at": "%'`,
  ]) {
    if (!orderQueries.includes(spaced)) {
      failures.push(
        `order-queries.ts: falta patrón ILIKE con espacio ${spaced} (pedido de Retiro desaparece tras agregar productos)`
      );
    }
  }

  // orderBelongsOnKanban no debe abrir local_pickup para no-locales.
  const boardScope = fs.readFileSync(
    path.join(ROOT, "nj/lib/orders/board-scope.ts"),
    "utf8"
  );
  if (
    /scope === "local_pickup"[\s\S]{0,200}orderHasPedidosLocalWaiting/.test(
      boardScope
    ) ||
    /orderHasPedidosLocalWaiting[\s\S]{0,200}scope === "local_pickup"/.test(
      boardScope
    )
  ) {
    failures.push(
      'board-scope.ts: orderHasPedidosLocalWaiting acoplado a scope local_pickup'
    );
  }

  return failures;
}

function isRetiroSignal(order) {
  if (order.local_deferred_pickup) return true;
  const notes = String(order.notes || "");
  if (notes.includes('"kanban_scope":"local_pickup"')) return true;
  if (notes.includes('"kanban_scope": "local_pickup"')) return true;
  if (notes.includes('"mirrored_from_local_order":true')) return true;
  if (notes.includes('"mirrored_from_local_order": true')) return true;
  if (notes.includes('"local_pickup_fulfilled_at"')) return true;
  if (/"retiro_origin"\s*:\s*"(public_sales|retiro|admin_local)"/.test(notes)) {
    return true;
  }
  return false;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function checkProd() {
  const { restGet } = await import("./prod-access.mjs");

  const warehouses = await restGet("warehouses?select=id,code");
  const ventaPublico = (warehouses || []).find((w) => w.code === "venta-publico")?.id;
  if (!ventaPublico) throw new Error("no se encontró warehouse venta-publico");

  const waitingItems = await restGet(
    "order_items?select=order_id,status,order_item_stock_sources(warehouse_id,qty)&status=eq.waiting"
  );

  const withVp = new Set();
  for (const item of waitingItems || []) {
    const sources = item.order_item_stock_sources || [];
    const hasVp = sources.some(
      (s) => s.warehouse_id === ventaPublico && Number(s.qty) > 0
    );
    if (hasVp && item.order_id) withVp.add(item.order_id);
  }

  if (!withVp.size) {
    return { waiting_vp_orders: 0, pedidos_sin_senal_retiro: [], retiro_legit: 0 };
  }

  const orders = [];
  for (const part of chunk([...withVp], 80)) {
    const q = `orders?select=id,order_number,status,local_deferred_pickup,notes,transport_id,customers(full_name,city)&id=in.(${part.join(",")})`;
    orders.push(...((await restGet(q)) || []));
  }

  const transports = await restGet("transports?select=id,name");
  const transportName = new Map((transports || []).map((t) => [t.id, t.name]));

  const TERMINAL = new Set(["sent", "devolución", "devolucion", "cancelled"]);
  const pedidos = [];
  let retiroLegit = 0;
  for (const order of orders) {
    if (TERMINAL.has(String(order.status || "").trim().toLowerCase())) continue;
    if (isRetiroSignal(order)) {
      retiroLegit += 1;
      continue;
    }
    pedidos.push({
      order_number: order.order_number,
      status: order.status,
      transport: transportName.get(order.transport_id) || "(sin transporte)",
      customer: order.customers?.full_name || null,
      city: order.customers?.city || null,
    });
  }

  return {
    waiting_vp_orders: withVp.size,
    retiro_legit: retiroLegit,
    pedidos_sin_senal_retiro: pedidos,
  };
}

async function main() {
  const staticFails = checkStatic();
  if (staticFails.length) {
    console.error("FAIL check:retiro-board (estático):");
    for (const f of staticFails) console.error(" -", f);
    process.exit(1);
  }
  console.log("OK estático: membresía Retiro sin espejo Pedidos→Retiro por waiting");

  if (process.env.FYL_RETIRO_BOARD_SKIP_PROD === "1") {
    console.log("OK check:retiro-board (prod omitido por FYL_RETIRO_BOARD_SKIP_PROD=1)");
    process.exit(0);
  }

  const prod = await checkProd();
  console.log(
    JSON.stringify(
      {
        check: "retiro-board-prod",
        waiting_vp_orders: prod.waiting_vp_orders,
        retiro_legit_with_vp_waiting: prod.retiro_legit,
        pedidos_vp_waiting_solo_orders: prod.pedidos_sin_senal_retiro.length,
        sample: prod.pedidos_sin_senal_retiro.slice(0, 20),
        note: "Estos pedidos deben verse SOLO en /admin/orders, nunca en /admin/retiro.",
      },
      null,
      2
    )
  );
  console.log("OK check:retiro-board");
  process.exit(0);
}

main().catch((err) => {
  console.error("check:retiro-board error:", err?.message || err);
  process.exit(1);
});
