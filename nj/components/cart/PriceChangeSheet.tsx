"use client";

import { formatItemARS } from "@/components/cart/LineItemRow";
import {
  describePriceChange,
  type CartPriceChange,
} from "@/lib/cart/cart-price-changes";

interface PriceChangeSheetProps {
  changes: readonly CartPriceChange[];
  /** La clienta acepta los precios nuevos: el carrito se actualiza. */
  onAccept: () => void;
  /** Cierra el aviso sin aceptar (sigue bloqueado "Hacer pedido"). */
  onDismiss: () => void;
}

/** Aviso de precios que cambiaron desde que el producto entró al carrito. */
export default function PriceChangeSheet({
  changes,
  onAccept,
  onDismiss,
}: PriceChangeSheetProps) {
  const plural = changes.length !== 1;
  return (
    <div className="cart-confirm-backdrop" onClick={onDismiss}>
      <div
        className="cart-confirm-sheet"
        role="alertdialog"
        aria-labelledby="price-change-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cart-confirm-sheet__header">
          <div className="cart-confirm-sheet__intro">
            <div className="cart-confirm-sheet__icon">🏷️</div>
            <div id="price-change-title" className="cart-confirm-sheet__title">
              {plural
                ? "Cambiaron los precios de algunos productos"
                : "Cambió el precio de un producto"}
            </div>
            <div className="cart-confirm-sheet__text">
              Revisá {plural ? "los nuevos precios" : "el nuevo precio"} antes de
              hacer el pedido.
            </div>
          </div>
        </div>

        <div className="cart-confirm-sheet__body">
          <div className="cart-confirm-sheet__list">
            {changes.map((change) => (
              <div
                key={`${change.variantId}__${change.oldPrice}`}
                className="cart-confirm-sheet__row"
              >
                <div className="cart-confirm-sheet__item">
                  <span className="cart-confirm-sheet__item-name">
                    {change.productName}
                  </span>
                  {change.color ? ` · ${change.color}` : ""}
                  <div className="cart-confirm-sheet__item-qty">
                    {describePriceChange(change)}
                  </div>
                </div>
                <div
                  className={[
                    "cart-confirm-sheet__item-price",
                    change.direction === "down" ? "is-promo" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  de {formatItemARS(change.oldPrice)} a{" "}
                  {formatItemARS(change.newPrice)}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="cart-confirm-sheet__actions">
          <button
            type="button"
            onClick={onDismiss}
            className="cart-confirm-sheet__cancel"
          >
            Ver carrito
          </button>
          <button
            type="button"
            onClick={onAccept}
            className="cart-confirm-sheet__ok"
          >
            Aceptar
          </button>
        </div>
      </div>
    </div>
  );
}
