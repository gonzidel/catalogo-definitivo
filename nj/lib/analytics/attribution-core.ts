export const ATTR_KEY = "fyl_attr_v1";
export const SENT_KEY = "fyl_attr_v1_sent";

export type AttributionPayload = {
  first_seen_at: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  fbclid: string | null;
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  fbc: string | null;
  fbp: string | null;
  landing_url: string;
  referrer: string | null;
};

const AD_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
] as const;

/** La app instalada abre siempre con este utm_source (app/manifest.ts). No es un clic publicitario. */
const APP_SOURCE = "app_android";

export function hasAdvertisingParams(data: Partial<AttributionPayload> | null | undefined): boolean {
  if (!data) return false;
  return AD_KEYS.some((key) => {
    const value = data[key];
    if (typeof value !== "string" || value.trim() === "") return false;
    return !(key === "utm_source" && value.trim().toLowerCase() === APP_SOURCE);
  });
}

export function readAttributionFromSearch(input: {
  search: string;
  origin: string;
  pathname: string;
  referrer: string;
  fbcCookie: string | null;
  fbpCookie: string | null;
  now: string;
}): AttributionPayload {
  const q = new URLSearchParams(input.search.startsWith("?") ? input.search.slice(1) : input.search);
  const fbclid = q.get("fbclid");
  return {
    first_seen_at: input.now,
    utm_source: q.get("utm_source"),
    utm_medium: q.get("utm_medium"),
    utm_campaign: q.get("utm_campaign"),
    utm_content: q.get("utm_content"),
    utm_term: q.get("utm_term"),
    fbclid,
    gclid: q.get("gclid"),
    gbraid: q.get("gbraid"),
    wbraid: q.get("wbraid"),
    fbc: input.fbcCookie || (fbclid ? `fb.1.${Date.parse(input.now) || Date.now()}.${fbclid}` : null),
    fbp: input.fbpCookie,
    landing_url: input.origin + input.pathname,
    referrer: input.referrer || null,
  };
}

/** Decide qué atribución queda guardada en el navegador. */
export function mergeAttribution(
  stored: AttributionPayload | null,
  incoming: AttributionPayload
): AttributionPayload {
  if (!stored) return incoming;
  if (hasAdvertisingParams(incoming)) {
    const same = AD_KEYS.every((key) => (stored[key] || "") === (incoming[key] || ""));
    if (same) return stored;
    return incoming;
  }
  return stored;
}

export function attributionSignature(data: AttributionPayload): string {
  return JSON.stringify(AD_KEYS.map((key) => data[key] || ""));
}
