"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import LoginOptions from "@/components/auth/LoginOptions";

export default function LoginClient() {
  const searchParams = useSearchParams();
  const next = searchParams.get("next") ?? "/dashboard";
  const authFailed = searchParams.get("error") === "auth_error";

  return (
    <div className="login-page">
      <div className="login-card">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="FYL" className="login-card__logo" />
        <h1 className="login-card__title">Ingresá o creá tu cuenta</h1>
        <p className="login-card__text">
          Si es tu primera vez, la cuenta se crea al ingresar.
        </p>
        {authFailed && (
          <p className="login-options__error" role="alert">
            No pudimos completar el ingreso. Probá de nuevo.
          </p>
        )}
        <LoginOptions next={next} />
        <div className="login-card__links">
          <Link href="/">← Volver al catálogo</Link>
          <Link href="/privacidad">Política de privacidad</Link>
        </div>
      </div>
    </div>
  );
}
