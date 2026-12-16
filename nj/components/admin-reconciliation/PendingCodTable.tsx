"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { formatPriceAr } from "@/lib/orders/domain";
import { markCodOrderAsDevolucion, markCodOrderAsRendido } from "@/lib/reconciliation/actions";
import type { PendingCodRow } from "@/lib/reconciliation/types";
import styles from "@/app/admin/conciliacion-reembolso/conciliacion.module.css";

function formatDateAr(iso: string): string {
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}/${m}/${y}`;
}

function ageClass(days: number): string {
  if (days >= 90) return styles.ageAlert;
  if (days >= 45) return styles.ageWarn;
  return "";
}

type Props = {
  rows: PendingCodRow[];
  total: number;
  page: number;
  pageSize: number;
  canMarkDevolucion: boolean;
};

function DevolucionCell({
  row,
  onDone,
}: {
  row: PendingCodRow;
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<"idle" | "devolucion" | "rendido">("idle");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (row.isApprovedWaiting) {
    return <span className={styles.muted}>En rendición</span>;
  }

  function confirmDevolucion(restoreStock: boolean) {
    setError(null);
    startTransition(async () => {
      const res = await markCodOrderAsDevolucion({ orderId: row.id, restoreStock });
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setMode("idle");
      onDone(res.message);
      router.refresh();
    });
  }

  function confirmRendido() {
    setError(null);
    startTransition(async () => {
      const res = await markCodOrderAsRendido({ orderId: row.id });
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setMode("idle");
      onDone(res.message);
      router.refresh();
    });
  }

  if (mode === "devolucion") {
    return (
      <div className={styles.devolucionConfirm}>
        <p>¿Devolver el stock? Queda como devolución y no se puede deshacer.</p>
        <div className={styles.devolucionActions}>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnDanger}`}
            disabled={pending}
            onClick={() => confirmDevolucion(true)}
          >
            {pending ? "Marcando…" : "Sí, reingresar"}
          </button>
          <button
            type="button"
            className={styles.btn}
            disabled={pending}
            onClick={() => confirmDevolucion(false)}
          >
            {pending ? "Marcando…" : "No, solo marcar"}
          </button>
          <button
            type="button"
            className={styles.btn}
            disabled={pending}
            onClick={() => {
              setMode("idle");
              setError(null);
            }}
          >
            Cancelar
          </button>
        </div>
        {error ? <p className={styles.devolucionError}>{error}</p> : null}
      </div>
    );
  }

  if (mode === "rendido") {
    return (
      <div className={styles.devolucionConfirm}>
        <p>Lo saca de pendientes. El stock no cambia y no se suma como plata cobrada.</p>
        <div className={styles.devolucionActions}>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnOk}`}
            disabled={pending}
            onClick={confirmRendido}
          >
            {pending ? "Marcando…" : "Confirmar rendido"}
          </button>
          <button
            type="button"
            className={styles.btn}
            disabled={pending}
            onClick={() => {
              setMode("idle");
              setError(null);
            }}
          >
            Cancelar
          </button>
        </div>
        {error ? <p className={styles.devolucionError}>{error}</p> : null}
      </div>
    );
  }

  return (
    <div>
      <div className={styles.actionBtns}>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnDanger}`}
          data-devolucion-order={row.id}
          onClick={() => {
            setError(null);
            setMode("devolucion");
          }}
        >
          Devolución
        </button>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnOk}`}
          data-rendido-order={row.id}
          onClick={() => {
            setError(null);
            setMode("rendido");
          }}
        >
          Rendido
        </button>
      </div>
      {error ? <p className={styles.devolucionError}>{error}</p> : null}
    </div>
  );
}

export default function PendingCodTable({
  rows,
  total,
  page,
  pageSize,
  canMarkDevolucion,
}: Props) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [notice, setNotice] = useState<string | null>(null);

  const hrefForPage = (p: number) => {
    const params = new URLSearchParams(searchParams.toString());
    if (p <= 1) params.delete("page");
    else params.set("page", String(p));
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const maxPage = Math.max(1, Math.ceil(total / pageSize) || 1);

  return (
    <section>
      <h2 className={styles.sectionTitle}>Pedidos pendientes de rendir</h2>
      {notice ? <p className={styles.devolucionNotice}>{notice}</p> : null}

      {rows.length === 0 ? (
        <div className={`${styles.tableWrap} ${styles.empty}`}>
          No hay pendientes con los filtros actuales.
        </div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Pedido</th>
                <th>Cliente</th>
                <th>Salida</th>
                <th>Transporte</th>
                <th className={styles.tdNum}>Monto</th>
                <th className={styles.tdNum}>Antigüedad</th>
                {canMarkDevolucion ? <th>Acciones</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={styles.orderCell}>{r.orderNumber ?? r.id.slice(0, 8)}</td>
                  <td>
                    {r.displayName}
                    {r.isApprovedWaiting ? (
                      <span className={`${styles.badge} ${styles.badgeMuted}`}>
                        Esperando confirmación
                      </span>
                    ) : null}
                  </td>
                  <td>
                    <span className={styles.mono}>{formatDateAr(r.effectiveSentDate)}</span>
                    {r.isEstimatedDate ? (
                      <span className={styles.estDate} title="Sin sent_at; se usa closed_at">
                        Fecha estimada
                      </span>
                    ) : null}
                  </td>
                  <td>{r.transportName ?? <span className={styles.muted}>Sin transporte</span>}</td>
                  <td className={styles.tdNum}>{formatPriceAr(r.amount)}</td>
                  <td className={`${styles.tdNum} ${ageClass(r.ageDays)}`}>
                    {r.ageDays} {r.ageDays === 1 ? "día" : "días"}
                  </td>
                  {canMarkDevolucion ? (
                    <td className={styles.devolucionCell}>
                      <DevolucionCell row={r} onDone={setNotice} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className={styles.pagination}>
        <div className={styles.paginationInfo}>
          {total === 0
            ? "0 resultados"
            : `Mostrando ${from}–${to} de ${total.toLocaleString("es-AR")}`}
        </div>
        <div className={styles.paginationBtns}>
          {page > 1 ? (
            <Link className={styles.btn} href={hrefForPage(page - 1)}>
              Anterior
            </Link>
          ) : (
            <span className={styles.btn} style={{ opacity: 0.45, pointerEvents: "none" }}>
              Anterior
            </span>
          )}
          {page < maxPage ? (
            <Link className={styles.btn} href={hrefForPage(page + 1)}>
              Siguiente
            </Link>
          ) : (
            <span className={styles.btn} style={{ opacity: 0.45, pointerEvents: "none" }}>
              Siguiente
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
