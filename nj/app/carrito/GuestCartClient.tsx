"use client";

import { useEffect, useState } from "react";
import CartTab from "@/components/cart/CartTab";
import LoginOptions from "@/components/auth/LoginOptions";
import { DASHBOARD_CART_PATH } from "@/lib/auth/login-flow";

/** Carrito local de quien todavía no ingresó. El pedido se arma después, con sesión. */
export default function GuestCartClient() {
  // El carrito sale de localStorage: no pintarlo en el servidor evita diferencias al hidratar.
  const [mounted, setMounted] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!loginOpen) return;
    document.body.classList.add("modal-open");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLoginOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.classList.remove("modal-open");
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [loginOpen]);

  return (
    <div className="guest-cart">
      <h1 className="guest-cart__title">Carrito</h1>
      {mounted && (
        <CartTab
          customerId={null}
          onOrderCreated={() => undefined}
          onLoginRequired={() => setLoginOpen(true)}
        />
      )}

      {loginOpen && (
        <div className="cart-confirm-backdrop" onClick={() => setLoginOpen(false)}>
          <div
            className="cart-confirm-sheet guest-cart__sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="guest-cart-login-title"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="guest-cart__close"
              aria-label="Cerrar"
              onClick={() => setLoginOpen(false)}
            >
              ×
            </button>
            <h2 id="guest-cart-login-title" className="cart-confirm-sheet__title">
              Ingresá para hacer el pedido
            </h2>
            <p className="cart-confirm-sheet__text">
              Tus productos siguen en el carrito. Todavía no se envía ni se paga.
            </p>
            <LoginOptions next={DASHBOARD_CART_PATH} />
          </div>
        </div>
      )}
    </div>
  );
}
