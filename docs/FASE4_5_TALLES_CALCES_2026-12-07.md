# Fases 4 y 5 — Asignación de calce FYL

**Fecha:** 2026-12-07
**Rama:** `feat/talles-fases-4-5`
**Estado:** implementación local; SQL 422 no aplicado y admin no desplegado.

Clasificación: **TÉCNICA VERIFICADA EN LOCAL**. Referencias y bandas A–D continúan **EN EVALUACIÓN**.

## Alcance implementado

- Asignación de un análisis o perfil directo a productos.
- Búsqueda y selección múltiple con aviso de asignaciones existentes.
- Configuraciones reutilizables y asignación masiva con vista previa.
- Equivalencias entre talle de fábrica y talle comercial.
- Control reutilizable para el formulario de producto nuevo.
- Acceso a asignación desde el resultado del analizador y desde historial.

## Separación obligatoria

- `product_fit_assignments` describe el calce FYL.
- `product_size_labels` conserva la equivalencia fábrica ↔ comercial.
- `products.size_chart_id` sigue siendo la guía ML y no se modifica al asignar calce.
- No se modifican stock, SKU, QR, carritos, pedidos ni publicaciones.
- No se implementan guías públicas (Fase 6).

## Reglas de numeración

- Perfil D, `keep_original` y `shared_base`: desplazamiento 0.
- `commercial_corrected`: muestra la curva sugerida, pero exige confirmación para aplicarla.
- Reasignar un producto requiere habilitar reemplazo e indicar motivo.

## Verificación local

- `node --check` sobre los módulos nuevos y modificados.
- `npm run test:sizes`: 52/52 pruebas aprobadas.
- `git diff --check`: sin errores.

## Pendiente antes de producción

1. Aplicar la migración 422 solo con autorización y plan de verificación.
2. Probar RPC y permisos con una sesión admin de ensayo.
3. Hacer smoke manual móvil/escritorio del admin.
4. Desplegar Firebase únicamente con autorización y desde un worktree limpio.
