# Fase 1 — Revisión final pre-producción (2026-12-06)

**Estado:** riesgos funcionales cerrados en código local (`feat/meli-integrada`). **No** aplicado en producción. **No** Fase 2.

## Artefactos para revisión manual

| Pieza | Ruta |
|-------|------|
| Verify (solo lectura) | `supabase/canonical/verify_talles_meli_readonly.sql` |
| Migración 420 | `supabase/canonical/420_size_charts_guide_identity.sql` |
| Rollback 420 | `supabase/canonical/420_ROLLBACK_size_charts_guide_identity.sql` |
| Guard Edge | `supabase/functions/_shared/guide-guard.ts` |
| Tests | `npm run test:sizes` → **35/35** |

---

## 1. Guías históricas `pending_verify`

**Comportamiento:** `_shared/guide-guard.ts` + uso en `meli-onboard` / `meli-publish`.

| Situación | Acción |
|-----------|--------|
| Producto **sin** publicaciones | Puede crear guía nueva (hash actual) |
| Publicaciones con guía `pending_verify` / `incompatible` / `unreconstructable` / sin hash | **No** crea guía nueva. Issue `guia_historica_pendiente_verificar`. Bloquea altas nuevas |
| SIZE_GRID_ID en listing sin fila local | Issue `guia_publicada_indeterminada` |
| Guías verified con hash ≠ actual o múltiples hashes | Issue `guia_de_talles_dispar` |
| Guías verified alineadas al hash actual | Reutiliza; permite completar talles faltantes con la **misma** guía |

Publicaciones existentes y `meli-sync` (stock) no se tocan. `fn_meli_onboard_next` excluye issues de guía hasta `resolved_at`.

---

## 2. Actualización automática de hashes

No depende de llamar a mano `fn_size_chart_refresh_hashes`:

| Evento | Mecanismo |
|--------|-----------|
| Save tabla / set allowance | Ya refresca en RPC 420 |
| `INSERT/UPDATE/DELETE` en `foot_size_standard` | Trigger statement → refresh **todas** las tablas |
| `UPDATE meli_settings.insole_to_foot_cm` | Trigger → refresh tablas `largo_plantilla` con `foot_allowance_cm IS NULL` |

Si el hash efectivo cambia, `ml_revision` sube; productos con pubs históricas no verificadas quedan bloqueados para altas nuevas (gate), sin recreación masiva.

---

## 3. Protección de publicaciones sin `meli_size_chart_id`

1. Soft-link en 420: asigna FK solo si `SIZE_GRID_ID` matchea **exactamente una** fila `created` en `meli_size_charts`.
2. En runtime, el gate también lee `SIZE_GRID_ID` de `ml_response` si la FK está vacía.
3. Si no hay FK ni grid parseable → `guia_publicada_indeterminada` (bloquea nuevas; no toca existentes ni stock).

---

## 4. Despliegue escalonado + pausa + rollback

### Pausa (solo guías + publish; **no** stock)

Columna: `meli_settings.pause_guide_and_publish`.

**Capa efectiva contra Edge viejas:** `rpc_meli_onboard_trigger` / `rpc_meli_publish_trigger` (420) hacen early-return si la pausa está activa → **no invocan** Edge. Así las funciones antiguas no pueden generar guías ni publicar durante el corte.

Capa adicional (Edge nuevas): `meli-chart` / `meli-onboard` / `meli-publish` también respetan el flag.

**No** pausa: `rpc_meli_sync_trigger` / cron `meli-sync`, token-refresh, notificaciones/ventas.

La migración 420: (0) pausa dura inmediata en RPC cron → … → (13) flag `pause_guide_and_publish` default/true **antes** de reinstalar triggers con `http_post`. UNIQUE version se dropea por definición (nombre largo de fyl-core incluido).

```sql
-- Verificar pausa (post-420)
select pause_guide_and_publish from public.meli_settings where id;
select public.fn_meli_guide_publish_paused();
-- No debe quedar UNIQUE version completa:
select conname, pg_get_constraintdef(oid) from pg_constraint
 where conrelid='public.meli_size_charts'::regclass and contype='u';

-- Crons (solo metadatos; sync debe seguir active)
select jobname, schedule, active from cron.job
 where jobname in ('meli-onboard','meli-publish','meli-sync');

-- Tras apply: esperar ≥2 min y confirmar sin inflight antes de deploy Edge
-- Reanudar SOLO tras: Edge nuevas + admin + verify post OK
update public.meli_settings set pause_guide_and_publish = false where id;
```


