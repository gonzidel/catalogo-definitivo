# 15 — Producción NJ: qué está publicado y qué no se puede pisar

**Para qué sirve:** es el registro vivo de lo que corre en `www.fylmoda.com.ar`. Todo agente lo lee **antes** de publicar y lo actualiza **en el mismo turno** en que publica. La regla que lo exige es `.cursor/rules/FYL-NJ-Deploy-No-Pisar.mdc`.
**Por qué existe:** el 2026-11-24 y el 2026-11-26 se publicaron deploys construidos sobre `nj-main` pelado y borraron funcionalidades ya publicadas. Auditoría: `FYL-Obsidian/77-AUDITORIA-DEPLOYS-QUE-SE-PISAN-2026-11-26.md`.
**Clasificación:** TÉCNICA VERIFICADA el 2026-11-26 (git + HTML en vivo). Lo marcado *no verificado* no se comprobó.

## Estado en vivo (2026-12-29, verificado con `vercel inspect` y `npm run smoke:prod-nj` contra `www`)

| Dato | Valor |
|---|---|
| Deploy en `www` | **TÉCNICA VERIFICADA** · `dpl_9qURq4juQtYAz8bjUMtKKAaqKkXH` (`nj-gkxgg95sc-gonzidel.vercel.app`), 2026-12-29 11:46 ART. Rama `feat/buscador-sin-stock` @ `7e1742c`, contiene `ee49ffc` y `origin/nj-main` @ `844684e`. Pasaron los 49 marcadores antes y después de promover. En `www` se probó "douf" (sale Sin stock, con parecidos) y "promo" (lleva a Ofertas). |
| `www` tras `promote` | Cambió solo, sin `alias set` (confirmado otra vez ARQ-11). `nj-gonzidel.vercel.app` quedó en el mismo deploy. |
| Rollback | Promover `dpl_Q4ttMabHLKVCYqQ6bhUrCvzHGLLh` (`nj-1y3cl66ho-gonzidel.vercel.app`, 2026-12-26 10:54 ART, `ee49ffc`). Conserva todo salvo el buscador nuevo (fila 39). |
| Banner de ofertas | Presente, con afiches (`data-ofertas-promos="1"`) |
| Banner de promo | Presente, etiqueta `PROMO` (ya no dice Cyber Monday) |
| Mínimo 1 producto | Vigente |
| `/catalogo?sku=X` → `/producto/X` | Vigente |
| `nj-gonzidel.vercel.app` | No se volvió a comprobar el 2026-12-29. |
| Dónde vive el código | `feat/buscador-sin-stock` @ `7e1742c` (`nj-main` más la fila 39). SQL `428` aplicado el 2026-12-23. Firebase sin cambios. |
| Admin legacy (Firebase `catalogo-fyl-test`, sirve `app.fylmoda.com.ar`) | **Última publicación 2026-12-30 10:30:** desde `chore/quitar-qz` @ `fbd905c` (sin QZ Tray, fila 42). Versión Hosting `469d224b31216b9c`; rollback `8e14d1dfcb6ef242`. check-live OK (242). Smoke 55 OK. Impresión en una impresora real sin comprobar. Antes: **2026-12-29 13:06:** desde `fix/admin-recuperar-aviso-falso-stock` @ `e785dfa` (pregunta «¿Era el último?», fila 40, más los totales y promos 2x de la fila 41). Versión Hosting `8e14d1dfcb6ef242`; rollback `fd68f520ad4b1461`. check-live OK (239). Smoke 55 OK. Integrada en `nj-main` el 2026-12-29. Antes: **2026-12-24 12:10** desde `fix/order-total-redondeo-abajo` @ `c22661c` (promo 2x por pares exclusivos, sobrante a su precio, cobertura `created_at, id`, total bajado a la decena). Contiene `origin/nj-main` @ `b8b389c` y `8f24a3f`. check-live OK (239). Smoke OK. Rollback: Firebase Hosting → historial → versión anterior a las 12:06 (caja manual 2026-12-19, `8f24a3f`). Antes: **2026-12-19** `8f24a3f`. Antes: **2026-12-17 (tarde)** `11d9c23`. Antes: **2026-12-17** `aabc52b`. Antes: **2026-12-12** `e60b05b`. |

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
| 11 | Afiches de ofertas y 2x, más pestaña Promociones (sin cambiar el precio; SQL `384_banner_promotions`). Desde `2041b8c` las promos quedan siempre delante, en negro con el monto en amarillo, y el texto del 2x entra en la tarjeta. Desde la fila 38 las promos van en orden fijo por resultado y solo rotan los productos en oferta (0, 6, 12 y 18 ART). El clic se mide en GA (`banner_click` + `promo_name`) y Meta (`BannerClick`) | `d84a2f1`, `c22f272`, `2041b8c` | `feat/promociones-banner` | Sí (`data-ofertas-promos="1"`) |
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
| 33 | Admin `/admin/sent-orders.html`: editar enviado guarda envío/descuento/extras sin productos nuevos (SQL `423`); ticket/rótulo restan promos 2x; UI Extra Especial. Hoja de ruta / lista guardada (SEDE etc.) recalcula totales en vivo al ver/imprimir (`loadSavedListOrdersWithLiveTotals`). | `6521bf0`, `11d9c23`, merge `8552277` | `fix/sent-orders-extras-promo-reprint` → `nj-main` (PR #48) | Sí (`getOffersAndPromotionsForSentOrder`, `special-extra-name`, `loadSavedListOrdersWithLiveTotals`) |
| 34 | Admin `/admin/public-sales.html` (y caja 2/3): carga manual en filas por color con hex y miniatura; debajo del precio de venta, dato chico de precio con tarjeta (+24%). Extra % pregunta tarjeta y aplica al confirmar. | `8f24a3f`, merge `c5ea18e` | `feat/caja-manual-filas-color` → `nj-main` (PR #51) | Sí (`manual-product-card-price`, `MANUAL_CARD_SURCHARGE_PCT`) |
| 35 | TV local muestra el nombre del artículo en ingresos y ofertas. | `ea5dcaa` | `fix/tv-nombre-producto` → `nj-main` (PR #54) | Sí, `escapeHtml(row.Articulo)` dentro de `em` |
| 36 | NJ: guarda en el navegador de qué campaña llega la visita (gclid/gbraid/wbraid/UTM, `fyl_attr_v1`) para copiarla al pedido web (SQL `428`). `utm_source=app_android` no pisa una campaña. Los pedidos que carga el equipo no llevan esa copia. No envía datos a Google, Meta ni TikTok. Nota Obsidian 88. | `2a3efb2`, `7c38837`, merge `e49b536` | `feat/medicion-campanas` (PR #55) y PR #56 → `nj-main` | Manual: abrir `/?utm_source=google&gclid=TEST123` y ver `fyl_attr_v1` en localStorage |
| 37 | NJ: carrito visible sin iniciar sesión (`/carrito`; `/dashboard?tab=cart` sin sesión lleva ahí) e ingreso con código por email además de Google, con aviso dentro de Instagram y Facebook. El código viene encendido; `NEXT_PUBLIC_EMAIL_CODE_LOGIN=0` lo apaga. Depende de Supabase Auth: SMTP propio y `{{ .Token }}` en las plantillas Magic link y Confirm sign up (cambiadas el 2026-12-24; ya no traen enlace, así que el ingreso por enlace del catálogo viejo no funciona). | `88bf6aa`, `3b9a508`, `2cbd493` | `feat/ingreso-carrito-invitada` → `nj-main` (PR #60) | Sí (`data-email-code="1"`, `/carrito`) |
| 38 | NJ: banner "desde 1 producto" con foto y `/como-comprar` con el botón Elegir productos arriba. Ofertas: afiches enteros sin franja y productos con etiqueta de descuento y precio. Orden de promos por resultado (`PROMO_RESULT_ORDER`; una promo nueva entra segunda) y Originals por ventas (`FYL_ORIGINALS_BEST_SELLERS`, último publicado tercero). Las dos listas se actualizan a mano. | `ff13228`, `eecf989`, `460f6a0`, `ee49ffc` | `feat/banner-desde-1-producto` | Sí (`Elegir productos`, `/assets/promo-bolsa.webp`); el orden se mira a mano |
| 39 | NJ buscador: errores de tipeo y sinónimos (`base-synonyms.ts`), códigos escritos como "art. 301" o "3157", modelo agotado marcado "Sin stock" con parecidos debajo (`/api/search/sin-stock`) y "promo"/"ofertas" llevan a `/ofertas`. Sin SQL. Nota Obsidian 89. | `8d4cb0e`, `b570b26` | `feat/buscador-sin-stock` | Sí (`/api/search/sin-stock`) |
| 40 | Admin: pregunta «¿Era el último?» en la caja (al terminar la venta y al apartar desde la campana) y en PAU, y listado `/admin/falso-stock.html`. Estuvo publicada del 11 al 26/11/2026 y la borró un deploy desde otra carpeta porque nunca se commiteó (nota Obsidian 77). Recuperada con un cambio: pregunta después de imprimir y vaciar el carrito o el borrador, no antes. SQL `409_false_stock_reports` ya aplicado el 2026-11-11, no volver a correrlo. NJ `/orders` y `/retiro` no se incluyen. | `5361433`, merge `e785dfa` | `fix/admin-recuperar-aviso-falso-stock` | Sí (`rpc_false_stock_check`, `askFalseStock` en caja y PAU, `rpc_false_stock_list_alerts`) |
| 41 | Admin: total de pedido bajado a la decena; promo 2x por pares exclusivos (el sobrante paga su precio; una unidad en una sola promo; cobertura `created_at, id`). SQL `429`/`430` ya aplicados. NJ `/orders` todavía no publicado. Nota Obsidian 89. | `16d61b1`, `599540f`, `c22661c` | `fix/order-total-redondeo-abajo` → `nj-main` (2026-12-29) | Sí (`computeOrderItemsPromoDiscount`, `aHasId && bHasId`) |
| 42 | Admin: QZ Tray retirado; la impresión va solo por GZ (`gz-shim.js` + `qz-printing.js`, que conserva el nombre). `config.prod.js` ya no publica `QZ_SIGN_SECRET`. En Supabase se borraron la función `qz-sign` y los secretos `QZ_PRIVATE_KEY_B64` y `QZ_SIGN_SECRET` el 2026-12-30. Nota Obsidian 57. | `d22d8c3`, `fbd905c` | `chore/quitar-qz` | No (revisión manual: `config.prod.js` sin `QZ`) |
| 43 | **SQL `435` APLICADO el 2026-12-29 (20261229163159); admin y NJ PENDIENTES DE PUBLICAR.** El ✕ "Sin stock" marca el faltante en el pedido, pero no vacía el talle si el proveedor es FYL (fabricación propia). SQL `435` es el control; admin (caja y campana de PAU) y NJ `/orders` dejan de hacer la pregunta. Orden: SQL `435`, después admin y NJ. | ver rama | `fix/faltante-fyl-no-vacia-talle` | Sí (`isOwnManufactureVariant` en caja y campana de PAU); NJ a mano |

Cada vez que una funcionalidad llega a producción: agregar fila acá **y** su marcador en `test/smoke-prod-nj-markers.mjs`.

## Rama que reúne todo

`nj-main` reúne las filas 1–38 (la 39 entra con el merge de `feat/buscador-sin-stock`) y los afiches de `2041b8c` (PR #47 + PR #48 + PR #51 + PR #54 + PR #55 + PR #56 + PR #60 + PR #61). Antes de desplegar NJ, verificar que la rama contiene el commit publicado `7e1742c`. Antes de desplegar el admin, la rama tiene que contener `e785dfa` (incluye `c22661c` y `8f24a3f`) o se pisan la pregunta del último par (fila 40), el cálculo de promos 2x (fila 41) y la caja nueva.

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
