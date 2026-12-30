import type { SupabaseClient } from "@supabase/supabase-js";
import {
  needsRealTotal,
  type OrderAmountsEvidence,
  type OrderAmountsInput,
} from "@/lib/orders/order-amounts";

const CONCURRENCY = 4;
const CHUNK = 100;

/** La columna charged_total existe recién con la migración 437. */
let chargedColumnsMissing = false;

function chunks<T>(values: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += CHUNK) out.push(values.slice(i, i + CHUNK));
  return out;
}

async function loadPaymentConfirmed(supabase: SupabaseClient, ids: string[]) {
  const confirmed = new Set<string>();
  for (const part of chunks(ids)) {
    const { data, error } = await supabase
      .from("admin_order_payment_pending")
      .select("order_id")
      .in("order_id", part)
      .not("confirmed_at", "is", null);
    if (error) return confirmed;
    for (const row of data ?? []) confirmed.add(String(row.order_id));
  }
  return confirmed;
}

async function loadChargedTotals(supabase: SupabaseClient, ids: string[]) {
  const charged = new Map<string, number>();
  if (chargedColumnsMissing) return charged;
  for (const part of chunks(ids)) {
    const { data, error } = await supabase
      .from("orders")
      .select("id, charged_total")
      .in("id", part)
      .not("charged_total", "is", null);
    if (error) {
      if (error.code === "42703") chargedColumnsMissing = true;
      return charged;
    }
    for (const row of data ?? []) charged.set(String(row.id), Number(row.charged_total));
  }
  return charged;
}

async function loadRealTotal(supabase: SupabaseClient, orderId: string): Promise<number | null> {
  try {
    const { data, error } = await supabase.rpc("rpc_closed_order_products_total", {
      p_order_id: orderId,
    });
    if (error || data == null || data === "") return null;
    const total = Number(data);
    return Number.isFinite(total) ? total : null;
  } catch {
    return null;
  }
}

/** Lo que hace falta saber de cada pedido además de su fila en `orders`. */
export async function loadOrderAmountsEvidence(
  supabase: SupabaseClient,
  orders: Array<OrderAmountsInput & { id: string }>
): Promise<Map<string, OrderAmountsEvidence>> {
  const ids = orders.map((o) => o.id);
  const [confirmed, charged] = await Promise.all([
    loadPaymentConfirmed(supabase, ids),
    loadChargedTotals(supabase, ids),
  ]);
  const out = new Map<string, OrderAmountsEvidence>(
    orders.map((o) => [
      o.id,
      { paymentConfirmed: confirmed.has(o.id), chargedTotal: charged.get(o.id) ?? null },
    ])
  );

  const pending = orders.filter((o) => needsRealTotal(o, out.get(o.id)));
  let next = 0;
  const worker = async () => {
    while (next < pending.length) {
      const order = pending[next++];
      out.get(order.id)!.realTotal = await loadRealTotal(supabase, order.id);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return out;
}
