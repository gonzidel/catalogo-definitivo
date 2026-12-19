# Caja manual: filas por color, miniatura y precio tarjeta (2026-12-19)

**Clasificación:** TÉCNICA VERIFICADA. Publicado en el admin Firebase el 2026-12-19 desde `feat/caja-manual-filas-color` @ `8f24a3f`. Integrado en `nj-main` el mismo día por el [PR #51](https://github.com/gonzidel/catalogo-definitivo/pull/51) (`c5ea18e`).

## Qué cambia

En `/admin/public-sales.html`, `/admin/public-sales-caja2.html` y `/admin/public-sales-caja3.html`, la carga manual:

- Muestra todos los colores a la vez, cada uno en una fila con su hex de `colors.hex_color`.
- Pinta filas y talles primero; stock, ofertas y miniatura llegan después.
- Muestra una miniatura rápida (`w_80`) del producto.
- Debajo del precio de venta deja un dato chico: precio con tarjeta = precio de venta × 1,24, redondeado. No cambia el total de la venta.
- El extra porcentual pregunta tarjeta o no y aplica al confirmar, sin tener que volver a pulsar Aplicar Extras.

## Publicación

- check-live OK (239) antes del deploy: no se pisó ningún archivo vivo.
- `firebase deploy --only hosting --project catalogo-fyl-test`.
- `config.prod.js` quedó igual que en vivo: mismo proyecto `fyl-core` y `QZ_SIGN_SECRET` vacío.
- Smoke de marcadores OK, incluidos `manual-product-card-price` y `MANUAL_CARD_SURCHARGE_PCT`.
- En vivo: las 3 páginas de caja y `public-sales.js` tienen la UI nueva. Enviados, Cerrados y PAU siguen con sus marcadores.

## Rollback

Firebase Hosting → historial → versión anterior al 2026-12-19 15:43 ART (admin `11d9c23`).

## Cierre

Merge a `nj-main` hecho el 2026-12-19 (PR #51, `c5ea18e`). Un deploy del admin desde `nj-main` ya incluye esta caja.
