# Ensayo final Fases 4–5 — 2026-12-07

**Rama:** `feat/talles-fases-4-5`  
**Worktree:** `E:\PROYECTOS\fyl-talles-fases-4-5`  
**Límites respetados:** sin SQL en fyl-core · sin Firebase deploy · sin Fase 6 · sin publicaciones ML reales · sin servicios pagos nuevos.

## Veredicto

**APTO para staging/cutover controlado** (ensayo aislado PASS).  
**NO APTO para producción** hasta autorización explícita de SQL 422 en fyl-core + smoke admin autenticado + merge a base publicada.

## 1. Entorno de pruebas

| Opción | Resultado |
|--------|-----------|
| Supabase local `CATALOGO_DEFINITIVO` (puertos 54321/54322) | **No viable.** Solo 10 tablas; sin `products`, sin 421. No reproduce fyl-core. |
| Proyecto remoto `fyl-catalogo` | **No usado** (dependencias insuficientes / sin autorización). |
| Contenedor aislado `fyl-fit-essay-422` (`postgres:16-alpine`, puerto **55432**, DB `fyl_fit_essay`) | **Usado.** Fixture sintético sin PII ni datos de prod. |

### Aplicación ensayada

1. `supabase/essay/422_isolated_fixture_bootstrap.sql` — stub mínimo (products/variants/sizes/size_charts/auth/has_permission + guard ML 385).
2. `supabase/essay/420_size_charts_columns_stub.sql` — solo columnas aditivas de identidad en `size_charts` (el 420 ML completo depende de `meli_*` y **no** se aplicó).
3. `supabase/canonical/421_fit_module_talles_calces.sql` — OK.
4. `supabase/canonical/422_fit_module_product_assignments.sql` — OK (incluye bloqueos ML backend).

### Evidencia migración / permisos / RPC / persistencia

- Objetos 421/422 presentes (`size_families`, `product_fit_assignments`, `product_size_labels`, bundle, preflight, `fn_fit_meli_blockers_for_product`).
- Curva preview 36–41 → 34–39 (`ready_to_persist: true`).
- Bundle atómico: 6 labels + assignment perfil A `commercial_corrected`.
- Reintento con nuevo color (Beige) + exclusión talle 34: bundle OK, sin duplicar assignment.
- Producto existente KEEP: talles 36/37/38, stocks 4/5/3, QR y SKU intactos tras apply/rollback/re-apply.

### Rollback

- `422_ROLLBACK_fit_module_product_assignments.sql` ejecutado en el contenedor.
- Post-rollback: tablas/RPC 422 ausentes; **421 permanece**; `fn_product_meli_missing_for` restaurado a semántica 385; stock/SKU/QR del producto KEEP intactos.
- Re-aplicación 422 posterior: OK.

## 2. Generador de variantes

Sin generador paralelo. Se endureció el flujo existente:

1. Empleado elige familia/perfil (tabla de calce FYL).
2. Ingresa curva de fábrica.
3. Confirma corrección sugerida.
4. “Aplicar talles comerciales” + **Generar** existente crea solo talles comerciales.
5. Exclusión por color con ✕; `fitLocked` evita que re-aplicar la curva pise exclusiones.
6. Variantes ya persistidas (`dataset.variantId` + talles): **no se renombra** numeración.
7. Nuevos colores copian la curva comercial confirmada (sin segunda corrección).
8. Stocks se conservan al regenerar el mismo talle (comportamiento previo de Generar).

## 3. Seguridad del guardado

| Riesgo | Mitigación verificada |
|--------|------------------------|
| Fallo de persistencia de equivalencias | `finalizeFitBundleOrDemote` fuerza draft antes del bundle; ante fallo permanece draft |
| Corte de conexión antes de finalize | Producto con `commercial_corrected` se guarda inicialmente en **draft** y `meli_enabled=false`; solo se promueve estado operativo tras bundle OK |
| Catálogo / carrito / pedidos | Catálogo opera sobre `status=active`; draft no es operativo |
| Mercado Libre | Backend: `fn_fit_meli_blockers_for_product` + `fn_product_meli_missing_for` + trigger `meli_enabled`; UI preflight + checkbox |
| Duplicaciones | Bundle upsert/assign con overwrite controlado; labels UNIQUE `(product_id, commercial_size)`; reintento seguro OK en ensayo |
| Preferencia “nace draft” | Implementada para `commercial_corrected` |

## 4. Pruebas E2E (ciclo 36–41 → 34–39)

| Área | Resultado |
|------|-----------|
| Creación + curva + labels + assignment | PASS (SQL ensayo) |
| Nuevo color + exclusión por color | PASS |
| Reintento bundle | PASS |
| No-regresión producto existente | PASS |
| Preflight ML “no segunda corrección” | PASS (warning) |
| Bloqueo ML backend por equivalencias incompletas | PASS (`equivalencias_fit_incompletas`) |
| Tests automatizados `npm run test:sizes` | **58/58** |
| UI admin autenticada contra ensayo | No cableada al contenedor (admin sigue apuntando a proyectos remotos). Cubierta por lógica + RPC. |
| Stock / reposición / PAU / compras (UI) | Lógica ya integrada en rama; smoke autenticado remoto pendiente de 422 en entorno autorizado |
| Zebra física | ZPL de prueba listo: `docs/assets/fit-module-fases-4-5/ensayo-etiqueta-36-41-a-34-39.zpl` |

Capturas / evidencia funcional:

- `docs/assets/fit-module-fases-4-5/ensayo-ciclo-36-41.html`
- `docs/assets/fit-module-fases-4-5/ensayo-etiqueta-36-41-a-34-39.zpl`
- Contenedor: `docker exec fyl-fit-essay-422 …` (puerto 55432)

## 5. Mercado Libre

- Preflight UI + **backend** (`meli_enabled` trigger) bloquean sin equivalencias.
- Warning explícito: numeración ya corregida → el motor ML no debe desplazar otra vez.
- Referencia provisional: no valida guía pública automática; no habilita corrección comercial sin confirmación.
- `sin_referencia` sigue siendo blocker de preparación ML.
- **No** se generaron publicaciones reales.

## 6. Bloqueantes restantes

1. 422 **no** está en fyl-core (solo ensayo Docker).
2. Stub 420 (columnas) ≠ 420 ML completo; cutover prod debe usar canónicos reales ya presentes en core para 420/421.
3. Smoke admin autenticado end-to-end contra DB con 422.
4. Impresión física Zebra pendiente de verificación humana con el ZPL adjunto.
5. Referencias/bandas provisionales (no bloquean asignación interna ni mediciones).

## 7. Procedimiento seguro de despliegue controlado (cuando se autorice)

1. Backup / ventana.
2. Verificar 421 en fyl-core (ya presente) y numeración 422 libre.
3. Apply `422_fit_module_product_assignments.sql` **solo con OK explícito**.
4. Smoke: alta draft → curva 36–41→34–39 → bundle → promote → labels/ZPL → ML enable debe fallar sin requisitos.
5. Rollback listo: `422_ROLLBACK_…` (restaura ML 385).
6. Preferencia inicial: operar con corrección comercial **confirmada caso a caso**; no automatizar desde referencias provisionales.
7. Admin/Firebase solo tras SQL OK + autorización de deploy.

## 8. Declaración de cierre

Ensayo aislado **completado**. SQL 422 **no** aplicado en fyl-core. Firebase **no** desplegado. Fase 6 **no** iniciada. Publicaciones ML **no** creadas.
