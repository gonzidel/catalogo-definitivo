"use client";

import InformedTotalAlert from "@/components/orders/InformedTotalAlert";
import { formatPriceAr } from "@/lib/orders/domain";
import { useOrderAmounts, type OrderWithAmounts } from "@/lib/orders/order-amounts-store";

/** Total que se ve de un vistazo (cabecera de tarjeta y resultados de búsqueda). */
export function OrderTotalInline({ order }: { order: OrderWithAmounts }) {
  const amounts = useOrderAmounts(order);
  return (
    <>
      {formatPriceAr(amounts.total)}
      {amounts.shipping ? <small className="order-amounts__tag"> c/envío</small> : null}
      {amounts.informed?.differs ? (
        <small className="order-amounts__changed"> ⚠ cambió</small>
      ) : null}
      {amounts.warning ? (
        <span className="order-amounts__flag" role="img" aria-label={amounts.warning}>
          {" "}
          ⚠
        </span>
      ) : null}
    </>
  );
}

/** Productos, envío y total a cobrar etiquetados, con la advertencia si corresponde. */
export default function OrderAmounts({ order }: { order: OrderWithAmounts }) {
  const amounts = useOrderAmounts(order);
  return (
    <div className="order-amounts">
      <span className="order-amounts__row">
        Productos <strong>{formatPriceAr(amounts.products)}</strong>
      </span>
      {amounts.shipping ? (
        <>
          <span className="order-amounts__row">
            Envío Correo <strong>{formatPriceAr(amounts.shipping)}</strong>
          </span>
          <span className="order-amounts__row order-amounts__row--total">
            Total a cobrar <strong>{formatPriceAr(amounts.total)}</strong>
          </span>
        </>
      ) : null}
      {amounts.unverified && !amounts.warning ? (
        <span className="order-amounts__row">Verificando total…</span>
      ) : null}
      {amounts.warning ? (
        <span className="order-amounts__warning" role="alert">
          {amounts.warning}
        </span>
      ) : null}
      {amounts.informed?.differs ? (
        <InformedTotalAlert orderId={order.id} informed={amounts.informed} />
      ) : null}
    </div>
  );
}
