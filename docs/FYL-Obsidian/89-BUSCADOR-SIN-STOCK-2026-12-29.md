# 89 — Buscador: errores de tipeo, sinónimos y modelos "Sin stock" (2026-12-29)

Estado: publicado en `www` el 2026-12-29 11:46 ART (`dpl_9qURq4juQtYAz8bjUMtKKAaqKkXH`), rama `feat/buscador-sin-stock`. Sin SQL.

## Qué cambia

1. **Entiende más formas de escribir**: `nj/lib/search/base-synonyms.ts` (se suma al diccionario de `/admin/search`; si un alias está en los dos, gana el del admin) y `article-code.ts` ("art. 301", "art470", "3157" → R3157, "66" es artículo y no talle).
2. **Modelo agotado**: si existe pero no queda, se muestra con la etiqueta "Sin stock", sin precio, link ni carrito, y abajo parecidos con stock. Ruta `GET /api/search/sin-stock?q=` (lectura anónima).
3. **"promo", "ofertas", "2x1", "2x24"** llevan a `/ofertas`.
4. Si no hay nada con todas las palabras, se saca la menos importante y se avisa arriba de la grilla. "Hombre" y "niños" nunca se sacan.

## Qué agotado se muestra

- `publication_status = ya_publicado`, `status` active o pending_stock, al menos una variante activa con foto y precio mayor a 0, y que no esté en el catálogo público.
- No aparecen: dados de baja (todas las variantes inactivas), borradores, sin foto, precio 0.
- Por código: de cualquier fecha. Por palabras: publicados en los últimos 120 días. Máximo 2.

## Medición

7.474 búsquedas de 30 días repetidas contra el catálogo del 29/12: vacías 1.176 (15,7%) → 266 (3,6%). 451 pasan a mostrar un agotado. Es una simulación; confirmar con `search_events` después de publicar. `result_count` sigue contando solo productos con stock: un agotado se registra como 0.

## Pruebas

`npx tsx lib/search/sold-out.selftest.ts` y los selftests existentes del buscador.
