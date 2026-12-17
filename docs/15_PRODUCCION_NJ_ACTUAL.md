# 15 — Producción NJ: qué está publicado y qué no se puede pisar

**Para qué sirve:** es el registro vivo de lo que corre en `www.fylmoda.com.ar`. Todo agente lo lee **antes** de publicar y lo actualiza **en el mismo turno** en que publica. La regla que lo exige es `.cursor/rules/FYL-NJ-Deploy-No-Pisar.mdc`.
**Por qué existe:** el 2026-11-24 y el 2026-11-26 se publicaron deploys construidos sobre `nj-main` pelado y borraron funcionalidades ya publicadas. Auditoría: `FYL-Obsidian/77-AUDITORIA-DEPLOYS-QUE-SE-PISAN-2026-11-26.md`.
**Clasificación:** TÉCNICA VERIFICADA el 2026-11-26 (git + HTML en vivo). Lo marcado *no verificado* no se comprobó.

## Estado en vivo (2026-12-17, verificado con `vercel inspect` y `npm run smoke:prod-nj` contra `www`)

| Dato | Valor |
|---|---|
| Deploy en `www` | **TÉCNICA VERIFICADA** · `dpl_7ThsQQFPhFuWLXQoVrwLhaYroncr` (`nj-n110f9x96-gonzidel.vercel.app`), 2026-12-17. Rama `feat/tv-vidriera-43` @ `9565d08` sobre `1031a17`. Verificados los 38 marcadores y la TV antes y después de promover. |
| `www` tras `promote` | Cambió solo, sin `alias set` (confirmado otra vez ARQ-11). `nj-gonzidel.vercel.app` quedó en el mismo deploy. |
| Rollback | Promover `dpl_2yvNQvkwbdBZpLL9dZQLU2QmjkKU` (`nj-k9c2tduc6-gonzidel.vercel.app`, 2026-12-16, `61055c4`, incluye Devolución y Rendido). |
| Banner de ofertas | Presente, con afiches (`data-ofertas-promos="1"`) |
| Banner de promo | Presente, etiqueta `PROMO` (ya no dice Cyber Monday) |
| Mínimo 1 producto | Vigente |
| `/catalogo?sku=X` → `/producto/X` | Vigente |
| `nj-gonzidel.vercel.app` | Apunta a `dpl_7ThsQQFPhFuWLXQoVrwLhaYroncr` (mismo deploy que `www`, sin `alias set`). |
| Dónde vive el código | **Pendiente de merge a `nj-main`**. La TV nueva vive solo en `feat/tv-vidriera-43`. Todo despliegue de NJ debe contener `9565d08`. Firebase y SQL sin cambios. |
| Admin legacy (Firebase `catalogo-fyl-test`, sirve `app.fylmoda.com.ar`) | **Última publicación 2026-12-12:** desde `fix/closed-orders-correo-ticket-shipping` @ `e60b05b` (contiene `origin/nj-main` `05d46f2` + admin vivo `1251dcf`). Ticket Correo lee `correo_shipping_cost`; check-live OK (239 archivos). Smoke OK (fila 24). Rollback: Firebase Hosting → historial → versión `1251dcf` (mismo día). Antes (mismo día): desde `nj-main` @ `1251dcf` (worktree `fyl-android-twa`): recupera filas 20–21 + V2.2. Antes: **Última publicación 2026-12-11 (noche):** desde `feat/talles-fases-4-5` @ `d084ada` (contiene `924c366` + `origin/nj-main`): motor `fitAnalyze@v2.2`, analizador operativo centrado en producto (buscador calzado → abierto/cerrado sin default → asignar `keep_original`), tablas maestras A–D; **ML / stock / PDP sin cambios**. Smoke OK (marcadores V2.2 + «Asignar tabla al producto»). Mergeado a `nj-main` el 2026-12-11 (PR #22, `d0cfce7`). Rollback: Firebase Hosting → versión previa del 2026-12-11 (admin @ `924c366` / V2). Antes (mismo día): desde `feat/talles-fases-4-5` @ `924c366` (merge de `origin/nj-main` + FYL V2): motor `fitAnalyze@v2`, selector abierto/cerrado en Guía, holguras 0,7/1,4, D=+1 solo FYL; **ML sin cambios**. Contiene publicaciones (`9161068`), cerrados de envío y el resto de `nj-main`. Smoke OK. Rollback: Firebase Hosting → versión previa del 2026-12-11 (publications). Antes: desde `fix/admin-publications-lista` @ `9161068` (base `nj-main` `830a08a`): Admin Publicaciones — lista filtrada estable, búsqueda solo por nombre, pestaña Promociones para Sheet; solo `admin/publications.js`/`.html` (+ smoke/docs). Contiene lo de cerrados de envío (`830a08a`). Mismo método de deploy (sin `bundle:supabase`); smoke OK (filas 16–17). Rollback: Firebase Hosting → historial → versión del 2026-12-10 (tarde, 2.ª). Antes (2026-12-10 tarde, 2.ª): desde `fix/closed-orders-finalizar-rapido` @ `9a76c56` (base `nj-main` `9cea841`): Cerrados de envío habilita "Finalizar" al instante tras imprimir los rótulos (sin recargar la lista); solo `admin/closed-orders.js`; mismo método de despliegue (sin `bundle:supabase`); smoke OK (fila 16). Antes (1.ª): desde `fix/closed-orders-print-rapido` @ `a68fe1a` (base `nj-main` `1611738`): Cerrados de envío imprime ticket sin esperar la red y respeta la cantidad de rótulos; solo cambia `admin/closed-orders.js` y `.html` (Firebase subió 4 archivos nuevos; smoke OK). Se desplegó con el predeploy sin `bundle:supabase` (el worktree no tenía `@supabase/supabase-js`; se subió el bundle versionado en git, sin regenerarlo). Rollback: Firebase Hosting → historial → versión anterior de hoy. Nota `FYL-Obsidian/57`. Lo anterior: publicado el **2026-12-10** desde `feat/talles-fases-4-5` @ `6cd8b2d` (suma el vínculo perfil FYL ↔ corrimiento ML en la Guía, la regla `FYL-Prod-Access-Worktrees` y el helper `supabase/tools/prod-access.mjs`; antes @ `57968dc`) (`firebase deploy --only hosting --project catalogo-fyl-test`; smoke `npm run smoke:prod-nj` OK). Contiene `origin/nj-main` `6fd82fa` (ficha de productos reorganizada de `642f757`). Incluye: Guía de calce (pestaña inicial de `size-charts.html`), sugerencia de tablas ML por talles con asignación por botón, creación de tabla ML en borrador desde la curva, y en `/products` un bloque Calce FYL compacto (familia, perfil A–D y política; recuadro rojo sin asignar / ámbar sin guardar / verde asignado) sin curva comercial ni configuración reutilizable, más selector de tabla ML solo de asignación. SQL `422`+`422b` sin cambios. Corrección comercial **restringida** (`FIT_COMMERCIAL_CORRECTION_ENABLED=false`). Los talles dobles (35/36) no se publican en ML (`talle_no_numerico`). Mergeado a `nj-main` el 2026-12-10 (PR de `feat/talles-fases-4-5`, base `nj-main`). Rollback admin: Firebase Hosting → historial → versión del 2026-12-10 anterior. Detalle: `docs/FASE4_5_CUTOVER_2026-12-07.md`. |

## Funcionalidades que cualquier deploy debe conservar

`origin/nj-main` contiene las filas 1–15 y el ajuste de afiches de `2041b8c`. Publicar una rama que no contenga `2041b8c` borra los afiches negros, el orden promo-primero y la medición del clic. El admin se publica solo desde un worktree limpio que contenga `origin/nj-main`. La fila 15 (ficha nueva de productos) entra a `nj-main` con este merge. Un admin publicado desde una base anterior a ese merge la borra.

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
| 9 | TV local (pantalla + admin; SQL `383_tv_local_settings`) | `803d079` … `89ce501` | `feat/tv-local` | No |
| 10 | Admin de ofertas: imagen de campaña validada (`admin/offers.*`, Firebase) | en `fix/home-banners-especiales` | `fix/home-banners-especiales` | No |
| 11 | Afiches de ofertas y 2x, más pestaña Promociones (sin cambiar el precio; SQL `384_banner_promotions`). Desde `2041b8c` las promos quedan siempre delante, en negro con el monto en amarillo, y el texto del 2x entra en la tarjeta. Siguen rotando cada 6 horas dentro de su grupo (0, 6, 12 y 18 ART). El clic se mide en GA (`banner_click` + `promo_name`) y Meta (`BannerClick`) | `d84a2f1`, `c22f272`, `2041b8c` | `feat/promociones-banner` | Sí (`data-ofertas-promos="1"`) |
| 12 | Admin legacy `/admin/products.html`: peso y medidas (alto/ancho/largo/peso), características de calzado (`product-features.js`), datos Mercado Libre (`product-meli.js`), tablas de talles ampliadas | recuperado de carpetas de staging Firebase que no eran repos git (Oct 27–28); commit `1a03086` | `fix/admin-restaurar-products-staging` | Sí (3 marcadores de admin) |
| 13 | Admin módulo Talles y calces Fases 2–3 (analizador, maestras, historial; refs/bandas provisionales; SQL `421`) — sin tocar productos/stock/SKU/QR/pedidos/publicaciones ML | `c8da908` + `0b2c40b`; merge `ee64a6c` (PR #9) | `feat/talles-fases-2-3` → `nj-main` | Sí (2 marcadores admin: `size-charts.html`, `fit-analyzer-engine.js`) |
| 14 | Fases 4–5: asignaciones FYL + equivalencias + bundle atómico (SQL `422`/`422b`); corrección comercial restringida hasta Zebra; admin en `app.fylmoda.com.ar` | `5aa7dce` (+ commits de la rama) | `feat/talles-fases-4-5` | Sí (`fit-save-atomic.js`, `fit-rollout-flags.js`) |
| 15 | Admin `/admin/products.html`: ficha reorganizada (nombre fijo, miniatura ampliable, handle solo lectura, fondo por categoría). No cambia variantes, costos ni talles. | `ba862b2`, `642f757` | `feat/admin-productos-layout` → `nj-main` | Sí (`prod-sticky-name`) |

| 16 | Admin `/admin/closed-orders.html`: "Imprimir todo" manda rótulo y ticket antes de registrar en la base; la cantidad de rótulos impresa es la de pantalla (guardado encadenado, sin recargar la lista); ticket sin QR; botones de imprimir con anti doble clic; "Finalizar" se habilita al instante al marcar rótulos impresos (`applyLabelsPrintedLocally`, sin recarga de la lista). Sin cambios en `gz-agent`. | `23fb2a6`, `9a76c56` | `fix/closed-orders-print-rapido`, `fix/closed-orders-finalizar-rapido` → `nj-main` | Sí (`resolveLabelsCountForPrint`, `applyLabelsPrintedLocally`) |
| 17 | Admin `/admin/publications.html`: lista filtrada no se vacía al scrollear/tildar; búsqueda solo por nombre de producto; pestaña Promociones (vigentes) para Copiar a Sheet | `1caef5c`, `0527a9b`, `9161068` | `fix/admin-publications-lista` → `nj-main` | Sí (`refreshProductCardSelectionUI`, `buildPromoExportRows`) |
| 18 | NJ `/admin/orders` + `/admin/retiro`: búsqueda general (nombre/DNI/teléfono) en todo el tablero; en celular muestra la columna; modal “El local no puede separar” centrado con estilos; en Retiro Activos el menú ⋯ permite **Eliminar pedido** (sin devolver stock de `awaiting_apartado`) | `c227ba6`, `419e2d0`, merge `89622d6` | `feat/admin-orders-busqueda-general` → `nj-main` | Manual logueado (`data-kanban-board-search`, `data-retiro-delete-active`); smoke HTTP no cubre `/admin/*` NJ (302 a login) |
| 19 | Admin Talles FYL V2.2: motor dimensional A–D + analizador operativo (buscar calzado, abierto/cerrado sin default, asignar `keep_original`). Sin tocar ML/PDP/stock | `91a62cd`, `d084ada`, merge `d0cfce7` | `feat/talles-fases-4-5` → `nj-main` | Sí (`fitAnalyze@v2.2`, `Asignar tabla al producto`) |
| 20 | Admin `/admin/pau.html`: búsqueda manual rápida (sin N+1 de talles) + campana de espera depósito Retiro en el landing (inversa de public-sales: ✓ / fábrica / ✕) | `623119b`, `508cf37` | `fix/pau-manual-search` → integrada en `fix/quick-actions-banner-modal-no-outside-close` | Sí (`pau-retiro-bell-btn`, `isRetiroDepositWaitingItem`, `productNameMatchesManualTerm`) |
| 21 | Admin `/admin/quick-actions.html`: banner especial con 2 colores editables (fondo + letras/botón); modales de banner no cierran al clic fuera (solo X/Cancelar). NJ aplica CSS vars `--csb-bg`/`--csb-accent` | `08d8967`, `d23d4d9` | `fix/quick-actions-banner-modal-no-outside-close` → `nj-main` | Sí (`accentColor`, `No cerrar al clic fuera`) |
| 22 | NJ: web instalable para la app Android (TWA): `/manifest.webmanifest` con nombre `FyL Moda` e íconos en `/app-icons/` (no usar `/icons/`: en producción se reenvía al hosting viejo) | `8198b06`, `010b278`, `7af7d74` | PR #24, #25, #27 → `nj-main` | Sí (2 marcadores `App Android`) |
| 23 | Control previo a publicar el admin: `test/check-live-vs-branch.mjs` como `predeploy` de Firebase. Frena si en vivo hay algo que la rama no tiene | `feat/control-publicacion-admin` | `feat/control-publicacion-admin` → `nj-main` | No (es local) |
| 24 | Admin `/admin/closed-orders.html`: ticket/tarjeta/detalle/rótulo incluyen el costo Correo (`correo_shipping_cost` vía `parseClosedOrderPricingExtras`) | `e60b05b`, merge `3f93018` | `fix/closed-orders-correo-ticket-shipping` → `nj-main` (PR #30) | Sí (`parseClosedOrderPricingExtras`) |
| 25 | NJ home: aviso “Novedades de la web” no sale si hay sesión; invitadas tope 3; al terminar el recorrido queda dismiss | `e60b05b`, merge `3f93018` | `fix/closed-orders-correo-ticket-shipping` → `nj-main` (PR #30) | Manual |
| 26 | NJ: `/.well-known/assetlinks.json` vincula la app Android `ar.com.fylmoda.app` con `www` (firma de Google Play + clave de carga). Sin él la app se abre con la barra del navegador | `d0f4316`, merge `c6dffea` | `feat/assetlinks-app-android` → `nj-main` (PR #31) | Sí (2 marcadores `assetlinks.json`) |
| 27 | **TEMPORAL** NJ: `/prueba-notificacion/index.html`, página estática para ver una notificación en la app Android. Sin backend ni datos. Se puede quitar cuando existan las notificaciones reales | `166157f`, merge `dcbad2b` | `feat/prueba-notificacion` → `nj-main` (PR #34) | No (temporal) |
| 28 | NJ: `/privacidad` (política de privacidad y eliminación de cuenta, `soporte@fylmoda.com.ar`), enlazada desde Quiénes somos, Ingreso y perfil; `/privacy-policy` redirige ahí. Declarada en la ficha de Google Play. Informa el Pixel de Meta (PR #37) | `8279dac` | `feat/privacidad-app` → `nj-main` (PR #36) | Sí (`eliminar-cuenta`, `Pixel de Meta`) |
| 29 | NJ: Posadas (Misiones) solo SEDE en web (alineado al bot); aliases Castelli / El Dorado / Juárez largo; `normalize` sin puntos (Alem/Loza). SQL `424` aliases bot aplicado 2026-12-15. | `d38daa8` | `feat/sede-posadas` → `nj-main` (PR #39) | Manual (perfil Posadas → solo SEDE) |
| 30 | NJ `/admin/retiro`: solo pedidos de local; ya no espeja Pedidos/SEDE por espera «pregunta al local» (A60172). Nota Obsidian 83. | `c20d50b` | `fix/retiro-no-espejar-espera-pedidos` → `nj-main` (PR #43) | Manual logueado (A60172 solo en `/orders`) |
| 31 | NJ `/admin/conciliacion-reembolso`: en pendientes, Devolución (pregunta si reingresa stock; SQL `426`) y Rendido (sale de la lista sin planilla, sin stock y sin sumar plata; SQL `427`). Nota Obsidian 85. | `1c30ea7`, `fb349f5`, `e6258a5`, `f0b74ad`, `61055c4` | `feat/conciliacion-boton-devolucion` → `nj-main` (PR #46) | Manual logueado (botones Devolución y Rendido). El smoke HTTP no entra a `/admin` NJ |
| 32 | TV local `/tv-fyl-7k3q` con publicaciones del día por color, promociones, ofertas recientes, flechas y Radio FyL opcional con `?radio=elevator`. Sin parámetro mantiene YouTube. | `5b81a7b` … `9565d08` | `feat/tv-vidriera-43` | Sí, `asymmetric-9` |

Cada vez que una funcionalidad llega a producción: agregar fila acá **y** su marcador en `test/smoke-prod-nj-markers.mjs`.

## Rama que reúne todo

`feat/tv-vidriera-43` reúne las filas 1–32 y los afiches de `2041b8c`. `origin/nj-main` en `1031a17` conserva hasta la fila 31 (PR #46). Hasta integrar la fila 32, partir de la rama de TV y comprobar que se conserva el commit publicado.

## Antes de publicar (resumen; el detalle está en la regla)

```
git fetch origin
git merge-base --is-ancestor <commit_en_produccion> HEAD     # debe dar exit 0
git log --oneline HEAD..<commit_en_produccion>               # debe estar vacío
vercel inspect www.fylmoda.com.ar                            # debe coincidir con el dpl de arriba
vercel deploy --prod --skip-domain                           # NO promueve
npm run smoke:prod-nj -- <url del deploy>                    # todos los marcadores OK
vercel promote                                               # solo con autorización
npm run smoke:prod-nj                                        # contra www
```

## Deuda abierta

- **SQL con número repetido:** `383_home_feature_flags.sql` y `383_tv_local_settings.sql` comparten número. Revisar orden/aplicación antes de tocar `supabase/canonical`.
- **Estado en producción de las migraciones 383 (ambas) y 411/411b:** *no verificado*. Ver `docs/12_PENDIENTES.md` ARQ-02.
- **Flags temporales:** el banner dice `PROMO` (sin fecha de fin). Cuando termine la promo hay que poner `TEMP_MIN_ONE_ENABLED`, `TEMP_CYBER_BANNER` y los demás en `false` y actualizar los marcadores del smoke.
