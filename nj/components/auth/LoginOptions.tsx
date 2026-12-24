"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { getAuthCallbackUrl, getPublicAppPrefix } from "@/lib/site-url";
import {
  EMAIL_CODE_LOGIN_ENABLED,
  androidChromeIntentUrl,
  detectInAppBrowser,
  isCompleteCode,
  normalizeCode,
  normalizeEmail,
  safeNextPath,
  sendCodeErrorMessage,
  verifyCodeErrorMessage,
  type InAppBrowser,
} from "@/lib/auth/login-flow";
import { useCartStore } from "@/store/cart";

const RESEND_SECONDS = 60;

/** Opciones de ingreso compartidas por /login y el carrito sin sesión. */
export default function LoginOptions({ next }: { next: string }) {
  const [busy, setBusy] = useState<"google" | "send" | "verify" | null>(null);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [inApp, setInApp] = useState<InAppBrowser>(null);
  const [chromeUrl, setChromeUrl] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const hasCartItems = useCartStore((s) => s.items.length > 0);
  const destination = safeNextPath(next);

  useEffect(() => {
    const ua = navigator.userAgent;
    setInApp(detectInAppBrowser(ua));
    if (/Android/i.test(ua)) setChromeUrl(androidChromeIntentUrl(window.location.href));
    // Al volver atrás desde Google el botón no debe quedar trabado en "Redirigiendo...".
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);

  useEffect(() => {
    if (sentTo) codeRef.current?.focus();
  }, [sentTo]);

  async function loginWithGoogle() {
    setError("");
    setBusy("google");
    try {
      const { error: oauthError } = await getSupabaseBrowserClient().auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: getAuthCallbackUrl(destination),
          queryParams: { prompt: "select_account", access_type: "offline" },
        },
      });
      if (!oauthError) return; // El navegador ya está yendo a Google.
    } catch {
      /* sin conexión: mismo aviso */
    }
    setError("No pudimos abrir Google. Probá de nuevo.");
    setBusy(null);
  }

  async function sendCode(target: string) {
    setError("");
    setBusy("send");
    try {
      const { error: sendError } = await getSupabaseBrowserClient().auth.signInWithOtp({
        email: target,
        options: { shouldCreateUser: true },
      });
      if (sendError) {
        setError(sendCodeErrorMessage(sendError));
        return;
      }
      setSentTo(target);
      setCode("");
      setResendIn(RESEND_SECONDS);
    } catch {
      setError(sendCodeErrorMessage(null));
    } finally {
      setBusy(null);
    }
  }

  function handleEmailSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const target = normalizeEmail(email);
    if (!target) {
      setError("Revisá el email: parece incompleto.");
      return;
    }
    void sendCode(target);
  }

  async function handleCodeSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || !sentTo || !isCompleteCode(code)) return;
    setError("");
    setBusy("verify");
    try {
      const { error: verifyError } = await getSupabaseBrowserClient().auth.verifyOtp({
        email: sentTo,
        token: code,
        type: "email",
      });
      if (!verifyError) {
        // Navegación completa: el middleware y el dashboard leen la sesión nueva.
        window.location.assign(`${getPublicAppPrefix()}${destination}`);
        return;
      }
      setError(verifyCodeErrorMessage(verifyError));
    } catch {
      setError(verifyCodeErrorMessage(null));
    }
    setBusy(null);
  }

  const appName = inApp === "instagram" ? "Instagram" : "Facebook";

  if (sentTo) {
    return (
      <form className="login-options" onSubmit={handleCodeSubmit}>
        <p className="login-options__sent">
          Te enviamos un código a <strong>{sentTo}</strong>. Si no lo ves, revisá el correo no deseado.
        </p>
        <label className="login-options__label" htmlFor="login-code">
          Código
        </label>
        <input
          id="login-code"
          ref={codeRef}
          className="login-options__input login-options__input--code"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => setCode(normalizeCode(e.target.value))}
        />
        {error && <p className="login-options__error" role="alert">{error}</p>}
        <button
          type="submit"
          className="login-options__primary"
          disabled={busy !== null || !isCompleteCode(code)}
        >
          {busy === "verify" ? "Ingresando..." : "Ingresar"}
        </button>
        <div className="login-options__links">
          <button
            type="button"
            disabled={busy !== null || resendIn > 0}
            onClick={() => void sendCode(sentTo)}
          >
            {resendIn > 0 ? `Reenviar en ${resendIn} s` : "Reenviar código"}
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => {
              setSentTo(null);
              setCode("");
              setError("");
            }}
          >
            Cambiar email
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="login-options">
      {EMAIL_CODE_LOGIN_ENABLED && (
        <>
          <form onSubmit={handleEmailSubmit} noValidate>
            <label className="login-options__label" htmlFor="login-email">
              Email
            </label>
            <input
              id="login-email"
              className="login-options__input"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="nombre@gmail.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-describedby="login-email-hint"
            />
            {/* Mismo email = misma cuenta en Supabase; con otro se crea una segunda. */}
            <p id="login-email-hint" className="login-options__hint">
              Si ya entraste con Google, usá el mismo email.
            </p>
            <button type="submit" className="login-options__primary" disabled={busy !== null}>
              {busy === "send" ? "Enviando..." : "Recibir código por email"}
            </button>
          </form>
          <div className="login-options__or" aria-hidden="true">o</div>
        </>
      )}

      <button
        type="button"
        className="login-options__google"
        onClick={() => void loginWithGoogle()}
        disabled={busy !== null}
      >
        {busy === "google" ? (
          "Redirigiendo..."
        ) : (
          <>
            <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
            Continuar con Google
          </>
        )}
      </button>

      {error && <p className="login-options__error" role="alert">{error}</p>}

      {inApp && (
        <div className="login-options__in-app">
          <strong>¿Google no te deja entrar?</strong>{" "}
          {EMAIL_CODE_LOGIN_ENABLED
            ? `Puede pasar dentro de ${appName}. Usá el código por email.`
            : `Puede pasar dentro de ${appName}. Abrí esta página en tu navegador.`}
          {/* El carrito vive en este navegador: si tiene productos, avisar antes de salir. */}
          {hasCartItems && !EMAIL_CODE_LOGIN_ENABLED && (
            <> Vas a tener que elegir los productos de nuevo.</>
          )}
          {!(hasCartItems && EMAIL_CODE_LOGIN_ENABLED) &&
            (chromeUrl ? (
              <a href={chromeUrl}>Abrir en Chrome</a>
            ) : (
              <span className="login-options__in-app-help">
                Tocá los tres puntos y elegí «Abrir en el navegador».
              </span>
            ))}
        </div>
      )}
    </div>
  );
}
