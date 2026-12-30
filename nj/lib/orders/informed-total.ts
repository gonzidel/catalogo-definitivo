/**
 * Último total informado a la clienta (último aviso de cierre copiado) contra el
 * total vigente. Espejo de evaluateInformedTotal en admin/order-amounts.js.
 * No envía nada: solo arma el texto actualizado y registra lo que se copió.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { floorOrderTotalAr } from "@/lib/orders/domain";
import {
  parseClosedNoticeAmounts,
  rewriteClosedNoticeAmounts,
} from "@/lib/orders/closed-message-total";
import {
  needsRealTotal,
  resolveOrderAmounts,
  type OrderAmounts,
} from "@/lib/orders/order-amounts";
import { loadOrderAmountsEvidence } from "@/lib/orders/order-amounts-loader";

export const CLOSED_NOTICE_KINDS = [
  "customer_closed_cod",
  "customer_closed_transfer",
  "customer_closed_correo",
];

const CORREO_KIND = "customer_closed_correo";
const CHUNK = 100;

export interface NoticeRow {
  id: string;
  order_id: string;
  kind: string;
  message: string;
  customer_name: string | null;
  customer_phone: string | null;
  copied_at: string | null;
  dismissed_at: string | null;
  created_at: string;
}

export interface InformedTotal {
  informed: number;
  informedAt: string;
  current: number;
  /** El total vigente es distinto del informado. */
  differs: boolean;
  template: NoticeRow;
  updatedText: string | null;
}

// Las filas agregadas al copiar traen copied_at del reloj de la PC; created_at es del servidor.
function informedTime(row: NoticeRow): number {
  return Math.max(Date.parse(row.copied_at!), Date.parse(row.created_at) || 0);
}

function newest(rows: NoticeRow[], time: (row: NoticeRow) => number): NoticeRow | null {
  return [...rows].sort((a, b) => time(b) - time(a))[0] ?? null;
}

/** Null si no hay un aviso copiado o si ya se entregó en el local. */
export function evaluateInformedTotal(
  rows: NoticeRow[],
  amounts: Pick<OrderAmounts, "products" | "shipping" | "total" | "unverified" | "delivered">
): InformedTotal | null {
  if (amounts.unverified || amounts.delivered) return null;
  const notices = rows.filter((row) => CLOSED_NOTICE_KINDS.includes(row.kind));
  const informedRow = newest(
    notices.filter((row) => row.copied_at && parseClosedNoticeAmounts(row.message, row.kind)),
    informedTime
  );
  if (!informedRow) return null;
  const pending = newest(
    notices.filter((row) => !row.copied_at && !row.dismissed_at),
    (row) => Date.parse(row.created_at)
  );
  const template = pending ?? informedRow;

  const totalFor = (kind: string) => (kind === CORREO_KIND ? amounts.total : amounts.products);
  const current = totalFor(informedRow.kind);
  // El redondeo a la decena es solo de productos: el envío de Correo va exacto.
  const informedAmounts = parseClosedNoticeAmounts(informedRow.message, informedRow.kind)!;
  const informed =
    informedRow.kind === CORREO_KIND ? informedAmounts.total : floorOrderTotalAr(informedAmounts.total);

  const isCorreo = template.kind === CORREO_KIND;
  const updatedText =
    parseClosedNoticeAmounts(template.message, template.kind) && (!isCorreo || amounts.shipping > 0)
      ? rewriteClosedNoticeAmounts(template.message, {
          products: amounts.products,
          shipping: isCorreo ? amounts.shipping : null,
          total: totalFor(template.kind),
        })
      : null;

  return {
    informed,
    informedAt: informedRow.copied_at!,
    current,
    differs: informed !== current,
    template,
    updatedText,
  };
}

const NOTICE_COLUMNS =
  "id, order_id, kind, message, customer_name, customer_phone, copied_at, dismissed_at, created_at";

export async function loadClosedNotices(
  supabase: SupabaseClient,
  orderIds: string[]
): Promise<Map<string, NoticeRow[]>> {
  const out = new Map<string, NoticeRow[]>();
  for (let i = 0; i < orderIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("admin_order_message_notifications")
      .select(NOTICE_COLUMNS)
      .in("order_id", orderIds.slice(i, i + CHUNK))
      .in("kind", CLOSED_NOTICE_KINDS);
    if (error) return out;
    for (const row of (data ?? []) as NoticeRow[]) {
      const list = out.get(row.order_id);
      if (list) list.push(row);
      else out.set(row.order_id, [row]);
    }
  }
  return out;
}

