import { formatPriceAr } from "@/lib/orders/domain";

/**
 * Monto de un pedido para la clienta. Con envío de Correo Argentino cargado se
 * muestra lo que tiene que transferir, con productos y envío por separado.
 */
export default function CustomerOrderAmount({
  products,
  shipping,
}: {
  products: number;
  shipping?: number | null;
}) {
  const envio = Math.round(Number(shipping) || 0);
  return (
    <span className="customer-order-amount">
      {formatPriceAr(products + envio)}
      <small className="customer-order-amount__detail">
        {envio ? (
          <>
            Productos {formatPriceAr(products)}
            <br />
            Envío Correo {formatPriceAr(envio)}
          </>
        ) : (
          "Productos"
        )}
      </small>
    </span>
  );
}
