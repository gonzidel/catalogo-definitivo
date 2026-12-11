# Admin Publicaciones: lista filtrada que desaparecía

**Fecha:** 2026-12-11  
**Clasificación:** TÉCNICA VERIFICADA (código)  
**Archivos:** `admin/publications.js`, `admin/publications.html`

## Problema

En `/admin/publications.html` (pestaña Todo), al filtrar (ej. proveedor FyL) o buscar:

- cargaban una tanda de productos y después desaparecían;
- al marcar el check de publicación también se vaciaba la lista;
- no se podía recorrer la lista completa con scroll.

## Causas

1. **Check de publicación** (`togglePublication`) llamaba `refreshAllTabsRespectingFilter` → `searchAllProductsDirect`, que abortaba la búsqueda y volvía a pedir todo a Supabase (primera página de 12).
2. **Scroll infinito desactivado** con filtros activos, con el comentario erróneo de que la búsqueda ya pintaba todos los resultados.
3. **La búsqueda** mostraba el primer batch y, al terminar el agrupado en background, **reemplazaba toda la grilla**; si otra acción abortaba esa tanda (`isLatest()`), quedaba solo lo primero o vacío. Además, al paginar, `loadAllProducts(false)` llamaba `applyFilters("all")`, que re-disparaba la búsqueda.

## Fix

- `refreshProductCardSelectionUI`: al tildar/destildar solo se actualiza esa tarjeta (mismo criterio que `toggleOffer`).
- Con filtros: la búsqueda deja los resultados en `state.allLoaded` y pinta la primera página; el scroll agrega lotes desde memoria (`enriching` mientras corre el background).
- `loadAllProducts(false)` en Todo renderiza el siguiente lote sin llamar `applyFilters`.
- **Barra de búsqueda solo por nombre de producto:** el cliente (`matchesProductSearch`) y el servidor (`buildAllTabProductsQuery`) ya no matchean categoría ni color. Antes “ADO” coincidía con “Calzado” vía `category.ilike` / `category.includes`.
- **Pestaña Promociones:** muestra `promotions` activas con vigencia; se pueden marcar para «Copiar para Sheet». Fila de Sheet: nombre=`2x 24000`, precio=`2x24000`, talles vacío, columna Color=nombres de productos, URL1=imagen de la promo + una foto por producto, URL WEB=`www.fylmoda.com.ar/ofertas/promo/:id`.

Rollback: revertir el commit de `fix/admin-publications-lista` y republicar el admin.
