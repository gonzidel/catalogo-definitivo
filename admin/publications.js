// admin/publications.js
import { supabase, supabaseReady } from "../scripts/supabase-client.js?v=m260607";
import { preloadAuthState, can, isAdminUser } from "./auth-state.js?v=m260607";
import { normalizeSize, compareCatalogSizes } from "../scripts/utils/size-normalizer.js?v=m260607";
import {
  assertProductHasTagsForImageUpload,
  ensureProductsEditPermission,
  orderFilesWithMainFirst,
  uploadVariantImages,
  validateImageFiles,
} from "./variant-image-upload.js?v=m260607";

let _publicationsAuthAllowed = false;
let _publicationsAuthChecked = false;

// Auth gate único para evitar cargas ambiguas antes de validar permisos.
const publicationsAuthReady = (async () => {
  try {
    const { user } = await preloadAuthState();
    if (!user) {
      window.location.href = "./index.html";
      return false;
    }

    // Mantener fallback seguro: si no hay key explícita pero sí perfil admin,
    // no bloquear por inconsistencias transitorias de permisos.
    const canViewPublications = can("publications", "view");
    if (!canViewPublications && !isAdminUser()) {
      window.location.href = "./index.html";
      return false;
    }

    _publicationsAuthAllowed = true;
    return true;
  } catch (authErr) {
    console.warn("[publications] error verificando auth-state:", authErr);
    window.location.href = "./index.html";
    return false;
  } finally {
    _publicationsAuthChecked = true;
  }
})();

async function ensurePublicationsAuth() {
  if (_publicationsAuthChecked && !_publicationsAuthAllowed) return false;
  const ok = await publicationsAuthReady;
  return ok && _publicationsAuthAllowed;
}

function runPublicationsTask(label, task) {
  Promise.resolve()
    .then(task)
    .catch((err) => {
      console.error(`[publications] ${label} failed:`, err);
      const msg = err?.message || "Error inesperado. Reintentá.";
      showMessage(msg, "error");
    });
}

// Estado
let newProducts = [];
let recommendedProducts = [];
let lowStockProducts = [];
let allProducts = [];
let selectedForPublication = []; // Array de { productId, color }
let selectedForOffer = []; // Array de { productId, color } — requiere también publicación seleccionada
let selectedForNuevosIngresosHighlight = []; // Array de productId — reingreso destacado (solo ya publicados)
/** Promos 2x1/2xMonto marcadas para Copiar a Sheet (ids de public.promotions). */
let selectedPromotions = [];
/** Cache de promociones activas cargadas en la pestaña Promociones. */
let activePromotionsList = [];
/** Keys `productId|color` con oferta activa en color_price_offers (precio efectivo en catálogo). */
let activeDbOfferKeys = new Set();
/** Map key → offer_price numérico */
let activeDbOfferPrices = new Map();

function publicationSelectionKey(productId, color) {
  return `${String(productId)}|${String(color ?? "").trim()}`;
}

function todayISODateLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function isPublicationSelected(productId, color) {
  const key = publicationSelectionKey(productId, color);
  return selectedForPublication.some(s => publicationSelectionKey(s.productId, s.color) === key);
}

function hasActiveDbOffer(productId, color) {
  return activeDbOfferKeys.has(publicationSelectionKey(productId, color));
}

function isOfferSelected(productId, color) {
  const key = publicationSelectionKey(productId, color);
  if (hasActiveDbOffer(productId, color)) return true;
  return selectedForOffer.some(s => publicationSelectionKey(s.productId, s.color) === key);
}

/**
 * Carga ofertas activas vigentes y las adjunta a items (offerActive / offerPrice).
 * Actualiza activeDbOfferKeys / activeDbOfferPrices.
 */
async function enrichItemsWithActiveOffers(items) {
  if (!Array.isArray(items) || items.length === 0) return items;

  const productIds = [
    ...new Set(items.map((i) => i?.productId).filter(Boolean).map(String)),
  ];
  if (productIds.length === 0) return items;

  const today = todayISODateLocal();
  const { data: offers, error } = await supabase
    .from("color_price_offers")
    .select("product_id, color, offer_price, status, start_date, end_date, created_at")
    .in("product_id", productIds)
    .eq("status", "active")
    .lte("start_date", today)
    .gte("end_date", today)
    .order("created_at", { ascending: false });

  if (error) {
    console.warn("⚠️ Error cargando ofertas activas para publicaciones:", error);
    return items;
  }

  const offerMap = new Map();
  (offers || []).forEach((o) => {
    const key = publicationSelectionKey(o.product_id, o.color);
    if (offerMap.has(key)) return;
    const price = getNumericPrice(o.offer_price);
    if (price === null || price <= 0) return;
    offerMap.set(key, price);
  });

  // Merge en caches globales (no borrar otras keys: pueden pertenecer a otras pestañas)
  offerMap.forEach((price, key) => {
    activeDbOfferKeys.add(key);
    activeDbOfferPrices.set(key, price);
  });

  // Limpiar keys de estos productIds que ya no tienen oferta activa
  const productIdSet = new Set(productIds);
  for (const key of [...activeDbOfferKeys]) {
    const pid = key.split("|")[0];
    if (!productIdSet.has(pid)) continue;
    if (!offerMap.has(key)) {
      activeDbOfferKeys.delete(key);
      activeDbOfferPrices.delete(key);
    }
  }

  items.forEach((item) => {
    if (!item) return;
    const key = publicationSelectionKey(item.productId, item.color);
    if (offerMap.has(key)) {
      item.offerActive = true;
      item.offerPrice = offerMap.get(key);
    } else {
      item.offerActive = false;
      item.offerPrice = null;
    }
  });

  return items;
}

function getEffectiveDisplayPrice(item) {
  if (item?.offerActive) {
    const offerPrice = getNumericPrice(item.offerPrice);
    if (offerPrice !== null) return offerPrice;
    const cached = activeDbOfferPrices.get(
      publicationSelectionKey(item.productId, item.color)
    );
    if (cached != null) return cached;
  } else if (hasActiveDbOffer(item?.productId, item?.color)) {
    const cached = activeDbOfferPrices.get(
      publicationSelectionKey(item.productId, item.color)
    );
    if (cached != null) return cached;
  }
  return getNumericPrice(item?.price);
}

function formatPriceLineHtml(item) {
  const base = getNumericPrice(item?.price);
  const effective = getEffectiveDisplayPrice(item);
  const isOffer =
    item?.offerActive === true || hasActiveDbOffer(item?.productId, item?.color);

  if (effective === null) {
    return '<p><strong>Precio:</strong> N/A</p>';
  }

  const effectiveStr = formatCurrency(effective);
  if (isOffer && base !== null && base !== effective) {
    const baseStr = formatCurrency(base);
    return `<p><strong>Precio:</strong> <span style="text-decoration:line-through;color:#888;margin-right:6px;">${baseStr}</span><span style="color:#c2410c;font-weight:600;">${effectiveStr}</span></p>`;
  }
  if (isOffer) {
    return `<p><strong>Precio:</strong> <span style="color:#c2410c;font-weight:600;">${effectiveStr}</span></p>`;
  }
  return `<p><strong>Precio:</strong> ${effectiveStr}</p>`;
}

function buildManualOfferKeySet(publicationSelection = selectedForPublication, offerSelection = selectedForOffer) {
  const pubKeys = new Set(publicationSelection.map(s => publicationSelectionKey(s.productId, s.color)));
  return new Set(
    offerSelection
      .filter(s => pubKeys.has(publicationSelectionKey(s.productId, s.color)))
      .map(s => publicationSelectionKey(s.productId, s.color))
  );
}

function removeOfferSelection(productId, color) {
  const key = publicationSelectionKey(productId, color);
  selectedForOffer = selectedForOffer.filter(
    s => publicationSelectionKey(s.productId, s.color) !== key
  );
}

function isNuevosIngresosHighlightSelected(productId) {
  const pid = String(productId);
  return selectedForNuevosIngresosHighlight.some(id => String(id) === pid);
}

function syncNuevosIngresosHighlightForProduct(productId) {
  const pid = String(productId);
  const stillPub = selectedForPublication.some(s => String(s.productId) === pid);
  if (!stillPub) {
    selectedForNuevosIngresosHighlight = selectedForNuevosIngresosHighlight.filter(
      id => String(id) !== pid
    );
  }
}

function wasColorPublishedBefore(item) {
  return Boolean(item?.last_published_at || item?.color_publication_at);
}

function renderCardCheckboxes(productId, color, item = null) {
  const productIdEscaped = String(productId).replace(/'/g, "&#39;");
  const colorEscaped = String(color ?? "").replace(/'/g, "&#39;");
  const pubSelected = isPublicationSelected(productId, color);
  const dbOffer =
    item?.offerActive === true || hasActiveDbOffer(productId, color);
  const offerSelected = isOfferSelected(productId, color) || dbOffer;
  const showRehighlight = item ? wasColorPublishedBefore(item) : false;
  const rehighlightSelected = isNuevosIngresosHighlightSelected(productId);
  const offerTitle = dbOffer
    ? "Oferta activa (precio de oferta en catálogo)"
    : "Marcar como oferta";
  // Oferta de DB se muestra aunque no esté seleccionada para publicar
  const offerDisabled = dbOffer ? false : !pubSelected;

  const rehighlightBlock = showRehighlight
    ? `
      <div class="checkbox-wrapper checkbox-wrapper--rehighlight" title="Destacar en banner Nuevos ingresos (reingreso)">
        <label class="checkbox-rehighlight-label">
          <input type="checkbox" ${rehighlightSelected ? "checked" : ""} ${pubSelected ? "" : "disabled"}
                 onchange="toggleNuevosIngresosHighlight('${productIdEscaped}')" />
          <span>Nuevos ing.</span>
        </label>
      </div>`
    : "";

  return `
    <div class="card-checkboxes">
      <div class="checkbox-wrapper" title="Agregar a publicación">
        <input type="checkbox" ${pubSelected ? "checked" : ""}
               onchange="togglePublication('${productIdEscaped}', '${colorEscaped}')" />
      </div>
      <div class="checkbox-wrapper checkbox-wrapper--offer" title="${offerTitle}">
        <label class="checkbox-offer-label">
          <input type="checkbox" ${offerSelected ? "checked" : ""} ${offerDisabled ? "disabled" : ""}
                 data-db-offer="${dbOffer ? "1" : "0"}"
                 onchange="toggleOffer('${productIdEscaped}', '${colorEscaped}')" />
          <span>Oferta</span>
        </label>
      </div>
      ${rehighlightBlock}
    </div>
  `;
}

/**
 * Actualiza solo la tarjeta del color (check + clase selected) sin re-buscar ni
 * re-renderizar las grillas. Evita que al tildar un producto desaparezca la lista.
 */
function refreshProductCardSelectionUI(productId, color) {
  const pid = String(productId);
  const col = String(color ?? "");
  const card = document.querySelector(
    `.product-color-card[data-product-id="${CSS.escape(pid)}"][data-color="${CSS.escape(col)}"]`
  );
  if (!card) return;

  const item =
    getFullProductsList().find(
      (p) => String(p.productId) === pid && String(p.color ?? "") === col
    ) || null;

  const selected = isPublicationSelected(pid, col);
  card.classList.toggle("selected", selected);

  const checkboxHost = card.querySelector(".card-checkboxes");
  if (checkboxHost) {
    checkboxHost.outerHTML = renderCardCheckboxes(pid, col, item);
  }
}

/** Catálogo público en producción. PDP: …/catalogo#/pdp/<SKU> */
const FYL_CATALOG_PUBLIC_WEB_BASE = "https://fylmoda.com.ar/catalogo#";

function extractPdpSkuFromPublicationItem(item) {
  const variants = Array.isArray(item?.variants) ? item.variants : [];

  // 1) SKU base de la variante (calzado y casos legacy).
  const variantSku = variants
    .map(v => String(v?.sku || "").trim())
    .find(Boolean);
  if (variantSku) return variantSku;

  // 2) Fallback: SKU por talle desde variant_sizes (ropa/otros).
  for (const variant of variants) {
    const sizeSku = (Array.isArray(variant?.sizes) ? variant.sizes : [])
      .map(s => String(s?.sku || "").trim())
      .find(Boolean);
    if (sizeSku) return sizeSku;
  }

  return "";
}

/** URL al PDP del primer SKU de la variante (color) para pegar en Sheets como hipervínculo. */
function buildFylCatalogPdpUrlFromPublicationItem(item) {
  const sku = extractPdpSkuFromPublicationItem(item);
  if (!sku) return "";
  return `${FYL_CATALOG_PUBLIC_WEB_BASE}/pdp/${encodeURIComponent(sku)}`;
}

// Programados por día (lunes, martes, miercoles, jueves, viernes, sabado)
const DIAS = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
let scheduledByDay = { lunes: [], martes: [], miercoles: [], jueves: [], viernes: [], sabado: [] };
let programadosDiaActual = null;

// Tamaño del primer lote para mostrar productos rápidamente (antes de que termine la carga completa)
const INITIAL_BATCH_SIZE = 12;

// Estado de paginación para cada tab
const paginationState = {
  new: { offset: 0, limit: 10, loading: false, hasMore: true, allLoaded: [] },
  recommended: { offset: 0, limit: 10, loading: false, hasMore: true, allLoaded: [] },
  lowStock: { offset: 0, limit: 10, loading: false, hasMore: true, allLoaded: [] },
  // enriching: agrupando el resto de una búsqueda filtrada en segundo plano
  all: { offset: 0, limit: 10, loading: false, hasMore: true, allLoaded: [], enriching: false }
};

// Elementos DOM
const tabs = document.querySelectorAll(".tab");
const tabContents = document.querySelectorAll(".tab-content");
const searchNew = document.getElementById("search-new");
const searchRecommended = document.getElementById("search-recommended");
const searchLowStock = document.getElementById("search-low-stock");
const searchAll = document.getElementById("search-all");
const searchPublication = document.getElementById("search-publication");
const searchPromotions = document.getElementById("search-promotions");
const promotionsCountBadge = document.getElementById("promotions-count");
const categoryFilterNew = document.getElementById("category-filter-new");
const categoryFilterRecommended = document.getElementById("category-filter-recommended");
const categoryFilterLowStock = document.getElementById("category-filter-low-stock");
const categoryFilterAll = document.getElementById("category-filter-all");
const filterNeverPublished = document.getElementById("filter-never-published");
const filterStaleDays = document.getElementById("filter-stale-days");
const supplierFilterAll = document.getElementById("supplier-filter-all");
const supplierSortToggleBtn = document.getElementById("supplier-sort-toggle");

/** Con proveedor activo: true = más recientes publicados primero (default). */
let supplierPublishNewestFirst = true;

const STALE_PUBLICATION_DAY_OPTIONS = [7, 15, 20, 30];

function getStaleDaysThreshold() {
  const days = Number(filterStaleDays?.value);
  return STALE_PUBLICATION_DAY_OPTIONS.includes(days) ? days : null;
}

function sortByPublicationDate(items, newestFirst = true) {
  return [...items].sort((a, b) => {
    const ta = itemColorPublicationAt(a) ? new Date(itemColorPublicationAt(a)).getTime() : null;
    const tb = itemColorPublicationAt(b) ? new Date(itemColorPublicationAt(b)).getTime() : null;

    if (ta === null && tb === null) {
      return String(a.productName ?? "").localeCompare(String(b.productName ?? ""), "es");
    }
    if (ta === null) return newestFirst ? 1 : -1;
    if (tb === null) return newestFirst ? -1 : 1;
    if (ta !== tb) return newestFirst ? tb - ta : ta - tb;

    return String(a.productName ?? "").localeCompare(String(b.productName ?? ""), "es");
  });
}

function applySupplierPublicationSort(items, filterState = getAllTabFilterState()) {
  if (!filterState.supplierId) return items;
  return sortByPublicationDate(items, supplierPublishNewestFirst);
}

function syncSupplierSortToggleUi() {
  if (!supplierSortToggleBtn) return;
  const hasSupplier = !!supplierFilterAll?.value;
  supplierSortToggleBtn.disabled = !hasSupplier;
  if (!hasSupplier) {
    supplierPublishNewestFirst = true;
    supplierSortToggleBtn.textContent = "Antiguos primero";
    return;
  }
  supplierSortToggleBtn.textContent = supplierPublishNewestFirst
    ? "Antiguos primero"
    : "Recientes primero";
}

const newContainer = document.getElementById("new-products-container");
const recommendedContainer = document.getElementById("recommended-products-container");
const lowStockContainer = document.getElementById("low-stock-products-container");
const allContainer = document.getElementById("all-products-container");
const publicationTableBody = document.getElementById("publication-table-body");
const publicationCount = document.getElementById("publication-count");
const selectedCount = document.getElementById("selected-count");
const publishBtn = document.getElementById("publish-btn");
const updateBtn = document.getElementById("update-btn");
const copyToSheetBtn = document.getElementById("copy-to-sheet-btn");
const clearAllBtn = document.getElementById("clear-all");
const messageContainer = document.getElementById("message-container");

/**
 * Genera URL optimizada de Cloudinary (imagen más pequeña para carga rápida)
 * @param {string} url - URL de imagen (Cloudinary o externa)
 * @param {number} width - Ancho deseado en px
 * @returns {string} URL optimizada o original si no es Cloudinary
 */
function cloudinaryOptimized(url, width) {
  if (!url || typeof url !== "string") return url || "";
  const u = url.startsWith("http://") ? url.replace("http://", "https://") : url;
  if (!u.includes("res.cloudinary.com") || !u.includes("/image/upload/")) {
    return u;
  }
  if (u.includes("/upload/f_") || u.includes("/upload/v")) {
    if (u.includes("w_") && /\bw_\d+/.test(u)) {
      return u.replace(/w_\d+/g, `w_${width}`);
    }
  }
  return u.replace("/upload/", `/upload/f_auto,q_auto,c_scale,w_${width}/`);
}

function normalizeUniqueSortedSizes(rawSizes) {
  const normalized = (rawSizes || [])
    .map(size => normalizeSize(size))
    .filter(Boolean);

  const unique = [...new Set(normalized)];
  unique.sort(compareCatalogSizes);

  return unique;
}

let generalWarehouseIdCache = null;

async function getGeneralWarehouseId() {
  if (generalWarehouseIdCache) return generalWarehouseIdCache;
  const { data, error } = await supabase
    .from("warehouses")
    .select("id")
    .eq("code", "general")
    .maybeSingle();
  if (error) {
    console.warn("⚠️ Error obteniendo warehouse general:", error);
    return null;
  }
  generalWarehouseIdCache = data?.id || null;
  return generalWarehouseIdCache;
}

async function getGeneralSizeStockByVariantIds(variantIds) {
  if (!Array.isArray(variantIds) || variantIds.length === 0) return [];
  const generalWarehouseId = await getGeneralWarehouseId();
  if (!generalWarehouseId) return [];

  const { data, error } = await supabase
    .from("variant_size_warehouse_stock")
    .select("variant_id, size, stock_qty")
    .in("variant_id", variantIds)
    .eq("warehouse_id", generalWarehouseId);

  if (error) {
    console.warn("⚠️ Error obteniendo stock por talle en general:", error);
    return [];
  }
  return data || [];
}

async function getPublicationVariantSizes(variantIds) {
  if (!Array.isArray(variantIds) || variantIds.length === 0) return [];

  const stockRows = await getGeneralSizeStockByVariantIds(variantIds);
  const { data: sizeMetaRows, error: sizeMetaError } = await supabase
    .from("variant_sizes")
    .select("variant_id, size, sku")
    .in("variant_id", variantIds);

  if (sizeMetaError) {
    console.warn("⚠️ Error obteniendo metadatos de talles en publications:", sizeMetaError);
    return [];
  }

  const stockByKey = new Map();
  (stockRows || []).forEach((row) => {
    const size = normalizeSize(row.size);
    if (!size) return;
    stockByKey.set(`${row.variant_id}::${size}`, Number(row.stock_qty) || 0);
  });

  const mergedByKey = new Map();
  (sizeMetaRows || []).forEach((row) => {
    const size = normalizeSize(row.size);
    if (!size) return;
    const key = `${row.variant_id}::${size}`;
    mergedByKey.set(key, {
      variant_id: row.variant_id,
      size,
      sku: row.sku || null,
      stock_qty: stockByKey.get(key) || 0,
    });
  });

  // Compatibilidad: conservar filas de stock que aún no tengan metadato en variant_sizes.
  (stockRows || []).forEach((row) => {
    const size = normalizeSize(row.size);
    if (!size) return;
    const key = `${row.variant_id}::${size}`;
    if (!mergedByKey.has(key)) {
      mergedByKey.set(key, {
        variant_id: row.variant_id,
        size,
        sku: null,
        stock_qty: Number(row.stock_qty) || 0,
      });
    }
  });

  return [...mergedByKey.values()];
}

// Funciones para mostrar/ocultar indicador de carga
function showLoadingIndicator(tabName) {
  const indicator = document.getElementById(`loading-${tabName}`);
  if (indicator) {
    indicator.classList.add('active');
  }
}

function hideLoadingIndicator(tabName) {
  const indicator = document.getElementById(`loading-${tabName}`);
  if (indicator) {
    indicator.classList.remove('active');
  }
}

// Configurar scroll infinito para cada contenedor
function setupInfiniteScroll(containerId, tabName, loadFunction) {
  const container = document.getElementById(containerId);
  if (!container) return;
  
  // Usar el contenedor padre (tab-content) para detectar scroll
  const tabContent = container.closest('.tab-content');
  if (!tabContent) return;
  
  // Detectar scroll en el contenedor padre o window
  const scrollHandler = () => {
    const state = paginationState[tabName];
    if (state.loading || !state.hasMore) return;

    // Pestaña "all" con filtros: paginar lo ya agrupado en memoria (no re-consultar
    // Supabase). Si todavía se está enriqueciendo el resto y no hay más filas listas,
    // esperar a la próxima tanda.
    if (tabName === "all" && hasActiveAllTabFilters()) {
      if (state.enriching && state.offset >= state.allLoaded.length) return;
    }
    
    // Calcular si estamos cerca del final (100px antes del final)
    const scrollTop = window.pageYOffset || document.documentElement.scrollTop;
    const windowHeight = window.innerHeight;
    const documentHeight = document.documentElement.scrollHeight;
    
    if (scrollTop + windowHeight >= documentHeight - 100) {
      runPublicationsTask(`scroll:${tabName}`, async () => {
        if (!(await ensurePublicationsAuth())) return;
        await loadFunction(false); // false = no reset, cargar más
      });
    }
  };
  
  // Throttle para evitar demasiadas llamadas
  let scrollTimeout;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimeout);
    scrollTimeout = setTimeout(scrollHandler, 100);
  }, { passive: true });
}

