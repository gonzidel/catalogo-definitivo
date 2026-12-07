# 15 — Producción NJ: qué está publicado y qué no se puede pisar

**Para qué sirve:** es el registro vivo de lo que corre en `www.fylmoda.com.ar`. Todo agente lo lee **antes** de publicar y lo actualiza **en el mismo turno** en que publica. La regla que lo exige es `.cursor/rules/FYL-NJ-Deploy-No-Pisar.mdc`.
**Por qué existe:** el 2026-11-24 y el 2026-11-26 se publicaron deploys construidos sobre `nj-main` pelado y borraron funcionalidades ya publicadas. Auditoría: `FYL-Obsidian/77-AUDITORIA-DEPLOYS-QUE-SE-PISAN-2026-11-26.md`.
**Clasificación:** TÉCNICA VERIFICADA el 2026-11-26 (git + HTML en vivo). Lo marcado *no verificado* no se comprobó.

## Estado en vivo (2026-12-07, verificado con `vercel inspect` y `npm run smoke:prod-nj` contra `www`)

| Dato | Valor |
|---|---|
| Deploy en `www` | `dpl_HiAPSZe6DWD3JELMC4KHDDALA3vC` (`nj-6qhws514s-gonzidel.vercel.app`), publicado el 2026-12-07 con `--skip-domain` → smoke → `vercel promote`. Rama `fix/carrito-precio-vigente`, commit `f0e82e5`. Contiene el deploy anterior (`35cca25`, lista de temas de la TV) y `2041b8c`. |
| `www` tras `promote` | Cambió solo, sin `alias set` de `www`. |
| Rollback | Promover `dpl_HBk8et43ay1ey2KQcqbs86HT8LTi` (TV con lista de temas, mínimo 1, Meta y buscador). Ese deploy no tiene el aviso de precio del carrito. |
| Banner de ofertas | Presente, con afiches (`data-ofertas-promos="1"`) |
| Banner de promo | Presente, etiqueta `PROMO` (ya no dice Cyber Monday) |
| Mínimo 1 producto | Vigente |
| `/catalogo?sku=X` → `/producto/X` | Vigente |
| `nj-gonzidel.vercel.app` | Fijado el 2026-12-07 en `dpl_HiAPSZe6DWD3JELMC4KHDDALA3vC` (mismo deploy que `www`). |
| Dónde vive el código | El aviso de precio del carrito y la lista de temas de la TV (`35cca25`) viven en `fix/carrito-precio-vigente` hasta mergear a `nj-main`. `origin/nj-main` no los tiene. |
| Admin legacy (Firebase `catalogo-fyl-test`, sirve `app.fylmoda.com.ar`) | Publicado el **2026-12-07** con `firebase deploy --only hosting --project catalogo-fyl-test` desde `feat/talles-fases-2-3` @ `c8da908` (+ redirect QA en commit siguiente). Incluye Fases 2–3 talles/calces (`size-charts.html` con Analizador / Maestras / Historial / Tablas ML) y SQL `421` en fyl-core. `admin/fit-module-qa.html` no es herramienta operativa: ignore + redirect 302 → `size-charts.html`. Rollback admin: Firebase Console → Hosting → Historial (versión 2026-12-06). Rollback SQL: `421_ROLLBACK_fit_module_talles_calces.sql` (solo con autorización). |

## Funcionalidades que cualquier deploy debe conservar

`origin/nj-main` contiene las filas 1–12 y, con este merge, también el ajuste de afiches de `2041b8c`. Publicar una rama que no contenga `2041b8c` borra los afiches negros, el orden promo-primero y la medición del clic. El admin se publica solo desde un worktree limpio que contenga `origin/nj-main`.

