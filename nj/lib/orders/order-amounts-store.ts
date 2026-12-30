"use client";

import { useEffect } from "react";
import { create } from "zustand";
import {
  getPriceLock,
  needsRealTotal,
  resolveOrderAmounts,
  type OrderAmounts,
  type OrderAmountsInput,
} from "@/lib/orders/order-amounts";
import { loadOrderAmountsEvidence } from "@/lib/orders/order-amounts-loader";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export type OrderWithAmounts = OrderAmountsInput & { id: string };

interface Entry {
  stamp: string;
  realTotal?: number | null;
  paymentConfirmed?: boolean;
  chargedTotal?: number | null;
}

interface OrderAmountsState {
  byId: Record<string, Entry>;
  request: (order: OrderWithAmounts) => void;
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
  request: (order) => {
    // Los abiertos usan el total guardado: no hace falta consultar nada.
    if (!needsRealTotal(order) && !getPriceLock(order)) return;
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
      const evidence = await loadOrderAmountsEvidence(
        getSupabaseBrowserClient(),
        batch.map((item) => item.order)
      );
      set((state) => {
        const byId = { ...state.byId };
        for (const { order: queued, stamp: queuedStamp } of batch) {
          byId[queued.id] = { stamp: queuedStamp, ...evidence.get(queued.id) };
        }
        return { byId };
      });
    }, 0);
  },
}));

export function useOrderAmounts(order: OrderWithAmounts): OrderAmounts {
  const stamp = stampOf(order);
  const entry = useOrderAmountsStore((s) => s.byId[order.id]);
  const request = useOrderAmountsStore((s) => s.request);
  useEffect(() => {
    request(order);
  }, [request, stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  return resolveOrderAmounts(order, entry?.stamp === stamp ? entry : {});
}
