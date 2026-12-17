# 76 — Pantalla TV del local (Full HD)

## Radio FyL opcional del 17/12/2026

**TÉCNICA VERIFICADA** en Chrome local. Abrir `/tv-fyl-7k3q?radio=elevator` y presionar OK. Arriba y abajo cambian emisora. Izquierda y derecha siguen pasando productos. Sin ese parámetro se preserva la configuración de YouTube. No modifica el administrador ni la base.

**EN EVALUACIÓN** para el local. Se requiere internet. El navegador pide la cola a la [API de eleMusic.fm](https://elemusic.fm/developers) y reproduce los enlaces temporales directamente, con crédito visible y enlace a los avisos. Revisar [condiciones de uso, sección 3](https://elemusic.fm/terms) antes de activar en el local. El permiso de reproducción cubre los derechos que controla el proveedor. No grabar ni retransmitir la señal.

## Versión local del 16/12/2026

**TÉCNICA VERIFICADA** en `feat/tv-vidriera-43`. Esta nota no acredita un despliegue.

- La URL pública y el administrador de playlist se conservan. La pantalla consulta `/api/tv/catalog` y `/api/tv/settings` al iniciar y cada cinco minutos. A medianoche argentina limpia el lote y vuelve a consultar.
- La vista pública selecciona variantes disponibles. Su `FechaPublicacion` también puede provenir del artículo. Para los ingresos, la API exige la marca de hoy en `product_variants.last_published_at` del color. Si no hay marcas, solo quedan promociones, ofertas y afiches vigentes, o el logo si no hay contenido.
- Hasta nueve artículos por pantalla (un destacado y dos filas de cuatro). Con seis u ocho artículos se usan dos filas completas, con rotación de sus colores a los 3,5 segundos. Precio, promoción e imagen corresponden al mismo color. Flechas izquierda y derecha cambian de pantalla y reinician los 12 segundos. T cambia el fondo.
- Después de hasta tres páginas de ingresos se intercala una de promociones y ofertas. Se priorizan cuatro artículos con `PromoActiva` y se completa con ofertas ordenadas por `color_price_offers.created_at` descendente. Si sobran lugares entran más promociones. Es una selección visual, no una regla de checkout.
- OK o espacio inicia y alterna pausa y reproducción. La TV reserva un área para YouTube cuando se activa. El control de pantalla es independiente. Si YouTube entrega la lista se pueden saltar temas bloqueados, con un límite de intentos. Si rechaza la lista se informa el código y OK reintenta. No se modifica la configuración. Se mantiene `?pl=` para diagnóstico.
- Pruebas locales con `node --test test/tv-local.test.cjs`. Antes de publicar revisar la fecha argentina, precios por color, flechas, música y legibilidad en el dispositivo. Aplicar las reglas de publicación de NJ.

## HISTÓRICA — versión del 20/11/2026

Fecha: 2026-11-20  
Estado: implementado en rama `feat/tv-local` (pendiente deploy y migración Storage 252)

## Qué es

Página pública de pantalla completa para el Smart TV del local (1920×1080 horizontal).  
URL: `https://www.fylmoda.com.ar/tv-fyl-7k3q` (también `/nj/tv-fyl-7k3q` en hosts con prefijo).

Slug poco adivinable a propósito. Sin login. `noindex`.

## Diseño (vitrina)

- **Grilla multi-producto** (4×2 = 8 por página; 3×2 si hay ≤6). No un producto a pantalla completa.
- Páginas rotan ~14 s; colores de cada card rotan ~3,5 s.
- Tipografía: nombre en serif (`Instrument Serif`), precio en sans bold con color distinto.
- Temas: cálido / oscuro / claro. Botón “Fondo” o tecla `T`. Persistido en `localStorage`.
- Imágenes con `t_fyl_card` (~400 px) para no estirar de más en TV.

## Archivos

- `nj/public/tv-fyl-7k3q/index.html`
- `nj/public/tv-fyl-7k3q/tv.css`
- `nj/public/tv-fyl-7k3q/tv.js`
- Rewrite en `nj/next.config.ts` → `/tv-fyl-7k3q` → `index.html`
- Disallow en `nj/app/robots.ts`

## Datos

- Lee `catalog_public_available_view` con anon key (REST).
- **Lote del día:** filas con `FechaPublicacion` del último día calendario (horario Argentina). Si hoy no hubo publicaciones, sigue el último lote.
- **Ofertas:** `OfertaActiva = true` intercaladas siempre.
- **Banners:** `OfferImageUrl` no vacío, dedupe por `OfferCampaignId`. Layout 1 / 2 / 3 columnas; 4+ en tandas.
- Refresh cada 5 min sin perder el slide. Reload de página ~03:15 local.

## Música

- Playlist en Supabase `tv_local_settings` (migración `383_tv_local_settings.sql`).
- Se configura en **Admin → TV Local** (`admin/tv.html`) con login de admin. La TV solo lee.
- Override de prueba: `?pl=PLAYLIST_ID` (sin localStorage).
- Smart TV requiere gesto: overlay “Presioná OK”.
- OK / Enter / Space: play-pause. Flechas: cambiar página.
- Mixes/radios `RD…` de YouTube Music suelen fallar; usar playlist propia `PL…`.

## Admin ofertas / banners

Causa raíz de “no sube imagen”: faltaba migración `252_offer_promo_images_storage.sql` en producción (buckets `offer-images` y `promo-images`).  
Fixes de UX en `admin/offers.js` + ayuda de medidas en `admin/offers.html`.

## Uso en el local

1. Abrir la URL en el navegador del Smart TV.
2. Favoritos / inicio.
3. Una vez: OK para música (si hay `?pl=`).
4. Publicar/actualizar en `/admin/publications` → aparece en la TV en minutos.

## Riesgos / límites

- Navegadores Tizen/webOS: JS conservador (sin `?.` / `??`).
- Banners de promo 2x (`promo_image_url`) no se muestran en TV (solo se arregla el bucket).
- Sin panel de curación manual de slides.