// Sistema de tabs
tabs.forEach(tab => {
  tab.addEventListener("click", () => {
    const targetTab = tab.dataset.tab;
    
    // Actualizar tabs
    tabs.forEach(t => t.classList.remove("active"));
    tab.classList.add("active");
    
    // Actualizar contenido
    tabContents.forEach(content => {
      content.classList.remove("active");
      if (content.id === `tab-${targetTab}`) {
        content.classList.add("active");
      }
    });
    
    // Cargar datos si es necesario
    if (targetTab === "new" && newProducts.length === 0) {
      runPublicationsTask("tab:new", async () => {
        if (!(await ensurePublicationsAuth())) return;
        await loadNewProducts(true);
      });
    } else if (targetTab === "recommended" && recommendedProducts.length === 0) {
      runPublicationsTask("tab:recommended", async () => {
        if (!(await ensurePublicationsAuth())) return;
        await loadRecommendedProducts(true);
      });
    } else if (targetTab === "low-stock" && lowStockProducts.length === 0) {
      runPublicationsTask("tab:low-stock", async () => {
        if (!(await ensurePublicationsAuth())) return;
        await loadLowStockProducts(true);
      });
    } else if (targetTab === "all") {
      // No cargar automáticamente - solo buscar si hay filtros activos
      if (hasActiveAllTabFilters()) {
        runPublicationsTask("tab:all_search", async () => {
          if (!(await ensurePublicationsAuth())) return;
          await searchAllProductsDirect();
        });
      } else {
        renderAllProducts();
      }
    } else if (targetTab === "promotions") {
      runPublicationsTask("tab:promotions", async () => {
        if (!(await ensurePublicationsAuth())) return;
        await loadActivePromotions();
      });
    } else if (targetTab === "publication") {
      renderPublicationTable();
    }
  });
});

// Configurar scroll infinito para cada tab
setupInfiniteScroll('new-products-container', 'new', loadNewProducts);
setupInfiniteScroll('recommended-products-container', 'recommended', loadRecommendedProducts);
setupInfiniteScroll('low-stock-products-container', 'lowStock', loadLowStockProducts);
setupInfiniteScroll('all-products-container', 'all', loadAllProducts);

// Cargar productos iniciales cuando se carga la página
document.addEventListener('DOMContentLoaded', async () => {
  const canBoot = await ensurePublicationsAuth();
  if (!canBoot) return;

  // Solo cargar si el tab "new" está activo (ya no es el por defecto)
  if (document.getElementById('tab-new')?.classList.contains('active')) {
    runPublicationsTask("boot:new", () => loadNewProducts(true));
  }
  await loadPublicationSuppliers();
  syncSupplierSortToggleUi();
  initPublicationImageUploadModal();
  // La pestaña "Todo" es la activa por defecto; muestra ayuda hasta activar un filtro
});

function buildPublicationImageFields(images) {
  if (!images?.length) {
    return { imageUrls: [], firstImage: null };
  }
  const sorted = [...images].sort((a, b) => {
    if (!!b.is_main !== !!a.is_main) {
      return (b.is_main ? 1 : 0) - (a.is_main ? 1 : 0);
    }
    return (a.position ?? 0) - (b.position ?? 0);
  });
  const imageUrls = [];
  const seen = new Set();
  for (const img of sorted) {
    const u = img.url || img.secure_url;
    if (u && !seen.has(u)) {
      seen.add(u);
      imageUrls.push(u);
    }
  }
  return { imageUrls, firstImage: imageUrls[0] || null };
}

async function fetchVariantImageUrls(variantIds) {
  if (!variantIds?.length) return { imageUrls: [], firstImage: null };
  const { data: images, error } = await supabase
    .from("variant_images")
    .select("url, public_id, secure_url, position, is_main")
    .in("variant_id", variantIds);
  if (error) {
    console.warn("⚠️ Error obteniendo imágenes de variantes:", error);
    return { imageUrls: [], firstImage: null };
  }
  return buildPublicationImageFields(images || []);
}

function buildColorPublicationMeta(variants) {
  const price = variants[0]?.price ? parseFloat(variants[0].price) : null;
  const colorLastPublishedAt = variants
    .map(v => v.last_published_at)
    .filter(Boolean)
    .sort((a, b) => new Date(b) - new Date(a))[0] || null;
  return { price, last_published_at: colorLastPublishedAt };
}

// Obtener datos de producto+color (variantes, talles, imágenes)
async function getProductColorData(productId, color) {
  const { data: variants, error } = await supabase
    .from("product_variants")
    .select("id, sku, price, last_published_at")
    .eq("product_id", productId)
    .eq("color", color)
    .eq("active", true);
  
  if (error) {
    console.warn(`⚠️ Error obteniendo variantes para producto ${productId} color ${color}:`, error);
    return null;
  }
  
  if (!variants || variants.length === 0) {
    return null;
  }
  
  const variantIds = variants.map(v => v.id);
  const imageFields = await fetchVariantImageUrls(variantIds);
  const { price, last_published_at: colorLastPublishedAt } = buildColorPublicationMeta(variants);
  const imagePayload = {
    imageUrls: imageFields.imageUrls,
    firstImage: imageFields.firstImage,
    price,
    last_published_at: colorLastPublishedAt,
  };

  const variantSizes = await getPublicationVariantSizes(variantIds);
  
  if (!variantSizes || variantSizes.length === 0) {
    return {
      variants: variants.map(v => ({ ...v, sizes: [] })),
      sizes: [],
      hasStock: false,
      ...imagePayload,
    };
  }
  
  const variantSizesWithStock = variantSizes.filter(vs => Number(vs.stock_qty || 0) > 0);

  if (variantSizesWithStock.length === 0) {
    return {
      variants: variants.map(v => ({ ...v, sizes: [] })),
      sizes: [],
      hasStock: false,
      ...imagePayload,
    };
  }

  const variantIdsWithStock = [...new Set(variantSizesWithStock.map(vs => vs.variant_id))];
  const availableVariants = variants.filter(v => variantIdsWithStock.includes(v.id));
  
  if (availableVariants.length === 0) {
    return {
      variants: variants.map(v => ({ ...v, sizes: [] })),
      sizes: [],
      hasStock: false,
      ...imagePayload,
    };
  }
  
  const sizes = normalizeUniqueSortedSizes(variantSizesWithStock.map(vs => vs.size));
  
  return {
    variants: availableVariants.map(v => ({
      ...v,
      sizes: variantSizesWithStock
        .filter(vs => vs.variant_id === v.id)
        .map(vs => ({
          size: normalizeSize(vs.size),
          stock: vs.stock_qty,
          sku: vs.sku || v.sku || null,
        }))
    })),
    sizes,
    hasStock: true,
    ...imagePayload,
  };
}

// Formatear talles como string
function formatSizes(sizes) {
  return normalizeUniqueSortedSizes(sizes).join(", ");
}

function resolveColorPublishedAt(productLastPublishedAt, colorData) {
  if (colorData?.last_published_at) return colorData.last_published_at;
  return productLastPublishedAt || null;
}

function getNumericPrice(value) {
  if (value === null || value === undefined || value === "") return null;
  const asNumber = Number(value);
  return Number.isFinite(asNumber) ? asNumber : null;
}

