# 74 - Tablas de talles en el admin legacy (2026-10-10)

Estado: **CERRADA (admin legacy, 2026-10-19)** — 378 aplicada; gestión/asignación publicada en Firebase junto con ARQ-05 Fase 1. Catálogo público / PDP NJ siguen fuera de alcance (deuda de la nota). Runbook/rollbacks: nota 75.

> **Actualización 2026-12-09 (revisión de esta nota):** la nota original (2026-10-10) describía el selector de producto con editor embebido y solo la capa de tablas. Desde entonces: (a) se integró el backend de Mercado Libre (402, 420), (b) el módulo pasó a llamarse **Talles y calces** (Fases 2–5) y (c) el formulario de Productos quedó **solo con selector**. Las secciones de abajo ya reflejan eso; el historial de verificación (2026-10-10) se conserva tal cual como **HISTÓRICA**. Cómo se conecta con ML: sección "Integración con Mercado Libre".

## Qué es (y qué no es)

**NEGOCIO CONFIRMADO** (auditoría 378): una tabla de talles es una **guía de medidas orientativa** reutilizable que se asigna a productos, principalmente calzado.

- No es stock ni talle comercial: no cambia `product_variants`, `variant_sizes`, stock por depósito, reservas, pedidos, checkout ni el catálogo público.
- Un producto tiene como máximo una tabla (`products.size_chart_id`).
- Medida: `largo_plantilla` (largo de plantilla interna) o `largo_pie` (largo del pie recomendado), en cm, entre 5 y 40, con hasta 2 decimales.
- Una tabla es **completa** cuando tiene al menos una fila y todas tienen medida. Las incompletas son borradores.
- Solo se puede **asignar** una tabla completa y no archivada. Una tabla asignada no puede quedar incompleta.
- Archivar conserva las asignaciones existentes. Eliminar solo es posible si ningún producto (incluidos archivados) la usa.

El catálogo público todavía **no muestra** las tablas: queda para una fase posterior.

## Backend (378, sin cambios)

- `supabase/canonical/378_size_charts.sql`, `378_ROLLBACK_size_charts.sql`, `378_size_charts_tests.sql`.
- Tablas `size_charts` / `size_chart_rows` sin grants para `anon` ni `authenticated`: todo pasa por RPC `SECURITY DEFINER` que exige `has_permission(auth.uid(), 'products', view|edit|delete)`.
- RPCs usadas por el admin (**7**, verificado por `test/size-charts-admin-integration.test.mjs`):
  - `rpc_admin_size_charts_overview()`
  - `rpc_admin_get_size_chart(p_id)`
  - `rpc_admin_save_size_chart(p_id, p_expected_version, p_name, p_measure_type, p_notes, p_rows, p_allowance)` — el parámetro `p_allowance` (holgura atómica) lo agrega la migración 420; en 378 eran 6 parámetros.
  - `rpc_admin_set_size_chart_archived(p_id, p_expected_version, p_archived)`
  - `rpc_admin_delete_size_chart(p_id, p_expected_version)`
  - `rpc_admin_foot_reference(p_chart_id)` (402): holgura + tabla estándar de pie. Permiso `is_admin()`, distinto esquema que el resto.
  - `rpc_admin_set_size_chart_allowance(p_id, p_expected_version, p_allowance)` (402): holgura propia de la tabla.
- Concurrencia optimista por `version`. Errores con prefijo `SIZE_CHART_<CÓDIGO>:`. **Todo guardado sube `version`** (también nombre, notas, holgura o archivado), y desde 420 también se recalculan los hashes de guía ML.
- El trigger `fn_products_size_chart_guard` valida la asignación solo cuando `size_chart_id` cambia.

## Admin legacy (rama `feat/tablas-de-talles`)

