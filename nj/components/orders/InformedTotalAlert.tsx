"use client";

import { useState } from "react";
import { formatPriceAr } from "@/lib/orders/domain";
import { recordInformedNotice, type InformedTotal } from "@/lib/orders/informed-total";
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

  const copy = async () => {
    const { updatedText, template } = informed;
    if (!updatedText) return;
    setBusy(true);
    setFeedback(null);
    try {
      await navigator.clipboard.writeText(updatedText);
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
          kind: template.kind,
          customerName: template.customer_name,
          phone: template.customer_phone,
        },
        updatedText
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
        Informado: <strong>{formatPriceAr(informed.informed)}</strong>
      </span>
      <span>
        Actual: <strong>{formatPriceAr(informed.current)}</strong>
      </span>
      {informed.updatedText ? (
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
