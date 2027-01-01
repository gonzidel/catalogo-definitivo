/**
 * Smoke de "marcadores" de producción NJ.
 *
 * Objetivo: detectar que un deploy NO pisó funcionalidades que ya estaban publicadas.
 * Se corre contra un deployment YA construido (URL de preview con --skip-domain) ANTES de
 * `vercel promote`, y otra vez contra www después.
 *
 * Uso:
 *   node --use-system-ca test/smoke-prod-nj-markers.mjs https://nj-xxxx-gonzidel.vercel.app
 *   node --use-system-ca test/smoke-prod-nj-markers.mjs   (default: https://www.fylmoda.com.ar)
 *
 * `--use-system-ca` hace falta en la PC de Gonzalo: el antivirus/proxy intercepta TLS y Node
 * falla con UNABLE_TO_VERIFY_LEAF_SIGNATURE sin esa opción.
 *
 * Mantenimiento: cada funcionalidad que llega a producción agrega su marcador acá en el
 * mismo cambio. Si alguien APAGA a propósito algo (p. ej. TEMP_MIN_ONE_ENABLED=false),
 * actualiza el marcador en el mismo commit. Ver docs/15_PRODUCCION_NJ_ACTUAL.md.
 *
 * Nota: el banner de ofertas es "falla cerrado" (check admin/offers.html). Si el check está
 * apagado a propósito, el marcador `ofertas-banner` fallará: es esperado y hay que confirmarlo.
 */

const base = (process.argv[2] || "https://www.fylmoda.com.ar").replace(/\/+$/, "");
/** Admin legacy (Firebase Hosting). Segundo argumento opcional. */
const adminBase = (process.argv[3] || "https://app.fylmoda.com.ar").replace(/\/+$/, "");