| Archivo | Rol |
|---|---|
| `admin/size-charts-core.js` | Lógica pura: normalización de talles, parseo de cm (acepta coma o punto), generador de rangos simples/dobles, validación del formulario, estado y mensajes de error. |
| `admin/size-charts-shared.js` | Wrappers de las 7 RPC y el modal editor (`openSizeChartEditor`). **Hoy el editor lo usa solo la pestaña Tablas ML** de `size-charts.html`; el formulario de producto ya no lo importa. |
| `admin/size-charts.html` + `admin/size-charts-app.js` + `admin/size-charts.js` | Módulo **Talles y calces** con pestañas: Guía (inicial), Analizador, Tablas maestras, Historial, Asignación, Masiva y **Tablas ML**. En Tablas ML vive el CRUD: filtro Activas/Archivadas, nueva, editar, duplicar, archivar/reactivar, eliminar (permiso `delete`, solo sin productos). En pantallas de menos de 640 px la tabla pasa a tarjetas. |
| `admin/product-size-chart.js` | Selector **Tabla ML (Mercado Libre)** en `admin/products.html`, **solo lista y asigna** (más "Reintentar" y el enlace "Administrar tablas" a `size-charts.html#ml`). Sin Nueva/Editar/Duplicar. |
| `admin/fit-guide-ui.js` + `admin/fit-guide-ml-chart.js` | Pestaña Guía (2026-12-09): producto con miniatura y estado (tabla ML, talles, calce FYL), medición (familia + **abierto/cerrado** + talle + cm), calce recomendado y, si hace falta, crear una tabla ML en **borrador** desde la curva y asignarla cuando esté completa. Abierto/cerrado elige el set de referencia del catálogo (hoy el abierto es copia provisional del cerrado hasta medir abiertos; FASE 2–3). |
| `admin/index.html` | Tarjeta "Talles y calces" (`data-module="products"`) → `size-charts.html`. |

Comportamiento del editor:

- Generador de rango (ej. 35–40 o 35/36–39/40). Solo agrega los talles que faltan, sin medida.
- Al guardar se avisa cuántas medidas faltan; si quedan vacías, la tabla se guarda como borrador.
- Si la tabla ya está asignada y cambian talles, medidas o tipo, se pide confirmar: **Aplicar al/los N producto(s)**, **Duplicar y editar la copia** o **Cancelar**.
- Si otra persona la modificó (conflicto de `version`), se ofrece **Recargar tabla**.
- Cerrar con cambios sin guardar pide confirmación.

Comportamiento en el formulario de producto (**vigente desde 2026-12-09**; la versión original de esta nota permitía crear/editar/duplicar desde el producto y ya no es así):

- El campo es visible en categoría Calzado o cuando el producto ya tiene tabla.
- Opciones: "Sin tabla", las completas, las incompletas deshabilitadas "(incompleta)". La archivada aparece solo si es la actual, deshabilitada "(archivada)": el producto la conserva al guardar.
- **Solo se elige de la lista.** Crear, editar o duplicar una tabla se hace en Talles y calces → Tablas ML (enlace "Administrar tablas").
- **Si las RPC fallan (por ejemplo, 378 todavía no aplicada)**: el selector queda deshabilitado con "Reintentar" y el payload **no incluye** `size_chart_id`. El guardado del producto sigue funcionando y no toca la asignación.
- "Clonar como borrador" conserva la tabla solo si sigue siendo asignable; si no, lo avisa.
- Los errores del trigger se muestran con el prefijo "Tabla de talles:".

## Verificación (2026-10-10)

- `node --test test/*.test.mjs`: 17/17. Incluye `test/size-charts-core.test.mjs` (lógica pura) y `test/size-charts-admin-integration.test.mjs`. Este último comprueba:
  - que las llamadas usen los nombres de parámetros de la 378;
  - que no haya acceso directo a `size_charts`;
  - que el payload esté condicionado a la carga;
  - el cableado en `products.js` y el HTML.
- Prueba manual en el navegador con un Supabase falso en memoria. El harness es temporal y no está versionado. Se verificó:
  - página de gestión y editor: validaciones, borrador, rango 5–40 y decimales, conflicto de versión con recarga, confirmación de tabla en uso, duplicar la copia, vista en 390 px;
  - formulario de producto: tabla asignada, tabla archivada conservada al guardar, Ropa sin tabla con el campo oculto, cambio de tabla persistido, producto nuevo con tabla, falla de las RPC sin enviar `size_chart_id`.
- Las validaciones del navegador replican las de la 378, pero la autoridad sigue siendo la DB.

## Publicación (requiere autorización)

> **Actualización 2026-10-10:** integrada con ARQ-05 Fase 1 en `release/arq05-fase1-tablas-talles` (`size_chart_id` ya está en `PRODUCT_ADMIN_COLUMNS`). Ensayo combinado 378 + 380 + 381 en producción OK y revertido. Para publicar se usa `75-RELEASE-ARQ05-FASE1-TABLAS-TALLES-RUNBOOK-2026-10-10.md`. El deploy de Firebase sale de un staging (no de `npm run deploy:firebase`) y los pasos de abajo quedan como referencia.

1. Aplicar `378_size_charts.sql` en producción. Ya está ensayada con rollback; se puede repetir el ensayo justo antes.
2. Publicar el admin legacy en Firebase (`npm run deploy:firebase`). Ese deploy sube todo el árbol vanilla, así que antes hay que confirmar que fuera de `admin/` coincide con lo publicado.
3. Smoke: crear una tabla, asignarla a un producto de calzado, archivarla y comprobar que el producto la conserva.

