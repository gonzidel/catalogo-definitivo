# Fases 4 y 5 — Asignación de calce FYL

**Fecha:** 2026-12-07
**Rama:** `feat/talles-fases-4-5`
**Clasificación:** **TÉCNICA VERIFICADA EN LOCAL**. Las referencias y bandas A–D continúan **EN EVALUACIÓN**.
**Estado real:** solo local. La migración 422 **no fue aplicada**, no hubo `firebase deploy`, no se ejecutó SQL y la Fase 6 **no fue iniciada**.

## 1. Resumen ejecutivo

Las Fases 4–5 agregan asignación de calce FYL a productos, configuraciones reutilizables, operación masiva con vista previa y equivalencias entre talle comercial y talle marcado por fábrica. El talle comercial (`variant_sizes.size`) continúa siendo el dato operativo para stock, SKU, QR y pedidos.

La entrega también integra la equivalencia en dos superficies operativas:

- Etiquetas: muestra `FYL 39 · fábrica 41` en pantalla cuando difieren, pero el ZPL sigue imprimiendo `39` como talle.
- Preparación PAU: muestra la misma leyenda en los ítems guardados del pedido, cargando equivalencias en lote por los productos del pedido.

## 2. Funcionalidades implementadas

- Asignación desde un análisis guardado o mediante familia/perfil A–D.
- Búsqueda y selección de uno o varios productos.
- Advertencia ante asignaciones existentes; reemplazo solo explícito y con motivo.
- Configuraciones reutilizables para criterios repetidos.
- Asignación masiva con vista previa de nuevos, reemplazos e incompatibles.
- Curva fábrica → comercial para producto nuevo.
- Confirmación obligatoria antes de aplicar una corrección comercial.
- Persistencia separada de asignación, auditoría y equivalencias.
- Acceso a asignación desde el analizador y el historial.
- Control de calce dentro de la ficha de producto.
- Lectura batch de equivalencias para etiquetas y preparación de pedidos.
- Degradación segura: si RPC 422 no está disponible, etiquetas y PAU continúan mostrando el talle comercial.

## 3. Archivos de la entrega

Frontend y lógica admin:

- `admin/fit-analyzer-engine.js`: desplazamiento y construcción de curva comercial.
- `admin/fit-analyzer-ui.js`: resultado y acceso a asignación.
- `admin/fit-assign-ui.js`: asignación individual/múltiple.
- `admin/fit-bulk-ui.js`: preview y asignación masiva.
- `admin/fit-history-ui.js`: acceso desde análisis históricos.
- `admin/fit-module-api.js`: contrato de RPC 421/422.
- `admin/product-fit-control.js`: control reutilizable en ficha de producto.
- `admin/products.html` y `admin/products.js`: alta/edición, aplicación de curva y persistencia.
- `admin/size-charts.html` y `admin/size-charts-app.js`: pestañas Analizador, Historial, Asignación, Masiva y ML.
- `admin/fit-size-labels-display.js`: formato compartido y lookup de equivalencias.
- `admin/labels.js`: equivalencia informativa en filas de etiquetas; ZPL sin cambios de identidad.
- `admin/fit-order-equivalences.js` y `admin/pau.js`: carga batch y presentación en preparación.

Base de datos y pruebas:

- `supabase/canonical/422_fit_module_product_assignments.sql`.
- `supabase/canonical/422_ROLLBACK_fit_module_product_assignments.sql`.
- `test/size-fit-analyzer-engine.test.mjs`.
- `test/size-fit-size-labels-display.test.mjs`.

## 4. Modelo de datos y contratos

- `fit_reusable_configs`: configuraciones reutilizables por familia, perfil, política y desplazamiento.
- `product_fit_assignments`: asignación efectiva; una activa por producto.
- `product_fit_assignment_events`: trazabilidad de altas y reemplazos.
- `product_size_labels`: relación única por `(product_id, commercial_size)` entre talle comercial y fábrica.
- `size_analysis_charts`: vínculo opcional y explícito entre análisis y guía ML.

Contratos principales:

- `commercial_size` coincide con `variant_sizes.size` y es operativo.
- `factory_size` es informativo; no crea una segunda identidad de inventario.
- `numbering_policy`: `keep_original`, `commercial_corrected` o `shared_base`.
- `rpc_admin_get_size_equivalences(uuid[])` devuelve un objeto por `product_id`, apto para lectura batch.
- Los RPC de escritura exigen permiso de edición de Productos; las lecturas exigen permiso de vista.

## 5. Reglas de numeración y seguridad funcional

- Perfil D conserva numeración: desplazamiento efectivo 0.
- `keep_original` y `shared_base` conservan numeración.
- `commercial_corrected` previsualiza el desplazamiento y requiere confirmación.
- Talles simples y dobles numéricos admiten desplazamiento; una etiqueta no numérica no se inventa.
- Reasignar exige `allow_overwrite` y un motivo.
- Una asignación no modifica stock, SKU, QR, reservas, carritos, pedidos históricos ni publicaciones.
- No se renombra ni reemplaza `variant_sizes`.

## 6. Ejemplo: producto nuevo que calza chico

Caso ilustrativo: fábrica entrega `40, 41, 42`; el criterio validado indica perfil B, desplazamiento `-1`.

1. En Producto nuevo, elegir familia, perfil B y `commercial_corrected`.
2. Ingresar talles de fábrica `40, 41, 42`.
3. La vista previa muestra `40→39`, `41→40`, `42→41`.
4. Confirmar explícitamente la corrección.
5. Aplicar talles comerciales y guardar.
6. `variant_sizes.size` queda `39, 40, 41`.
7. `product_size_labels` conserva `39↔40`, `40↔41`, `41↔42`.
8. La fila operativa muestra, por ejemplo, `FYL 39 · fábrica 40`.

Sin confirmación, la curva puede verse pero no queda habilitada para persistir.

## 7. Ejemplo: asignar un producto existente

1. Abrir Asignación y buscar por nombre, código, SKU o UUID.
2. Revisar talles comerciales y asignación actual.
3. Elegir familia, perfil y política.
4. Seleccionar el producto y confirmar.
5. Si ya tiene asignación, habilitar reemplazo e indicar el motivo.

La operación registra asignación/evento, pero no reescribe `order_items`, `variant_sizes`, stock ni `size_chart_id`.

## 8. Ejemplo: asignación masiva

1. Elegir una configuración reutilizable.
2. Buscar productos o pegar UUID.
3. Ejecutar `Previsualizar impacto`.
4. Revisar estados `would_assign`, `would_overwrite` e `incompatible`.
5. Para reemplazos, habilitar overwrite y escribir el motivo.
6. Confirmar recién después del preview.

El preview es de solo lectura. La ejecución procesa resultados por producto y reporta aplicados, omitidos e incompatibles.

## 9. Etiquetas, picking y preparación

- En `admin/labels.js`, la fila muestra `FYL <comercial> · fábrica <fábrica>` solo cuando difieren.
- `data-size`, orden, SKU, QR y funciones ZPL mantienen el talle comercial.
- El ZPL no recibe `factory_size`; no cambia la identidad impresa utilizada por stock/SKU.
- En PAU, `attachFactorySizesToOrder` resuelve `variant_id → product_id`, pide equivalencias en lote y anota cada ítem sin mutar `order_items` históricos.
- La lista de preparación muestra la equivalencia con el mismo formato.
- `order_items.size` histórico no se modifica.
- `compras-proveedores.js` se dejó sin cambios: sus líneas exponen `article_code/color/size`, pero no una relación segura con `product_id`. Inferirla sería riesgoso; la anotación queda pendiente hasta contar con vínculo canónico.

## 10. Compatibilidad con Mercado Libre

- `products.size_chart_id` sigue siendo la guía ML.
- El calce FYL y la equivalencia comercial/fábrica son conceptos separados.
- Asignar o reasignar calce no modifica la tabla ML.
- `rpc_admin_fit_ml_preflight` es de solo lectura y advierte incompatibilidades.
- El vínculo `size_analysis_charts` es opcional y explícito.
- No se cambian publicaciones, atributos ML ni sincronización de Mercado Libre.

