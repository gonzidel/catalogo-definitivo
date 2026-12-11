# FYL Fit — Handoff a Cursor: normalización de tablas

Fecha: 2026-12-11. Alcance: revisión incremental del código existente, sin rediseño. Leer también `FYL_FIT_INVESTIGACION.md`.

> **Nota de revisión V2.2 (2026-12-11):** documento histórico preservado. La implementación vigente es `fitAnalyze@v2.2` (`admin/fit-analyzer-engine.js`). Correcciones respecto de este handoff: (1) clasificador racional en mm con límites inferiores inclusivos / superiores exclusivos en el modelo continuo; (2) cerrado 39/24,0 y 36/22,0 → **A** con advertencia de límite (no REVIEW); (3) rangos visuales generados desde el mismo clasificador; (4) numeración de fábrica conservada; corrección comercial no activada. Detalle: `docs/FYL-Obsidian/79-TALLES-FYL-V2.2-NORMALIZACION-2026-12-11.md`.

## Rol y contexto
Actuá como desarrollador senior del proyecto FYL. Ya existe un analizador, tablas asignables y trabajo previo de corrección comercial. El dueño decidió conservar la numeración de fábrica y posponer todas las recomendaciones del PDP. No asumir nombres de archivos, esquema o flags sin inspeccionar el repositorio.

## Fase 0 — Diagnóstico, primero
Inspeccionar tablas de datos, seeds, lógica de análisis, pruebas, asignaciones actuales y documentación (buscar `FIT_COMMERCIAL_CORRECTION_ENABLED`, `fit_commercial_test`, `FASE4_5_PRUEBAS_UI_2026-12-07.md`, si existen). Identificar todas las rutas que modifican numeración, incluso Mercado Libre. Devolver estado real, rutas y símbolos, tablas vigentes y cantidad de productos asociados, reglas actuales y diferencias con esta especificación. No ejecutar migraciones ni deploy en esta primera respuesta. Proponer el diff mínimo y señalar bloqueos; esperar revisión del dueño antes de escribir datos.

## Decisiones de producto
- Mantener exactamente la numeración original en variantes, stock, SKU, etiquetas, QR, pedidos y Mercado Libre.
- No tocar PDP, UI pública, recomendador, encuestas o pruebas de modelos en esta etapa. Si tablas compartidas alimentan el PDP actual, aislar/versionar cambios para que no se altere indirectamente.
- Conservar identificadores semánticos A/B/C/D y no añadir perfiles extremos por ahora.
- Priorizar diferencias negativas. D se conserva para compatibilidad; fuera de rango, revisión manual, sin forzar extremos.
- Clasificación significa compatibilidad dimensional, no identificación de país ni corrección de numeración.
- EUR impreso suele ser un número mayor que el habitual FYL según experiencia del negocio: EUR 37 ≈ FYL 36. BRA 35 ≈ FYL 36 en ejemplos verificados. No aplicar ambas conversiones ni confundir dirección. No convertir una numeración desconocida en país confirmado. USA no se extrapola a partir de un solo caso.
- Una tabla asociada puede registrar por qué se eligió: medición, equivalencia declarada, confirmación manual. Reutilizar campos existentes; añadir solo los estrictamente necesarios tras auditoría.

## Configuración provisional única
Referencia femenina comercial (no IRAM): `C(t) = 22 + (t - 35)*2/3` cm de pie. Desplazamientos A=-2, B=-1, C=0, D=+1. B es compatible con el patrón EUR impreso observado, no una tabla europea normativa. D podría coincidir con BRA impreso, pero no identifica origen. Fórmula `P(t,d)=C(t+d)`. Descuento efectivo cerrado 1,0 cm; abierto 1,4 cm. Son parámetros experimentales, no tolerancias normativas. Rango de clasificación ±1/3 cm, límite inferior incluido y superior excluido. Calcular sin redondear; mostrar un decimal. Talle de medición 37 sugerido y editable. Usar una sola fuente de configuración; no duplicar tablas estáticas innecesariamente.

## Largo de pie por perfil (cm)