Si el admin se publica antes que la 378, el selector muestra "todavía no están habilitadas" y el producto se guarda igual.

Rollback: volver a publicar el admin anterior y luego, si hace falta, `378_ROLLBACK_size_charts.sql`. El rollback borra las tablas cargadas y `products.size_chart_id`.

## Acople con ARQ-05 Fase 1 (`fix/arq-05-fase1-costos`)

La Fase 1 reemplaza el `select("*")` de productos por `PRODUCT_ADMIN_COLUMNS` (`admin/product-pricing.js`) y restringe los grants de columnas de `products` (381). Al integrar ambas ramas:

- Agregar `size_chart_id` a `PRODUCT_ADMIN_COLUMNS`. Si no, el selector nunca ve la tabla actual del producto.
- La 378 debe aplicarse antes de publicar un admin que pida `size_chart_id` en el select.
- Si la 381 se aplica antes que la 378, la 378 necesita además `GRANT SELECT, INSERT, UPDATE (size_chart_id) ON public.products TO authenticated` (nunca `anon`). Si la 378 ya está aplicada, la 381 lo cubre.

## Integración con Mercado Libre (revisada 2026-12-09)

Clasificación: **TÉCNICA VERIFICADA** salvo donde se indique. Fuentes: código de `supabase/functions/meli-*` y `_shared`, migraciones 402/420, `docs/FASE0_INTEGRACION_TALLES_MELI_2026-12-06.md`, `FASE1_GUIA_IDENTITY_2026-12-06.md`, `FASE1_PROD_APPLY_2026-12-06.md` y la auditoría `AUDITORIA_TALLES_Y_MELI_2026-12-05.md` (archivo **sin seguimiento Git** en la carpeta principal `CATALOGO DEFINITIVO\docs`, rama `fix/disk-io-purga-cron-y-admin-customers`; su sección de UI quedó desactualizada, ver "Drift").

**Qué es la tabla ML.** La misma `size_charts` de arriba es la fuente con la que Mercado Libre calcula los talles y arma su **guía de talles**. El stock, SKU, QR y pedidos siguen usando el talle comercial (`variant_sizes.size`); ML solo cambia el número publicado.

**Cómo se asigna.** Nada asigna `products.size_chart_id` en forma automática (verificado en el repo): se elige a mano en el selector de Productos o desde la pestaña **Guía** de Talles y calces. Desde 2026-12-09 la Guía **sugiere** las tablas ML ya existentes que calzan con el producto: completas, no archivadas, mismo tipo de medida y con **exactamente** los mismos talles que la curva (los talles de la tabla deben ser iguales a `variant_sizes.size`, contrato del motor ML); se asigna con un botón y confirmación si reemplaza otra, nunca sola (solo lectura hasta el clic; sin SQL nuevo). Además la Guía puede **crear una tabla ML en borrador a partir de la curva de calce** y asignarla solo si queda completa (todas las filas con `measure_cm`; si no, queda borrador y no se asigna; si el producto ya tenía otra tabla, pide confirmación). El calce FYL (perfil A–D, `product_fit_assignments`) es independiente de la tabla ML: asignar uno no asigna el otro.

**Vínculo perfil FYL ↔ guía de ML (desde 2026-12-10, solo lectura en la Guía, sin SQL).** ML no tiene «tabla A» ni «tabla B»: la guía de ML es una por (tabla, versión/hash, género, marca, dominio) y el perfil FYL no se envía. La relación es de **resultado**: el motor (`mapFootToSizes`, `previewMlSizes` en el admin) calcula un único corrimiento hacia abajo a partir de las medidas de la tabla, y ese corrimiento es el que corresponde al perfil: **A = −2, B = −1, C = D = 0** (D conserva los números marcados). Con política `keep_original` (la habitual) ese corrimiento es el único mecanismo que corrige el número en ML. La Guía ahora muestra, para la tabla ya asignada y para cada tabla sugerida, «Publica en Mercado Libre corrido −1 (36 → 35…) — coincide con el perfil B ✓» o un ⚠ si no coincide; ordena primero las que coinciden y pide confirmación para asignar una que no coincide. No bloquea. Pendiente (necesita decisión de negocio): guardar el perfil de la tabla en la base.