Post-reanudación — inconsistencias a revisar:

```sql
-- pending de guías atrapados
select id, status, error, guide_content_hash, ml_chart_id
  from public.meli_size_charts where status in ('pending','error') order by updated_at desc nulls last limit 50;

-- listings pending/error
select status, count(*) from public.meli_listings group by 1;

-- issues de guía
select kind, count(*) from public.meli_onboard_issues
 where resolved_at is null
   and kind like 'guia%'
 group by 1;
```

Opcional (si se prefiere apagar cron en lugar del flag; **no** pegar commands con secrets):

```sql
-- solo metadatos
select jobid, jobname, schedule, active from cron.job where jobname in ('meli-onboard','meli-publish');
-- desactivar: select cron.alter_job(<jobid>, scheduled := false);
-- reactivar:  select cron.alter_job(<jobid>, scheduled := true);
-- meli-sync permanece active
```

### Orden recomendado

1. `pause_guide_and_publish = true` (requiere columna: o bien aplicar 420 primero en la misma ventana, o añadir solo la columna aditiva antes; **en el plan actual la columna nace con 420** → pausar **justo después** de 420 y **antes** del deploy Edge, o desplegar Edge nuevas que ya leen la columna en el mismo corte).
2. Aplicar `420_size_charts_guide_identity.sql`.
3. Verify post.
4. Deploy Edge chart/onboard/publish/validate **en bloque** (con pausa true).
5. Smoke lectura + un dry-run mental de gate.
6. `pause_guide_and_publish = false`.
7. Firebase admin.
8. Recheck pending/issues.

**Nota:** Edge viejas ignoran la columna nueva (no leen el flag). Por eso: SQL 420 → pausa true → deploy Edge nuevas (respetan pausa) → reanudar. Ventana con Edge viejas post-420 sin pausa debe ser mínima; idealmente deploy Edge inmediato tras SQL.

### Rollback multi-hash

El script archiva identidad y dropea columnas. **Antes** de recrear `meli_size_charts_domain_uniq`:

1. Detectar duplicados `(chart, version, gender, brand, domain)`.
2. Conservar la fila `created` referenciada por listings (archivo + SIZE_GRID_ID); marcar/archivar el resto.
3. Recién entonces `ADD CONSTRAINT meli_size_charts_domain_uniq`.
4. Reaplicar firmas 378/402/396 + GRANTs.

Detalle en comentarios del archivo rollback.

---

## 5. Matriz de compatibilidad (actualizada)

| Estado | OK | Notas |
|--------|----|-------|
| SQL nuevo + Edge viejas (ventana corta) | Parcial | Preferir pausa + deploy Edge inmediato |
| SQL + Edge nuevas + pausa | Sí | Sin altas ni guías nuevas |
| SQL + Edge nuevas + pausa off | Sí | Gate histórico activo |
| Admin viejo + backend nuevo | Sí | `p_allowance` default |
| Admin/Edge nuevos sin SQL | No | |

---

## Checklist pre

- [ ] Exportar verify readonly (bloques 0–28)
- [ ] Autorización SQL 420
- [ ] Plan pausa / reanudación
- [ ] Rollback + consolidación multi-hash leídos
- [ ] `npm run test:sizes` verde (35)

## Checklist post

- [ ] Hashes en `size_charts`; triggers 26 presentes
- [ ] Soft-link listings (block 27)
- [ ] `pause_guide_and_publish` false tras smoke
- [ ] Sin recreación masiva de guías (`meli_size_charts` created count estable salvo productos sin pubs)
- [ ] Issues de guía solo donde corresponde; stock sync activo
- [ ] Admin viejo save OK

## Riesgos residuales

1. Verificación manual de payloads `pending_verify` sigue pendiente (proceso humano / job futuro).
2. Edge viejas no respetan pausa → no dejar esa ventana abierta.
3. Soft-link no cubre listings sin `SIZE_GRID_ID` en `ml_response` → gate indeterminada.
4. Huérfana ML en crash extremo chart (mitigada, no 0).
