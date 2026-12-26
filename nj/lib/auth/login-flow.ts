/** Lógica pura del ingreso y del carrito sin sesión. Probada en login-flow.test.ts. */

export const GUEST_CART_PATH = "/carrito";
export const DASHBOARD_CART_PATH = "/dashboard?tab=cart";

/**
 * Ingreso con código por email. Encendido por defecto para que ningún deploy lo pierda;
 * NEXT_PUBLIC_EMAIL_CODE_LOGIN=0 lo apaga (p. ej. si falla el envío de emails de Supabase).
 */
export const EMAIL_CODE_LOGIN_ENABLED = process.env.NEXT_PUBLIC_EMAIL_CODE_LOGIN !== "0";

/** Destino interno tras ingresar. Nunca sale del sitio. */
export function safeNextPath(raw: string | null | undefined, fallback = "/dashboard"): string {
  const value = String(raw ?? "");
  if (!value.startsWith("/") || /^\/[/\\]/.test(value) || /[\u0000-\u001f\\]/.test(value)) {
    return fallback;
  }
  if (value === "/nj") return "/";
  return value.startsWith("/nj/") ? safeNextPath(value.slice(3), fallback) : value;
}

/** Invitada que abre el carrito del dashboard: lo ve en /carrito, sin login. */
export function isGuestCartRequest(pathname: string, search: string): boolean {
  return pathname === "/dashboard" && new URLSearchParams(search).get("tab") === "cart";
}

export type InAppBrowser = "instagram" | "facebook" | null;

export function detectInAppBrowser(ua: string | null | undefined): InAppBrowser {
  const value = ua ?? "";
  if (/Instagram/i.test(value)) return "instagram";
  if (/FBAN|FBAV|FB_IAB/i.test(value)) return "facebook";
  return null;
}

/** Abre la misma dirección en Chrome desde el navegador interno de una app en Android. */
export function androidChromeIntentUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const fallback = encodeURIComponent(url.toString());
  return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
}

export function normalizeEmail(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) ? value : null;
}

/** Supabase permite códigos de 6 a 10 dígitos. */
export function normalizeCode(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, 10);
}

export function isCompleteCode(code: string): boolean {
  return /^\d{6,10}$/.test(code);
}

type AuthErrorLike = { code?: string; status?: number } | null | undefined;

export function sendCodeErrorMessage(error: AuthErrorLike): string {
  if (error?.status === 429 || /rate_limit/.test(error?.code ?? "")) {
    return "Pediste varios códigos seguidos. Esperá un minuto y probá de nuevo.";
  }
  return "No pudimos enviar el código. Revisá el email y probá de nuevo.";
}

export function verifyCodeErrorMessage(error: AuthErrorLike): string {
  if (error?.status === 429 || /rate_limit/.test(error?.code ?? "")) {
    return "Hiciste varios intentos seguidos. Esperá un minuto y probá de nuevo.";
  }
  if (error?.code === "otp_expired" || error?.status === 403) {
    return "El código no coincide o ya venció. Revisalo o pedí uno nuevo.";
  }
  return "No pudimos verificar el código. Probá de nuevo.";
}