**Tablas maestras por perfil (producción, 2026-12-10, autorizado por el dueño).** Estado verificado en vivo (solo lectura) antes de crear: 2 tablas, ambas con corrimiento −1 (perfil B): `FYL 36 - 24cm` (v4, plantilla, 36–40, 15 productos) y `Fyl 36- 22.5cm` (v1, pie, filas 35–40, 14 productos; esta nota la daba «sin productos»: estaba desactualizada). Los 29 productos con tabla tienen talles 36–40 y casi todos ya están publicados en ML. Se crearon con `rpc_admin_save_size_chart` (largo_pie, medidas de `foot_size_standard`): `FYL A · 36-40 · pie` (36=22,2 · 37=22,9 · 38=23,5 · 39=24,2 · 40=24,9; corrimiento −2) y `FYL C · 36-40 · pie` (36=23,5 · 37=24,2 · 38=24,9 · 39=25,5 · 40=26,2; corrimiento 0), 0 productos. **No se renombraron** las dos existentes: guardar con otro nombre sube `version` y sus guías de ML publicadas tienen `guide_content_hash` NULL (legado), de modo que `meli-publish` las busca por versión y dejaría de encontrarlas. Renombrar queda pendiente hasta backfillear los hashes de `meli_size_charts`. Rollback de las nuevas: archivar (`rpc_admin_set_size_chart_archived`); no tienen productos ni guías.

**Publicación automática trabada desde la 420 y cómo se destrabó (producción, 2026-12-10, aprobado por el dueño).** Hallazgo: la última publicación nueva en ML era del 2026-11-20. Desde la 420 las tablas tienen `guide_content_hash`, pero todas las guías históricas de `meli_size_charts` quedaron con hash NULL y `hash_status = pending_verify`. `meli-onboard`/`meli-publish` buscan la guía solo por hash, no la encuentran, intentan crear una nueva y ML responde `chart_name_unavailable` (el nombre «<tabla> v<versión> Mujer» ya existe) → issue `guia_de_talles_error`; los productos 371 y 446 (enabled, sin publicar, tabla `Fyl 36- 22.5cm`) estaban trabados así. Verificación en solo lectura: para las 3 guías vigentes (11103970 y 11158198 de `FYL 36 - 24cm` v4; 11158238 de `Fyl 36- 22.5cm` v1) el `size_map` guardado coincide con el recálculo del motor. Cambios aplicados (service_role, sin RPC): (1) `UPDATE` de esas 3 filas: `guide_content_hash`/`table_content_hash`/`ml_revision` de la tabla y `hash_status = 'verified'`; (2) `DELETE` de la fila `72dd154d-…` (`status='error'`, sin `ml_chart_id`) que tapaba a la guía válida por ser más nueva. Resultado: 446 (5 ítems) y 371 (10 ítems) se encolaron y quedaron `published/paused` (estado inicial normal de ML), con un `descripcion_429` transitorio. Rollback: devolver esas 3 filas a `hash_status='pending_verify'` y hashes NULL; la fila borrada se puede reinsertar (copia en el equipo de quien lo ejecutó). Pendiente: las guías de versiones viejas (`unreconstructable`, p. ej. v2/v3 de `FYL 36 - 24cm`) no se adoptan; el dominio HEELS_AND_WEDGES de `FYL 36 - 24cm` no tiene guía v4 (se crea sola con el primer producto de tacos). Cualquier cambio futuro de medidas de una tabla genera un hash nuevo y una guía nueva en ML (nombre con nueva versión), con el gate de 420 si el producto ya está publicado. El backoff de reintento del onboarding es de 6 h por producto con issue abierto.

**Flujo de publicación (resumen):**

1. `products.meli_enabled` solo se acepta con Calzado, tabla completa y no archivada, género y demás requisitos (`fn_product_meli_missing_for`, trigger `trg_products_meli_enabled_guard`). Quitar la tabla con ML habilitado se rechaza.
2. Cron `meli-onboard` → `fn_meli_onboard_next()` toma productos habilitados sin `meli_listings` y, si falta la guía `(tabla, género, marca, dominio)` en `meli_size_charts`, la encola en `pending`.
3. `meli-chart` calcula el mapeo con `mapFootToSizes@v1` (motor canónico `supabase/functions/_shared/size-engine.js`; la copia del admin `admin/size-engine.js` se genera con `npm run sync:size-engine`, no se edita a mano) y crea la guía en ML (`POST /catalog/charts`). Guarda `ml_chart_id`, `ml_rows`, `size_map`, `foot_rows`.
4. `meli-publish` publica por (variante × talle) con `SIZE` = talle ML, `SIZE_GRID_ID`, `SIZE_GRID_ROW_ID` y `SELLER_SKU` = SKU del talle comercial. `meli-sync` actualiza stock/estado por `(variant_id, size)` y no usa guías.

