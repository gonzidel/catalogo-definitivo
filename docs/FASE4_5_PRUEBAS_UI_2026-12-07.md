# Pruebas UI autenticadas Fases 4–5 — 2026-12-07

**Flag global:** `FIT_COMMERCIAL_CORRECTION_ENABLED = false` (no cambiar).  
**Producto de prueba existente:** `test-fase45-cutover-keep` (mantener hasta cerrar validaciones).  
**Etiquetas:** sin cambios de diseño/ZPL/QR; solo talle comercial en impresión.

## Modo prueba restringido (corrección comercial)

Solo en **tu navegador**, no habilita a empleados:

1. Abrí  
   `https://app.fylmoda.com.ar/admin/products.html?fit_commercial_test=1`
2. Debería verse el banner **MODO PRUEBA** en Calce FYL.
3. Alternativa en consola: `fylFitCommercialTest.enable()` / `.disable()` / `.status()`
4. Apagar: `?fit_commercial_test=0` o `fylFitCommercialTest.disable()`

Con el modo prueba podés crear un **producto borrador nuevo** con curva 36–41 → 34–39.

---

## A. Asignaciones (sin corrección comercial)

URL: `https://app.fylmoda.com.ar/admin/size-charts.html`

1. Tab **Asignar** (o Analizador → asignar): buscá `test-fase45-cutover-keep`.
2. Familia **femenino**, perfil **C**, política **Mantener numeración original**.
3. Asignar → verificar mensaje OK y que en ficha producto aparece la asignación.
4. Tab **Masiva**: elegí config `fem-perfil-c` (keep_original), preview del UUID del test, confirmar si el preview es coherente (no hace falta confirmar masiva si el preview ya valida).
5. Opcional: **Quitar asignación** y volver a asignar keep_original.

## B. Producto + variantes + equivalencias (modo prueba)

URL: `https://app.fylmoda.com.ar/admin/products.html?fit_commercial_test=1`  
(Necesitás permiso de **editar productos**; si los controles de Calce FYL están en gris, usá un usuario con `products/edit`.)

1. Tocá **Nuevo** (producto sin guardar). Deberías ver banner **MODO PRUEBA** y el bloque **Curva comercial para producto nuevo**.
2. Categoría Calzado, nombre p.ej. `TEST FASE45 CURVA A DRAFT`, status **draft**, sin ML.
3. **Antes de cargar color/talles:** Calce FYL → familia femenino, perfil **A**, política comercial corregida.
4. Talles fábrica: `36,37,38,39,40,41` → confirmar corrección → **Aplicar talles comerciales** (rellena Generar con 34–39).
5. Completá color (ej. Negro) → revisá talles **34–39** (Generar si hace falta).
6. Opcional: en un color, excluir un talle con ✕.
7. Guardar (debe quedar/nacer en **draft** hasta bundle OK).
8. Verificar en la ficha: equivalencias 34↔36 … 39↔41.

## C. Stock / reposición

URL: `https://app.fylmoda.com.ar/admin/stock.html` (o la pantalla de stock vigente)

1. Buscar el producto draft de curva A (o `test-fase45-cutover-keep`).
2. En la grilla de talles debe verse la equivalencia informativa (`FYL x · fábrica y`) **si hay labels**.
3. Reponer/ajustar cantidad sobre el **talle comercial** (no crear talles de fábrica como stock).

## D. PAU / preparación

URL: pantalla PAU / preparación de pedidos del admin

1. Abrir un pedido de prueba o preparar ítems del producto draft (si el flujo lo permite en draft; si no, solo verificar visualización con producto keep_original asignado).
2. Donde se lista el talle, debe poder verse la equivalencia informativa sin mutar `order_items.size`.

## E. Etiquetas Zebra — pasos personales (flujo habitual del admin)

**Objetivo:** imprimir con el mismo flujo de siempre; la etiqueta debe mostrar solo el **talle comercial** (igual que antes).

### Opción recomendada (producto keep_original ya existente)

1. Encender Zebra GK420t + QZ Tray conectado (como siempre).
2. Abrí `https://app.fylmoda.com.ar/admin/labels.html`
3. Buscá **`test-fase45-cutover-keep`**
4. Abrí el detalle → elegí color **Negro**
5. En una fila de talle (ej. **36**), poné cantidad `1` y **Imprimir cantidad**  
   (o usá **Imprimir Todo** con cantidades 1 en las filas deseadas)
6. Verificá físicamente:
   - Nombre / color / **talle comercial** (36, 37 u 38)
   - QR y SKU iguales al sistema actual
   - **No** debe aparecer texto de talle de fábrica en la etiqueta

### Opción con curva comercial (después de B)

1. Mismo flujo en `labels.html` sobre el producto draft 34–39.
2. Imprimí talle **34** (comercial). En la etiqueta debe verse **34**, no 36.

No hace falta mandar un `.zpl` a mano: usá solo los botones del admin.

---

## Checklist de cierre (sin flag global)

- [ ] Asignación keep_original OK
- [ ] Masiva/preview OK
- [ ] Modo prueba: curva 36–41 → 34–39 en draft + Generar
- [ ] Equivalencias visibles en stock (y PAU si aplica)
- [ ] Impresión Zebra vía `labels.html` OK (solo comercial)
- [ ] `FIT_COMMERCIAL_CORRECTION_ENABLED` sigue `false`
- [ ] Producto(s) de prueba **no** borrados aún
- [ ] Fase 6 **no** iniciada
