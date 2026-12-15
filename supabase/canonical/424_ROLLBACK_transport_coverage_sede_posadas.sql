-- 424_ROLLBACK_transport_coverage_sede_posadas.sql
-- Quita Posadas y aliases agregados por 424. No toca Juan José Castelli,
-- Eldorado, Ingeniero Juárez, Leandro N. Alem ni Mariano I. Loza canónicos.

DELETE FROM public.transport_coverage
 WHERE source = 'sede'
   AND (
     (provincia = 'Misiones' AND localidad IN ('Posadas', 'El Dorado', 'Leandro N Alem'))
     OR (provincia = 'Chaco' AND localidad = 'Castelli')
     OR (provincia = 'Formosa' AND localidad = 'Ingeniero Guillermo N. Juarez')
     OR (provincia = 'Corrientes' AND localidad = 'Mariano I Loza')
   );