## 11. Migración 422 y rollback

Estado: los archivos SQL existen localmente, pero **422 no está aplicada en ningún entorno por esta entrega**.

Procedimiento propuesto, únicamente con autorización:

1. Probar primero en staging/fixture con 421 ya aplicada.
2. Ejecutar exactamente `supabase/canonical/422_fit_module_product_assignments.sql`.
3. Verificar tablas, índices, RLS, grants y firmas RPC.
4. Probar lectura con usuario `products:view` y escrituras con `products:edit`.
5. Crear datos de prueba, consultar equivalencias batch y validar auditoría.
6. Recién después evaluar producción con aprobación explícita.

Rollback disponible: `supabase/canonical/422_ROLLBACK_fit_module_product_assignments.sql`. Es de riesgo alto porque elimina tablas y datos de Fases 4–5; debe respaldarse la información antes. No toca 421 ni `size_charts`, pero restaura el helper de permisos y elimina RPC/tablas 422.

## 12. Pruebas, capturas y resultados

Ejecutado localmente el 2026-12-07:

- `node --check` en todos los JS modificados y en la prueba nueva: aprobado.
- `npm run test:sizes`: **54/54 aprobadas**, 0 fallas.
- Cobertura explícita para `shiftSizeLabel` y `buildCommercialCurve`.
- Cobertura nueva para `formatSizeWithFactory` y `buildFactoryLookup`.

Capturas (mock funcional para documentación; no desplegar como herramienta operativa):

- `docs/assets/fit-module-fases-4-5/preview-static.html`
- `docs/assets/fit-module-fases-4-5/fases-4-5-overview.png`

Harness local no productivo: `admin/fit-module-fases-45-preview.html` (ignore Firebase).

No se ejecutaron pruebas contra RPC 422 real porque la migración no está aplicada. Falta smoke autenticado en staging y verificación física de impresión QZ/Zebra.

## 13. Riesgos, pendientes y procedimiento de despliegue

Riesgos/pedientes:

- Referencias y umbrales A–D siguen provisionales/en evaluación.
- Sin 422, la UI degrada a talle comercial y no puede persistir Fases 4–5.
- Debe validarse que todos los roles reales tengan permisos correctos.
- Hace falta probar producto nuevo, reasignación, masiva, PAU y Zebra con fixtures.
- Recepción de proveedores no muestra fábrica hasta disponer de `product_id` canónico.
- Fase 6 (guías públicas/experiencia cliente) no comenzó.

Procedimiento de despliegue propuesto:

1. Obtener autorización separada para SQL de producción y para Firebase.
2. Leer `docs/15_PRODUCCION_NJ_ACTUAL.md` y la regla de no pisar producción.
3. Hacer `git fetch origin`; comprobar rama, commits publicados, ancestro y worktree limpio.
4. Aplicar/verificar 422 primero en staging con fixtures y rollback ensayado.
5. Aplicar 422 en producción solo tras nueva aprobación explícita.
6. Ejecutar build y smoke local del admin.
7. Publicar admin desde el worktree Git limpio mediante Firebase, solo con autorización.
8. Ejecutar smoke de producción y pruebas manuales de Producto, Asignación, Masiva, Etiquetas y PAU.
9. Registrar lo publicado y llevar el cambio a `nj-main` mediante el flujo autorizado.

No se requiere desplegar Vercel para estas pantallas admin. En esta entrega no se ejecutó ninguno de esos pasos de producción.

## 14. Dictamen APTO / NO APTO

- **APTO para revisión de código y pruebas locales.**
- **APTO condicionado para staging**, después de autorización para aplicar 422 y con fixtures.
- **NO APTO para producción todavía**: 422 no aplicada, sin smoke autenticado, sin prueba Zebra, sin Firebase deploy y sin validación operativa final.

Declaración de cierre: entrega **local solamente**; SQL 422 **no aplicado**; **sin Firebase deploy**; **sin SQL ejecutado**; **Fase 6 no iniciada**.
