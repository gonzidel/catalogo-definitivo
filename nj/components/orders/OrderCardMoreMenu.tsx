"use client";

import { useEffect, useRef, useState } from "react";

type ConfirmKind = "invalid" | "delete" | null;

interface OrderCardMoreMenuProps {
  alreadyMarked: boolean;
  busy?: boolean;
  showInvalidNumber?: boolean;
  showDeleteOrder?: boolean;
  onMarkInvalid?: () => void | Promise<void>;
  onDeleteOrder?: () => void | Promise<void>;
}

/**
 * Menú ⋮ junto al conteo de productos (Activos).
 * - Pedidos / Retiro: "Número inválido"
 * - Solo Retiro Activos: "Eliminar pedido"
 */
export default function OrderCardMoreMenu({
  alreadyMarked,
  busy = false,
  showInvalidNumber = true,
  showDeleteOrder = false,
  onMarkInvalid,
  onDeleteOrder,
}: OrderCardMoreMenuProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<ConfirmKind>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setConfirming(null);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  if (!showInvalidNumber && !showDeleteOrder) return null;

  return (
    <div
      className="order-card__more"
      ref={rootRef}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="order-card__more-btn"
        aria-label="Más opciones del pedido"
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((v) => !v);
          setConfirming(null);
        }}
      >
        ⋯
      </button>
      {open ? (
        <div className="order-card__more-menu" role="menu">
          {confirming === null ? (
            <>
              {showInvalidNumber ? (
                <button
                  type="button"
                  role="menuitem"
                  className="order-card__more-item"
                  disabled={busy || alreadyMarked || !onMarkInvalid}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (alreadyMarked || !onMarkInvalid) return;
                    setConfirming("invalid");
                  }}
                >
                  {alreadyMarked ? "Número ya avisado" : "Número inválido"}
                </button>
              ) : null}
              {showDeleteOrder ? (
                <button
                  type="button"
                  role="menuitem"
                  className="order-card__more-item order-card__more-item--danger"
                  disabled={busy || !onDeleteOrder}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!onDeleteOrder) return;
                    setConfirming("delete");
                  }}
                >
                  Eliminar pedido
                </button>
              ) : null}
            </>
          ) : confirming === "invalid" ? (
            <div className="order-card__more-confirm">
              <p className="order-card__more-confirm-text">
                ¿Seguro que querés avisar que el número no es válido en WhatsApp?
              </p>
              <div className="order-card__more-confirm-actions">
                <button
                  type="button"
                  className="order-card__more-confirm-yes"
                  disabled={busy}
                  onClick={async (event) => {
                    event.stopPropagation();
                    await onMarkInvalid?.();
                    setConfirming(null);
                    setOpen(false);
                  }}
                >
                  Sí
                </button>
                <button
                  type="button"
                  className="order-card__more-confirm-no"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    setConfirming(null);
                  }}
                >
                  No
                </button>
              </div>
            </div>
          ) : (
            <div className="order-card__more-confirm">
              <p className="order-card__more-confirm-text">
                ¿Eliminar este pedido de Activos? Si había stock apartado, se
                devuelve. No se puede deshacer.
              </p>
              <div className="order-card__more-confirm-actions">
                <button
                  type="button"
                  className="order-card__more-confirm-yes"
                  disabled={busy}
                  onClick={async (event) => {
                    event.stopPropagation();
                    await onDeleteOrder?.();
                    setConfirming(null);
                    setOpen(false);
                  }}
                >
                  Eliminar
                </button>
                <button
                  type="button"
                  className="order-card__more-confirm-no"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    setConfirming(null);
                  }}
                >
                  No
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
