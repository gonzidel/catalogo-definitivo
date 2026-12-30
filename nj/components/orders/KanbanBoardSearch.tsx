"use client";

import { useEffect, useMemo, useState } from "react";
import { filterOrdersForColumn, getOrderKanbanColumn } from "@/lib/orders/classification";
import { orderMatchesCustomerSearch } from "@/lib/orders/customer-search";
import {
  getCustomerFromOrder,
  getOrderDisplayNumber,
} from "@/lib/orders/domain";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { searchOrdersGlobal } from "@/lib/supabase/order-queries";
import type { AdminOrder, KanbanColumnId, WarehouseIds } from "@/types/orders";
import type { BoardScope } from "@/lib/orders/board-scope";
import { OrderTotalInline } from "./OrderAmounts";
import OrderSearchResultCard from "./OrderSearchResultCard";

const GLOBAL_SEARCH_MIN_LEN = 2;
const GLOBAL_SEARCH_DEBOUNCE_MS = 350;

const COLUMN_LABELS: Record<KanbanColumnId, string> = {
  active: "Activos",
  picked: "Apartados",
  cancelled: "Cancelados",
  expired: "Vencido",
  waiting: "Espera",
  closed: "Cerrados",
  stock_pending: "Stock Pend.",
};

const SEARCH_COLUMNS: KanbanColumnId[] = [
  "active",
  "picked",
  "cancelled",
  "expired",
  "waiting",
  "closed",
  "stock_pending",
];

export type BoardSearchHit = {
  order: AdminOrder;
  columnId: KanbanColumnId;
  columnLabel: string;
};

export function collectBoardSearchHits(
  orders: AdminOrder[],
  query: string,
  ctx: { boardScope: BoardScope; warehouseIds: WarehouseIds }
): BoardSearchHit[] {
  const q = query.trim();
  if (!q) return [];

  const hits: BoardSearchHit[] = [];
  const seen = new Set<string>();

  for (const columnId of SEARCH_COLUMNS) {
    const colOrders = filterOrdersForColumn(orders, columnId, ctx);
    for (const order of colOrders) {
      if (seen.has(order.id)) continue;
      if (!orderMatchesCustomerSearch(order, q)) continue;
      seen.add(order.id);
      hits.push({
        order,
        columnId,
        columnLabel: COLUMN_LABELS[columnId],
      });
    }
  }

  // Fallback: pedido en pool sin columna clasificada (raro) → mostrar "Sin columna".
  for (const order of orders) {
    if (seen.has(order.id)) continue;
    if (!orderMatchesCustomerSearch(order, q)) continue;
    const columnId = getOrderKanbanColumn(order);
    if (!columnId) continue;
    seen.add(order.id);
    hits.push({
      order,
      columnId,
      columnLabel: COLUMN_LABELS[columnId],
    });
  }

  return hits;
}

interface KanbanBoardSearchProps {
  value: string;
  onChange: (value: string) => void;
  orders: AdminOrder[];
  boardScope: BoardScope;
  warehouseIds: WarehouseIds;
  isMobile: boolean;
  onSelectHit: (hit: BoardSearchHit) => void;
}

export default function KanbanBoardSearch({
  value,
  onChange,
  orders,
  boardScope,
  warehouseIds,
  isMobile,
  onSelectHit,
}: KanbanBoardSearchProps) {
  const [globalMatches, setGlobalMatches] = useState<AdminOrder[]>([]);

  const hits = useMemo(
    () =>
      collectBoardSearchHits(orders, value, {
        boardScope,
        warehouseIds,
      }),
    [orders, value, boardScope, warehouseIds]
  );

  useEffect(() => {
    const q = value.trim();
    if (q.length < GLOBAL_SEARCH_MIN_LEN) {
      setGlobalMatches([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const supabase = getSupabaseBrowserClient();
      searchOrdersGlobal(supabase, q)
        .then((results) => {
          if (!cancelled) setGlobalMatches(results);
        })
        .catch((err) => {
          console.error("searchOrdersGlobal (board) error:", err);
          if (!cancelled) setGlobalMatches([]);
        });
    }, GLOBAL_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value]);

  const outOfBoardMatches = useMemo(() => {
    if (!globalMatches.length) return [];
    const knownIds = new Set(orders.map((o) => o.id));
    const hitIds = new Set(hits.map((h) => h.order.id));
    return globalMatches.filter(
      (order) => !knownIds.has(order.id) && !hitIds.has(order.id)
    );
  }, [globalMatches, orders, hits]);

  const q = value.trim();
  const showResults = q.length > 0 && (isMobile || outOfBoardMatches.length > 0);

  return (
    <div className="kanban-board-search">
      <label className="kanban-board-search__field">
        <span className="sr-only">Buscar clienta en todo el tablero</span>
        <input
          type="search"
          className="kanban-board-search__input"
          value={value}
          placeholder="Buscar clienta: nombre, DNI o teléfono…"
          autoComplete="off"
          enterKeyHint="search"
          onChange={(e) => onChange(e.target.value)}
        />
        {q ? (
          <button
            type="button"
            className="kanban-board-search__clear"
            aria-label="Limpiar búsqueda"
            onClick={() => onChange("")}
          >
            ×
          </button>
        ) : null}
      </label>

      {q && !isMobile ? (
        <p className="kanban-board-search__hint" aria-live="polite">
          {hits.length === 0 && outOfBoardMatches.length === 0
            ? "Sin coincidencias en el tablero"
            : `${hits.length} en el tablero${
                outOfBoardMatches.length
                  ? ` · ${outOfBoardMatches.length} fuera`
                  : ""
              }`}
        </p>
      ) : null}

      {showResults ? (
        <div className="kanban-board-search__results" aria-live="polite">
          {isMobile ? (
            hits.length === 0 && outOfBoardMatches.length === 0 ? (
              <p className="kanban-board-search__empty">Sin coincidencias</p>
            ) : (
              <>
                {hits.map((hit) => {
                  const customer = getCustomerFromOrder(hit.order);
                  return (
                    <button
                      key={hit.order.id}
                      type="button"
                      className="kanban-board-search__hit"
                      onClick={() => onSelectHit(hit)}
                    >
                      <span className="kanban-board-search__hit-main">
                        <span className="kanban-board-search__hit-number">
                          {getOrderDisplayNumber(hit.order)}
                        </span>
                        <span className="kanban-board-search__hit-name">
                          {customer?.full_name || "Cliente sin nombre"}
                        </span>
                      </span>
                      <span className="kanban-board-search__hit-meta">
                        <span className="kanban-board-search__hit-column">
                          {hit.columnLabel}
                        </span>
                        <span className="kanban-board-search__hit-amount">
                          <OrderTotalInline order={hit.order} />
                        </span>
                      </span>
                    </button>
                  );
                })}
              </>
            )
          ) : null}

          {outOfBoardMatches.length > 0 ? (
            <div className="kanban-board-search__out">
              <p className="kanban-board-search__out-title">
                Fuera del tablero ({outOfBoardMatches.length})
              </p>
              {outOfBoardMatches.map((order) => (
                <OrderSearchResultCard key={order.id} order={order} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