/** @type {{ name: string, path: string, kind: "html" | "redirect" | "image", expect: string, admin?: boolean }[]} */
const MARKERS = [
  {
    name: "TV local muestra el nombre del producto en cada tarjeta",
    path: "/tv-fyl-7k3q/tv.js",
    kind: "html",
    expect: '"<em>" + escapeHtml(row.Articulo) + "</em>"',
  },
  {
    name: "TV local con hasta nueve productos y control remoto",
    path: "/tv-fyl-7k3q",
    kind: "html",
    expect: 'data-tv-layout="asymmetric-9"',
  },
  {
    name: "Banner de ofertas en el inicio (76-BANNER-OFERTAS)",
    path: "/",
    kind: "html",
    expect: "ofertas-banner",
  },
  {
    name: "Banner promo mínimo 1 (64-TEMP-MINIMO-1; ya no dice Cyber Monday)",
    path: "/",
    kind: "html",
    expect: "Comprá por mayor desde 1 producto",
  },
  {
    name: "Mínimo 1 en textos públicos (TEMP_PUBLIC_COPY_MIN_ONE)",
    path: "/como-comprar",
    kind: "html",
    expect: "Podés comprar desde 1 producto",
  },
  {
    name: "Cómo comprar directa: botón Elegir productos arriba",
    path: "/como-comprar",
    kind: "html",
    expect: "Elegir productos",
  },
  {
    name: "Imagen del banner desde 1 producto",
    path: "/assets/promo-bolsa.webp",
    kind: "image",
    expect: "image/webp",
  },
  {
    name: "Afiches de promociones en el banner de Ofertas",
    path: "/",
    kind: "html",
    expect: "data-ofertas-promos=\"1\"",
  },
  {
    name: "Links de Meta /catalogo?sku=X van a la ficha",
    path: "/catalogo?sku=B6180",
    kind: "redirect",
    expect: "/producto/B6180",
  },
  {
    name: "Ingreso con código por email en /login",
    path: "/login",
    kind: "html",
    expect: 'data-email-code="1"',
  },
  {
    // Este smoke entra como bot (vista catálogo): /carrito existe y lo manda al inicio. Sin la ruta da 404.
    name: "Carrito sin iniciar sesión (/carrito)",
    path: "/carrito",
    kind: "redirect",
    expect: "/",
  },
  {
    name: "Buscador: modelos agotados marcados Sin stock",
    path: "/api/search/sin-stock?q=texanas",
    kind: "html",
    expect: '"products":[',
  },
  {
    name: "App Android: manifest con el nombre FyL Moda",
    path: "/manifest.webmanifest",
    kind: "html",
    expect: '"name":"FyL Moda"',
  },
  {
    name: "App Android: icono servido como imagen (/app-icons/)",
    path: "/app-icons/icon-512.png",
    kind: "image",
    expect: "image/png",
  },
  {
    name: "App Android: assetlinks.json con la firma de Google Play",
    path: "/.well-known/assetlinks.json",
    kind: "html",
    expect: "09:8F:2E:CA:E7:BF:CC:6F",
  },
  {
    name: "App Android: assetlinks.json con la clave de carga",
    path: "/.well-known/assetlinks.json",
    kind: "html",
    expect: "19:A9:BF:F9:76:7B:27:46",
  },
  {
    name: "Privacidad: página vigente con eliminación de cuenta",
    path: "/privacidad",
    kind: "html",
    expect: "eliminar-cuenta",
  },
  {
    name: "Privacidad: informa el Pixel de Meta",
    path: "/privacidad",
    kind: "html",
    expect: "Pixel de Meta",
  },
  {
    name: "Admin: Peso y medidas del producto (alto/ancho/largo/peso)",
    path: "/admin/products.html",
    kind: "html",
    expect: "dim-height",
    admin: true,
  },
  {
    name: "Admin: caracteristicas de calzado (product-features.js)",
    path: "/admin/product-features.js",
    kind: "html",
    expect: "Características de Calzado",
    admin: true,
  },
  {
    name: "Admin: datos Mercado Libre del producto (product-meli.js)",
    path: "/admin/product-meli.js",
    kind: "html",
    expect: "Habilitar en Mercado Libre",
    admin: true,
  },
  {
    name: "Admin: módulo Talles y calces Fases 2–3 (size-charts.html)",
    path: "/admin/size-charts.html",
    kind: "html",
    expect: "Talles y calces",
    admin: true,
  },
  {
    name: "Admin: Guía simplificada de calce (size-charts.html)",
    path: "/admin/size-charts.html",
    kind: "html",
    expect: 'data-fit-tab="guide"',
    admin: true,
  },
  {
    name: "Admin: script Guía de calce",
    path: "/admin/fit-guide-ui.js",
    kind: "html",
    expect: "appendFactoryCommercialLine",
    admin: true,
  },
  {
    name: "Admin: motor fit analyzer Fases 2–3",
    path: "/admin/fit-analyzer-engine.js",
    kind: "html",
    expect: "fitAnalyze",
    admin: true,
  },
  {
    name: "Admin: asignaciones Fases 4–5 (fit-save-atomic)",
    path: "/admin/fit-save-atomic.js",
    kind: "html",
    expect: "finalizeFitBundleOrDemote",
    admin: true,
  },
  {
    name: "Admin: flag cutover corrección comercial Fases 4–5",
    path: "/admin/fit-rollout-flags.js",
    kind: "html",
    expect: "FIT_COMMERCIAL_CORRECTION_ENABLED",
    admin: true,
  },
  {
    name: "Admin: ficha de productos con nombre fijo al desplazar",
    path: "/admin/products.html",
    kind: "html",
    expect: "prod-sticky-name",
    admin: true,
  },
  {
    name: "Admin: Guía sugiere tablas ML por talles del producto",
    path: "/admin/fit-guide-ui.js",
    kind: "html",
    expect: "Tablas ML que ya coinciden con los talles",
    admin: true,
  },
  {
    name: "Guia: vinculo perfil FYL con corrimiento ML",
    path: "/admin/fit-guide-ui.js",
    kind: "html",
    expect: "compareProfileWithPreview",
    admin: true,
  },
  {
    name: "Guia: selector abierto/cerrado",
    path: "/admin/fit-guide-ui.js",
    kind: "html",
    expect: "Abierto / cerrado",
    admin: true,
  },
  {
    name: "Admin: motor FYL V2.2 fitAnalyze",
    path: "/admin/fit-analyzer-engine.js",
    kind: "html",
    expect: "fitAnalyze@v2.2",
    admin: true,
  },
  {
    name: "Admin: analizador operativo centrado en producto",
    path: "/admin/fit-analyzer-ui.js",
    kind: "html",
    expect: "Asignar tabla al producto",
    admin: true,
  },
  {
    name: "Admin: Calce FYL compacto en productos (estado rojo/verde)",
    path: "/admin/product-fit-control.js",
    kind: "html",
    expect: "fit-pill",
    admin: true,
  },
  {
    name: "Admin: Cerrados de envío imprime con la cantidad de rótulos de pantalla (closed-orders)",
    path: "/admin/closed-orders.js",
    kind: "html",
    expect: "resolveLabelsCountForPrint",
    admin: true,
  },
  {
    name: "Admin: Cerrados de envío habilita Finalizar sin recargar la lista (closed-orders)",
    path: "/admin/closed-orders.js",
    kind: "html",
    expect: "applyLabelsPrintedLocally",
    admin: true,
  },
  {
    name: "Admin: hoja de ruta lista guardada recalcula totales en vivo (closed-orders)",
    path: "/admin/closed-orders.js",
    kind: "html",
    expect: "loadSavedListOrdersWithLiveTotals",
    admin: true,
  },
  {
    name: "Admin: Publicaciones actualiza check sin re-buscar la lista",
    path: "/admin/publications.js",
    kind: "html",
    expect: "refreshProductCardSelectionUI",
    admin: true,
  },
  {
    name: "Admin: Publicaciones pestaña Promociones para Sheet",
    path: "/admin/publications.js",
    kind: "html",
    expect: "buildPromoExportRows",
    admin: true,
  },
  {
    name: "Admin: Publicaciones arma el link actual de la ficha (/producto/ART?color=)",
    path: "/admin/publications.js",
    kind: "html",
    expect: "buildPublicProductUrl",
    admin: true,
  },
  {
    name: "Admin: PAU campana espera depósito Retiro (landing)",
    path: "/admin/pau.html",
    kind: "html",
    expect: "pau-retiro-bell-btn",
    admin: true,
  },
  {
    name: "Admin: PAU filtro inversa public-sales (retiro deposit waiting)",
    path: "/admin/pau-retiro-bell.js",
    kind: "html",
    expect: "isRetiroDepositWaitingItem",
    admin: true,
  },
  {
    name: "Admin: PAU búsqueda manual sin N+1 de talles",
    path: "/admin/orders-ops.js",
    kind: "html",
    expect: "productNameMatchesManualTerm",
    admin: true,
  },
  {
    name: "Admin: Banner especial con colores editables",
    path: "/admin/curated-banner-admin.js",
    kind: "html",
    expect: "accentColor",
    admin: true,
  },
  {
    name: "Admin: Banner especial no cierra al clic fuera",
    path: "/admin/curated-banner-admin.js",
    kind: "html",
    expect: "No cerrar al clic fuera",
    admin: true,
  },
  {
    name: "Admin: ticket Correo incluye correo_shipping_cost",
    path: "/admin/orders-domain.js",
    kind: "html",
    expect: "parseClosedOrderPricingExtras",
    admin: true,
  },
  {
    name: "Admin: promo 2x por pares exclusivos y total a la decena",
    path: "/admin/orders-domain.js",
    kind: "html",
    expect: "computeOrderItemsPromoDiscount",
    admin: true,
  },
  {
    name: "Admin: cobertura de promo 2x por created_at e id",
    path: "/admin/orders-domain.js",
    kind: "html",
    expect: "aHasId && bHasId",
    admin: true,
  },
  {
    name: "Admin: Enviados recalcula promo 2x en ticket/rótulo",
    path: "/admin/sent-orders.js",
    kind: "html",
    expect: "getOffersAndPromotionsForSentOrder",
    admin: true,
  },
  {
    name: "Admin: Enviados tiene Extra Especial en el modal",
    path: "/admin/sent-orders.html",
    kind: "html",
    expect: "special-extra-name",
    admin: true,
  },
  {
    name: "Admin: caja manual muestra precio tarjeta bajo el de venta",
    path: "/admin/public-sales.html",
    kind: "html",
    expect: "manual-product-card-price",
    admin: true,
  },
  {
    name: "Admin: caja manual calcula precio tarjeta +24%",
    path: "/admin/public-sales.js",
    kind: "html",
    expect: "MANUAL_CARD_SURCHARGE_PCT",
    admin: true,
  },
  {
    name: "Admin: guardar un producto no pisa ventas recientes",
    path: "/admin/products.js",
    kind: "html",
    expect: "showStockConflict",
    admin: true,
  },
  {
    name: "Admin: editar Stock no pisa ventas recientes",
    path: "/admin/stock.js",
    kind: "html",
    expect: "stockConflictMessage",
    admin: true,
  },
  {
    name: "Admin: etiqueta de ropa vertical con precio",
    path: "/admin/clothing-label.js",
    kind: "html",
    expect: "buildClothingRowZpl",
    admin: true,
  },
  {
    name: "Admin: Etiquetas usa el diseño de ropa",
    path: "/admin/labels.js",
    kind: "html",
    expect: "printClothingBatch",
    admin: true,
  },
  {
    name: "Admin: pregunta «¿Queda alguno más en el estante?»",
    path: "/admin/false-stock-prompt.js",
    kind: "html",
    expect: "No, no queda ninguno",
    admin: true,
  },
  {
    name: "Admin: pregunta «¿Era el último?»",
    path: "/admin/false-stock-prompt.js",
    kind: "html",
    expect: "rpc_false_stock_check",
    admin: true,
  },
  {
    name: "Admin: la caja pregunta si era el último par",
    path: "/admin/public-sales.js",
    kind: "html",
    expect: "askFalseStock",
    admin: true,
  },
  {
    name: "Admin: PAU pregunta si era el último par",
    path: "/admin/pau.js",
    kind: "html",
    expect: "askFalseStock",
    admin: true,
  },
  {
    name: "Admin: listado de avisos de falso stock",
    path: "/admin/falso-stock.js",
    kind: "html",
    expect: "rpc_false_stock_list_alerts",
    admin: true,
  },
  {
    name: "Admin: la ✕ de la caja no ofrece vaciar el talle en FYL",
    path: "/admin/public-sales.js",
    kind: "html",
    expect: "isOwnManufactureVariant",
    admin: true,
  },
  {
    name: "Admin: la ✕ de la campana de PAU no ofrece vaciar el talle en FYL",
    path: "/admin/pau-retiro-bell.js",
    kind: "html",
    expect: "isOwnManufactureVariant",
    admin: true,
  },
  {
    name: "Admin: miniaturas livianas (helper, no fotos originales)",
    path: "/scripts/utils/image-thumb.js",
    kind: "html",
    expect: "t_fyl_thumb",
    admin: true,
  },
  {
    name: "Admin: Pedidos usa miniaturas livianas",
    path: "/admin/orders.js",
    kind: "html",
    expect: "thumbnailUrl(item.imagen)",
    admin: true,
  },
  {
    name: "Admin: Productos achica las fotos antes de subirlas",
    path: "/admin/products.js",
    kind: "html",
    expect: "compressImage(file)",
    admin: true,
  },
  {
    name: "Talles en las tarjetas del catálogo",
    path: "/Calzado",
    kind: "html",
    expect: "card-footer-size__label",
  },
  {
    name: "Landings de Firebase con mínimo 1 (publicar Firebase antes que la web)",
    path: "/revendedoras",
    kind: "html",
    expect: '"stat-label">producto mínimo de compra',
    admin: true,
  },
];