**Regla de numeración ML (NEGOCIO CONFIRMADO 2026-10-28, `docs/MELI_AGENTE/03_REGLAS_NEGOCIO_ML.md`).** `pie = medida − holgura` (la holgura solo aplica a `largo_plantilla`; vale la de la tabla `foot_allowance_cm`, o la general `meli_settings.insole_to_foot_cm`, 1,5 como último respaldo en `meli-publish`; `largo_pie` no resta). Se busca el talle estándar más cercano en `foot_size_standard` (error si la diferencia supera 0,4 cm) y se aplica **un único corrimiento a toda la tabla, solo hacia abajo**: una calza grande conserva sus números. Errores de la guía: talle no numérico (ML solo acepta 1–2 dígitos, p. ej. `35/36` se rechaza), pie fuera de referencia, tabla vacía, talles que colapsan. Los perfiles de calce A/B/C/D del módulo equivalen a corrimiento −2/−1/0/0; **la corrección comercial persistida está gobernada por `FIT_COMMERCIAL_CORRECTION_ENABLED` (hoy `false`)** y no cambia lo que publica ML.

**Identidad de guía desde 420 (aplicada en producción el 2026-12-06, ver `FASE1_PROD_APPLY`).**

- `size_charts` suma `table_content_hash`, `guide_content_hash`, `ml_revision` y `algorithm_id`. `version` sigue siendo el lock optimista y sube en **todo** guardado; `ml_revision` sube **solo si cambia `guide_content_hash`** (contenido de filas, tipo, holgura efectiva, referencia de pie y algoritmo). Nombre, notas y archivado no entran en el hash: ya no generan una guía nueva en ML por sí solos (corrige el hallazgo F-2 de la auditoría del 2026-12-05, que valía antes de 420).
- Las guías se reutilizan por hash (restaurar A→B→A no duplica) y existe el gate `_shared/guide-guard.ts` más el flag singleton `meli_settings.pause_guide_and_publish` para pausar alta de guías y publicación (el sync de stock no se pausa). Guías históricas sin forma de reconstruirse quedan clasificadas (`pending_verify` / `unreconstructable`) y no se recrean en masa.
- Estado documentado tras la aplicación: 243 publicadas, 6 guías clasificadas, 0 issues; pausa en `false`. **NO VERIFICADO hoy:** el estado vivo de Supabase/ML (esta revisión no consultó producción).

**Qué NO hacer.** Renombrar `variant_sizes.size` de un producto publicado rompe `meli_listings`, `SELLER_SKU`, QR, stock por depósito, pedidos y carritos; cualquier corrección de numeración debe vivir en la guía ML, no en el talle comercial. Los ~73 ítems manuales de ML (informe 2026-10-29, **HISTÓRICA**) no están en `meli_listings` ni usan guías del sistema.

**Drift detectado (docs vs código, 2026-12-09):**

| Documento | Decía | Hoy |
|---|---|---|
| Esta nota (2026-10-10) y `07-FLUJO-ADMIN-PRODUCTOS.md` | Crear/editar/duplicar desde el producto; 378 "no aplicada"; 5 RPC | Solo selector en Productos; CRUD en Tablas ML; 378 aplicada; 7 RPC |
| Auditoría 2026-12-05 §2, §5.1, §8 | Selector con Nueva/Editar/Duplicar; F-2 versión como clave de guía; "falta módulo independiente" | Corregido arriba (420 y módulo Talles y calces). Archivo sin seguimiento Git: no se tocó. |
| Auditoría §5.2 "no existe asignación masiva" | — | Existe la pestaña Masiva para el **calce FYL** (`product_fit_assignments`); **no** existe asignación masiva de tablas ML |

**Rollback / riesgo de esta revisión:** solo documentación; sin cambios de código ni SQL. Si una afirmación de esta sección contradice el estado vivo, prevalece la evidencia viva (consultas de solo lectura en `supabase/canonical/verify_talles_meli_readonly.sql`).

## Deuda / siguiente fase

- Mostrar la tabla en el catálogo público y en la PDP de NJ (requiere decidir el formato y exponerla vía snapshot o RPC pública).
- Pantalla equivalente en el admin NJ.
- Asignación masiva de **tablas ML** a varios productos (la pestaña Masiva cubre el calce FYL, no `size_chart_id`).
- Verificar en vivo (solo lectura) el estado de `meli_size_charts`, `ml_revision` y `pause_guide_and_publish` antes de la próxima publicación en ML.