| Impreso | A | B | C | D |
|---:|---:|---:|---:|---:|
| 33 | 19.3 | 20.0 | 20.7 | 21.3 |
| 34 | 20.0 | 20.7 | 21.3 | 22.0 |
| 35 | 20.7 | 21.3 | 22.0 | 22.7 |
| 36 | 21.3 | 22.0 | 22.7 | 23.3 |
| 37 | 22.0 | 22.7 | 23.3 | 24.0 |
| 38 | 22.7 | 23.3 | 24.0 | 24.7 |
| 39 | 23.3 | 24.0 | 24.7 | 25.3 |
| 40 | 24.0 | 24.7 | 25.3 | 26.0 |
| 41 | 24.7 | 25.3 | 26.0 | 26.7 |
| 42 | 25.3 | 26.0 | 26.7 | 27.3 |

## Base útil central cerrada (cm)

| Impreso | A | B | C | D |
|---:|---:|---:|---:|---:|
| 33 | 20.3 | 21.0 | 21.7 | 22.3 |
| 34 | 21.0 | 21.7 | 22.3 | 23.0 |
| 35 | 21.7 | 22.3 | 23.0 | 23.7 |
| 36 | 22.3 | 23.0 | 23.7 | 24.3 |
| 37 | 23.0 | 23.7 | 24.3 | 25.0 |
| 38 | 23.7 | 24.3 | 25.0 | 25.7 |
| 39 | 24.3 | 25.0 | 25.7 | 26.3 |
| 40 | 25.0 | 25.7 | 26.3 | 27.0 |
| 41 | 25.7 | 26.3 | 27.0 | 27.7 |
| 42 | 26.3 | 27.0 | 27.7 | 28.3 |

## Base útil central abierta (cm)

| Impreso | A | B | C | D |
|---:|---:|---:|---:|---:|
| 33 | 20.7 | 21.4 | 22.1 | 22.7 |
| 34 | 21.4 | 22.1 | 22.7 | 23.4 |
| 35 | 22.1 | 22.7 | 23.4 | 24.1 |
| 36 | 22.7 | 23.4 | 24.1 | 24.7 |
| 37 | 23.4 | 24.1 | 24.7 | 25.4 |
| 38 | 24.1 | 24.7 | 25.4 | 26.1 |
| 39 | 24.7 | 25.4 | 26.1 | 26.7 |
| 40 | 25.4 | 26.1 | 26.7 | 27.4 |
| 41 | 26.1 | 26.7 | 27.4 | 28.1 |
| 42 | 26.7 | 27.4 | 28.1 | 28.7 |

## Rangos cerrado (cm, entradas de un decimal)

| Impreso | A | B | C | D |
|---:|---|---|---|---|
| 33 | 20.0–20.6 | 20.7–21.3 | 21.4–21.9 | 22.0–22.6 |
| 34 | 20.7–21.3 | 21.4–21.9 | 22.0–22.6 | 22.7–23.3 |
| 35 | 21.4–21.9 | 22.0–22.6 | 22.7–23.3 | 23.4–23.9 |
| 36 | 22.0–22.6 | 22.7–23.3 | 23.4–23.9 | 24.0–24.6 |
| 37 | 22.7–23.3 | 23.4–23.9 | 24.0–24.6 | 24.7–25.3 |
| 38 | 23.4–23.9 | 24.0–24.6 | 24.7–25.3 | 25.4–25.9 |
| 39 | 24.0–24.6 | 24.7–25.3 | 25.4–25.9 | 26.0–26.6 |
| 40 | 24.7–25.3 | 25.4–25.9 | 26.0–26.6 | 26.7–27.3 |
| 41 | 25.4–25.9 | 26.0–26.6 | 26.7–27.3 | 27.4–27.9 |
| 42 | 26.0–26.6 | 26.7–27.3 | 27.4–27.9 | 28.0–28.6 |

## Rangos abierto (cm, entradas de un decimal)

| Impreso | A | B | C | D |
|---:|---|---|---|---|
| 33 | 20.4–21.0 | 21.1–21.7 | 21.8–22.3 | 22.4–23.0 |
| 34 | 21.1–21.7 | 21.8–22.3 | 22.4–23.0 | 23.1–23.7 |
| 35 | 21.8–22.3 | 22.4–23.0 | 23.1–23.7 | 23.8–24.3 |
| 36 | 22.4–23.0 | 23.1–23.7 | 23.8–24.3 | 24.4–25.0 |
| 37 | 23.1–23.7 | 23.8–24.3 | 24.4–25.0 | 25.1–25.7 |
| 38 | 23.8–24.3 | 24.4–25.0 | 25.1–25.7 | 25.8–26.3 |
| 39 | 24.4–25.0 | 25.1–25.7 | 25.8–26.3 | 26.4–27.0 |
| 40 | 25.1–25.7 | 25.8–26.3 | 26.4–27.0 | 27.1–27.7 |
| 41 | 25.8–26.3 | 26.4–27.0 | 27.1–27.7 | 27.8–28.3 |
| 42 | 26.4–27.0 | 27.1–27.7 | 27.8–28.3 | 28.4–29.0 |

