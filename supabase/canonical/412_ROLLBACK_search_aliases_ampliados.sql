-- Rollback de 412_search_aliases_ampliados.sql: desactiva (no borra) lo agregado.
-- Las palabras que ya existian antes (p. ej. "zapatilla") solo pierden los alias nuevos.

UPDATE public.search_aliases a
SET active = false
FROM public.search_keywords k
WHERE a.keyword_id = k.id
  AND (k.canonical, a.alias_normalized) IN (
    ('sandalia','sandalias'),('sandalia','zandalia'),('sandalia','zandalias'),
    ('zapatilla','zapatillas dama'),('zapatilla','zapatilla dama'),('zapatilla','zapatillas de dama'),
    ('zapatilla','zapatilla de dama'),('zapatilla','zapatilla para dama'),('zapatilla','zapatillas para dama'),
    ('texana','texanas'),('texana','botas texanas'),('texana','bota texana'),('texana','botas texana'),
    ('cana','cana alta'),('cana','botas largas'),('cana','bota larga'),('cana','bucanera'),('cana','bucaneras'),
    ('fiesta','zapatos de fiesta'),('fiesta','zapato de fiesta'),('fiesta','zapatos fiesta'),
    ('fiesta','zapatos de fiestas'),('fiesta','zapatos para fiestas'),('fiesta','zapato para fiestas'),
    ('fiesta','sandalias de fiesta'),('fiesta','sandalia de fiesta'),('fiesta','de fiesta'),
    ('oferta','ofertas'),('oferta','promo'),('oferta','promocion'),('oferta','promociones'),
    ('oferta','descuento'),('oferta','descuentos'),
    ('cerrada','cerrado'),('cerrada','cerradas'),('cerrada','cerrados'),('cerrada','zapatos cerrados'),
    ('cerrada','zapato cerrado'),('cerrada','zapatos de mujer cerrados'),
    ('chatita','chatitas'),
    ('lluvia','botas de lluvia'),('lluvia','bota de lluvia'),('lluvia','bota lluvia')
  );

UPDATE public.search_keywords
SET active = false
WHERE canonical IN ('texana','cana','fiesta','oferta','cerrada','lluvia');
-- "sandalia" y "chatita" pueden existir de antes: revisar antes de desactivarlas.