async function check(marker) {
  const url = (marker.admin ? adminBase : base) + marker.path;
  try {
    if (marker.kind === "redirect") {
      const res = await fetch(url, { redirect: "manual" });
      const location = res.headers.get("location") || "";
      return { ok: location.includes(marker.expect), detail: `${res.status} -> ${location || "(sin Location)"}` };
    }
    const res = await fetch(url, { headers: { "cache-control": "no-cache" } });
    if (marker.kind === "image") {
      const type = res.headers.get("content-type") || "";
      return { ok: res.ok && type.includes(marker.expect), detail: `HTTP ${res.status} ${type}` };
    }
    const body = await res.text();
    return { ok: res.ok && body.includes(marker.expect), detail: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, detail: `error de red: ${err instanceof Error ? err.message : String(err)}` };
  }
}

let failed = 0;
console.log(`Smoke de marcadores NJ contra ${base} (admin: ${adminBase})\n`);
for (const marker of MARKERS) {
  const { ok, detail } = await check(marker);
  if (!ok) failed += 1;
  console.log(`${ok ? "OK  " : "FALTA"}  ${marker.name}  [${marker.path}]  ${detail}`);
}

if (failed > 0) {
  console.error(`\n${failed} marcador(es) faltan. NO promover este deploy: probablemente pisa algo ya publicado.`);
  process.exit(1);
}
console.log("\nTodos los marcadores presentes.");