## Equivalencias nominales de trabajo (no normativas)

| EUR impreso | BRA impreso | FYL habitual |
|---:|---:|---:|
|35|33|34|
|36|34|35|
|37|35|36|
|38|36|37|
|39|37|38|
|40|38|39|
|41|39|40|
|42|40|41|

Derivadas de la hipótesis comercial EUR−1 / BRA+1 y del ejemplo documentado por Mousse; no afirmar que todos los fabricantes usan esa escala. No añadir selector obligatorio de país.

## Algoritmo y casos conflictivos
Entrada mínima: talle impreso, base útil, abierto/cerrado. Calcular `pie = base - descuento`; `d = floor((pie-C(t))/ (2/3) + 0.5 + 1e-9)`. Si d no pertenece a [-2,-1,0,1], revisión. Advertir a 0,1 cm o menos de un límite. Si hay múltiples mediciones incompatibles, revisión. Bases compartidas: confirmar manualmente. No aplicar además el desplazamiento por país: el perfil se refiere siempre al número impreso. Si existe etiqueta conocida, mostrar o guardar referencia nominal separada y señalar conflicto con la medición. Si no consta, país desconocido. No renumerar.

La sandalia 37 EUR de 22,5 cm es un caso crítico: nominalmente compatible con 36 FYL (B), pero por base−1,4 = 21,1 cm, el perfil matemático es −3, fuera de catálogo. Mantener ambos resultados y permitir confirmar B manualmente con evidencia; no clasificar automáticamente B ni inventar una holgura para lograrlo. Si se quiere usar reglas específicas de familia, documentar y calibrar antes de activar. No llamar a una base dimensional “horma europea confirmada”.

## Pruebas de aceptación (resultados matemáticos)
| Tipo | Talle | Base cm | Resultado |
|---|---:|---:|---|
| cerrado |37|24,0|C (límite inferior)|
| cerrado |37|22,5|Revisión|
| cerrado |39|24,0|A|
| cerrado |36|22,0|A|
| cerrado |41|24,5|Revisión|
| abierto |38|25,5|C|
| abierto |39|26,0|C|
| abierto |36|24,7|D, confirmar si base compartida|
| abierto |37|22,5|Revisión; B nominal si etiqueta EUR documentada|
| cerrado |37|23,7|B|
| abierto |37|24,0|B|
| abierto |37|24,7|C|

Probar todos los límites inferiores/superiores y los extremos de curva, sin huecos internos, no duplicación de desplazamiento, entradas inválidas, números con coma decimal y registros históricos. Las tablas de pie no cambian al cambiar descuentos. Los resultados matemáticos no equivalen a calce verificado.

## Migración incremental (solo tras autorización)
Inventariar tablas antiguas, incluidas las dos B (una plantilla y otra pie) y sus asociaciones históricas; no borrarlas ni convertirlas masivamente sin revisión. Generar o versionar tablas homogéneas de largo de pie para nuevas asignaciones. Mantener historial, parámetros y resultado al momento de medir. No modificar automáticamente productos activos ni publicar cambios que afecten PDP. Conservar corrección comercial deshabilitada; revisar también cualquier ruta manual que pudiera cambiar numeración accidentalmente. No desplegar producción. Mantener rollback documentado.

## Respuesta solicitada a Cursor en esta primera interacción
1. Estado real del repositorio y rama, archivos/símbolos y esquema involucrados.
2. Tablas existentes, unidades, parámetros, asignaciones, flujos de corrección y dependencias PDP/ML.
3. Diferencias concretas con esta especificación, especialmente con la sandalia de 22,5 cm.
4. Propuesta mínima de cambios, estrategia de versionado y pruebas.
5. Preguntas/bloqueos que requieran decisión del dueño. No implementar todavía; devolver diagnóstico para revisarlo con ChatGPT.