export type FreshInformedTotal =
  | { ok: false; reason: string }
  | { ok: true; informed: InformedTotal | null };

/**
 * Antes de copiar desde la tarjeta: vuelve a leer el pedido, su total real y
 * los avisos. Cambiar una promo no toca el pedido, así que lo cargado en la
 * tarjeta puede haber quedado viejo. Si algo falla, no se entrega texto.
 */
export async function loadFreshInformedTotal(
  supabase: SupabaseClient,
  orderId: string
): Promise<FreshInformedTotal> {
  try {
    const order = await supabase
      .from("orders")
      .select(
        "id, status, total_amount, notes, correo_shipping_cost, payment_confirmed_at, invoice_status"
      )
      .eq("id", orderId)
      .maybeSingle();
    if (order.error) throw order.error;
    if (!order.data) return { ok: false, reason: "No encontré el pedido." };
    if (order.data.status !== "closed") {
      return { ok: false, reason: "El pedido ya no está cerrado (se reabrió o se despachó)." };
    }

    const evidence = (await loadOrderAmountsEvidence(supabase, [order.data])).get(orderId) ?? {};
    if (needsRealTotal(order.data, evidence)) {
      // loadOrderAmountsEvidence deja null si la consulta del pago falló.
      const confirmed = await supabase
        .from("admin_order_payment_pending")
        .select("order_id")
        .eq("order_id", orderId)
        .not("confirmed_at", "is", null);
      if (confirmed.error) throw confirmed.error;
      if (evidence.realTotal == null) {
        return { ok: false, reason: "No pude calcular el total real. Revisá la conexión." };
      }
    }
    const amounts = resolveOrderAmounts(order.data, evidence);
    if (amounts.unverified) {
      return { ok: false, reason: "No pude calcular el total real. Revisá la conexión." };
    }

    const notices = await supabase
      .from("admin_order_message_notifications")
      .select(NOTICE_COLUMNS)
      .eq("order_id", orderId)
      .in("kind", CLOSED_NOTICE_KINDS);
    if (notices.error) throw notices.error;

    return { ok: true, informed: evaluateInformedTotal((notices.data ?? []) as NoticeRow[], amounts) };
  } catch {
    return { ok: false, reason: "No pude calcular el total real. Revisá la conexión." };
  }
}

export type InformedCopyDecision =
  | { action: "copy"; text: string; template: NoticeRow }
  | { action: "changed"; informed: InformedTotal | null }
  | { action: "blocked"; reason: string };

/** Qué hacer al tocar "Copiar aviso actualizado", con lo recién consultado. */
export function decideInformedCopy(
  shown: InformedTotal,
  fresh: FreshInformedTotal
): InformedCopyDecision {
  if (!fresh.ok) return { action: "blocked", reason: fresh.reason };
  const informed = fresh.informed;
  if (!informed?.differs || !informed.updatedText) return { action: "changed", informed };
  if (
    informed.updatedText !== shown.updatedText ||
    informed.current !== shown.current ||
    informed.informed !== shown.informed
  ) {
    return { action: "changed", informed };
  }
  return { action: "copy", text: informed.updatedText, template: informed.template };
}

export interface InformedNoticeTarget {
  orderId: string;
  kind: string;
  customerName: string | null;
  phone: string | null;
}

/**
 * "Informado" es lo último que se copió. Se agrega como fila ya descartada para
 * no tocar el aviso pendiente ni su flujo de pago/reapertura.
 */
export async function recordInformedNotice(
  supabase: SupabaseClient,
  target: InformedNoticeTarget,
  text: string
): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await supabase.from("admin_order_message_notifications").insert({
    order_id: target.orderId,
    customer_name: target.customerName ?? "",
    customer_phone: target.phone,
    kind: target.kind,
    message: text,
    copied_at: now,
    dismissed_at: now,
  });
  if (error) throw error;
}

/**
 * Antes de completar un envío: guarda en el aviso pendiente el texto que
 * realmente salió (el total pudo recalcularse). Si ya no está pendiente, lo agrega.
 */
export async function saveSentNoticeText(
  supabase: SupabaseClient,
  notificationId: string,
  target: InformedNoticeTarget,
  text: string
): Promise<void> {
  const { data, error } = await supabase
    .from("admin_order_message_notifications")
    .update({ message: text })
    .eq("id", notificationId)
    .is("copied_at", null)
    .is("dismissed_at", null)
    .select("id");
  if (error) throw error;
  if (!data?.length) await recordInformedNotice(supabase, target, text);
}
