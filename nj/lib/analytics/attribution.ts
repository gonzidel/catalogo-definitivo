import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  ATTR_KEY,
  SENT_KEY,
  attributionSignature,
  mergeAttribution,
  readAttributionFromSearch,
  type AttributionPayload,
} from "./attribution-core";

/**
 * Atribución publicitaria en el navegador.
 * Conserva UTM, fbclid, gclid, gbraid y wbraid durante la navegación y el login.
 * Una visita sin parámetros de campaña no borra la campaña guardada.
 * Una visita con otra campaña reemplaza la anterior para el próximo pedido.
 * El envío a la base usa fn_register_attribution; el servidor identifica a la clienta con auth.uid().
 */

function readCookie(name: string): string | null {
  const m = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
  return m ? decodeURIComponent(m[1]) : null;
}

function readStored(): AttributionPayload | null {
  const raw = localStorage.getItem(ATTR_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as AttributionPayload;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function captureAttribution(): void {
  try {
    const incoming = readAttributionFromSearch({
      search: location.search,
      origin: location.origin,
      pathname: location.pathname,
      referrer: document.referrer || "",
      fbcCookie: readCookie("_fbc"),
      fbpCookie: readCookie("_fbp"),
      now: new Date().toISOString(),
    });
    const next = mergeAttribution(readStored(), incoming);
    localStorage.setItem(ATTR_KEY, JSON.stringify(next));
  } catch {
    /* almacenamiento bloqueado: no interrumpe la navegación */
  }
}

let inFlight: Promise<void> | null = null;

/** Envía la atribución guardada. Si falla, no marca el envío y se puede reintentar. */
export async function sendAttribution(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = sendAttributionOnce().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function sendAttributionOnce(): Promise<void> {
  try {
    const payload = readStored();
    if (!payload) return;
    const signature = attributionSignature(payload);
    if (localStorage.getItem(SENT_KEY) === signature) return;
    payload.fbp = readCookie("_fbp") || payload.fbp;
    payload.fbc = readCookie("_fbc") || payload.fbc;
    const { data, error } = await getSupabaseBrowserClient().rpc("fn_register_attribution", {
      p: payload,
    });
    if (!error && data === true) localStorage.setItem(SENT_KEY, signature);
  } catch {
    /* la medición no bloquea el pedido */
  }
}
