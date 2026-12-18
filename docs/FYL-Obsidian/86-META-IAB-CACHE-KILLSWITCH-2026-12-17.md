# Meta IAB — caché web vieja + kill-switch SW (2026-12-17)

## Problema

Clientas (y prueba con link de Facebook) entran a `fylmoda.com.ar` por el **navegador interno** de Facebook/Instagram y a veces ven una versión antigua del sitio. El servidor ya sirve NJ con HTML `no-cache`; la causa es caché del WebView de Meta y, en Chrome/Safari, posible Service Worker legacy de Firebase (`/sw.js` en NJ daba 404 y **no** desinstalaba el SW viejo).

## Fix (rama `fix/meta-iab-cache-killswitch`)

| Pieza | Cambio |
|-------|--------|
| `nj/public/sw.js` | Kill-switch: limpia caches, `unregister`, recarga clientes |
| `nj/next.config.ts` | `Cache-Control` corto para `/sw.js` |
| `nj/app/layout.tsx` | Registra el kill-switch; monta aviso IAB |
| `MetaInAppBrowserNotice` | Banner “Abrir en el navegador” solo con UA FB/IG |

## Verificación

1. `cd nj && npx tsx --test lib/meta-iab.test.ts`
2. Tras publish: `GET /sw.js` es JS con `unregister` (no 404 HTML).
3. Smoke: marcadores `registration.unregister` y `data-fyl-meta-iab-ready`.
4. En FB IAB: aparece el aviso; en Safari/Chrome normal, no.

## Límites

No controlamos la caché HTTP interna de Meta. El aviso + “Abrir en el navegador” mitiga; el kill-switch ayuda fuera del IAB.