function formatCurrency(value) {
  if (!Number.isFinite(value)) return null;
  return `$${value.toLocaleString("es-AR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

// Agrupar productos por color (optimizado con procesamiento en paralelo)
async function groupProductsByColor(products, batchSize = 10) {
  const grouped = [];
  let productsWithoutVariants = 0;
  let colorsWithoutStock = 0;
  
  // Procesar en lotes para mejor rendimiento
  for (let i = 0; i < products.length; i += batchSize) {
    const batch = products.slice(i, i + batchSize);
    
    // Procesar el lote en paralelo
    const batchPromises = batch.map(async (product) => {
      try {
        // Obtener todas las variantes del producto
        const { data: variants, error: variantsError } = await supabase
          .from("product_variants")
          .select("color")
          .eq("product_id", product.id)
          .eq("active", true);
        
        if (variantsError) {
          console.warn(`⚠️ Error obteniendo variantes para producto ${product.id}:`, variantsError);
          return [];
        }
        
        if (!variants || variants.length === 0) {
          productsWithoutVariants++;
          return [];
        }
        
        // Obtener colores únicos
        const colors = [...new Set(variants.map(v => v.color).filter(Boolean))];
        
        if (colors.length === 0) {
          productsWithoutVariants++;
          return [];
        }
        
        // Procesar colores en paralelo
        const colorPromises = colors.map(async (color) => {
          try {
            const colorData = await getProductColorData(product.id, color);
            
            if (!colorData) {
              return null;
            }

            if (colorData.hasStock === false) {
              colorsWithoutStock++;
            }

            const colorPublicationAt = colorData.last_published_at ?? null;

            return {
              productId: product.id,
              productName: product.name,
              category: product.category,
              description: product.description || "",
              supplierId: product.supplier_id ?? null,
              color,
              created_at: product.created_at,
              publication_status: product.publication_status || 'nuevo',
              ...colorData,
              color_publication_at: colorPublicationAt,
              last_published_at: colorPublicationAt,
            };
          } catch (colorError) {
            console.warn(`⚠️ Error obteniendo datos de color ${color} para producto ${product.id}:`, colorError);
            return null;
          }
        });
        
        const colorResults = await Promise.all(colorPromises);
        return colorResults.filter(item => item !== null);
      } catch (productError) {
        console.warn(`⚠️ Error procesando producto ${product.id}:`, productError);
        return [];
      }
    });
    
    const batchResults = await Promise.all(batchPromises);
    const flatResults = batchResults.flat();
    grouped.push(...flatResults);
    
    // Log de progreso cada 20 productos
    if ((i + batchSize) % 20 === 0 || i + batchSize >= products.length) {
      console.log(`📊 Procesados ${Math.min(i + batchSize, products.length)}/${products.length} productos...`);
    }
  }
  
  console.log(`📊 Resumen de agrupación: ${grouped.length} productos-colores agrupados, ${productsWithoutVariants} productos sin variantes, ${colorsWithoutStock} colores sin stock suficiente`);
  
  if (grouped.length === 0 && products.length > 0) {
    console.warn(`⚠️ ADVERTENCIA: Se encontraron ${products.length} productos pero ninguno tiene variantes con stock >= 1`);
    console.warn(`   Esto puede indicar que no hay stock > 0 en variant_size_warehouse_stock (general).`);
  }
  
  await enrichItemsWithActiveOffers(grouped);
  return grouped;
}

// Calcular días desde última publicación
function daysSincePublished(date) {
  if (!date) return null;
  const now = new Date();
  const published = new Date(date);
  const diffTime = Math.abs(now - published);
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return diffDays;
}

function getAllTabFilterState() {
  return {
    searchQuery: searchAll?.value?.trim() || "",
    categoryValue: categoryFilterAll?.value || "",
    neverPublished: filterNeverPublished?.checked === true,
    staleDays: getStaleDaysThreshold(),
    supplierId: supplierFilterAll?.value || "",
  };
}

function hasActiveAllTabFilters(state = getAllTabFilterState()) {
  return !!(
    state.searchQuery ||
    state.categoryValue ||
    state.neverPublished ||
    state.staleDays ||
    state.supplierId
  );
}

function itemColorPublicationAt(item) {
  return item?.color_publication_at ?? item?.last_published_at ?? null;
}

function applyAllTabClientFilters(items, state = getAllTabFilterState()) {
  let filtered = items;
  if (state.supplierId) {
    filtered = filtered.filter(
      item => String(item.supplierId ?? item.supplier_id ?? "") === String(state.supplierId)
    );
  }
  if (state.neverPublished) {
    filtered = filtered.filter(item => !itemColorPublicationAt(item));
  }
  if (state.staleDays) {
    filtered = filtered.filter(item => {
      const publishedAt = itemColorPublicationAt(item);
      if (!publishedAt) return false;
      const days = daysSincePublished(publishedAt);
      return days !== null && days > state.staleDays;
    });
  }
  return filtered;
}

const ALL_TAB_PRODUCT_SELECT =
  "id, name, category, description, created_at, last_published_at, publication_status, status, supplier_id";
const SUPABASE_PAGE_SIZE = 1000;
const PRODUCT_ID_CHUNK_SIZE = 150;

function staleDaysCutoffIso(staleDays) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - staleDays);
  return cutoff.toISOString();
}

async function fetchPaginatedSupabaseRows(buildPageQuery) {
  const all = [];
  let from = 0;
  while (true) {
    const { data, error } = await buildPageQuery(from, from + SUPABASE_PAGE_SIZE - 1);
    if (error) throw error;
    if (!data?.length) break;
    all.push(...data);
    if (data.length < SUPABASE_PAGE_SIZE) break;
    from += SUPABASE_PAGE_SIZE;
  }
  return all;
}

/** IDs de productos con al menos una variante activa que cumple el filtro de publicación. */
async function fetchVariantFilteredProductIds(filterState) {
  const productIds = new Set();
  let from = 0;

  while (true) {
    let query = supabase
      .from("product_variants")
      .select("product_id")
      .eq("active", true);

    if (filterState.neverPublished) {
      query = query.is("last_published_at", null);
    } else if (filterState.staleDays) {
      query = query
        .not("last_published_at", "is", null)
        .lt("last_published_at", staleDaysCutoffIso(filterState.staleDays));
    } else {
      return null;
    }

    const { data, error } = await query.range(from, from + SUPABASE_PAGE_SIZE - 1);
    if (error) throw error;
    if (!data?.length) break;
    data.forEach(row => productIds.add(row.product_id));
    if (data.length < SUPABASE_PAGE_SIZE) break;
    from += SUPABASE_PAGE_SIZE;
  }

  return [...productIds];
}

function applyServerFiltersToAllProductsQuery(query, state = getAllTabFilterState()) {
  if (state.supplierId) {
    query = query.eq("supplier_id", state.supplierId);
  }
  return query;
}

function buildAllTabProductsQuery(filterState, { productIds = null, signal = null } = {}) {
  const { searchQuery, categoryValue } = filterState;
  let query = supabase.from("products").select(ALL_TAB_PRODUCT_SELECT);

  if (productIds?.length) {
    query = query.in("id", productIds);
  }

  query = applyServerFiltersToAllProductsQuery(query, filterState);

  if (categoryValue?.trim()) {
    query = query.eq("category", categoryValue.trim());
  }

  if (searchQuery?.trim() && isSafeServerSearchQuery(searchQuery.trim())) {
    const term = searchQuery.trim();
    // Solo por nombre de producto (no categoría: "ADO" no debe traer "Calzado")
    query = query.ilike("name", `%${term}%`);
  }

  if (filterState.supplierId) {
    query = query.order("last_published_at", {
      ascending: !supplierPublishNewestFirst,
      nullsFirst: !supplierPublishNewestFirst,
    });
  } else {
    query = query.order("created_at", { ascending: false });
  }

  if (signal && typeof query.abortSignal === "function") {
    query = query.abortSignal(signal);
  }

  return query;
}

async function fetchAllTabProductsRaw(filterState, { signal = null } = {}) {
  const publicationProductIds = await fetchVariantFilteredProductIds(filterState);

  if (publicationProductIds !== null && publicationProductIds.length === 0) {
    return [];
  }

  if (publicationProductIds?.length) {
    const all = [];
    for (let i = 0; i < publicationProductIds.length; i += PRODUCT_ID_CHUNK_SIZE) {
      const chunk = publicationProductIds.slice(i, i + PRODUCT_ID_CHUNK_SIZE);
      const rows = await fetchPaginatedSupabaseRows((from, to) =>
        buildAllTabProductsQuery(filterState, { productIds: chunk, signal }).range(from, to)
      );
      all.push(...rows);
    }
    return all;
  }

  return fetchPaginatedSupabaseRows((from, to) =>
    buildAllTabProductsQuery(filterState, { signal }).range(from, to)
  );
}

async function loadPublicationSuppliers() {
  if (!supplierFilterAll) return;
  try {
    const { data, error } = await supabase
      .from("suppliers")
      .select("id, name, code")
      .order("name");
    if (error) {
      console.warn("[publications] No se pudieron cargar proveedores:", error.message);
      return;
    }
    const currentValue = supplierFilterAll.value;
    supplierFilterAll.innerHTML = '<option value="">Todos los proveedores</option>' +
      (data || []).map(s => {
        const label = s.code ? `${s.name} (${s.code})` : s.name;
        return `<option value="${s.id}">${label}</option>`;
      }).join("");
    if (currentValue && [...supplierFilterAll.options].some(o => o.value === currentValue)) {
      supplierFilterAll.value = currentValue;
    }
  } catch (e) {
    console.warn("[publications] Error cargando proveedores", e);
  }
}

// Cargar productos nuevos (con paginación optimizada)
async function loadNewProducts(reset = false) {
  const state = paginationState.new;
  
  if (state.loading) return;
  
  try {
    state.loading = true;
    showLoadingIndicator('new');
    
    // Si es reset, cargar productos y agruparlos de forma optimizada
    if (reset || state.allLoaded.length === 0) {
      const queries = [
        supabase
          .from("products")
          .select("id, name, category, description, created_at, last_published_at, publication_status")
          .eq("status", "active")
          .eq("publication_status", "nuevo"),
        supabase
          .from("products")
          .select("id, name, category, description, created_at, last_published_at, publication_status")
          .eq("status", "active")
          .is("last_published_at", null),
        supabase
          .from("products")
          .select("id, name, category, description, created_at, last_published_at, publication_status")
          .eq("status", "active")
          .is("publication_status", null)
      ];
      
      const results = await Promise.all(queries.map(q => q.order("created_at", { ascending: false })));
      
      const allProducts = [];
      const seenIds = new Set();
      
      for (const result of results) {
        if (result.error) {
          console.warn("Error en una de las consultas:", result.error);
          continue;
        }
        if (result.data) {
          for (const product of result.data) {
            if (!seenIds.has(product.id)) {
              seenIds.add(product.id);
              allProducts.push(product);
            }
          }
        }
      }
      
      allProducts.sort((a, b) => {
        const dateA = new Date(a.created_at);
        const dateB = new Date(b.created_at);
        return dateB - dateA;
      });
      
      console.log(`📦 Productos encontrados (sin agrupar): ${allProducts.length}`);
      
      if (allProducts.length === 0) {
        state.allLoaded = [];
        newProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('new');
        renderNewProducts();
        return;
      }
      
      // Optimización: procesar primero batch pequeño para mostrar resultados rápido y permitir búsqueda
      const initialBatch = allProducts.slice(0, INITIAL_BATCH_SIZE);
      console.log(`🔄 Agrupando primeros ${initialBatch.length} productos por color (carga rápida)...`);
      
      // Procesar lote inicial en paralelo
      const initialGrouped = await groupProductsByColor(initialBatch, 4);
      state.allLoaded = initialGrouped;
      state.offset = 0;
      state.hasMore = allProducts.length > INITIAL_BATCH_SIZE;
      
      // Mostrar primeros resultados inmediatamente
      const firstBatch = initialGrouped.slice(0, state.limit);
      newProducts = firstBatch;
      state.offset = state.limit;
    renderNewProducts();
    populateCategoryFilters(); // Actualizar filtros de categorías
    hideLoadingIndicator('new');
    applyCurrentCategoryFilterToAllTabs();
      
      // Continuar procesando el resto en segundo plano
      if (allProducts.length > INITIAL_BATCH_SIZE) {
        console.log(`🔄 Continuando con el resto de productos en segundo plano...`);
        showLoadingIndicator('new');
        const remainingProducts = allProducts.slice(INITIAL_BATCH_SIZE);
        groupProductsByColor(remainingProducts, 5).then(remainingGrouped => {
          state.allLoaded = [...initialGrouped, ...remainingGrouped];
          state.hasMore = state.allLoaded.length > state.offset;
          console.log(`✅ Todos los productos agrupados: ${state.allLoaded.length}`);
          populateCategoryFilters();
          applyCurrentCategoryFilterToAllTabs();
          hideLoadingIndicator('new');
        }).catch(err => {
          console.error("Error procesando productos restantes:", err);
          hideLoadingIndicator('new');
        });
      } else {
        console.log(`✅ Productos agrupados: ${state.allLoaded.length}`);
      }
    } else {
      // Cargar siguiente lote desde productos ya agrupados
      const start = state.offset;
      const end = start + state.limit;
      const batch = state.allLoaded.slice(start, end);
      
      if (batch.length > 0) {
        newProducts = [...newProducts, ...batch];
        state.offset = end;
        state.hasMore = end < state.allLoaded.length;
        applyFilters("new", searchNew, categoryFilterNew, renderNewProducts);
      }
      hideLoadingIndicator('new');
    }
  } catch (error) {
    console.error("❌ Error cargando productos nuevos:", error);
    showMessage(`Error cargando productos nuevos: ${error.message}`, "err");
    newProducts = [];
    hideLoadingIndicator('new');
    renderNewProducts();
  } finally {
    state.loading = false;
  }
}

// Cargar productos recomendados (10+ días sin publicar, reingresados, y productos vendidos)
async function loadRecommendedProducts(reset = false) {
  const state = paginationState.recommended;
  
  if (state.loading) return;
  
  try {
    state.loading = true;
    showLoadingIndicator('recommended');
    
    // Si es reset, cargar todos los productos y agruparlos
    if (reset || state.allLoaded.length === 0) {
      const allRecommendedProducts = [];
      const seenProductIds = new Set();
    
    // 1. Productos con más de 10 días sin publicar
    const tenDaysAgo = new Date();
    tenDaysAgo.setDate(tenDaysAgo.getDate() - 10);
    
    const { data: oldPublished, error: error1 } = await supabase
      .from("products")
      .select("id, name, category, description, created_at, last_published_at, publication_status")
      .not("last_published_at", "is", null)
      .lt("last_published_at", tenDaysAgo.toISOString())
      .eq("status", "active");
    
    if (!error1 && oldPublished) {
      oldPublished.forEach(p => {
        if (!seenProductIds.has(p.id)) {
          seenProductIds.add(p.id);
          allRecommendedProducts.push(p);
        }
      });
    }
    
    // 2. Productos reingresados (stock por talle en depósito general con updated_at reciente)
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    
    const generalWarehouseId = await getGeneralWarehouseId();
    let recentVariantSizes = [];
    let error2 = null;
    if (generalWarehouseId) {
      // Obtener talles con stock > 0 actualizados recientemente en depósito general
      const { data, error } = await supabase
        .from("variant_size_warehouse_stock")
        .select("variant_id, updated_at")
        .eq("warehouse_id", generalWarehouseId)
        .gte("updated_at", sevenDaysAgo.toISOString())
        .gt("stock_qty", 0);
      recentVariantSizes = data || [];
      error2 = error;
    } else {
      console.warn("⚠️ No se encontró warehouse 'general'. No se calcularán reingresados por stock.");
    }
    
    if (!error2 && recentVariantSizes && recentVariantSizes.length > 0) {
      const recentVariantIds = [...new Set(recentVariantSizes.map(vs => vs.variant_id))];
      
      // Obtener product_ids desde las variantes
      const { data: recentVariants, error: error2b } = await supabase
        .from("product_variants")
        .select("product_id")
        .in("id", recentVariantIds)
        .eq("active", true);
      
      if (!error2b && recentVariants) {
        const reentryProductIds = [...new Set(recentVariants.map(v => v.product_id))];
        
        if (reentryProductIds.length > 0) {
          const { data: reentryProducts, error: error3 } = await supabase
            .from("products")
            .select("id, name, category, description, created_at, last_published_at, publication_status")
            .in("id", reentryProductIds)
            .eq("status", "active");
          
          if (!error3 && reentryProducts) {
            reentryProducts.forEach(p => {
              if (!seenProductIds.has(p.id)) {
                seenProductIds.add(p.id);
                allRecommendedProducts.push(p);
              }
            });
          }
        }
      }
    }
    
    // 3. Productos que se venden bien (12+ ventas en últimos 7 días)
    // Intentar obtener cart_items, pero no fallar si hay error (tabla puede no existir o no tener permisos)
    try {
      const { data: cartItems, error: error4 } = await supabase
        .from("cart_items")
        .select("variant_id, created_at")
        .in("status", ["confirmed", "picked"])
        .gte("created_at", sevenDaysAgo.toISOString());
      
      if (!error4 && cartItems && cartItems.length > 0) {
        // Contar ventas por variant_id
        const variantSales = {};
        cartItems.forEach(item => {
          variantSales[item.variant_id] = (variantSales[item.variant_id] || 0) + 1;
        });
        
        // Filtrar variantes con 12+ ventas
        const bestSellerVariantIds = Object.keys(variantSales)
          .filter(vid => variantSales[vid] >= 12)
          .map(vid => vid);
        
        if (bestSellerVariantIds.length > 0) {
          // Obtener product_ids desde las variantes
          const { data: bestSellerVariants, error: error5 } = await supabase
            .from("product_variants")
            .select("product_id")
            .in("id", bestSellerVariantIds)
            .eq("active", true);
          
          if (!error5 && bestSellerVariants) {
            const bestSellerProductIds = [...new Set(bestSellerVariants.map(v => v.product_id))];
            
            if (bestSellerProductIds.length > 0) {
              const { data: bestSellerProducts, error: error6 } = await supabase
              .from("products")
              .select("id, name, category, description, created_at, last_published_at, publication_status")
              .in("id", bestSellerProductIds)
                .eq("status", "active");
              
              if (!error6 && bestSellerProducts) {
                bestSellerProducts.forEach(p => {
                  if (!seenProductIds.has(p.id)) {
                    seenProductIds.add(p.id);
                    allRecommendedProducts.push(p);
                  }
                });
              }
            }
          }
        }
      }
    } catch (cartItemsError) {
      // Si hay error obteniendo cart_items, simplemente continuar sin productos vendidos
      console.warn("⚠️ Error obteniendo cart_items (ignorado):", cartItemsError);
    }
    
      console.log(`📦 Productos recomendados encontrados (total): ${allRecommendedProducts.length}`);
      
      if (allRecommendedProducts.length === 0) {
        state.allLoaded = [];
        recommendedProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('recommended');
        renderRecommendedProducts();
        return;
      }
      
      // Optimización: procesar primero batch pequeño para mostrar resultados rápido
      const initialBatch = allRecommendedProducts.slice(0, INITIAL_BATCH_SIZE);
      console.log(`🔄 Agrupando primeros ${initialBatch.length} productos recomendados por color (carga rápida)...`);
      
      const initialGrouped = await groupProductsByColor(initialBatch, 4);
      state.allLoaded = initialGrouped;
      state.offset = 0;
      state.hasMore = allRecommendedProducts.length > INITIAL_BATCH_SIZE;
      
      // Mostrar primeros resultados inmediatamente
      const firstBatch = initialGrouped.slice(0, state.limit);
      recommendedProducts = firstBatch;
      state.offset = state.limit;
    renderRecommendedProducts();
    populateCategoryFilters(); // Actualizar filtros de categorías
    hideLoadingIndicator('recommended');
    applyCurrentCategoryFilterToAllTabs();
      
      // Continuar procesando el resto en segundo plano
      if (allRecommendedProducts.length > INITIAL_BATCH_SIZE) {
        console.log(`🔄 Continuando con el resto de productos recomendados en segundo plano...`);
        showLoadingIndicator('recommended');
        const remainingProducts = allRecommendedProducts.slice(INITIAL_BATCH_SIZE);
        groupProductsByColor(remainingProducts, 5).then(remainingGrouped => {
          state.allLoaded = [...initialGrouped, ...remainingGrouped];
          state.hasMore = state.allLoaded.length > state.offset;
          console.log(`✅ Todos los productos recomendados agrupados: ${state.allLoaded.length}`);
          populateCategoryFilters();
          applyCurrentCategoryFilterToAllTabs();
          hideLoadingIndicator('recommended');
        }).catch(err => {
          console.error("Error procesando productos restantes:", err);
          hideLoadingIndicator('recommended');
        });
      } else {
        console.log(`✅ Productos recomendados agrupados: ${state.allLoaded.length}`);
      }
    } else {
      // Cargar siguiente lote desde productos ya agrupados
      const start = state.offset;
      const end = start + state.limit;
      const batch = state.allLoaded.slice(start, end);
      
      if (batch.length > 0) {
        recommendedProducts = [...recommendedProducts, ...batch];
        state.offset = end;
        state.hasMore = end < state.allLoaded.length;
        applyFilters("recommended", searchRecommended, categoryFilterRecommended, renderRecommendedProducts);
      }
      hideLoadingIndicator('recommended');
    }
  } catch (error) {
    console.error("❌ Error cargando productos recomendados:", error);
    showMessage(`Error cargando productos recomendados: ${error.message}`, "err");
    recommendedProducts = [];
    hideLoadingIndicator('recommended');
    renderRecommendedProducts();
  } finally {
    state.loading = false;
  }
}

// Cargar productos con poco stock (stock <= 10)
async function loadLowStockProducts(reset = false) {
  const state = paginationState.lowStock;
  
  if (state.loading) return;
  
  try {
    state.loading = true;
    showLoadingIndicator('low-stock');
    
    // Si es reset, cargar todos los productos y agruparlos
    if (reset || state.allLoaded.length === 0) {
      // Obtener talles con stock <= 10 (depósito general)
      const generalWarehouseId = await getGeneralWarehouseId();
      if (!generalWarehouseId) {
        console.warn("⚠️ No se encontró warehouse 'general'. No se pueden calcular productos de poco stock.");
        state.allLoaded = [];
        lowStockProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('low-stock');
        renderLowStockProducts();
        return;
      }

      const { data: lowStockVariantSizes, error: error1 } = await supabase
        .from("variant_size_warehouse_stock")
        .select("variant_id, stock_qty")
        .eq("warehouse_id", generalWarehouseId)
        .lte("stock_qty", 10)
        .gt("stock_qty", 0);
      
      if (error1) {
        console.error("❌ Error obteniendo stock por talle (general) con poco stock:", error1);
        throw error1;
      }
      
      if (!lowStockVariantSizes || lowStockVariantSizes.length === 0) {
        state.allLoaded = [];
        lowStockProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('low-stock');
        renderLowStockProducts();
        return;
      }
      
      // Obtener variant_ids únicos
      const variantIds = [...new Set(lowStockVariantSizes.map(vs => vs.variant_id))];
      
      // Obtener product_ids desde las variantes
      const { data: variants, error: error1b } = await supabase
        .from("product_variants")
        .select("product_id")
        .in("id", variantIds)
        .eq("active", true);
      
      if (error1b) {
        console.error("❌ Error obteniendo variantes con poco stock:", error1b);
        throw error1b;
      }
      
      if (!variants || variants.length === 0) {
        state.allLoaded = [];
        lowStockProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('low-stock');
        renderLowStockProducts();
        return;
      }
      
      // Obtener product_ids únicos
      const productIds = [...new Set(variants.map(v => v.product_id))];
      
      // Obtener productos
      const { data: products, error: error2 } = await supabase
        .from("products")
        .select("id, name, category, description, created_at, last_published_at, publication_status")
        .in("id", productIds)
        .eq("status", "active");
      
      if (error2) {
        console.error("❌ Error obteniendo productos con poco stock:", error2);
        throw error2;
      }
      
      console.log(`📦 Productos con poco stock encontrados: ${(products || []).length}`);
      
      if ((products || []).length === 0) {
        state.allLoaded = [];
        lowStockProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('low-stock');
        renderLowStockProducts();
        return;
      }
      
      // Optimización: procesar primero batch pequeño para mostrar resultados rápido
      const initialBatch = (products || []).slice(0, INITIAL_BATCH_SIZE);
      console.log(`🔄 Agrupando primeros ${initialBatch.length} productos con poco stock por color (carga rápida)...`);
      
      const initialGrouped = await groupProductsByColorLowStock(initialBatch, 4);
      state.allLoaded = initialGrouped;
      state.offset = 0;
      state.hasMore = (products || []).length > INITIAL_BATCH_SIZE;
      
      // Mostrar primeros resultados inmediatamente
      const firstBatch = initialGrouped.slice(0, state.limit);
      lowStockProducts = firstBatch;
      state.offset = state.limit;
      renderLowStockProducts();
      populateCategoryFilters(); // Actualizar filtros de categorías
      hideLoadingIndicator('low-stock');
      applyCurrentCategoryFilterToAllTabs();
      
      // Continuar procesando el resto en segundo plano
      if ((products || []).length > INITIAL_BATCH_SIZE) {
        console.log(`🔄 Continuando con el resto de productos en segundo plano...`);
        showLoadingIndicator('low-stock');
        const remainingProducts = (products || []).slice(INITIAL_BATCH_SIZE);
        groupProductsByColorLowStock(remainingProducts, 5).then(remainingGrouped => {
          state.allLoaded = [...initialGrouped, ...remainingGrouped];
          state.hasMore = state.allLoaded.length > state.offset;
          console.log(`✅ Todos los productos con poco stock agrupados: ${state.allLoaded.length}`);
          populateCategoryFilters();
          applyCurrentCategoryFilterToAllTabs();
          hideLoadingIndicator('low-stock');
        }).catch(err => {
          console.error("Error procesando productos restantes:", err);
          hideLoadingIndicator('low-stock');
        });
      } else {
        console.log(`✅ Productos con poco stock agrupados: ${state.allLoaded.length}`);
      }
    } else {
      // Cargar siguiente lote desde productos ya agrupados
      const start = state.offset;
      const end = start + state.limit;
      const batch = state.allLoaded.slice(start, end);
      
      if (batch.length > 0) {
        lowStockProducts = [...lowStockProducts, ...batch];
        state.offset = end;
        state.hasMore = end < state.allLoaded.length;
        applyFilters("lowStock", searchLowStock, categoryFilterLowStock, renderLowStockProducts);
      }
      hideLoadingIndicator('low-stock');
    }
  } catch (error) {
    console.error("❌ Error cargando productos con poco stock:", error);
    showMessage(`Error cargando productos con poco stock: ${error.message}`, "err");
    lowStockProducts = [];
    hideLoadingIndicator('low-stock');
    renderLowStockProducts();
  } finally {
    state.loading = false;
  }
}

// Agrupar productos por color pero solo con stock <= 10 (optimizado)
async function groupProductsByColorLowStock(products, batchSize = 10) {
  const grouped = [];
  let productsWithoutVariants = 0;
  let colorsWithoutLowStock = 0;
  
  // Procesar en lotes para mejor rendimiento
  for (let i = 0; i < products.length; i += batchSize) {
    const batch = products.slice(i, i + batchSize);
    
    // Procesar el lote en paralelo
    const batchPromises = batch.map(async (product) => {
      try {
        // Obtener todas las variantes del producto
        const { data: variants, error: variantsError } = await supabase
          .from("product_variants")
          .select("color")
          .eq("product_id", product.id)
          .eq("active", true);
        
        if (variantsError) {
          console.warn(`⚠️ Error obteniendo variantes para producto ${product.id}:`, variantsError);
          return [];
        }
        
        if (!variants || variants.length === 0) {
          productsWithoutVariants++;
          return [];
        }
        
        // Obtener colores únicos
        const colors = [...new Set(variants.map(v => v.color).filter(Boolean))];
        
        if (colors.length === 0) {
          productsWithoutVariants++;
          return [];
        }
        
        // Procesar colores en paralelo
        const colorPromises = colors.map(async (color) => {
          try {
            const colorData = await getProductColorDataLowStock(product.id, color);
            
            // Solo agregar si tiene talles disponibles con stock <= 10
            if (colorData && colorData.sizes.length > 0) {
              return {
                productId: product.id,
                productName: product.name,
                category: product.category,
                description: product.description || "",
                color,
                created_at: product.created_at,
                last_published_at: resolveColorPublishedAt(product.last_published_at, colorData),
                publication_status: product.publication_status || 'nuevo',
                stockInfo: colorData.stockInfo,
                ...colorData,
              };
            } else {
              colorsWithoutLowStock++;
              return null;
            }
          } catch (colorError) {
            console.warn(`⚠️ Error obteniendo datos de color ${color} para producto ${product.id}:`, colorError);
            return null;
          }
        });
        
        const colorResults = await Promise.all(colorPromises);
        return colorResults.filter(item => item !== null);
      } catch (productError) {
        console.warn(`⚠️ Error procesando producto ${product.id}:`, productError);
        return [];
      }
    });
    
    const batchResults = await Promise.all(batchPromises);
    const flatResults = batchResults.flat();
    grouped.push(...flatResults);
  }
  
  console.log(`📊 Resumen de agrupación (poco stock): ${grouped.length} productos-colores agrupados, ${productsWithoutVariants} productos sin variantes, ${colorsWithoutLowStock} colores sin stock bajo`);
  
  if (grouped.length === 0 && products.length > 0) {
    console.warn(`⚠️ ADVERTENCIA: Se encontraron ${products.length} productos con poco stock pero ninguno tiene stock por talle entre 1 y 10 en depósito general`);
  }
  
  await enrichItemsWithActiveOffers(grouped);
  return grouped;
}

// Obtener datos de producto+color pero solo con stock <= 10
async function getProductColorDataLowStock(productId, color) {
  // Obtener variantes del color específico (size/stock se resuelven aparte).
  const { data: variants, error } = await supabase
    .from("product_variants")
    .select("id, sku, price, last_published_at")
    .eq("product_id", productId)
    .eq("color", color)
    .eq("active", true);
  
  if (error || !variants || variants.length === 0) {
    return null;
  }
  
  const variantIds = variants.map(v => v.id);
  
  let variantSizes = await getPublicationVariantSizes(variantIds);
  variantSizes = variantSizes.filter(vs => {
    const stock = Number(vs.stock_qty || 0);
    return stock >= 1 && stock <= 10;
  });
  
  if (!variantSizes || variantSizes.length === 0) {
    return null;
  }
  
  // Filtrar solo variantes que tienen talles con stock <= 10
  const variantIdsWithLowStock = [...new Set(variantSizes.map(vs => vs.variant_id))];
  const availableVariants = variants.filter(v => variantIdsWithLowStock.includes(v.id));
  
  if (availableVariants.length === 0) {
    return null;
  }
  
  // Obtener talles únicos ordenados
  const sizes = normalizeUniqueSortedSizes(variantSizes.map(vs => vs.size));
  
  // Obtener información de stock por talle
  const stockInfo = variantSizes.map(vs => ({
    size: normalizeSize(vs.size),
    stock: vs.stock_qty || 0
  }));
  
  const { data: images } = await supabase
    .from("variant_images")
    .select("url, public_id, secure_url, position, is_main")
    .in("variant_id", variantIds);
  const { imageUrls: uniqueImageUrls, firstImage: lowStockFirstImage } =
    buildPublicationImageFields(images || []);
  
  // Obtener precio
  const price = availableVariants.length > 0 && availableVariants[0].price 
    ? parseFloat(availableVariants[0].price) 
    : null;
  const colorLastPublishedAt = availableVariants
    .map(v => v.last_published_at)
    .filter(Boolean)
    .sort((a, b) => new Date(b) - new Date(a))[0] || null;
  
  return {
    variants: availableVariants.map(v => ({
      ...v,
      sizes: variantSizes
        .filter(vs => vs.variant_id === v.id)
        .map(vs => ({
          size: normalizeSize(vs.size),
          stock: vs.stock_qty,
          sku: vs.sku || v.sku || null,
        }))
    })),
    sizes,
    imageUrls: uniqueImageUrls,
    firstImage: lowStockFirstImage,
    price,
    stockInfo, // Información de stock para mostrar
    last_published_at: colorLastPublishedAt,
  };
}

// Variable para cancelar búsquedas anteriores
let currentSearchAbortController = null;
let searchAllRequestSeq = 0;

function normalizeSearchText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function matchesProductSearch(item, normalizedQuery) {
  if (!normalizedQuery) return true;
  // Solo nombre del producto: no categoría ni color (ej. "ADO" no debe matchear "Calzado").
  const productName = normalizeSearchText(item?.productName ?? item?.name);
  return productName.includes(normalizedQuery);
}

function isSafeServerSearchQuery(value) {
  return /^[\p{L}\p{N}\s\-_]+$/u.test(String(value ?? "").trim());
}

function filterGroupedAllTabItems(grouped, filterState) {
  const { searchQuery } = filterState;
  let filtered = grouped;
  if (searchQuery && searchQuery.trim()) {
    const searchLower = normalizeSearchText(searchQuery);
    filtered = filtered.filter((item) => matchesProductSearch(item, searchLower));
  }
  filtered = applyAllTabClientFilters(filtered, filterState);
  return applySupplierPublicationSort(filtered, filterState);
}

// Búsqueda directa en la base de datos. Muestra la primera página al toque y deja el
// resto en state.allLoaded para el scroll infinito (sin volver a pegarle a Supabase).
async function searchAllProductsDirect(filterState = getAllTabFilterState()) {
  const state = paginationState.all;
  
  // Cancelar búsqueda anterior si existe
  if (currentSearchAbortController) {
    currentSearchAbortController.abort();
  }
  currentSearchAbortController = new AbortController();

  const reqSeq = ++searchAllRequestSeq;
  const isLatest = () => reqSeq === searchAllRequestSeq;
  
  try {
    state.loading = true;
    state.enriching = false;
    state.offset = 0;
    state.allLoaded = [];
    state.hasMore = true;
    allProducts = [];
    if (isLatest()) showLoadingIndicator('all');

    const products = await fetchAllTabProductsRaw(filterState, {
      signal: currentSearchAbortController.signal,
    });

    if (!isLatest()) return;
    
    console.log(`🔍 Productos encontrados en búsqueda directa: ${(products || []).length}`);
    
    if ((products || []).length === 0) {
      state.loading = false;
      state.hasMore = false;
      state.enriching = false;
      if (isLatest()) hideLoadingIndicator('all');
      renderAllProducts([]);
      return;
    }
    
    // Procesar primero un batch pequeño para mostrar resultados rápidamente
    const initialBatch = (products || []).slice(0, INITIAL_BATCH_SIZE);
    console.log(`🔄 Agrupando primeros ${initialBatch.length} productos por color (carga rápida)...`);
    
    const initialGrouped = await groupProductsByColor(initialBatch, 4);
    if (!isLatest()) return;

    const filtered = filterGroupedAllTabItems(initialGrouped, filterState);

    // allLoaded = resultados filtrados listos para paginar en el cliente
    state.allLoaded = filtered;
    allProducts = filtered.slice(0, state.limit);
    state.offset = allProducts.length;
    const moreRawPending = (products || []).length > INITIAL_BATCH_SIZE;
    state.enriching = moreRawPending;
    state.hasMore = state.offset < state.allLoaded.length || moreRawPending;
    
    // Mostrar primera página inmediatamente
    state.loading = false;
    if (isLatest()) {
      hideLoadingIndicator('all');
      renderAllProducts(allProducts);
    }
    
    // Continuar procesando el resto en segundo plano: solo amplía allLoaded.
    // No reemplaza la grilla entera (eso hacía “desaparecer” lo ya visto).
    if (moreRawPending) {
      console.log(`🔄 Continuando con el resto de productos en segundo plano...`);
      if (isLatest()) showLoadingIndicator('all');
      const remainingProducts = (products || []).slice(INITIAL_BATCH_SIZE);
      groupProductsByColor(remainingProducts, 5).then((remainingGrouped) => {
        if (!isLatest()) return;

        const remainingFiltered = filterGroupedAllTabItems(remainingGrouped, filterState);
        const allFiltered = applySupplierPublicationSort(
          [...filtered, ...remainingFiltered],
          filterState
        );
        state.allLoaded = allFiltered;
        state.enriching = false;
        state.hasMore = state.offset < state.allLoaded.length;

        // Si el usuario sigue en la primera página, reordenar esa página con el sort final.
        // Si ya scrolleó, no tocar allProducts: el scroll sigue desde offset.
        if (state.offset <= state.limit) {
          allProducts = state.allLoaded.slice(0, state.limit);
          state.offset = allProducts.length;
          state.hasMore = state.offset < state.allLoaded.length;
          renderAllProducts(allProducts);
        }

        hideLoadingIndicator('all');
        console.log(`✅ Resultados filtrados listos para scroll: ${state.allLoaded.length}`);
      }).catch((err) => {
        if (!isLatest()) return;
        console.error("Error procesando productos restantes:", err);
        state.enriching = false;
        state.hasMore = state.offset < state.allLoaded.length;
        hideLoadingIndicator('all');
      });
    }
    
  } catch (error) {
    if (!isLatest()) return;
    if (error?.name === "AbortError") return;
    console.error("❌ Error en búsqueda directa:", error);
    showMessage(`Error buscando productos: ${error.message}`, "err");
    state.loading = false;
    state.enriching = false;
    state.hasMore = false;
    hideLoadingIndicator('all');
    renderAllProducts([]);
  } finally {
    // Solo el request más reciente debe “apagar” el loading de la fase de red.
    // El enriching en background maneja su propio indicador.
    if (isLatest()) {
      state.loading = false;
      if (!state.enriching) hideLoadingIndicator('all');
    }
  }
}

// Cargar todos los productos (sin filtros; con filtros activos usa búsqueda directa en servidor)
async function loadAllProducts(reset = false) {
  const state = paginationState.all;
  
  if (state.loading) return;

  // Proveedor / checkboxes de publicación requieren filtro en servidor, no carga masiva local.
  if (reset || state.allLoaded.length === 0) {
    if (hasActiveAllTabFilters()) {
      await searchAllProductsDirect();
      return;
    }
  }
  
  try {
    state.loading = true;
    showLoadingIndicator('all');
    
    // Si es reset, cargar todos los productos y agruparlos
    if (reset || state.allLoaded.length === 0) {
      // Cargar TODOS los productos sin importar el estado
      const { data: products, error } = await supabase
        .from("products")
        .select("id, name, category, description, created_at, last_published_at, publication_status, status, supplier_id")
        .order("created_at", { ascending: false });
      
      if (error) {
        console.error("❌ Error en consulta de todos los productos:", error);
        showMessage(`Error cargando todos los productos: ${error.message}`, "err");
        state.allLoaded = [];
        allProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('all');
        renderAllProducts();
        return;
      }
      
      console.log(`📦 Todos los productos encontrados: ${(products || []).length}`);
      
      if ((products || []).length === 0) {
        state.allLoaded = [];
        allProducts = [];
        state.hasMore = false;
        hideLoadingIndicator('all');
        renderAllProducts();
        return;
      }
      
      // Optimización: procesar primero batch pequeño para mostrar resultados rápido
      const initialBatch = (products || []).slice(0, INITIAL_BATCH_SIZE);
      console.log(`🔄 Agrupando primeros ${initialBatch.length} productos por color (carga rápida)...`);
      
      const initialGrouped = await groupProductsByColor(initialBatch, 4);
      state.allLoaded = initialGrouped;
      state.offset = 0;
      state.hasMore = (products || []).length > INITIAL_BATCH_SIZE;
      
      // Mostrar primeros resultados inmediatamente
      const firstBatch = initialGrouped.slice(0, state.limit);
      allProducts = firstBatch;
      state.offset = state.limit;
      
      renderAllProducts();
      
      populateCategoryFilters(); // Actualizar filtros de categorías
      hideLoadingIndicator('all');
      
      // Continuar procesando el resto en segundo plano
      if ((products || []).length > INITIAL_BATCH_SIZE) {
        console.log(`🔄 Continuando con el resto de productos en segundo plano...`);
        showLoadingIndicator('all');
        const remainingProducts = (products || []).slice(INITIAL_BATCH_SIZE);
        groupProductsByColor(remainingProducts, 5).then(remainingGrouped => {
          state.allLoaded = [...initialGrouped, ...remainingGrouped];
          state.hasMore = state.allLoaded.length > state.offset;
          console.log(`✅ Todos los productos agrupados: ${state.allLoaded.length}`);
          populateCategoryFilters();
          // Aplicar filtros actuales después de cargar el resto para actualizar resultados
          if (hasActiveAllTabFilters()) {
            applyFilters("all", searchAll, categoryFilterAll, renderAllProducts);
          }
          hideLoadingIndicator('all');
        }).catch(err => {
          console.error("Error procesando productos restantes:", err);
          hideLoadingIndicator('all');
        });
      } else {
        console.log(`✅ Todos los productos agrupados: ${state.allLoaded.length}`);
      }
    } else {
      // Cargar siguiente lote desde productos ya agrupados/filtrados en memoria.
      // No llamar applyFilters acá: en "all" eso re-dispara searchAllProductsDirect y
      // borra la lista (era la causa de “cargan y desaparecen” al scrollear).
      const start = state.offset;
      const end = start + state.limit;
      const batch = state.allLoaded.slice(start, end);
      
      if (batch.length > 0) {
        allProducts = [...allProducts, ...batch];
        state.offset = end;
        state.hasMore = end < state.allLoaded.length || !!state.enriching;
        renderAllProducts(allProducts);
      } else if (state.enriching) {
        state.hasMore = true;
      } else {
        state.hasMore = false;
      }
      hideLoadingIndicator('all');
    }
  } catch (error) {
    console.error("❌ Error cargando todos los productos:", error);
    showMessage(`Error cargando todos los productos: ${error.message}`, "err");
    allProducts = [];
    hideLoadingIndicator('all');
    renderAllProducts();
  } finally {
    state.loading = false;
  }
}

// Renderizar productos nuevos
function renderNewProducts(filtered = null) {
  // Verificar que el contenedor existe - obtenerlo dinámicamente por si acaso
  const container = document.getElementById("new-products-container");
  if (!container) {
    console.warn("⚠️ Contenedor new-products-container no encontrado");
    return;
  }
  
  const products = filtered || newProducts;
  
  // Si hay filtro, reemplazar todo
  if (filtered !== null) {
    if (products.length === 0) {
      container.innerHTML = '<div class="empty-state">No hay productos nuevos para mostrar<br><small style="color:#999;margin-top:8px;display:block;">Los productos deben tener variantes activas con stock disponible</small></div>';
      return;
    }
    container.innerHTML = products.map(item => createProductCard(item)).join('');
    return;
  }
  
  // Sin filtro: paginación - reemplazar todo si es reset, o agregar si es scroll
  if (products.length === 0 && !paginationState.new.loading) {
    container.innerHTML = '<div class="empty-state">No hay productos nuevos para mostrar<br><small style="color:#999;margin-top:8px;display:block;">Los productos deben tener variantes activas con stock disponible</small></div>';
    return;
  }
  
  // Reemplazar todo el contenido (para mantener sincronización con el estado)
  container.innerHTML = products.map(item => createProductCard(item)).join('');
}

function isProductOutOfStock(item) {
  return item?.hasStock === false;
}

function renderProductCardMedia(item, productNameEscaped) {
  const imgSrc = item.firstImage ? cloudinaryOptimized(item.firstImage, 400) : "";
  const imageUrlEscaped = imgSrc ? String(imgSrc).replace(/"/g, "&quot;") : "";
  const imageBlock = item.firstImage
    ? `<img src="${imageUrlEscaped}" alt="${productNameEscaped}" class="product-image" loading="lazy" onerror="this.style.display='none'">`
    : '<div class="product-image product-image--placeholder">Sin imagen</div>';
  const stockWarning = isProductOutOfStock(item)
    ? '<p class="product-stock-warning">Sin stock</p>'
    : "";
  return imageBlock + stockWarning;
}

function formatCardSizesLabel(item) {
  if (isProductOutOfStock(item) && (!item.sizes || item.sizes.length === 0)) {
    return "—";
  }
  return formatSizes(item.sizes);
}

function renderUploadImageButton(item) {
  if (item.firstImage) return "";
  const productIdEscaped = String(item.productId).replace(/'/g, "&#39;");
  const colorEscaped = String(item.color).replace(/'/g, "&#39;");
  return `<button type="button" class="btn-small btn-success" onclick="openPublicationImageUpload('${productIdEscaped}', '${colorEscaped}')">📷 Subir imagen</button>`;
}

function patchProductColorInLists(productId, color, patch) {
  const matches = (it) =>
    String(it.productId) === String(productId) &&
    String(it.color ?? "") === String(color ?? "");
  const apply = (arr) => (Array.isArray(arr) ? arr.map((it) => (matches(it) ? { ...it, ...patch } : it)) : arr);

  newProducts = apply(newProducts);
  recommendedProducts = apply(recommendedProducts);
  lowStockProducts = apply(lowStockProducts);
  allProducts = apply(allProducts);
  paginationState.new.allLoaded = apply(paginationState.new.allLoaded);
  paginationState.recommended.allLoaded = apply(paginationState.recommended.allLoaded);
  paginationState.lowStock.allLoaded = apply(paginationState.lowStock.allLoaded);
  paginationState.all.allLoaded = apply(paginationState.all.allLoaded);
}

async function resolveUploadVariantContext(productId, color) {
  const item =
    getFullProductsList().find(
      (p) =>
        String(p.productId) === String(productId) &&
        String(p.color ?? "") === String(color ?? "")
    ) || null;

  const activeTab = document.querySelector(".tab.active")?.dataset?.tab;
  const loadColorData =
    activeTab === "low-stock" ? getProductColorDataLowStock : getProductColorData;
  const colorData = await loadColorData(productId, color);
  if (!colorData?.variants?.length) {
    return null;
  }

  const variants = colorData.variants;
  const variantIds = variants.map((v) => v.id);
  const { data: existingRows } = await supabase
    .from("variant_images")
    .select("variant_id")
    .in("variant_id", variantIds);
  const withImages = new Set((existingRows || []).map((r) => r.variant_id));
  const target =
    variants.find((v) => !withImages.has(v.id)) || variants[0];

  let category = item?.category || "";
  if (!category) {
    const { data: product } = await supabase
      .from("products")
      .select("name, category")
      .eq("id", productId)
      .maybeSingle();
    category = product?.category || "";
  }

  return {
    productId,
    color,
    variantId: target.id,
    category,
    skuBase: (target.sku || "").trim(),
    productName: item?.productName || "",
  };
}

let _pubImageUploadContext = null;
let _pubImagePendingFiles = [];
let _pubImageMainIndex = 0;
const _pubImageObjectUrls = [];

function revokePubImageObjectUrls() {
  while (_pubImageObjectUrls.length) {
    URL.revokeObjectURL(_pubImageObjectUrls.pop());
  }
}

function closePublicationImageUploadModal() {
  const overlay = document.getElementById("pub-image-upload-overlay");
  if (overlay) {
    overlay.classList.remove("active");
    overlay.setAttribute("aria-hidden", "true");
  }
  revokePubImageObjectUrls();
  _pubImageUploadContext = null;
  _pubImagePendingFiles = [];
  _pubImageMainIndex = 0;
  const grid = document.getElementById("pub-image-preview-grid");
  const fileInput = document.getElementById("pub-image-file-input");
  const acceptBtn = document.getElementById("pub-image-upload-accept");
  const statusEl = document.getElementById("pub-image-upload-status");
  if (grid) {
    grid.innerHTML = "";
    grid.classList.remove("visible");
  }
  if (fileInput) fileInput.value = "";
  if (acceptBtn) acceptBtn.disabled = true;
  if (statusEl) statusEl.textContent = "";
}

function renderPublicationImagePreviews(files) {
  const grid = document.getElementById("pub-image-preview-grid");
  const acceptBtn = document.getElementById("pub-image-upload-accept");
  if (!grid) return;

  revokePubImageObjectUrls();
  grid.innerHTML = "";
  _pubImageMainIndex = 0;

  files.forEach((file, index) => {
    const item = document.createElement("div");
    item.className = "pub-image-preview-item";
    const img = document.createElement("img");
    const objectUrl = URL.createObjectURL(file);
    _pubImageObjectUrls.push(objectUrl);
    img.src = objectUrl;
    img.alt = file.name;

    const label = document.createElement("label");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "pub-main-image";
    radio.value = String(index);
    radio.checked = index === 0;
    radio.addEventListener("change", () => {
      _pubImageMainIndex = index;
    });
    label.appendChild(radio);
    label.appendChild(document.createTextNode(" Principal"));

    item.appendChild(img);
    item.appendChild(label);
    grid.appendChild(item);
  });

  grid.classList.toggle("visible", files.length > 0);
  if (acceptBtn) acceptBtn.disabled = files.length === 0;
}

function setPublicationImagePendingFiles(files) {
  const { validFiles, error } = validateImageFiles(files);
  if (error) {
    showMessage(error, "err");
    return;
  }
  _pubImagePendingFiles = validFiles;
  renderPublicationImagePreviews(validFiles);
  const statusEl = document.getElementById("pub-image-upload-status");
  if (statusEl) {
    statusEl.textContent =
      validFiles.length > 1
        ? "Elegí cuál será la imagen principal y tocá Aceptar."
        : "Tocá Aceptar para subir la imagen.";
  }
}

function initPublicationImageUploadModal() {
  const overlay = document.getElementById("pub-image-upload-overlay");
  const dropzone = document.getElementById("pub-image-dropzone");
  const fileInput = document.getElementById("pub-image-file-input");
  const cancelBtn = document.getElementById("pub-image-upload-cancel");
  const acceptBtn = document.getElementById("pub-image-upload-accept");

  if (!overlay || !dropzone || !fileInput) return;

  dropzone.addEventListener("click", (e) => {
    if (e.target.closest("label")) return;
    fileInput.click();
  });

  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.length) setPublicationImagePendingFiles(e.target.files);
  });

  ["dragenter", "dragover"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add("drag-over");
    });
  });
  ["dragleave", "drop"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove("drag-over");
    });
  });
  dropzone.addEventListener("drop", (e) => {
    if (e.dataTransfer?.files?.length) {
      setPublicationImagePendingFiles(e.dataTransfer.files);
    }
  });

  cancelBtn?.addEventListener("click", closePublicationImageUploadModal);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closePublicationImageUploadModal();
  });

  acceptBtn?.addEventListener("click", async () => {
    if (!_pubImageUploadContext || _pubImagePendingFiles.length === 0) return;
    const ctx = _pubImageUploadContext;
    acceptBtn.disabled = true;
    const statusEl = document.getElementById("pub-image-upload-status");
    const ordered = orderFilesWithMainFirst(_pubImagePendingFiles, _pubImageMainIndex);
    const result = await uploadVariantImages({
      variantId: ctx.variantId,
      productId: ctx.productId,
      category: ctx.category,
      skuBase: ctx.skuBase,
      color: ctx.color,
      files: ordered,
      onStatus: (msg) => {
        if (statusEl) statusEl.textContent = msg;
      },
    });
    if (result.ok) {
      closePublicationImageUploadModal();
      showMessage(`✅ Imagen(es) cargada(s) para ${ctx.productName || "el producto"}`, "ok");
      await refreshProductColorAfterUpload(ctx.productId, ctx.color);
    } else {
      showMessage(
        result.successCount > 0
          ? `⚠️ Se subieron ${result.successCount} imagen(es) con ${result.errorCount} error(es)`
          : "No se pudieron subir las imágenes. Revisá la consola o los tags en Productos.",
        "err"
      );
      acceptBtn.disabled = false;
    }
  });
}

async function refreshProductColorAfterUpload(productId, color) {
  const activeTab = document.querySelector(".tab.active")?.dataset?.tab;
  const loadColorData =
    activeTab === "low-stock" ? getProductColorDataLowStock : getProductColorData;
  const fresh = await loadColorData(productId, color);
  if (fresh) {
    patchProductColorInLists(productId, color, {
      firstImage: fresh.firstImage,
      imageUrls: fresh.imageUrls,
      variants: fresh.variants,
    });
  }

  if (activeTab === "new") {
    applyFilters("new", searchNew, categoryFilterNew, renderNewProducts);
  } else if (activeTab === "recommended") {
    applyFilters("recommended", searchRecommended, categoryFilterRecommended, renderRecommendedProducts);
  } else if (activeTab === "low-stock") {
    applyFilters("lowStock", searchLowStock, categoryFilterLowStock, renderLowStockProducts);
  } else if (activeTab === "all" && hasActiveAllTabFilters()) {
    applyFilters("all", searchAll, categoryFilterAll, renderAllProducts);
  } else if (activeTab === "publication") {
    renderPublicationTable();
  }
}

window.openPublicationImageUpload = async function (productId, color) {
  runPublicationsTask("image_upload_open", async () => {
    if (!(await ensurePublicationsAuth())) return;
    const canEdit = await ensureProductsEditPermission(
      "Debes estar autenticado para subir imágenes."
    );
    if (!canEdit) return;
    if (!(await assertProductHasTagsForImageUpload(productId))) return;

    const ctx = await resolveUploadVariantContext(productId, color);
    if (!ctx) {
      showMessage("No se encontró una variante activa para ese color.", "err");
      return;
    }
    if (!ctx.category || !ctx.skuBase) {
      showMessage(
        "Faltan categoría o SKU en la variante. Completalos en Productos antes de subir.",
        "err"
      );
      return;
    }

    _pubImageUploadContext = ctx;
    _pubImagePendingFiles = [];
    _pubImageMainIndex = 0;

    const overlay = document.getElementById("pub-image-upload-overlay");
    const subtitle = document.getElementById("pub-image-upload-subtitle");
    const fileInput = document.getElementById("pub-image-file-input");
    const grid = document.getElementById("pub-image-preview-grid");
    const acceptBtn = document.getElementById("pub-image-upload-accept");
    const statusEl = document.getElementById("pub-image-upload-status");

    if (subtitle) {
      subtitle.textContent = `${ctx.productName || "Producto"} · ${ctx.color}`;
    }
    if (fileInput) fileInput.value = "";
    if (grid) {
      grid.innerHTML = "";
      grid.classList.remove("visible");
    }
    if (acceptBtn) acceptBtn.disabled = true;
    if (statusEl) statusEl.textContent = "";

    overlay?.classList.add("active");
    overlay?.setAttribute("aria-hidden", "false");
  });
};

// Función auxiliar para crear una tarjeta de producto
function createProductCard(item) {
  const isSelected = selectedForPublication.some(
    s => String(s.productId) === String(item.productId) && String(s.color ?? "") === String(item.color ?? "")
  );
  const productIdEscaped = String(item.productId).replace(/'/g, "&#39;");
  const colorEscaped = String(item.color).replace(/'/g, "&#39;");
  const productNameEscaped = String(item.productName).replace(/"/g, "&quot;");
  const basePrice = getNumericPrice(item.price);
  const editPriceArg = basePrice !== null ? basePrice : "null";
  
  return `
    <div class="product-color-card ${isSelected ? 'selected' : ''}" data-product-id="${productIdEscaped}" data-color="${colorEscaped}">
      ${renderCardCheckboxes(item.productId, item.color, item)}
      ${renderProductCardMedia(item, productNameEscaped)}
      <div class="product-info">
        <span class="product-color-badge">${colorEscaped}</span>
        <h3>${productNameEscaped}</h3>
        <p><strong>Categoría:</strong> ${item.category || 'N/A'}</p>
        ${formatPriceLineHtml(item)}
        <p><strong>Creado:</strong> ${new Date(item.created_at).toLocaleDateString('es-AR')}</p>
        <div class="sizes-info">Talles: ${formatCardSizesLabel(item)}</div>
        <div class="card-actions">
          ${renderUploadImageButton(item)}
          <button class="btn-small btn-primary" onclick="editVariantPrice('${productIdEscaped}', '${colorEscaped}', ${editPriceArg})">
            ✏️ Editar precio
          </button>
        </div>
      </div>
    </div>
  `;
}

// Renderizar productos recomendados
function renderRecommendedProducts(filtered = null) {
  // Verificar que el contenedor existe - obtenerlo dinámicamente por si acaso
  const container = document.getElementById("recommended-products-container");
  if (!container) {
    console.warn("⚠️ Contenedor recommended-products-container no encontrado");
    return;
  }
  
  const products = filtered || recommendedProducts;
  
  if (products.length === 0) {
    container.innerHTML = '<div class="empty-state">No hay productos recomendados para mostrar</div>';
    return;
  }
  
  container.innerHTML = products.map(item => {
    const isSelected = selectedForPublication.some(
      s => String(s.productId) === String(item.productId) && String(s.color ?? "") === String(item.color ?? "")
    );
    const days = daysSincePublished(item.last_published_at);
    const productIdEscaped = String(item.productId).replace(/'/g, "&#39;");
    const colorEscaped = String(item.color).replace(/'/g, "&#39;");
    const productNameEscaped = String(item.productName).replace(/"/g, "&quot;");
    const basePrice = getNumericPrice(item.price);
    const editPriceArg = basePrice !== null ? basePrice : "null";
    
    return `
      <div class="product-color-card ${isSelected ? 'selected' : ''}" data-product-id="${productIdEscaped}" data-color="${colorEscaped}">
        ${renderCardCheckboxes(item.productId, item.color, item)}
        ${renderProductCardMedia(item, productNameEscaped)}
        <div class="product-info">
          <span class="product-color-badge">${colorEscaped}</span>
          <h3>${productNameEscaped}</h3>
          <p><strong>Categoría:</strong> ${item.category || 'N/A'}</p>
          ${formatPriceLineHtml(item)}
          <p><strong>Última publicación:</strong> Hace ${days} días</p>
          <div class="sizes-info">Talles: ${formatCardSizesLabel(item)}</div>
          <div class="card-actions">
            ${renderUploadImageButton(item)}
            <button class="btn-small btn-primary" onclick="editVariantPrice('${productIdEscaped}', '${colorEscaped}', ${editPriceArg})">
              ✏️ Editar precio
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// Renderizar todos los productos
function renderAllProducts(filtered = null) {
  // Verificar que el contenedor existe - obtenerlo dinámicamente por si acaso
  const container = document.getElementById("all-products-container");
  if (!container) {
    console.warn("⚠️ Contenedor all-products-container no encontrado");
    return;
  }
  
  if (!hasActiveAllTabFilters()) {
    container.innerHTML = '<div class="empty-state" style="text-align: center; padding: 40px; color: #6c757d;"><p style="font-size: 18px; margin-bottom: 12px;">🔍 Buscá o filtrá productos para ver resultados</p><p style="font-size: 14px;">Usá el buscador, una categoría, antigüedad sin publicar o un proveedor para comenzar</p></div>';
    return;
  }
  
  // Si hay búsqueda activa, usar productos filtrados o todos los productos
  const products = filtered !== null ? filtered : allProducts;
  
  if (products.length === 0) {
    container.innerHTML = '<div class="empty-state">No se encontraron productos que coincidan con tu búsqueda</div>';
    return;
  }
  
  container.innerHTML = products.map(item => {
    const isSelected = selectedForPublication.some(
      s => String(s.productId) === String(item.productId) && String(s.color ?? "") === String(item.color ?? "")
    );
    const days = item.last_published_at ? daysSincePublished(item.last_published_at) : null;
    const productIdEscaped = String(item.productId).replace(/'/g, "&#39;");
    const colorEscaped = String(item.color).replace(/'/g, "&#39;");
    const productNameEscaped = String(item.productName).replace(/"/g, "&quot;");
    const basePrice = getNumericPrice(item.price);
    const editPriceArg = basePrice !== null ? basePrice : "null";
    
    let publicationInfo = '';
    if (item.last_published_at) {
      publicationInfo = `<p><strong>Última publicación:</strong> Hace ${days} días</p>`;
    } else {
      publicationInfo = '<p><strong>Estado:</strong> <span style="color:#28a745;">Nunca publicado</span></p>';
    }
    
    return `
      <div class="product-color-card ${isSelected ? 'selected' : ''}" data-product-id="${productIdEscaped}" data-color="${colorEscaped}">
        ${renderCardCheckboxes(item.productId, item.color, item)}
        ${renderProductCardMedia(item, productNameEscaped)}
        <div class="product-info">
          <span class="product-color-badge">${colorEscaped}</span>
          <h3>${productNameEscaped}</h3>
          <p><strong>Categoría:</strong> ${item.category || 'N/A'}</p>
          ${formatPriceLineHtml(item)}
          <p><strong>Creado:</strong> ${new Date(item.created_at).toLocaleDateString('es-AR')}</p>
          ${publicationInfo}
          <div class="sizes-info">Talles: ${formatCardSizesLabel(item)}</div>
          <div class="card-actions">
            ${renderUploadImageButton(item)}
            <button class="btn-small btn-primary" onclick="editVariantPrice('${productIdEscaped}', '${colorEscaped}', ${editPriceArg})">
              ✏️ Editar precio
            </button>
            <button class="btn-small btn-danger" onclick="deleteVariantColor('${productIdEscaped}', '${colorEscaped}')">
              🗑️ Eliminar variante
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// Renderizar productos con poco stock
function renderLowStockProducts(filtered = null) {
  // Verificar que el contenedor existe - obtenerlo dinámicamente por si acaso
  const container = document.getElementById("low-stock-products-container");
  if (!container) {
    console.warn("⚠️ Contenedor low-stock-products-container no encontrado");
    return;
  }
  
  const products = filtered || lowStockProducts;
  
  if (products.length === 0) {
    container.innerHTML = '<div class="empty-state">No hay productos con poco stock para mostrar<br><small style="color:#999;margin-top:8px;display:block;">Los productos deben tener variantes activas con stock <= 10</small></div>';
    return;
  }
  
  container.innerHTML = products.map(item => {
    const isSelected = selectedForPublication.some(
      s => String(s.productId) === String(item.productId) && String(s.color ?? "") === String(item.color ?? "")
    );
    const productIdEscaped = String(item.productId).replace(/'/g, "&#39;");
    const colorEscaped = String(item.color).replace(/'/g, "&#39;");
    const productNameEscaped = String(item.productName).replace(/"/g, "&quot;");
    const basePrice = getNumericPrice(item.price);
    const editPriceArg = basePrice !== null ? basePrice : "null";
    
    // Formatear información de stock
    const stockInfoText = item.stockInfo && item.stockInfo.length > 0
      ? item.stockInfo.map(si => `${si.size}: ${si.stock}`).join(", ")
      : "N/A";
    
    return `
      <div class="product-color-card ${isSelected ? 'selected' : ''}" data-product-id="${productIdEscaped}" data-color="${colorEscaped}">
        ${renderCardCheckboxes(item.productId, item.color, item)}
        ${renderProductCardMedia(item, productNameEscaped)}
        <div class="product-info">
          <span class="product-color-badge">${colorEscaped}</span>
          <h3>${productNameEscaped}</h3>
          <p><strong>Categoría:</strong> ${item.category || 'N/A'}</p>
          ${formatPriceLineHtml(item)}
          <div class="sizes-info">Talles: ${formatCardSizesLabel(item)}</div>
          <div class="sizes-info" style="background:#fff3cd;color:#856404;margin-top:8px;">
            <strong>⚠️ Stock:</strong> ${stockInfoText}
          </div>
          <div class="card-actions">
            ${renderUploadImageButton(item)}
            <button class="btn-small btn-primary" onclick="editVariantPrice('${productIdEscaped}', '${colorEscaped}', ${editPriceArg})">
              ✏️ Editar precio
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// Renderizar tabla de publicación
async function renderPublicationTable(filtered = null) {
  const items = filtered || selectedForPublication;
  const publicationQuery = normalizeSearchText(searchPublication?.value || "");
  const selectedPromoRows = selectedPromotions
    .map((id) => activePromotionsList.find((p) => String(p.id) === String(id)))
    .filter(Boolean);
  
  if (items.length === 0 && selectedPromoRows.length === 0) {
    if (publicationTableBody) publicationTableBody.innerHTML = '<tr><td colspan="7" class="empty-state">No hay productos ni promociones seleccionados</td></tr>';
    updateSelectionCounters();
    return;
  }

  if (items.length === 0 && selectedPromoRows.length > 0) {
    // Solo promociones: armar tabla sin resolver productos
    if (publicationTableBody) {
      publicationTableBody.innerHTML = selectedPromoRows
        .map((promo) => {
          const img = promo.promo_image_url
            ? cloudinaryOptimized(promo.promo_image_url, 80)
            : "";
          const title = String(promo.title || "").replace(/"/g, "&quot;");
          const promoIdEscaped = String(promo.id).replace(/'/g, "&#39;");
          return `
        <tr data-promo-id="${promoIdEscaped}">
          <td>${img ? `<img src="${img}" alt="${title}" loading="lazy" style="width:64px;height:64px;object-fit:cover;border-radius:8px;" />` : '<span style="color:#999;">Sin imagen</span>'}</td>
          <td><strong>${title}</strong><div style="font-size:12px;color:#6c757d;">Promoción</div></td>
          <td>${(promo.products || []).map((p) => p.name).filter(Boolean).join(", ") || "—"}</td>
          <td>${String(promo.priceLabel || "")}</td>
          <td>—</td>
          <td>${promo.promo_image_url ? "1 + fotos de productos" : `${(promo.productImages || []).filter((x) => x.imageUrl).length} imagen(es)`}</td>
          <td>
            <button class="btn-small btn-danger" onclick="togglePromotionSelection('${promoIdEscaped}')">✕ Quitar</button>
          </td>
        </tr>`;
        })
        .join("");
    }
    updateSelectionCounters();
    return;
  }
  
  const allProductsList = getFullProductsList();
  const tableData = items.map(({ productId, color }) => {
    let item = allProductsList.find(
      p => String(p.productId) === String(productId) && String(p.color ?? "") === String(color ?? "")
    );
    
    if (!item) {
      console.warn(`⚠️ Producto ${productId} color ${color} no encontrado en cache`);
      console.warn(`   Total productos en cache: ${allProductsList.length}`);
      console.warn(`   IDs disponibles: ${allProductsList.slice(0, 5).map(p => `${p.productId}-${p.color}`).join(", ")}...`);
      // Intentar cargar el producto desde la base de datos si no está en cache
      return { productId, color, _needsLoad: true };
    }
    return item;
  });
  
  // Filtrar items válidos y cargar los que faltan desde la base de datos
  const validItems = [];
  const itemsToLoad = [];
  
  for (const item of tableData) {
    if (!item) continue;
    if (item._needsLoad) {
      itemsToLoad.push({ productId: item.productId, color: item.color });
    } else {
      validItems.push(item);
    }
  }
  
  // Cargar productos faltantes desde la base de datos
  if (itemsToLoad.length > 0) {
    const loadPromises = itemsToLoad.map(async ({ productId, color }) => {
      try {
        const colorData = await getProductColorData(productId, color);
        if (colorData) {
          // Obtener datos del producto
          const { data: product, error } = await supabase
            .from("products")
            .select("id, name, category, description, created_at, last_published_at, publication_status")
            .eq("id", productId)
            .single();
          
          if (error || !product) {
            console.warn(`⚠️ Error cargando producto ${productId}:`, error);
            return null;
          }
          
          return {
            productId: product.id,
            productName: product.name,
            category: product.category,
            description: product.description || "",
            color,
            created_at: product.created_at,
            last_published_at: resolveColorPublishedAt(product.last_published_at, colorData),
            publication_status: product.publication_status || 'nuevo',
            ...colorData,
          };
        }
      } catch (err) {
        console.warn(`⚠️ Error cargando producto ${productId} color ${color}:`, err);
      }
      return null;
    });
    
    const loadedItems = await Promise.all(loadPromises);
    validItems.push(...loadedItems.filter(Boolean));
  }

  await enrichItemsWithActiveOffers(validItems);
  
  const itemsToRender = publicationQuery
    ? validItems.filter(item => matchesProductSearch(item, publicationQuery))
    : validItems;

  if (publicationTableBody) {
    if (itemsToRender.length === 0) {
      publicationTableBody.innerHTML = '<tr><td colspan="7" class="empty-state">No hay resultados para esa búsqueda en la tabla de publicación</td></tr>';
    } else {
      publicationTableBody.innerHTML = itemsToRender.map(item => {
      const imageUrlsText = item.imageUrls.join(" | ");
      const productIdEscaped = String(item.productId).replace(/'/g, "&#39;");
      const colorEscaped = String(item.color).replace(/'/g, "&#39;");
      const thumbSrc = item.firstImage ? cloudinaryOptimized(item.firstImage, 120) : "";
      const imageUrlEscaped = thumbSrc ? String(thumbSrc).replace(/"/g, "&quot;") : "";
      const productNameEscaped = String(item.productName).replace(/"/g, "&quot;");
      const categoryEscaped = String(item.category || 'N/A').replace(/"/g, "&quot;");
      const basePrice = getNumericPrice(item.price);
      const displayPrice = getEffectiveDisplayPrice(item);
      const formattedPrice = displayPrice !== null ? formatCurrency(displayPrice) : "N/A";
      const editPriceArg = basePrice !== null ? basePrice : "null";
      
      return `
        <tr>
          <td>
            ${item.firstImage ? `<img src="${imageUrlEscaped}" alt="${productNameEscaped}" loading="lazy" onerror="this.style.display='none'">` : '<span style="color:#999;">Sin imagen</span>'}
          </td>
          <td><strong>${productNameEscaped}</strong><br><small>${categoryEscaped}</small></td>
          <td><span class="product-color-badge">${colorEscaped}</span></td>
          <td>
            <strong>${formattedPrice}</strong>
            <div class="card-actions" style="margin-top:8px;">
              <button class="btn-small btn-primary" onclick="editVariantPrice('${productIdEscaped}', '${colorEscaped}', ${editPriceArg})">
                ✏️ Editar precio
              </button>
            </div>
          </td>
          <td><code style="background:#e9ecef;padding:4px 8px;border-radius:4px;">${formatSizes(item.sizes)}</code></td>
          <td>
            <div class="image-urls" title="${imageUrlsText.replace(/"/g, "&quot;")}">
              ${item.imageUrls.length} imagen(es)
              <button class="btn-small btn-secondary" onclick="copyImageUrls('${productIdEscaped}', '${colorEscaped}')" style="margin-left:8px;">
                📋 Copiar URLs
              </button>
            </div>
          </td>
          <td>
            <div class="action-buttons">
              <button class="btn-small btn-secondary" onclick="copySizes('${productIdEscaped}', '${colorEscaped}')">
                📋 Copiar talles
              </button>
              <button class="btn-small btn-danger" onclick="removeFromPublication('${productIdEscaped}', '${colorEscaped}')">
                ✕ Quitar
              </button>
            </div>
          </td>
        </tr>
      `;
      }).join('');
    }

    // Promociones seleccionadas al final de la tabla (para Copiar a Sheet)
    if (selectedPromoRows.length > 0) {
      publicationTableBody.innerHTML += selectedPromoRows
        .map((promo) => {
          const img = promo.promo_image_url
            ? cloudinaryOptimized(promo.promo_image_url, 80)
            : "";
          const title = String(promo.title || "").replace(/"/g, "&quot;");
          const promoIdEscaped = String(promo.id).replace(/'/g, "&#39;");
          return `
        <tr data-promo-id="${promoIdEscaped}">
          <td>${img ? `<img src="${img}" alt="${title}" loading="lazy" style="width:64px;height:64px;object-fit:cover;border-radius:8px;" />` : '<span style="color:#999;">Sin imagen</span>'}</td>
          <td><strong>${title}</strong><div style="font-size:12px;color:#6c757d;">Promoción</div></td>
          <td>${(promo.products || []).map((p) => p.name).filter(Boolean).join(", ") || "—"}</td>
          <td>${String(promo.priceLabel || "")}</td>
          <td>—</td>
          <td>${promo.promo_image_url ? "1 + fotos de productos" : `${(promo.productImages || []).filter((x) => x.imageUrl).length} imagen(es)`}</td>
          <td>
            <button class="btn-small btn-danger" onclick="togglePromotionSelection('${promoIdEscaped}')">✕ Quitar</button>
          </td>
        </tr>`;
        })
        .join("");
    }
  }
  
  updateSelectionCounters();
}

// Toggle agregar/quitar de publicación
window.togglePublication = function(productId, color) {
  const pid = String(productId);
  const col = String(color ?? "");
  const index = selectedForPublication.findIndex(
    s => String(s.productId) === pid && String(s.color ?? "") === col
  );
  
  if (index >= 0) {
    selectedForPublication.splice(index, 1);
    removeOfferSelection(pid, col);
    syncNuevosIngresosHighlightForProduct(pid);
  } else {
    selectedForPublication.push({ productId: pid, color: col });
  }

  // Solo esta tarjeta: no re-buscar ni re-renderizar las grillas (eso vaciaba la lista).
  refreshProductCardSelectionUI(pid, col);
  
  // Renderizar tabla de publicación (async, no bloquear)
  renderPublicationTable().catch(err => {
    console.error("Error renderizando tabla de publicación:", err);
  });
  
  // Guardar en localStorage
  saveToLocalStorage();
};

window.toggleOffer = function(productId, color) {
  const pid = String(productId);
  const col = String(color ?? "");
  const dbOffer = hasActiveDbOffer(pid, col);

  // Oferta activa en DB: solo lectura acá (se gestiona en Productos).
  // Si el usuario intenta destildar, reponer el check.
  if (dbOffer) {
    const card = document.querySelector(
      `.product-color-card[data-product-id="${CSS.escape(pid)}"][data-color="${CSS.escape(col)}"]`
    );
    const input = card?.querySelector('.checkbox-wrapper--offer input[type="checkbox"]');
    if (input) input.checked = true;
    return;
  }

  if (!isPublicationSelected(pid, col)) return;

  const index = selectedForOffer.findIndex(
    s => String(s.productId) === pid && String(s.color ?? "") === col
  );

  if (index >= 0) {
    selectedForOffer.splice(index, 1);
  } else {
    selectedForOffer.push({ productId: pid, color: col });
  }

  // No refrescar pestañas: el checkbox ya cambió en el DOM; refreshAllTabsRespectingFilter
  // re-renderizaba las 4 grillas y podía lanzar búsqueda Supabase en "Todo" (muy lento).
  saveToLocalStorage();
};

window.toggleNuevosIngresosHighlight = function(productId) {
  const pid = String(productId);
  const hasPub = selectedForPublication.some(s => String(s.productId) === pid);
  if (!hasPub) return;

  const index = selectedForNuevosIngresosHighlight.findIndex(id => String(id) === pid);
  if (index >= 0) {
    selectedForNuevosIngresosHighlight.splice(index, 1);
  } else {
    selectedForNuevosIngresosHighlight.push(pid);
  }
  saveToLocalStorage();
};

// Remover de publicación
window.removeFromPublication = function(productId, color) {
  const pid = String(productId);
  const col = String(color ?? "");
  const index = selectedForPublication.findIndex(
    s => String(s.productId) === pid && String(s.color ?? "") === col
  );
  
  if (index >= 0) {
    selectedForPublication.splice(index, 1);
    removeOfferSelection(pid, col);
    syncNuevosIngresosHighlightForProduct(pid);
    refreshProductCardSelectionUI(pid, col);
    
    // Renderizar tabla de publicación (async, no bloquear)
    renderPublicationTable().catch(err => {
      console.error("Error renderizando tabla de publicación:", err);
    });
    
    saveToLocalStorage();
  }
};

// Copiar talles al portapapeles
window.copySizes = async function(productId, color) {
  const allProductsList = getFullProductsList();
  const item = allProductsList.find(
    p => String(p.productId) === String(productId) && String(p.color ?? "") === String(color ?? "")
  );
  
  if (item && item.sizes.length > 0) {
    const sizesText = formatSizes(item.sizes);
    await navigator.clipboard.writeText(sizesText);
    showMessage(`✅ Talles copiados: ${sizesText}`, "ok");
  }
};

// Copiar URLs de imágenes al portapapeles
window.copyImageUrls = async function(productId, color) {
  const allProductsList = getFullProductsList();
  const item = allProductsList.find(
    p => String(p.productId) === String(productId) && String(p.color ?? "") === String(color ?? "")
  );
  
  if (item && item.imageUrls.length > 0) {
    const urlsText = item.imageUrls.join("\n");
    await navigator.clipboard.writeText(urlsText);
    showMessage(`✅ ${item.imageUrls.length} URL(s) de imagen(es) copiada(s)`, "ok");
  }
};

async function refreshAllProductLists() {
  await loadNewProducts(true);
  await loadRecommendedProducts(true);
  await loadLowStockProducts(true);
  await loadAllProducts(true);
  populateCategoryFilters(); // Actualizar filtros de categorías después de cargar productos
  renderPublicationTable();
}

window.editVariantPrice = async function(productId, color, currentPrice = null) {
  const currentValue = Number.isFinite(currentPrice) ? currentPrice : "";
  const promptLabel = currentValue !== "" ? currentValue : "";
  const input = prompt(`Ingresá el nuevo precio para la variante "${color}"`, promptLabel);
  if (input === null) return;
  const trimmed = input.trim();
  if (!trimmed) {
    showMessage("Ingresá un precio válido.", "err");
    return;
  }
  const normalized = trimmed.replace(/\s/g, "").replace(/\./g, "").replace(/,/g, ".");
  const newPrice = Number(normalized);
  if (!Number.isFinite(newPrice) || newPrice <= 0) {
    showMessage("El precio debe ser un número positivo.", "err");
    return;
  }
  try {
    const { error } = await supabase
      .from("product_variants")
      .update({ price: newPrice })
      .eq("product_id", productId)
      .eq("color", color)
      .eq("active", true);
    if (error) throw error;
    showMessage(`✅ Precio actualizado a ${formatCurrency(newPrice)}`, "ok");
    await refreshAllProductLists();
  } catch (error) {
    showMessage(`❌ Error actualizando precio: ${error.message}`, "err");
  }
};

window.deleteVariantColor = async function(productId, color) {
  if (!confirm(`¿Seguro que querés eliminar la variante "${color}"? Esta acción no se puede deshacer.`)) {
    return;
  }
  try {
    const { data: variants, error } = await supabase
      .from("product_variants")
      .select("id")
      .eq("product_id", productId)
      .eq("color", color)
      .eq("active", true);
    if (error) throw error;
    if (!variants || variants.length === 0) {
      showMessage("No se encontraron variantes activas para ese color.", "err");
      return;
    }
    const variantIds = variants.map(v => v.id);
    if (variantIds.length === 0) {
      showMessage("No se encontraron variantes para eliminar.", "err");
      return;
    }
    // Eliminar imágenes asociadas primero (si existen)
    const { error: deleteImagesError } = await supabase
      .from("variant_images")
      .delete()
      .in("variant_id", variantIds);
    if (deleteImagesError) throw deleteImagesError;
    const { error: deleteError } = await supabase
      .from("product_variants")
      .delete()
      .in("id", variantIds);
    if (deleteError) throw deleteError;
    const prevLength = selectedForPublication.length;
    selectedForPublication = selectedForPublication.filter(
      row =>
        !(
          String(row.productId) === String(productId) &&
          String(row.color ?? "") === String(color ?? "")
        )
    );
    removeOfferSelection(productId, color);
    if (prevLength !== selectedForPublication.length) {
      saveToLocalStorage();
    }
    await refreshAllProductLists();
    showMessage(`✅ Variante "${color}" eliminada correctamente.`, "ok");
  } catch (error) {
    console.error("Error eliminando variante:", error);
    showMessage(`❌ Error eliminando variante: ${error.message}`, "err");
  }
};

const PUBLICATION_EXPORT_HEADERS = [
  "Facebook",
  "Instagram",
  "Oferta",
  "Producto",
  "Color",
  "Talles Disponibles",
  "Precio",
  "Descripción",
  ...Array.from({ length: 12 }, (_, i) => `URLs ${i + 1}`),
  "URL WEB",
];

/** Catálogo público NJ (promos 2x viven en /ofertas/promo/:id). */
const FYL_PUBLIC_WEB_ORIGIN = "https://www.fylmoda.com.ar";

function formatPromoTitle(promo) {
  if (!promo) return "Promoción";
  if (promo.promo_type === "2x1") return "2x1";
  if (promo.promo_type === "2xMonto" && promo.fixed_amount != null) {
    const amount = Number(promo.fixed_amount);
    if (Number.isFinite(amount)) {
      return `2x ${Math.round(amount)}`;
    }
  }
  return "Promoción";
}

function formatPromoPriceLabel(promo) {
  if (!promo) return "";
  if (promo.promo_type === "2x1") return "2x1";
  if (promo.promo_type === "2xMonto" && promo.fixed_amount != null) {
    const amount = Number(promo.fixed_amount);
    if (Number.isFinite(amount)) return `2x${Math.round(amount)}`;
  }
  return "";
}

function promoDaysRemaining(endDate) {
  if (!endDate) return null;
  const end = new Date(`${String(endDate).slice(0, 10)}T23:59:59`);
  if (Number.isNaN(end.getTime())) return null;
  const ms = end.getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / (1000 * 60 * 60 * 24)));
}

function isPromotionSelected(promoId) {
  return selectedPromotions.some((id) => String(id) === String(promoId));
}

function buildPromoPublicUrl(promoId) {
  if (!promoId) return "";
  return `${FYL_PUBLIC_WEB_ORIGIN}/ofertas/promo/${encodeURIComponent(String(promoId))}`;
}

function updateSelectionCounters() {
  const productCount = selectedForPublication.length;
  const promoCount = selectedPromotions.length;
  const total = productCount + promoCount;
  if (selectedCount) selectedCount.textContent = String(total);
  if (publicationCount) publicationCount.textContent = String(total);
  if (promotionsCountBadge) promotionsCountBadge.textContent = String(promoCount);
  if (copyToSheetBtn) copyToSheetBtn.disabled = total === 0;
  if (publishBtn) publishBtn.disabled = productCount === 0;
  if (updateBtn) updateBtn.disabled = productCount === 0;
}

async function getFirstImageUrlForProduct(productId) {
  const { data: variants, error } = await supabase
    .from("product_variants")
    .select("id")
    .eq("product_id", productId)
    .eq("active", true)
    .limit(30);
  if (error || !variants?.length) return null;
  const fields = await fetchVariantImageUrls(variants.map((v) => v.id));
  return fields.firstImage || null;
}

/**
 * Carga promociones vigentes (status active + fechas) con productos e imagen.
 */
async function loadActivePromotions() {
  const container = document.getElementById("promotions-container");
  showLoadingIndicator("promotions");
  try {
    const today = todayISODateLocal();
    const { data: promos, error } = await supabase
      .from("promotions")
      .select("id, promo_type, fixed_amount, start_date, end_date, status, promo_image_url, updated_at")
      .eq("status", "active")
      .lte("start_date", today)
      .gte("end_date", today)
      .order("end_date", { ascending: true });

    if (error) throw error;

    const list = [];
    for (const promo of promos || []) {
      const { data: items, error: itemsError } = await supabase
        .from("promotion_items")
        .select("product_id, variant_id")
        .eq("promotion_id", promo.id);
      if (itemsError) {
        console.warn("[publications] promotion_items:", itemsError.message);
      }

      const productIds = new Set();
      const variantIds = [];
      for (const item of items || []) {
        if (item.product_id) productIds.add(String(item.product_id));
        if (item.variant_id) variantIds.push(String(item.variant_id));
      }
      if (variantIds.length > 0) {
        const { data: variants } = await supabase
          .from("product_variants")
          .select("id, product_id")
          .in("id", variantIds);
        for (const v of variants || []) {
          if (v.product_id) productIds.add(String(v.product_id));
        }
      }

      const ids = [...productIds];
      let products = [];
      if (ids.length > 0) {
        const { data: productRows } = await supabase
          .from("products")
          .select("id, name")
          .in("id", ids)
          .order("name");
        products = (productRows || []).map((p) => ({
          id: String(p.id),
          name: String(p.name || "").trim() || "Sin nombre",
        }));
      }

      // Una imagen por producto (para el Sheet); en paralelo acotado
      const productImages = [];
      const chunkSize = 6;
      for (let i = 0; i < products.length; i += chunkSize) {
        const chunk = products.slice(i, i + chunkSize);
        const urls = await Promise.all(chunk.map((p) => getFirstImageUrlForProduct(p.id)));
        chunk.forEach((p, idx) => {
          productImages.push({ productId: p.id, name: p.name, imageUrl: urls[idx] || null });
        });
      }

      list.push({
        id: String(promo.id),
        promo_type: promo.promo_type,
        fixed_amount: promo.fixed_amount,
        start_date: promo.start_date,
        end_date: promo.end_date,
        promo_image_url: String(promo.promo_image_url || "").trim() || null,
        title: formatPromoTitle(promo),
        priceLabel: formatPromoPriceLabel(promo),
        daysLeft: promoDaysRemaining(promo.end_date),
        products,
        productImages,
      });
    }

    activePromotionsList = list;
    renderPromotions();
  } catch (err) {
    console.error("❌ Error cargando promociones:", err);
    activePromotionsList = [];
    if (container) {
      container.innerHTML = `<div class="empty-state">Error al cargar promociones: ${err.message || "desconocido"}</div>`;
    }
    showMessage(`Error cargando promociones: ${err.message || "desconocido"}`, "err");
  } finally {
    hideLoadingIndicator("promotions");
  }
}

function renderPromotions(filtered = null) {
  const container = document.getElementById("promotions-container");
  if (!container) return;

  const query = normalizeSearchText(searchPromotions?.value || "");
  let list = filtered || activePromotionsList;
  if (query) {
    list = list.filter((promo) => {
      const title = normalizeSearchText(promo.title);
      const price = normalizeSearchText(promo.priceLabel);
      const names = normalizeSearchText((promo.products || []).map((p) => p.name).join(" "));
      return title.includes(query) || price.includes(query) || names.includes(query);
    });
  }

  if (promotionsCountBadge) {
    promotionsCountBadge.textContent = String(selectedPromotions.length);
  }

  if (list.length === 0) {
    container.innerHTML = '<div class="empty-state">No hay promociones activas para mostrar</div>';
    return;
  }

  container.innerHTML = list
    .map((promo) => {
      const selected = isPromotionSelected(promo.id);
      const img = promo.promo_image_url
        ? cloudinaryOptimized(promo.promo_image_url, 400)
        : null;
      const media = img
        ? `<div class="product-image"><img src="${img}" alt="${String(promo.title).replace(/"/g, "&quot;")}" loading="lazy" /></div>`
        : '<div class="product-image product-image--placeholder">Sin imagen</div>';
      const daysText =
        promo.daysLeft == null
          ? ""
          : promo.daysLeft === 0
            ? "Vence hoy"
            : `Quedan ${promo.daysLeft} día${promo.daysLeft === 1 ? "" : "s"}`;
      const productNames = (promo.products || []).map((p) => p.name).filter(Boolean);
      const namesPreview =
        productNames.length === 0
          ? "Sin productos"
          : productNames.slice(0, 8).join(", ") + (productNames.length > 8 ? "…" : "");
      const promoIdEscaped = String(promo.id).replace(/'/g, "&#39;");

      return `
      <div class="product-color-card ${selected ? "selected" : ""}" data-promo-id="${promoIdEscaped}">
        <div class="card-checkboxes">
          <div class="checkbox-wrapper" title="Agregar promoción a Copiar para Sheet">
            <input type="checkbox" ${selected ? "checked" : ""}
                   onchange="togglePromotionSelection('${promoIdEscaped}')" />
          </div>
        </div>
        ${media}
        <div class="product-info">
          <span class="product-color-badge">Promo</span>
          <h3>${String(promo.title).replace(/</g, "&lt;")}</h3>
          <p><strong>Precio:</strong> ${String(promo.priceLabel || promo.title).replace(/</g, "&lt;")}</p>
          <p><strong>Vigencia:</strong> ${promo.start_date || "?"} → ${promo.end_date || "?"}${daysText ? ` · ${daysText}` : ""}</p>
          <p><strong>Productos (${productNames.length}):</strong> ${String(namesPreview).replace(/</g, "&lt;")}</p>
        </div>
      </div>`;
    })
    .join("");
}

window.togglePromotionSelection = function (promoId) {
  const id = String(promoId);
  const index = selectedPromotions.findIndex((x) => String(x) === id);
  if (index >= 0) {
    selectedPromotions.splice(index, 1);
  } else {
    selectedPromotions.push(id);
  }

  const card = document.querySelector(`.product-color-card[data-promo-id="${CSS.escape(id)}"]`);
  if (card) {
    const selected = isPromotionSelected(id);
    card.classList.toggle("selected", selected);
    const input = card.querySelector('input[type="checkbox"]');
    if (input) input.checked = selected;
  }

  saveToLocalStorage();
  updateSelectionCounters();
  renderPublicationTable().catch((err) => {
    console.error("Error renderizando tabla de publicación:", err);
  });
};

/** Filas de Sheet para promociones seleccionadas. */
async function buildPromoExportRows(promoIds = selectedPromotions) {
  const ids = [...new Set((promoIds || []).map((id) => String(id)).filter(Boolean))];
  if (ids.length === 0) {
    return { headers: PUBLICATION_EXPORT_HEADERS, rows: [], rowArrays: [] };
  }

  // Asegurar datos frescos si la pestaña aún no se abrió
  const missing = ids.filter((id) => !activePromotionsList.some((p) => String(p.id) === id));
  if (missing.length > 0 || activePromotionsList.length === 0) {
    await loadActivePromotions();
  }

  const rowArrays = [];
  const rows = [];

  for (const id of ids) {
    const promo = activePromotionsList.find((p) => String(p.id) === id);
    if (!promo) continue;

    const productNames = (promo.products || []).map((p) => p.name).filter(Boolean);
    const imageUrls = [];
    if (promo.promo_image_url) imageUrls.push(promo.promo_image_url);
    for (const entry of promo.productImages || []) {
      if (entry.imageUrl && !imageUrls.includes(entry.imageUrl)) {
        imageUrls.push(entry.imageUrl);
      }
      if (imageUrls.length >= 12) break;
    }

    const rowArray = [
      "no", // Facebook
      "no", // Instagram
      "si", // Oferta
      promo.title || formatPromoTitle(promo),
      productNames.join(", "), // "numeración"/listado de productos en columna Color
      "", // Talles vacío
      promo.priceLabel || formatPromoPriceLabel(promo),
      "", // Descripción vacía
      ...Array.from({ length: 12 }, (_, i) => imageUrls[i] || ""),
      buildPromoPublicUrl(promo.id),
    ];

    rowArrays.push(rowArray);
    rows.push(
      PUBLICATION_EXPORT_HEADERS.reduce(
        (obj, header, index) => {
          obj[header] = rowArray[index] ?? "";
          return obj;
        },
        { promotion_id: promo.id, is_promotion: true }
      )
    );
  }

  return { headers: PUBLICATION_EXPORT_HEADERS, rows, rowArrays };
}

function isLocalAdminHost() {
  if (typeof window === "undefined") return false;
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "";
}

async function resolveOrderedPublicationItems(selection) {
  const allProductsList = getFullProductsList();
  const orderedItems = [];
  const itemsToLoad = [];

  for (const { productId, color } of selection) {
    const found = allProductsList.find(
      p => String(p.productId) === String(productId) && String(p.color ?? "") === String(color ?? "")
    );
    if (found) {
      orderedItems.push(found);
    } else {
      itemsToLoad.push({ productId, color });
    }
  }

  if (itemsToLoad.length > 0) {
    const loadPromises = itemsToLoad.map(async ({ productId, color }) => {
      try {
        const colorData = await getProductColorData(productId, color);
        const { data: product, error } = await supabase
          .from("products")
          .select("id, name, category, description, created_at, last_published_at, publication_status")
          .eq("id", productId)
          .single();

        if (error || !product) {
          console.warn(`⚠️ Error cargando producto ${productId}:`, error);
          return null;
        }

        if (!colorData) {
          return {
            productId: product.id,
            productName: product.name,
            category: product.category,
            description: product.description || "",
            color,
            created_at: product.created_at,
            last_published_at: product.last_published_at,
            publication_status: product.publication_status || "nuevo",
            sizes: [],
            imageUrls: [],
            firstImage: null,
            price: null,
            hasStock: false,
          };
        }

        return {
          productId: product.id,
          productName: product.name,
          category: product.category,
          description: product.description || "",
          color,
          created_at: product.created_at,
          last_published_at: resolveColorPublishedAt(product.last_published_at, colorData),
          publication_status: product.publication_status || "nuevo",
          ...colorData,
        };
      } catch (err) {
        console.warn(`⚠️ Error cargando producto ${productId} color ${color}:`, err);
        return null;
      }
    });

    orderedItems.push(...(await Promise.all(loadPromises)).filter(Boolean));
  }

  await enrichItemsWithActiveOffers(orderedItems);
  return orderedItems;
}

/** Filas agrupadas por producto (mismo formato que Google Sheets / workflow n8n). */
async function buildPublicationExportRows(selection, offerSelection = selectedForOffer) {
  const orderedItems = await resolveOrderedPublicationItems(selection);
  if (orderedItems.length === 0) {
    return { headers: PUBLICATION_EXPORT_HEADERS, rows: [], rowArrays: [] };
  }

  const byProduct = new Map();
  for (const item of orderedItems) {
    const id = item.productId;
    if (!byProduct.has(id)) byProduct.set(id, []);
    const list = byProduct.get(id);
    if (!list.some(entry => String(entry.color ?? "") === String(item.color ?? ""))) {
      list.push(item);
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const productColorPairs = [...byProduct].flatMap(([, its]) =>
    its.map(i => ({ product_id: i.productId, color: i.color }))
  );
  const inOfferSet = new Set();
  if (productColorPairs.length > 0) {
    const { data: offers } = await supabase
      .from("color_price_offers")
      .select("product_id, color")
      .in("product_id", [...new Set(productColorPairs.map(p => p.product_id))])
      .eq("status", "active")
      .lte("start_date", today)
      .gte("end_date", today);
    if (offers?.length) {
      offers.forEach(o => inOfferSet.add(`${o.product_id}|${(o.color || "").trim()}`));
    }
  }

  const rowArrays = [];
  const rows = [];
  const manualOfferKeys = buildManualOfferKeySet(selection, offerSelection);

  for (const [, items] of byProduct) {
    const first = items[0];
    const isNew = first.publication_status === "nuevo" || !first.last_published_at;
    // Precio efectivo: oferta activa (DB o item) si existe
    const offerItem = items.find(
      (i) =>
        i.offerActive ||
        inOfferSet.has(`${i.productId}|${(i.color || "").trim()}`) ||
        hasActiveDbOffer(i.productId, i.color)
    );
    const numericPrice = offerItem
      ? getEffectiveDisplayPrice(offerItem) ?? getNumericPrice(first.price)
      : getNumericPrice(first.price);
    const priceValue = numericPrice !== null ? formatCurrency(numericPrice) : "";
    const hasManualOffer = items.some(i =>
      manualOfferKeys.has(publicationSelectionKey(i.productId, i.color))
    );
    let facebookValue;
    let instagramValue;
    let ofertaValue;
    if (hasManualOffer) {
      facebookValue = "no";
      instagramValue = "no";
      ofertaValue = "si";
    } else {
      const hasDbOffer = items.some(i => inOfferSet.has(`${i.productId}|${(i.color || "").trim()}`));
      facebookValue = hasDbOffer ? "no" : "si";
      instagramValue = isNew ? "si" : "no";
      ofertaValue = hasDbOffer ? "si" : "no";
    }
    const colorsCell = items.map(i => i.color || "").filter(Boolean).join(", ");

    const allSizes = new Set();
    items.forEach(i => {
      (i.sizes || []).forEach(s => allSizes.add(String(s)));
    });
    const tallesCell = formatSizes(normalizeUniqueSortedSizes([...allSizes]));
    const descriptionCell = (first.description || "").trim();

    const allUrls = [];
    for (const item of items) {
      if (item?.imageUrls && Array.isArray(item.imageUrls)) {
        for (const url of item.imageUrls) {
          if (url && !allUrls.includes(url)) allUrls.push(url);
        }
      }
    }

    const rowArray = [
      facebookValue,
      instagramValue,
      ofertaValue,
      first.productName || "",
      colorsCell,
      tallesCell,
      priceValue,
      descriptionCell,
      ...Array.from({ length: 12 }, (_, i) => allUrls[i] || ""),
      buildFylCatalogPdpUrlFromPublicationItem(first),
    ];

    rowArrays.push(rowArray);
    rows.push(
      PUBLICATION_EXPORT_HEADERS.reduce((obj, header, index) => {
        obj[header] = rowArray[index] ?? "";
        return obj;
      }, {
        product_id: first.productId,
        colors_selected: items.map(i => i.color || "").filter(Boolean),
      })
    );
  }

  return { headers: PUBLICATION_EXPORT_HEADERS, rows, rowArrays };
}

/** Proxy vía Edge Function (evita CORS del navegador hacia automation.fylmoda.com.ar). */
async function notifyN8nPublishWebhook({ publishedAt, selection, rows }) {
  if (!rows?.length) return { ok: false, skipped: true, reason: "empty_rows" };

  const body = {
    source: "admin_publications",
    published_at: publishedAt,
    selection_count: selection.length,
    variant_count: selection.length,
    items: rows,
    webhook_mode: isLocalAdminHost() ? "test" : "production",
  };

  const { data, error } = await supabase.functions.invoke("n8n-publish", { body });

  if (error) {
    const hint =
      /not found|404|Function/i.test(error.message || "")
        ? " Desplegá la Edge Function n8n-publish en Supabase."
        : "";
    throw new Error(`${error.message || "Error invocando n8n-publish"}${hint}`);
  }

  if (data?.error) {
    throw new Error(String(data.error));
  }

  if (data?.ok === false) {
    throw new Error(data.error || "n8n rechazó el webhook");
  }

  return { ok: true, status: data?.n8n_status ?? 200 };
}

// Copiar productos + promociones seleccionados en formato TSV para Google Sheets
async function copyToSheet() {
  if (selectedForPublication.length === 0 && selectedPromotions.length === 0) {
    showMessage("No hay productos ni promociones seleccionados para copiar", "err");
    return;
  }

  try {
    if (copyToSheetBtn) {
      copyToSheetBtn.disabled = true;
      copyToSheetBtn.innerHTML = '<span>⏳</span><span>Copiando...</span>';
    }

    const productExport =
      selectedForPublication.length > 0
        ? await buildPublicationExportRows(selectedForPublication)
        : { headers: PUBLICATION_EXPORT_HEADERS, rowArrays: [] };
    const promoExport =
      selectedPromotions.length > 0
        ? await buildPromoExportRows(selectedPromotions)
        : { headers: PUBLICATION_EXPORT_HEADERS, rowArrays: [] };

    const rowArrays = [...(productExport.rowArrays || []), ...(promoExport.rowArrays || [])];
    const headers = PUBLICATION_EXPORT_HEADERS;
    if (rowArrays.length === 0) {
      showMessage("No se pudieron cargar los datos seleccionados", "err");
      return;
    }

    const tsvContent = [headers, ...rowArrays]
      .map(row => row.map(cell => String(cell).replace(/\t/g, " ").replace(/\n/g, " ").replace(/\r/g, "")).join("\t"))
      .join("\n");

    await navigator.clipboard.writeText(tsvContent);
    const promoN = (promoExport.rowArrays || []).length;
    const productN = (productExport.rowArrays || []).length;
    showMessage(
      `✅ ${rowArrays.length} fila(s) copiada(s) para Sheet` +
        `${productN ? ` · ${productN} producto(s)` : ""}` +
        `${promoN ? ` · ${promoN} promoción(es)` : ""}. Pegá en Google Sheets.`,
      "ok"
    );
  } catch (error) {
    console.error("Error copiando a Sheet:", error);
    showMessage(`❌ Error al copiar: ${error.message}`, "err");
  } finally {
    if (copyToSheetBtn) {
      copyToSheetBtn.disabled = selectedForPublication.length === 0 && selectedPromotions.length === 0;
      copyToSheetBtn.innerHTML = '<span>📋</span><span>Copiar para Sheet</span>';
    }
  }
}

function parseRefreshSnapshotRpcPayload(data) {
  if (data != null && typeof data === "object" && "row_count" in data) {
    return { row_count: data.row_count };
  }
  if (typeof data === "string") {
    try {
      const o = JSON.parse(data);
      if (o && typeof o.row_count === "number") return { row_count: o.row_count };
    } catch (_) {}
  }
  return { row_count: null };
}

/** Misma RPC que Acciones rápidas → Actualizar catálogo público. */
async function refreshCatalogPublicSnapshot() {
  const { data, error } = await supabase.rpc("rpc_refresh_catalog_public_snapshot");
  if (error) throw error;
  return parseRefreshSnapshotRpcPayload(data);
}

// Publicar o actualizar productos seleccionados (notifyWebhook=false omite n8n)
async function publishSelected({ notifyWebhook = true } = {}) {
  const isUpdateOnly = !notifyWebhook;
  if (selectedForPublication.length === 0) {
    showMessage(
      isUpdateOnly
        ? "No hay productos seleccionados para actualizar"
        : "No hay productos seleccionados para publicar",
      "err"
    );
    return;
  }
  
  // Obtener productIds únicos (puede haber varios colores del mismo producto)
  const uniqueProductIds = [...new Set(selectedForPublication.map(s => s.productId))];
  const selectedColorKeys = new Set(selectedForPublication.map(s => `${s.productId}|${s.color}`));
  const selectionSnapshot = [...selectedForPublication];
  const offerSnapshot = [...selectedForOffer];
  const rehighlightSnapshot = [...selectedForNuevosIngresosHighlight];
  
  try {
    const DEBUG_PUBLICATION_EVENTS = true;
    const logPrefix = "[publication-events][debug]";

    if (DEBUG_PUBLICATION_EVENTS) {
      console.group(`${logPrefix} publishSelected`);
      console.log(`${logPrefix} selectedForPublication.count=`, selectedForPublication.length);
      console.log(`${logPrefix} selectedForPublication.sample=`, selectedForPublication[0] || null);
    }

    if (publishBtn) {
      publishBtn.disabled = true;
      publishBtn.innerHTML = isUpdateOnly
        ? '<span>🔄</span><span>Actualizar</span>'
        : '<span>⏳</span><span>Publicando...</span>';
    }
    if (updateBtn) {
      updateBtn.disabled = true;
      updateBtn.innerHTML = isUpdateOnly
        ? '<span>⏳</span><span>Actualizando...</span>'
        : '<span>🔄</span><span>Actualizar</span>';
    }

    const nowIso = new Date().toISOString();
    const publicationChannel = "admin_publications";

    const { data: prePublishProducts, error: prePublishErr } = await supabase
      .from("products")
      .select("id, last_published_at")
      .in("id", uniqueProductIds);
    if (prePublishErr) throw prePublishErr;
    const wasPublishedBefore = new Set(
      (prePublishProducts || [])
        .filter(p => p.last_published_at)
        .map(p => String(p.id))
    );

    // Payload n8n antes de mutar BD (solo si se va a notificar webhook).
    let n8nExportRows = [];
    if (notifyWebhook) {
      try {
        const exportData = await buildPublicationExportRows(selectionSnapshot, offerSnapshot);
        n8nExportRows = exportData.rows;
      } catch (exportErr) {
        console.warn("[publications] buildPublicationExportRows:", exportErr);
      }
    }

    if (DEBUG_PUBLICATION_EVENTS) {
      const [{ data: authData, error: authError }, { data: adminData, error: adminError }] = await Promise.all([
        supabase.auth.getUser(),
        supabase.rpc("is_admin"),
      ]);
      console.log(`${logPrefix} auth.user.id=`, authData?.user?.id || null);
      console.log(`${logPrefix} auth.getUser.error=`, authError || null);
      console.log(`${logPrefix} rpc.is_admin.data=`, adminData);
      console.log(`${logPrefix} rpc.is_admin.error=`, adminError || null);
    }

    // Resolver variantes activas seleccionadas (por productId + color)
    // para registrar un evento histórico por variante.
    const variantRowsNested = await Promise.all(
      selectedForPublication.map(async ({ productId, color }) => {
        const { data, error } = await supabase
          .from("product_variants")
          .select("id, product_id, price")
          .eq("product_id", productId)
          .eq("color", color)
          .eq("active", true);
        if (error) throw error;
        return data || [];
      })
    );
    const selectedVariantRows = variantRowsNested.flat();

    if (DEBUG_PUBLICATION_EVENTS) {
      console.log(`${logPrefix} selectedVariantRows.count=`, selectedVariantRows.length);
      console.log(`${logPrefix} selectedVariantRows.sample=`, selectedVariantRows[0] || null);
    }

    // Actualizar variantes por color seleccionado para mantener fecha por variante/color
    const updateVariantPromises = selectedForPublication.map(({ productId, color }) =>
      supabase
        .from("product_variants")
        .update({ last_published_at: nowIso })
        .eq("product_id", productId)
        .eq("color", color)
        .eq("active", true)
    );
    const variantResults = await Promise.all(updateVariantPromises);
    const variantError = variantResults.find(result => result.error)?.error;
    if (variantError) throw variantError;

    // Actualizar productos para mantener compatibilidad con filtros actuales
    const { error } = await supabase
      .from("products")
      .update({
        last_published_at: nowIso,
        publication_status: 'ya_publicado'
      })
      .in("id", uniqueProductIds);
    
    if (error) throw error;

    const rehighlightProductIds = [...new Set(
      rehighlightSnapshot.map(id => String(id))
    )].filter(pid => {
      const inSelection = uniqueProductIds.some(id => String(id) === pid);
      return inSelection && wasPublishedBefore.has(pid);
    });

    if (rehighlightProductIds.length > 0) {
      const { error: rehighlightErr } = await supabase
        .from("products")
        .update({ nuevos_ingresos_highlight_at: nowIso })
        .in("id", rehighlightProductIds);
      if (rehighlightErr) {
        console.warn("⚠️ No se pudo marcar reingreso en Nuevos ingresos:", rehighlightErr);
        showMessage(
          `⚠️ Publicación OK, pero no se pudo destacar en Nuevos ingresos: ${rehighlightErr.message}`,
          "err"
        );
      }
    }

    // FASE 2: historial real de publicaciones (no reemplaza comportamiento actual).
    // Si publication_events todavía no existe en algún entorno, no bloquear publicación.
    if (selectedVariantRows.length > 0) {
      const publicationEvents = selectedVariantRows.map((v) => ({
        product_id: v.product_id,
        variant_id: v.id,
        published_at: nowIso,
        channel: publicationChannel,
        price_at_publish: v.price ?? null,
      }));

      if (DEBUG_PUBLICATION_EVENTS) {
        console.log(`${logPrefix} eventsToInsert.count=`, publicationEvents.length);
        console.log(`${logPrefix} eventsToInsert.sample=`, publicationEvents[0] || null);
        console.log(`${logPrefix} insert publication_events: START`);
      }

      const { data: insertedEvents, error: publicationEventError } = await supabase
        .from("publication_events")
        .insert(publicationEvents)
        .select("id, created_by");

      if (DEBUG_PUBLICATION_EVENTS) {
        console.log(`${logPrefix} insert publication_events: END`);
        console.log(`${logPrefix} insertedEvents.count=`, insertedEvents?.length || 0);
        console.log(`${logPrefix} insertedEvents.sample=`, insertedEvents?.[0] || null);
      }

      if (publicationEventError) {
        console.warn("⚠️ No se pudieron registrar publication_events:", publicationEventError);
        if (DEBUG_PUBLICATION_EVENTS) {
          console.error(`${logPrefix} publication_events.error.full=`, publicationEventError);
          console.error(`${logPrefix} publication_events.error.message=`, publicationEventError.message || null);
          console.error(`${logPrefix} publication_events.error.details=`, publicationEventError.details || null);
          console.error(`${logPrefix} publication_events.error.hint=`, publicationEventError.hint || null);
          console.error(`${logPrefix} publication_events.error.code=`, publicationEventError.code || null);
          console.error(`${logPrefix} publication_events.error.status=`, publicationEventError.status || null);
        }
      }
    } else if (DEBUG_PUBLICATION_EVENTS) {
      console.warn(`${logPrefix} eventsToInsert vacío: no se insertará publication_events`);
    }
    
    const publishedCount = selectedForPublication.length;
    let n8nWebhookOk = false;
    let n8nWebhookError = null;

    if (notifyWebhook && n8nExportRows.length > 0) {
      try {
        await notifyN8nPublishWebhook({
          publishedAt: nowIso,
          selection: selectionSnapshot,
          rows: n8nExportRows,
        });
        n8nWebhookOk = true;
      } catch (webhookErr) {
        n8nWebhookError = webhookErr;
        console.warn("[publications] n8n webhook:", webhookErr);
      }
    }

    if (isUpdateOnly) {
      showMessage(
        `✅ ${publishedCount} variante(s)/color(es) actualizada(s). Actualizando catálogo público…`,
        "ok"
      );
    } else {
      showMessage(
        n8nWebhookOk
          ? `✅ ${publishedCount} variante(s) publicada(s) y enviada(s) a n8n. Actualizando catálogo público…`
          : n8nWebhookError
            ? `✅ ${publishedCount} variante(s) publicada(s) en FYL, pero n8n no respondió: ${n8nWebhookError.message}. Actualizando catálogo…`
            : `✅ ${publishedCount} variante(s)/color(es) publicado(s). Actualizando catálogo público…`,
        n8nWebhookError ? "err" : "ok"
      );
    }

    void refreshCatalogPublicSnapshot()
      .then(({ row_count }) => {
        const rowsLabel = row_count != null ? row_count : "?";
        const doneVerb = isUpdateOnly ? "Actualizado" : "Publicado";
        showMessage(
          `✅ ${doneVerb} y catálogo actualizado (${rowsLabel} filas). Recargá el index en otra pestaña si ya estaba abierto.`,
          "ok"
        );
      })
      .catch((refreshErr) => {
        console.warn("[publications] refresh snapshot:", refreshErr);
        const doneVerb = isUpdateOnly ? "Actualizado" : "Publicado";
        showMessage(
          `✅ ${doneVerb}, pero no se pudo actualizar el catálogo: ${refreshErr?.message || "error"}. Usá Acciones rápidas → Actualizar catálogo público.`,
          "err"
        );
      });
    
    // Actualizar datos en memoria (remover solo colores publicados de la lista "nuevos")
    newProducts = newProducts.filter(item => !selectedColorKeys.has(`${item.productId}|${item.color}`));
    
    // Limpiar selección
    selectedForPublication = [];
    selectedForOffer = [];
    selectedForNuevosIngresosHighlight = [];
    saveToLocalStorage();
    
    // Actualizar UI inmediatamente respetando filtro actual
    refreshAllTabsRespectingFilter();
    renderPublicationTable();
    
    // Recargar datos en segundo plano (sin esperar)
    // Esto permite que la UI responda inmediatamente
    Promise.all([
      loadNewProducts(true).catch(err => console.warn("Error recargando productos nuevos:", err)),
      loadRecommendedProducts(true).catch(err => console.warn("Error recargando productos recomendados:", err)),
      loadLowStockProducts(true).catch(err => console.warn("Error recargando productos con poco stock:", err)),
      loadAllProducts(true).catch(err => console.warn("Error recargando todos los productos:", err))
    ]).then(() => {
      console.log("✅ Recarga de datos completada en segundo plano");
    });
    
  } catch (error) {
    console.error(isUpdateOnly ? "Error al actualizar:" : "Error al publicar:", error);
    showMessage(
      `❌ Error al ${isUpdateOnly ? "actualizar" : "publicar"}: ${error.message}`,
      "err"
    );
  } finally {
    if (typeof console.groupEnd === "function") {
      console.groupEnd();
    }
    const empty = selectedForPublication.length === 0;
    if (publishBtn) {
      publishBtn.disabled = empty;
      publishBtn.innerHTML = '<span>📤</span><span>Publicar Seleccionados</span>';
    }
    if (updateBtn) {
      updateBtn.disabled = empty;
      updateBtn.innerHTML = '<span>🔄</span><span>Actualizar</span>';
    }
  }
}

// Limpiar todo
if (clearAllBtn) {
  clearAllBtn.addEventListener("click", () => {
    if (selectedForPublication.length === 0 && selectedPromotions.length === 0) return;
    
    if (confirm("¿Estás seguro de quitar todos los productos y promociones de la publicación?")) {
      selectedForPublication = [];
      selectedForOffer = [];
      selectedForNuevosIngresosHighlight = [];
      selectedPromotions = [];
      saveToLocalStorage();
      refreshAllTabsRespectingFilter();
      renderPromotions();
      renderPublicationTable();
      updateSelectionCounters();
    }
  });
}

// Buscador
function searchProducts(query, products, categoryFilter = "") {
  let filtered = products;
  
  // Filtrar por categoría si está seleccionada (normalizar espacios para coincidencia)
  if (categoryFilter && categoryFilter.trim() !== "") {
    const cat = categoryFilter.trim();
    filtered = filtered.filter(item => (item.category || "").trim() === cat);
  }
  
  // Filtrar por texto de búsqueda si hay
  if (query && query.trim()) {
    const lowerQuery = normalizeSearchText(query);
    filtered = filtered.filter(item => matchesProductSearch(item, lowerQuery));
  }
  
  return filtered;
}

// Obtener categorías únicas de los productos cargados
function getAvailableCategories(productsList) {
  const categories = new Set();
  productsList.forEach(item => {
    if (item.category) {
      categories.add(item.category);
    }
  });
  return Array.from(categories).sort();
}

// Poblar los selects de categorías (usa allLoaded cuando existe para incluir todas las categorías)
function populateCategoryFilters() {
  const fromNew = paginationState.new.allLoaded.length > 0 ? paginationState.new.allLoaded : newProducts;
  const fromRecommended = paginationState.recommended.allLoaded.length > 0 ? paginationState.recommended.allLoaded : recommendedProducts;
  const fromLowStock = paginationState.lowStock.allLoaded.length > 0 ? paginationState.lowStock.allLoaded : lowStockProducts;
  const fromAll = paginationState.all.allLoaded.length > 0 ? paginationState.all.allLoaded : allProducts;
  const allProductsList = [...fromNew, ...fromRecommended, ...fromLowStock, ...fromAll];
  const categories = getAvailableCategories(allProductsList);
  
  const filters = [categoryFilterNew, categoryFilterRecommended, categoryFilterLowStock, categoryFilterAll];
  
  filters.forEach(select => {
    if (!select) return;
    
    // Guardar el valor actual
    const currentValue = select.value;
    
    // Limpiar opciones excepto la primera (Todas las categorías)
    while (select.options.length > 1) {
      select.remove(1);
    }
    
    // Agregar categorías
    categories.forEach(category => {
      const option = document.createElement("option");
      option.value = category;
      option.textContent = category;
      select.appendChild(option);
    });
    
    // Restaurar el valor si existe
    if (currentValue && Array.from(select.options).some(opt => opt.value === currentValue)) {
      select.value = currentValue;
    }
  });
}

// Función para aplicar filtros (texto + categoría)
function applyFilters(tabName, searchInput, categorySelect, renderFunction) {
  const searchQuery = searchInput ? searchInput.value.trim() : "";
  const categoryValue = categorySelect ? categorySelect.value : "";
  
  // Para la pestaña "Todo", buscar en Supabase cuando hay algún filtro activo
  if (tabName === "all") {
    if (!hasActiveAllTabFilters()) {
      renderAllProducts([]);
      return;
    }
    runPublicationsTask("filters:all_search", async () => {
      if (!(await ensurePublicationsAuth())) return;
      await searchAllProductsDirect();
    });
    return;
  }
  
  // Usar el array completo desde paginationState, no el array paginado
  let productsArray = [];
  if (tabName === "new") {
    productsArray = paginationState.new.allLoaded.length > 0 ? paginationState.new.allLoaded : newProducts;
  } else if (tabName === "recommended") {
    productsArray = paginationState.recommended.allLoaded.length > 0 ? paginationState.recommended.allLoaded : recommendedProducts;
  } else if (tabName === "lowStock") {
    productsArray = paginationState.lowStock.allLoaded.length > 0 ? paginationState.lowStock.allLoaded : lowStockProducts;
  } else if (tabName === "all") {
    productsArray = paginationState.all.allLoaded.length > 0 ? paginationState.all.allLoaded : allProducts;
  }
  
  const filtered = searchProducts(searchQuery, productsArray, categoryValue);
  renderFunction(filtered);
}

// Sincronizar filtro de categoría en todas las pestañas y aplicar filtros globalmente
function syncCategoryFilterAndApplyAll(selectedValue) {
  const filters = [categoryFilterNew, categoryFilterRecommended, categoryFilterLowStock, categoryFilterAll];
  
  filters.forEach(select => {
    if (!select) return;
    select.value = selectedValue || "";
  });
  
  // Aplicar filtros en todas las pestañas con el valor de categoría seleccionado
  applyFilters("new", searchNew, categoryFilterNew, renderNewProducts);
  applyFilters("recommended", searchRecommended, categoryFilterRecommended, renderRecommendedProducts);
  applyFilters("lowStock", searchLowStock, categoryFilterLowStock, renderLowStockProducts);
  applyFilters("all", searchAll, categoryFilterAll, renderAllProducts);
}

// Aplicar el filtro de categoría actual a todas las pestañas (usado tras cargar datos)
function applyCurrentCategoryFilterToAllTabs() {
  const currentValue = categoryFilterNew?.value || categoryFilterRecommended?.value || categoryFilterLowStock?.value || categoryFilterAll?.value || "";
  if (currentValue) {
    syncCategoryFilterAndApplyAll(currentValue);
  }
}

// Re-renderizar todas las pestañas respetando el filtro de categoría actual (usado al seleccionar/deseleccionar productos)
function refreshAllTabsRespectingFilter() {
  const currentValue = categoryFilterNew?.value || categoryFilterRecommended?.value || categoryFilterLowStock?.value || categoryFilterAll?.value || "";
  syncCategoryFilterAndApplyAll(currentValue);
}

// Lista completa de productos cargados (allLoaded cuando exista) para que la pestaña Publicación y Copiar encuentren todos los seleccionados
function getFullProductsList() {
  const fromNew = paginationState.new.allLoaded.length > 0 ? paginationState.new.allLoaded : newProducts;
  const fromRecommended = paginationState.recommended.allLoaded.length > 0 ? paginationState.recommended.allLoaded : recommendedProducts;
  const fromLowStock = paginationState.lowStock.allLoaded.length > 0 ? paginationState.lowStock.allLoaded : lowStockProducts;
  const fromAll = paginationState.all.allLoaded.length > 0 ? paginationState.all.allLoaded : allProducts;
  return [...fromNew, ...fromRecommended, ...fromLowStock, ...fromAll];
}

// Event listeners para búsqueda de texto
if (searchNew) {
  searchNew.addEventListener("input", () => {
    applyFilters("new", searchNew, categoryFilterNew, renderNewProducts);
  });
}

if (searchRecommended) {
  searchRecommended.addEventListener("input", () => {
    applyFilters("recommended", searchRecommended, categoryFilterRecommended, renderRecommendedProducts);
  });
}

if (searchLowStock) {
  searchLowStock.addEventListener("input", () => {
    applyFilters("lowStock", searchLowStock, categoryFilterLowStock, renderLowStockProducts);
  });
}

// Debounce para búsqueda en "Todo" - esperar 300ms después de que el usuario deje de escribir
let searchAllTimeout = null;
if (searchAll) {
  searchAll.addEventListener("input", () => {
    // Cancelar timeout anterior
    if (searchAllTimeout) {
      clearTimeout(searchAllTimeout);
    }
    // Esperar 300ms antes de buscar
    searchAllTimeout = setTimeout(() => {
      applyFilters("all", searchAll, categoryFilterAll, renderAllProducts);
    }, 300);
  });
}

// Event listeners para filtro de categorías (sincronizado en todas las pestañas)
if (categoryFilterNew) {
  categoryFilterNew.addEventListener("change", () => {
    syncCategoryFilterAndApplyAll(categoryFilterNew.value);
  });
}

if (categoryFilterRecommended) {
  categoryFilterRecommended.addEventListener("change", () => {
    syncCategoryFilterAndApplyAll(categoryFilterRecommended.value);
  });
}

if (categoryFilterLowStock) {
  categoryFilterLowStock.addEventListener("change", () => {
    syncCategoryFilterAndApplyAll(categoryFilterLowStock.value);
  });
}

function applyAllTabExtraFilters(changedEl) {
  if (changedEl === filterNeverPublished && filterNeverPublished?.checked && filterStaleDays) {
    filterStaleDays.value = "";
  }
  if (changedEl === filterStaleDays && getStaleDaysThreshold() && filterNeverPublished) {
    filterNeverPublished.checked = false;
  }
  if (changedEl === supplierFilterAll && !supplierFilterAll?.value) {
    supplierPublishNewestFirst = true;
    syncSupplierSortToggleUi();
  } else if (changedEl === supplierFilterAll && supplierFilterAll?.value) {
    supplierPublishNewestFirst = true;
    syncSupplierSortToggleUi();
  }
  applyFilters("all", searchAll, categoryFilterAll, renderAllProducts);
}

if (filterNeverPublished) {
  filterNeverPublished.addEventListener("change", () => applyAllTabExtraFilters(filterNeverPublished));
}
if (filterStaleDays) {
  filterStaleDays.addEventListener("change", () => applyAllTabExtraFilters(filterStaleDays));
}
if (supplierFilterAll) {
  supplierFilterAll.addEventListener("change", () => applyAllTabExtraFilters(supplierFilterAll));
}
if (supplierSortToggleBtn) {
  supplierSortToggleBtn.addEventListener("click", () => {
    if (!supplierFilterAll?.value) return;
    supplierPublishNewestFirst = !supplierPublishNewestFirst;
    syncSupplierSortToggleUi();
    applyFilters("all", searchAll, categoryFilterAll, renderAllProducts);
  });
}

if (categoryFilterAll) {
  categoryFilterAll.addEventListener("change", () => {
    syncCategoryFilterAndApplyAll(categoryFilterAll.value);
  });
}

if (searchPublication) {
  searchPublication.addEventListener("input", (e) => {
    // Filtrar en la tabla de publicación
    renderPublicationTable();
  });
}

if (searchPromotions) {
  searchPromotions.addEventListener("input", () => {
    renderPromotions();
  });
}

// Guardar en localStorage
function saveToLocalStorage() {
  localStorage.setItem("publication_selected", JSON.stringify(selectedForPublication));
  localStorage.setItem("publication_offer_selected", JSON.stringify(selectedForOffer));
  localStorage.setItem(
    "publication_nuevos_ingresos_highlight",
    JSON.stringify(selectedForNuevosIngresosHighlight)
  );
  localStorage.setItem("publication_promotions_selected", JSON.stringify(selectedPromotions));
}

// Cargar de localStorage
function loadFromLocalStorage() {
  const saved = localStorage.getItem("publication_selected");
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      selectedForPublication = Array.isArray(parsed)
        ? parsed.map(s => ({
            productId: String(s.productId),
            color: String(s.color ?? ""),
          }))
        : [];
    } catch (e) {
      console.warn("Error cargando selección guardada:", e);
    }
  }

  const savedOffers = localStorage.getItem("publication_offer_selected");
  if (savedOffers) {
    try {
      const parsedOffers = JSON.parse(savedOffers);
      selectedForOffer = Array.isArray(parsedOffers)
        ? parsedOffers.map(s => ({
            productId: String(s.productId),
            color: String(s.color ?? ""),
          }))
        : [];
    } catch (e) {
      console.warn("Error cargando ofertas guardadas:", e);
    }
  }

  const savedRehighlight = localStorage.getItem("publication_nuevos_ingresos_highlight");
  if (savedRehighlight) {
    try {
      const parsedRehighlight = JSON.parse(savedRehighlight);
      selectedForNuevosIngresosHighlight = Array.isArray(parsedRehighlight)
        ? parsedRehighlight.map(id => String(id))
        : [];
    } catch (e) {
      console.warn("Error cargando reingresos destacados:", e);
    }
  }

  selectedForNuevosIngresosHighlight = selectedForNuevosIngresosHighlight.filter(pid =>
    selectedForPublication.some(s => String(s.productId) === String(pid))
  );

  const savedPromos = localStorage.getItem("publication_promotions_selected");
  if (savedPromos) {
    try {
      const parsedPromos = JSON.parse(savedPromos);
      selectedPromotions = Array.isArray(parsedPromos)
        ? parsedPromos.map((id) => String(id)).filter(Boolean)
        : [];
    } catch (e) {
      console.warn("Error cargando promociones guardadas:", e);
    }
  }
}

// Programados: cargar y guardar
function loadScheduledFromLocalStorage() {
  const saved = localStorage.getItem("publication_scheduled");
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      DIAS.forEach(d => {
        if (Array.isArray(parsed[d])) scheduledByDay[d] = parsed[d];
      });
    } catch (e) {
      console.warn("Error cargando programados:", e);
    }
  }
}

function saveScheduledToLocalStorage() {
  localStorage.setItem("publication_scheduled", JSON.stringify(scheduledByDay));
}

// Modal Guardar: mostrar y guardar en día seleccionado
function openGuardarModal() {
  if (selectedForPublication.length === 0) {
    showMessage("No hay productos seleccionados para guardar", "err");
    return;
  }
  const modal = document.getElementById("modal-guardar");
  if (modal) modal.style.display = "flex";
}

function closeGuardarModal() {
  const modal = document.getElementById("modal-guardar");
  if (modal) modal.style.display = "none";
}

function guardarEnDia(dia) {
  const list = scheduledByDay[dia] || [];
  const toAdd = selectedForPublication.filter(s => !list.some(l => l.productId === s.productId && l.color === s.color));
  scheduledByDay[dia] = [...list, ...toAdd];
  saveScheduledToLocalStorage();
  updateProgramadosButtonsState();
  closeGuardarModal();
  showMessage(`Guardados ${toAdd.length} producto(s) para ${dia.charAt(0).toUpperCase() + dia.slice(1)}`, "ok");
  
  // Limpiar la lista de seleccionados después de guardar
  selectedForPublication = [];
  selectedForOffer = [];
  saveToLocalStorage();
  refreshAllTabsRespectingFilter();
  renderPublicationTable();
}

// Actualizar estado visual de botones de días programados
function updateProgramadosButtonsState() {
  document.querySelectorAll(".modal-dia-btn.programados-dia").forEach(btn => {
    const dia = btn.dataset.dia;
    const hasContent = scheduledByDay[dia] && scheduledByDay[dia].length > 0;
    btn.classList.toggle("has-content", hasContent);
  });
}

// Modal Programados: mostrar y gestionar
function openProgramadosModal() {
  const modal = document.getElementById("modal-programados");
  if (modal) modal.style.display = "flex";
  programadosDiaActual = null;
  document.querySelectorAll(".modal-dia-btn.programados-dia").forEach(btn => btn.classList.remove("active"));
  updateProgramadosButtonsState();
  document.getElementById("programados-detalle").innerHTML = '<p style="color: #6c757d; margin: 0;">Seleccioná un día para ver los productos</p>';
  document.getElementById("btn-preparar").style.display = "none";
}

function closeProgramadosModal() {
  const modal = document.getElementById("modal-programados");
  if (modal) modal.style.display = "none";
}

function mostrarProgramadosDia(dia) {
  programadosDiaActual = dia;
  updateProgramadosButtonsState();
  document.querySelectorAll(".modal-dia-btn.programados-dia").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.dia === dia);
  });
  const list = scheduledByDay[dia] || [];
  const detalle = document.getElementById("programados-detalle");
  const prepararBtn = document.getElementById("btn-preparar");
  if (list.length === 0) {
    detalle.innerHTML = `<p style="color: #6c757d; margin: 0;">No hay productos guardados para ${dia.charAt(0).toUpperCase() + dia.slice(1)}</p>`;
    prepararBtn.style.display = "none";
    return;
  }
  const allProductsList = getFullProductsList();
  const items = list.map(({ productId, color }) => allProductsList.find(p => p.productId === productId && p.color === color)).filter(Boolean);
  detalle.innerHTML = items.map((item, idx) => {
    const img = item.firstImage ? cloudinaryOptimized(item.firstImage, 80) : "";
    const name = (item.productName || "").replace(/"/g, "&quot;");
    const col = (item.color || "").replace(/"/g, "&quot;");
    return `<div class="programados-item" data-dia="${dia}" data-idx="${idx}" style="display: flex; align-items: center; gap: 12px; padding: 8px; background: white; border-radius: 8px; margin-bottom: 8px; border: 1px solid #e9ecef;">
      ${img ? `<img src="${img.replace(/"/g, "&quot;")}" alt="" style="width: 48px; height: 48px; object-fit: cover; border-radius: 6px;" onerror="this.style.display='none'">` : ""}
      <span style="flex:1; font-weight: 600;">${name}</span>
      <span class="product-color-badge">${col}</span>
      <button type="button" class="btn-small btn-danger btn-quitar-programado" data-dia="${dia}" data-idx="${idx}" title="Quitar">✕</button>
    </div>`;
  }).join("");
  prepararBtn.style.display = "block";
  // Delegación de eventos para botones Quitar
  detalle.querySelectorAll(".btn-quitar-programado").forEach(btn => {
    btn.addEventListener("click", () => quitarDeProgramadosPorIndice(btn.dataset.dia, parseInt(btn.dataset.idx, 10)));
  });
}

function quitarDeProgramadosPorIndice(dia, idx) {
  const list = scheduledByDay[dia] || [];
  if (idx < 0 || idx >= list.length) return;
  const removed = list[idx];
  scheduledByDay[dia] = list.filter((_, i) => i !== idx);
  saveScheduledToLocalStorage();
  updateProgramadosButtonsState();
  mostrarProgramadosDia(dia);
  showMessage("Producto quitado de la lista", "ok");
}

function prepararProgramados() {
  if (!programadosDiaActual) return;
  const list = scheduledByDay[programadosDiaActual] || [];
  if (list.length === 0) {
    showMessage("No hay productos para preparar", "err");
    return;
  }
  // Agregar al final de selectedForPublication (sin duplicar)
  const existentes = new Set(selectedForPublication.map(s => `${s.productId}|${s.color}`));
  list.forEach(s => {
    const key = `${s.productId}|${s.color}`;
    if (!existentes.has(key)) {
      existentes.add(key);
      selectedForPublication.push(s);
    }
  });
  saveToLocalStorage();
  closeProgramadosModal();
  // Activar tab Publicación
  document.querySelector('.tab[data-tab="publication"]')?.click();
  refreshAllTabsRespectingFilter();
  renderPublicationTable();
  showMessage(`${list.length} producto(s) agregados a la tabla de publicación`, "ok");
}

// Mostrar mensaje
function showMessage(text, type = "ok") {
  const message = document.createElement("div");
  message.className = `message ${type}`;
  message.textContent = text;
  messageContainer.innerHTML = "";
  messageContainer.appendChild(message);
  
  if (type === "ok") {
    setTimeout(() => {
      message.remove();
    }, 5000);
  }
}

// Event listeners
if (publishBtn) {
  publishBtn.addEventListener("click", () => publishSelected({ notifyWebhook: true }));
}
if (updateBtn) {
  updateBtn.addEventListener("click", () => publishSelected({ notifyWebhook: false }));
}
if (copyToSheetBtn) {
  copyToSheetBtn.addEventListener("click", copyToSheet);
}

// Botón Guardar y modal
const btnGuardar = document.getElementById("btn-guardar");
if (btnGuardar) btnGuardar.addEventListener("click", openGuardarModal);
document.querySelectorAll("#modal-guardar .modal-dia-btn").forEach(btn => {
  btn.addEventListener("click", () => guardarEnDia(btn.dataset.dia));
});
document.querySelector("#modal-guardar .modal-cerrar")?.addEventListener("click", closeGuardarModal);

// Botón Programados y modal
const btnProgramados = document.getElementById("btn-programados");
if (btnProgramados) btnProgramados.addEventListener("click", openProgramadosModal);
document.querySelectorAll(".modal-dia-btn.programados-dia").forEach(btn => {
  btn.addEventListener("click", () => mostrarProgramadosDia(btn.dataset.dia));
});
document.getElementById("btn-preparar")?.addEventListener("click", prepararProgramados);
document.querySelector(".modal-cerrar-programados")?.addEventListener("click", closeProgramadosModal);

// Cerrar modales al hacer click fuera
document.getElementById("modal-guardar")?.addEventListener("click", (e) => {
  if (e.target.id === "modal-guardar") closeGuardarModal();
});
document.getElementById("modal-programados")?.addEventListener("click", (e) => {
  if (e.target.id === "modal-programados") closeProgramadosModal();
});

// Cargar datos iniciales
loadFromLocalStorage();
loadScheduledFromLocalStorage();
updateProgramadosButtonsState();
updateSelectionCounters();

// Cargar productos nuevos con manejo de errores mejorado
if (supabase) {
  loadNewProducts().catch(error => {
    console.error("Error inicial cargando productos nuevos:", error);
    showMessage(`Error cargando productos: ${error.message}`, "err");
  });
} else {
  showMessage("Error: Cliente de Supabase no disponible", "err");
}

