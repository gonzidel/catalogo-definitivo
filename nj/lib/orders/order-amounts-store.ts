"use client";

import { useEffect } from "react";
import { create } from "zustand";
import {
  resolveOrderAmounts,
  type OrderAmounts,
  type OrderAmountsInput,
} from "@/lib/orders/order-amounts";
import { loadOrderAmountsEvidence } from "@/lib/orders/order-amounts-loader";
import {
  evaluateInformedTotal,
  loadClosedNotices,
  type InformedTotal,
  type NoticeRow,
} from "@/lib/orders/informed-total";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export type OrderWithAmounts = OrderAmountsInput & { id: string };

interface Entry {
  stamp: string;
  realTotal?: number | null;
  paymentConfirmed?: boolean;
  notices?: NoticeRow[];
}

interface OrderAmountsState {
  byId: Record<string, Entry>;
  request: (order: OrderWithAmounts) => void;
  /** Olvida lo cargado (p. ej. después de copiar un aviso) para volver a pedirlo. */
  invalidate: (orderId: string) => void;
}

const queue = new Map<string, { order: OrderWithAmounts; stamp: string }>();
let scheduled = false;

function stampOf(order: OrderWithAmounts): string {
  return [
    order.status,
    order.total_amount,
    order.correo_shipping_cost,
    order.payment_confirmed_at,
    order.invoice_status,
    order.notes,
  ].join("|");
}

export const useOrderAmountsStore = create<OrderAmountsState>((set, get) => ({
  byId: {},
  invalidate: (orderId) =>
    set((state) => {
      const byId = { ...state.byId };
      delete byId[orderId];
      return { byId };
    }),
  request: (order) => {
    // Solo los cerrados (sin despachar) necesitan el total real y lo informado.
    if (order.status !== "closed") return;
    const stamp = stampOf(order);
    const current = get().byId[order.id];
    if (current?.stamp === stamp && current.realTotal !== null) return;
    if (queue.get(order.id)?.stamp === stamp) return;
    queue.set(order.id, { order, stamp });
    if (scheduled) return;
    scheduled = true;
    setTimeout(async () => {
      scheduled = false;
      const batch = [...queue.values()];
      queue.clear();
      const supabase = getSupabaseBrowserClient();
      const [evidence, notices] = await Promise.all([
        loadOrderAmountsEvidence(
          supabase,
          batch.map((item) => item.order)
        ),
        loadClosedNotices(
          supabase,
          batch.map((item) => item.order.id)
        ),
      ]);
      set((state) => {
        const byId = { ...state.byId };
        for (const { order: queued, stamp: queuedStamp } of batch) {
          byId[queued.id] = {
            stamp: queuedStamp,
            ...evidence.get(queued.id),
            notices: notices.get(queued.id),
          };
        }
        return { byId };
      });
    }, 0);
  },
}));

export function useOrderAmounts(
  order: OrderWithAmounts
): OrderAmounts & { informed: InformedTotal | null } {
  const stamp = stampOf(order);
  const entry = useOrderAmountsStore((s) => s.byId[order.id]);
  const request = useOrderAmountsStore((s) => s.request);
  const current = entry?.stamp === stamp ? entry : undefined;
  const missing = current === undefined;
  useEffect(() => {
    request(order);
  }, [request, stamp, missing]); // eslint-disable-line react-hooks/exhaustive-deps
  const amounts = resolveOrderAmounts(order, current ?? {});
  return {
    ...amounts,
    informed:
      order.status === "closed" && current?.notices
        ? evaluateInformedTotal(current.notices, amounts)
        : null,
  };
}
