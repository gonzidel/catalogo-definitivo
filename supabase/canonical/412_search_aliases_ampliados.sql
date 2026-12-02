-- 412_search_aliases_ampliados.sql
-- NO APLICADA EN PRODUCCION (preparada 2026-12-02). Requiere aprobacion explicita (FYL-Supabase-Production-Safety).
--
-- Que hace: agrega palabras y alias al buscador para que estas busquedas encuentren productos:
--   "zapatillas dama / de dama", "botas texanas", "botas largas / bucaneras", "zapatos de fiesta",
--   "zapatos cerrados", "ofertas / promo / descuento", "zandalias" (typo), "botas de lluvia".
-- Objetos: public.search_keywords (INSERT/UPSERT), public.search_aliases (INSERT, nunca pisa existentes).
-- Riesgo: bajo. Solo agrega vocabulario; los triggers de search_aliases normalizan y evitan colisiones.
-- Rollback: 412_ROLLBACK_search_aliases_ampliados.sql (desactiva, no borra).
-- Nota: "mocasin" no se incluye (no hay productos). "lluvia" solo ayuda si algun articulo tiene ese texto.
-- Nota: "fiesta" y "cerrada" mapean a texto/perfil; sin el GRANT de 413 los perfiles IA no llegan al visitante.

INSERT INTO public.search_keywords (canonical, display_label, kind) VALUES
  ('sandalia', 'Sandalia', 'product_type'),
  ('texana',   'Texana',   'product_type'),
  ('cana',     'Caña alta','attribute'),
  ('fiesta',   'Fiesta',   'commercial'),
  ('oferta',   'Oferta',   'commercial'),
  ('cerrada',  'Cerrado',  'attribute'),
  ('chatita',  'Chatita',  'product_type'),
  ('lluvia',   'Lluvia',   'attribute')
ON CONFLICT (canonical) DO UPDATE
  SET display_label = excluded.display_label,
      kind = excluded.kind,
      active = true;

INSERT INTO public.search_aliases (keyword_id, alias, alias_normalized, kind)
SELECT k.id, v.alias, v.alias, v.kind
FROM public.search_keywords k
JOIN (VALUES
  ('sandalia', 'sandalias', 'plural'),
  ('sandalia', 'zandalia', 'typo'),
  ('sandalia', 'zandalias', 'typo'),

  ('zapatilla', 'zapatillas dama', 'commercial'),
  ('zapatilla', 'zapatilla dama', 'commercial'),
  ('zapatilla', 'zapatillas de dama', 'commercial'),
  ('zapatilla', 'zapatilla de dama', 'commercial'),
  ('zapatilla', 'zapatilla para dama', 'commercial'),
  ('zapatilla', 'zapatillas para dama', 'commercial'),

  ('texana', 'texanas', 'plural'),
  ('texana', 'botas texanas', 'commercial'),
  ('texana', 'bota texana', 'commercial'),
  ('texana', 'botas texana', 'typo'),

  ('cana', 'cana alta', 'spacing'),
  ('cana', 'botas largas', 'commercial'),
  ('cana', 'bota larga', 'commercial'),
  ('cana', 'bucanera', 'commercial'),
  ('cana', 'bucaneras', 'plural'),

  ('fiesta', 'zapatos de fiesta', 'commercial'),
  ('fiesta', 'zapato de fiesta', 'commercial'),
  ('fiesta', 'zapatos fiesta', 'commercial'),
  ('fiesta', 'zapatos de fiestas', 'typo'),
  ('fiesta', 'zapatos para fiestas', 'commercial'),
  ('fiesta', 'zapato para fiestas', 'commercial'),
  ('fiesta', 'sandalias de fiesta', 'commercial'),
  ('fiesta', 'sandalia de fiesta', 'commercial'),
  ('fiesta', 'de fiesta', 'commercial'),

  ('oferta', 'ofertas', 'plural'),
  ('oferta', 'promo', 'abbreviation'),
  ('oferta', 'promocion', 'commercial'),
  ('oferta', 'promociones', 'plural'),
  ('oferta', 'descuento', 'commercial'),
  ('oferta', 'descuentos', 'plural'),

  ('cerrada', 'cerrado', 'grammatical'),
  ('cerrada', 'cerradas', 'plural'),
  ('cerrada', 'cerrados', 'plural'),
  ('cerrada', 'zapatos cerrados', 'commercial'),
  ('cerrada', 'zapato cerrado', 'commercial'),
  ('cerrada', 'zapatos de mujer cerrados', 'commercial'),

  ('chatita', 'chatitas', 'plural'),

  ('lluvia', 'botas de lluvia', 'commercial'),
  ('lluvia', 'bota de lluvia', 'commercial'),
  ('lluvia', 'bota lluvia', 'commercial')
) AS v(canonical, alias, kind) ON v.canonical = k.canonical
ON CONFLICT (alias_normalized) DO NOTHING;

-- Verificacion (solo lectura)
-- SELECT k.canonical, count(*) AS aliases
-- FROM public.search_keywords k
-- JOIN public.search_aliases a ON a.keyword_id = k.id AND a.active
-- WHERE k.canonical IN ('sandalia','zapatilla','texana','cana','fiesta','oferta','cerrada','chatita','lluvia')
-- GROUP BY 1 ORDER BY 1;
