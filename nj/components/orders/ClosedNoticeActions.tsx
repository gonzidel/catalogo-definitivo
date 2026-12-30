"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatClosedNoticeAmounts,
  loadClosedNotice,
  type ClosedNoticeEvaluation,
} from "@/lib/orders/closed-message-total";
import { formatPriceAr } from "@/lib/orders/domain";
import type { OrderMsgNotification } from "@/lib/orders/local-wait-notifications";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Pasado este tiempo se vuelve a consultar antes de copiar. */
const MAX_AGE_MS = 30_000;

/**
 * El total se calcula al abrir la campana, así el clipboard y WhatsApp salen en
 * el mismo toque y quien opera ve el monto antes de tocar.
 */
export default function ClosedNoticeActions({
  notif,
  orderVersion,
  sent,
  copyText,
  onSend,
  onCopied,
}: {
  notif: OrderMsgNotification;
  /** Cambia cuando el tablero ve otro total o estado del pedido. */
  orderVersion: string;
  sent: boolean;
  copyText: (text: string) => Promise<boolean>;
  onSend: (text: string) => Promise<void>;
  onCopied: (text: string) => Promise<void>;
}) {
  const [result, setResult] = useState<{
    evaluation: ClosedNoticeEvaluation;
    checkedAt: number;
  } | null>(null);
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);
  const latestCheck = useRef(0);

  const { orderId, kind, message, createdAt } = notif;
  const check = useCallback(async () => {
    const seq = ++latestCheck.current;
    setBusy(true);
    const evaluation = await loadClosedNotice(getSupabaseBrowserClient(), {
      orderId,
      kind,
      message,
      createdAt,
    });
    if (seq === latestCheck.current) {
      setResult({ evaluation, checkedAt: Date.now() });
      setBusy(false);
    }
    return evaluation;
  }, [orderId, kind, message, createdAt]);

  useEffect(() => {
    void check();
  }, [check, orderVersion]);

  const run = async (action: "copy" | "send") => {
    if (!result?.evaluation.ok) return;
    setFeedback(null);
    let evaluation = result.evaluation;
    if (Date.now() - result.checkedAt > MAX_AGE_MS) {
      const fresh = await check();
      if (!fresh.ok) return;
      if (fresh.text !== evaluation.text) {
        setFeedback("El total cambió recién. Revisalo y tocá de nuevo.");
        return;
      }
      evaluation = fresh;
    }

    if (!(await copyText(evaluation.text))) {
      setFeedback("No se pudo copiar. Tocá de nuevo.");
      return;
    }
    if (action === "copy") {
      const copied = `Copiado con ${formatPriceAr(evaluation.current.total)}.`;
      try {
        await onCopied(evaluation.text);
        setFeedback(copied);
      } catch {
        setFeedback(`${copied} No quedó registrado como informado.`);
      }
      return;
    }
    try {
      await onSend(evaluation.text);
    } catch {
      setFeedback("No pude marcar el aviso como enviado. Recargá antes de reenviar.");
    }
  };

  const evaluation = result?.evaluation;
  const ready = evaluation?.ok ? evaluation : null;
  const amountLabel = ready?.changed ? formatPriceAr(ready.current.total) : null;
  const disabled = busy || !ready;

  return (
    <>
      {!evaluation ? (
        <p className="order-msg-bell__card-total">Calculando total…</p>
      ) : !evaluation.ok ? (
        <div className="order-msg-bell__notice order-msg-bell__notice--error" role="alert">
          <p>
            <strong>No se puede copiar.</strong> {evaluation.reason}
          </p>
          <button
            type="button"
            className="order-msg-bell__btn"
            disabled={busy}
            onClick={() => void check()}
          >
            {busy ? "Calculando…" : "Reintentar"}
          </button>
        </div>
      ) : (
        <>
          <p className="order-msg-bell__card-total">
            Total a avisar: <strong>{formatClosedNoticeAmounts(evaluation.current)}</strong>
          </p>
          {evaluation.changed || evaluation.warnings.length > 0 ? (
            <div className="order-msg-bell__notice" role="alert">
              {evaluation.changed ? (
                <p>
                  <strong>Cambió el monto.</strong>
                  <br />
                  Antes: {formatClosedNoticeAmounts(evaluation.previous)}
                  <br />
                  Ahora: {formatClosedNoticeAmounts(evaluation.current)}
                </p>
              ) : null}
              {evaluation.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
          ) : null}
        </>
      )}
      <div className="order-msg-bell__card-actions">
        <button
          type="button"
          className="order-msg-bell__btn"
          disabled={disabled}
          onClick={() => void run("copy")}
        >
          {amountLabel ? `Copiar con ${amountLabel}` : "Copiar mensaje"}
        </button>
        <button
          type="button"
          className="order-msg-bell__btn order-msg-bell__btn--primary"
          disabled={disabled || !notif.phone}
          title={sent ? "Ya enviado — se puede reenviar" : "Enviar por WhatsApp"}
          onClick={() => void run("send")}
        >
          {amountLabel ? `Enviar con ${amountLabel}` : "Enviar mensaje"}
        </button>
      </div>
      <p className="order-msg-bell__feedback" aria-live="polite">
        {feedback}
      </p>
    </>
  );
}