| # | Funcionalidad | Commits clave | Rama de origen | Marcador en el smoke |
|---|---|---|---|---|
| 1 | Mínimo 1 + Cyber Monday + recomendados fijos (flags `TEMP_*` en `nj/lib/config/temp-order-min.ts`) | `9ed65a5` | `feat/minimo-temporal-1` | Sí (2 marcadores) |
| 2 | Links de Meta `/catalogo?sku=X` → ficha | `f36e27d` | `feat/banner-ofertas-inicio` | Sí |
| 3 | Banner de ofertas arriba del inicio (+ SQL `383_home_feature_flags`) | `374e725`, `62421d3`, `9f1e50e` | `feat/banner-ofertas-inicio` | Sí |
| 4 | Buscador premium v2, aviso de buscador nuevo, perfiles IA | `b1e4133` … `101d74e` | `feat/nj-buscador-premium` | No |
| 5 | Teléfono sin recortar dígitos ni prefijo visible | `cfdb6c9` | `release/nj-telefono-2026-11-16` | No |
| 6 | Eliminar a los 5 días pedidos sin stock (SQL 411/411b) + aviso en Mi pedido | `16e44f8` | `release/nj-sin-stock-2026-11-20` | No |
| 7 | Aviso de WhatsApp bajo el total del pedido abierto | `996a46a` | `feat/aviso-whatsapp-sobre-prod` | No |
| 8 | Banner curado en una fila en escritorio | `cea31ed` | `feat/banner-curado-sobre-prod` | No |
| 9 | TV local: varios links de música, sin video, lista con nombre en el admin | `803d079` … `35cca25` | `feat/tv-local` | Sí (`/tv-fyl-7k3q/` contiene `sin video`) |
| 10 | Admin de ofertas: imagen de campaña validada (`admin/offers.*`, Firebase) | en `fix/home-banners-especiales` | `fix/home-banners-especiales` | No |
| 11 | Afiches de ofertas y 2x, más pestaña Promociones (sin cambiar el precio; SQL `384_banner_promotions`). Desde `2041b8c` las promos quedan siempre delante, en negro con el monto en amarillo, y el texto del 2x entra en la tarjeta. Siguen rotando cada 6 horas dentro de su grupo (0, 6, 12 y 18 ART). El clic se mide en GA (`banner_click` + `promo_name`) y Meta (`BannerClick`) | `d84a2f1`, `c22f272`, `2041b8c` | `feat/promociones-banner` | Sí (`data-ofertas-promos="1"`) |
| 12 | Admin legacy `/admin/products.html`: peso y medidas (alto/ancho/largo/peso), características de calzado (`product-features.js`), datos Mercado Libre (`product-meli.js`), tablas de talles ampliadas | recuperado de carpetas de staging Firebase que no eran repos git (Oct 27–28); commit `1a03086` | `fix/admin-restaurar-products-staging` | Sí (3 marcadores de admin) |
| 13 | Admin módulo Talles y calces Fases 2–3 (analizador, maestras, historial; refs/bandas provisionales; SQL `421`) — sin tocar productos/stock/SKU/QR/pedidos/publicaciones ML | `c8da908` + `0b2c40b`; merge `ee64a6c` (PR #9) | `feat/talles-fases-2-3` → `nj-main` | Sí (2 marcadores admin: `size-charts.html`, `fit-analyzer-engine.js`) |
| 14 | Carrito: aviso si el precio cambió (oferta vencida o precio nuevo) y Aceptar antes de hacer el pedido. SQL `422` `fn_effective_price_batch` ya aplicado en fyl-core | `a3c731c`, `f0e82e5` | `fix/carrito-precio-vigente` | No: el texto está detrás del login, no hay marcador público |

Cada vez que una funcionalidad llega a producción: agregar fila acá **y** su marcador en `test/smoke-prod-nj-markers.mjs`.

## Rama que reúne todo

`www` está en `dpl_HiAPSZe6DWD3JELMC4KHDDALA3vC` (`fix/carrito-precio-vigente` @ `f0e82e5`). Esa rama reúne las filas 1–14, incluida la lista de temas de la TV (`35cca25`) y el aviso de precio del carrito. `origin/nj-main` no tiene ni la TV ni el aviso: el próximo deploy que parta de `nj-main` pelado los borra. Hay que mergear `fix/carrito-precio-vigente` a `nj-main`.

El admin legacy de Firebase (`app.fylmoda.com.ar/admin/tv.html`) no se republicó en este turno: el predeploy no pudo armar el bundle de Supabase en este worktree. El panel que quedó en producción es `https://www.fylmoda.com.ar/admin/tv` (login de admin).

## Antes de publicar (resumen; el detalle está en la regla)

```
git fetch origin
git merge-base --is-ancestor <commit_en_produccion> HEAD     # debe dar exit 0
git log --oneline HEAD..<commit_en_produccion>               # debe estar vacío
vercel deploy --prod --skip-domain                           # NO promueve
npm run smoke:prod-nj -- <url del deploy>                    # todos los marcadores OK
vercel promote                                               # solo con autorización
npm run smoke:prod-nj                                        # contra www
```

## Deuda abierta

- **SQL con número repetido:** `383_home_feature_flags.sql` y `383_tv_local_settings.sql` comparten número. Revisar orden/aplicación antes de tocar `supabase/canonical`.
- **Estado en producción de las migraciones 383 (ambas) y 411/411b:** *no verificado*. Ver `docs/12_PENDIENTES.md` ARQ-02.
- **Flags temporales:** el banner dice `PROMO` (sin fecha de fin). Cuando termine la promo hay que poner `TEMP_MIN_ONE_ENABLED`, `TEMP_CYBER_BANNER` y los demás en `false` y actualizar los marcadores del smoke.
