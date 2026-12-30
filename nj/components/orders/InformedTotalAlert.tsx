"use client";

import { useEffect, useState } from "react";
import { formatPriceAr } from "@/lib/orders/domain";
import {
  decideInformedCopy,
  loadFreshInformedTotal,
  recordInformedNotice,
  type InformedTotal,
} from "@/lib/orders/informed-total";
import { useOrderAmountsStore } from "@/lib/orders/order-amounts-store";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Pedido cerrado cuyo total ya no es el que se le avisó. Copiar no envía nada. */
export default function InformedTotalAlert({
  orderId,
  informed,
}: {
  orderId: string;
  informed: InformedTotal;
}) {
  const invalidate = useOrderAmountsStore((s) => s.invalidate);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  // Lo recién consultado reemplaza lo que mostraba la tarjeta hasta que esta se recargue.
  const [fresh, setFresh] = useState<InformedTotal | null>(null);
  const shown = fresh ?? informed;

  // Si la tarjeta se recarga con otros montos, vuelve a mandar lo que muestra.
  useEffect(() => {
    setFresh(null);
  }, [informed.current, informed.informed, informed.updatedText]);

  const copy = async () => {
    if (!shown.updatedText) return;
    setBusy(true);
    setFeedback(null);
    const decision = decideInformedCopy(
      shown,
      await loadFreshInformedTotal(getSupabaseBrowserClient(), orderId)
    );
    if (decision.action === "blocked") {
      setFeedback(`No se copió nada. ${decision.reason}`);
      setBusy(false);
      return;
    }
    if (decision.action === "changed") {
      if (decision.informed?.differs) {
        setFresh(decision.informed);
        setFeedback("El total cambió recién. Revisalo y tocá de nuevo.");
      } else {
        setFeedback("El total ya coincide con el último aviso. No hace falta copiar.");
      }
      invalidate(orderId);
      setBusy(false);
      return;
    }
    try {
      await navigator.clipboard.writeText(decision.text);
    } catch {
      setFeedback("No se pudo copiar. Tocá de nuevo.");
      setBusy(false);
      return;
    }
    try {
      await recordInformedNotice(
        getSupabaseBrowserClient(),
        {
          orderId,
          kind: decision.template.kind,
          customerName: decision.template.customer_name,
          phone: decision.template.customer_phone,
        },
        decision.text
      );
      invalidate(orderId);
    } catch {
      setFeedback("Copiado, pero no quedó registrado como informado.");
    }
    setBusy(false);
  };

  return (
    <div className="order-amounts__informed" role="alert">
      <strong>El total cambió desde el último aviso</strong>
      <span>
        Informado: <strong>{formatPriceAr(shown.informed)}</strong>
      </span>
      <span>
        Actual: <strong>{formatPriceAr(shown.current)}</strong>
      </span>
      {shown.updatedText ? (
        <button
          type="button"
          className="order-card__btn order-card__btn--primary order-amounts__copy"
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            void copy();
          }}
        >
          Copiar aviso actualizado
        </button>
      ) : (
        <span>Armá el aviso de nuevo: no pude actualizar el texto.</span>
      )}
      <span aria-live="polite">{feedback}</span>
    </div>
  );
}
