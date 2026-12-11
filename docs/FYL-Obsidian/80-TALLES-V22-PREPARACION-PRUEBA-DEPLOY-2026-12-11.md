# FYL V2.2 — Preparación prueba operativa y publicación admin

Fecha: 2026-12-11. Clasificación: **EN EVALUACIÓN** (no ejecutado: SQL prod, BRIL2, push, merge, deploy).  
Código local: `feat/talles-fases-4-5` @ `91a62cd`. Admin publicado hoy: `924c366` (V2).  
Flag: `FIT_COMMERCIAL_CORRECTION_ENABLED = false`.

## 1. Defaults `fit_reusable_configs` A/B → `keep_original`

### Estado anterior (prod, verificado lectura)

| code | id | policy | suggested_shift |
|---|---|---|---|
| `fem-perfil-a` | `08db75f0-9033-4004-8201-53e324e86f6c` | `commercial_corrected` | −2 |
| `fem-perfil-b` | `3e76d82e-eb39-4028-b9b3-de800a5a5b4b` | `commercial_corrected` | −1 |
| `fem-perfil-c` | `eee1f662-de54-4981-beeb-08cf00f0e117` | `keep_original` | 0 |
| `fem-perfil-d` | `59051a23-d8bc-4f69-b154-770ced26c7b7` | `keep_original` | 0 |

### Estado posterior esperado

A/B: `numbering_policy = keep_original`, `suggested_shift = 0` (renumeración comercial).  
C/D: sin cambio.  
**Asignaciones históricas:** no se tocan.  
Equivalencia dimensional A−2 B−1 C0 D+1: sigue en `PROFILE_OFFSETS` / `PROFILE_META` del motor (por `profile_code`).

### SQL exacto (producción — **no ejecutar sin aprobación**)

Riesgo: **bajo** (solo defaults de plantillas; no productos).

```sql
BEGIN;

UPDATE public.fit_reusable_configs
SET
  numbering_policy = 'keep_original',
  suggested_shift = 0,
  notes = 'V2.2: keep_original. Equivalencia dimensional vía profile_code (A=-2). No renumera.',
  updated_at = now()
WHERE code = 'fem-perfil-a'
  AND numbering_policy = 'commercial_corrected';

UPDATE public.fit_reusable_configs
SET
  numbering_policy = 'keep_original',
  suggested_shift = 0,
  notes = 'V2.2: keep_original. Equivalencia dimensional vía profile_code (B=-1). No renumera.',
  updated_at = now()
WHERE code = 'fem-perfil-b'
  AND numbering_policy = 'commercial_corrected';

-- Verificación
SELECT code, profile_code, numbering_policy, suggested_shift, notes
FROM public.fit_reusable_configs
WHERE code IN ('fem-perfil-a', 'fem-perfil-b', 'fem-perfil-c', 'fem-perfil-d')
ORDER BY code;

COMMIT;
```

Alternativa RPC (mismo efecto, con sesión admin): dos llamadas a `rpc_admin_save_fit_reusable_config` con `id`, `code`, `family_code=femenino`, `profile_code`, `numbering_policy=keep_original`, `suggested_shift=0`, `name` actuales.

### Dependencias

- UI Guía/Asignación ya fuerza `keep_original` con flag off.
- Si alguien asigna pasando solo `reusable_config_id` sin `numbering_policy`, hoy A/B empujarían `commercial_corrected`; tras el UPDATE, empujan `keep_original`.
- Semilla SQL `422` local sigue con A/B `commercial_corrected` en `ON CONFLICT DO NOTHING` (no reescribe prod). Deuda: alinear semilla en migración futura (fuera de esta prueba).

### Rollback

```sql
BEGIN;
UPDATE public.fit_reusable_configs
SET numbering_policy = 'commercial_corrected', suggested_shift = -2,
    notes = 'Provisional. Corrección comercial solo con confirmación en producto nuevo.',
    updated_at = now()
WHERE code = 'fem-perfil-a';
UPDATE public.fit_reusable_configs
SET numbering_policy = 'commercial_corrected', suggested_shift = -1,
    notes = 'Provisional.', updated_at = now()
WHERE code = 'fem-perfil-b';
COMMIT;
```

---

## 2. Dimensional vs comercial

| Perfil | Offset dimensional (motor) | `suggested_shift` en assignment con `keep_original` |
|---|---|---|
| A | −2 (`PROFILE_OFFSETS`) | 0 |
| B | −1 | 0 |
| C | 0 | 0 |
| D | +1 | 0 |

Recuperación inequívoca: `product_fit_assignments.profile_code` → `PROFILE_META` / `PROFILE_OFFSETS`.  
PDP: sin cambios.

---

## 3. BRIL2 — payload RPC (**no ejecutar**)

`rpc_admin_assign_product_fit` / vía `assignProductFit`:

```json
{
  "product_ids": ["efced736-172d-4710-b6dc-91ab76b58d0b"],
  "family_code": "femenino",
  "profile_code": "B",
  "numbering_policy": "keep_original",
  "suggested_shift": 0,
  "reference_status": "provisional",
  "base_type": "individual",
  "source": "direct_profile",
  "analysis_id": "3e351a80-138e-451f-bd01-f17eda020cf3",
  "allow_overwrite": true,
  "reason": "V2.2: política comercial a keep_original; conservar perfil B y talles de fábrica 36-41; sin etiquetas de renumeración"
}
```

`suggested_shift: 0` explícito (renumeración comercial off). Dimensional **−1** vía `profile_code: "B"`. No llamar `saveProductSizeLabels`.

Copia previa A/B: `docs/FYL-Obsidian/_snapshot-fit_reusable_configs-ABCD-2026-12-11.json` (solo lectura).

Conserva: variantes 36–41, stock, pedidos, SKU, labels vacíos, `size_chart_id` null.  
Evento: `reassigned`.  
No llamar `rpc_admin_save_product_size_labels`.

### Rollback BRIL2

Reasignar con `numbering_policy: commercial_corrected`, `profile_code: B`, `suggested_shift: -1`, mismo `allow_overwrite` + motivo (solo si se autoriza; vuelve al estado inconsistente sin labels).

---

## 4. Prueba operativa sin tocar prod (clasificación / UI)

Firebase **ignora** `admin/fit-module-qa.html` en el deploy, pero en el worktree local sirve para QA sin login:

```text
cd E:\PROYECTOS\fyl-talles-fases-4-5
npx --yes serve -p 4173 .
```

Abrir: `http://localhost:4173/admin/fit-module-qa.html`  
(Alternativa: `admin/size-charts.html` requiere login admin → escribe en **prod** si se guarda.)

Comprobar:

1. Pestaña Tablas maestras → grilla pie A–D + nombres canónicos.  
2–4. Analizador: cerrado/abierto, talle, medida → perfil.  
5. Fuera de rango (p. ej. abierto 37 / 22,5 → REVIEW).  
6. Clasificar manualmente.  
7–8. Guardado/persistencia: **solo** en `app.fylmoda.com.ar` tras publicar V2.2 (o aceptar write prod).  
9. Policy `keep_original` / talles fábrica intactos.  
10. `size_chart_id` no cambia al asignar calce FYL.  
Nominal: solo en Opciones avanzadas.

### Casos mínimos

| Tipo | Talle | Base | Esperado |
|---|---|---|---|
| Cerrado | 37 | 24,0 | C |
| Cerrado | 37 | 23,7 | B |
| Cerrado | 37 | 23,0 | A |
| Cerrado | 37 | 25,0 | D |
| Abierto | 38 | 25,5 | C |
| Abierto | 39 | 26,0 | C |
| Abierto | 37 | 22,5 | REVIEW |
| Cerrado | 39 | 24,0 | A + cerca_limite |

---

## 5. Plan de publicación admin (cuando se autorice)

### Alcance real de `firebase deploy --only hosting`

- Proyecto: `catalogo-fyl-test` (`.firebaserc`).
- `public: "."` → sube el **árbol del repo** (no solo `admin/`), salvo `ignore`.
- Redirects mandan catálogo/client a `www` (Vercel). Lo operativo en `app.fylmoda.com.ar` es sobre todo `/admin/**`.
- **No** es un deploy exclusivo de un archivo; **sí** puede pisar otros `admin/*.js` si la rama no contiene lo ya publicado.
- Predeploy: `npm run build` + `npm run bundle:supabase` (historial a veces omitió bundle si faltaba dependencia).

### Antes de autorizar

1. Worktree limpio @ `91a62cd` (o HEAD con V2.2).  
2. `git fetch origin`.  
3. Contiene admin publicado: `git merge-base --is-ancestor 924c366 HEAD` → OK.  
4. Integrar `origin/nj-main` si hace falta (hoy solo falta el merge commit `17b9cac` de PR #21; contenido V2.2 está ahead). Preferible: `git merge origin/nj-main` en la rama antes del deploy.  
5. `git log --oneline 924c366..HEAD` = cambios a publicar (V2.1 textos + V2.2).  
6. Diff acotado a talles/docs/tests (sin NJ PDP).

### Comando recomendado (solo tras OK explícito)

```bash
# desde E:\PROYECTOS\fyl-talles-fases-4-5, worktree limpio
firebase deploy --only hosting --project catalogo-fyl-test
npm run smoke:prod-nj
# smoke manual del analizador V2.2 en https://app.fylmoda.com.ar/admin/size-charts.html
```

Opcional (historial): si `bundle:supabase` falla por deps, mismo criterio que deploys recientes — no regenerar bundle ajenos; no inventar flags.

### Rollback hosting

Firebase Console → Hosting `catalogo-fyl-test` → historial → restaurar versión del **2026-12-11** (admin @ `924c366` / V2).

### Independencia ML

Confirmada: tablas dimensionales FYL = motor JS + `profile_code`; no leen/escriben `size_charts` al clasificar/asignar.

## 7. Analizador operativo (UI V2.2) — 2026-12-11

Flujo diario: buscar calzado → tarjeta producto (tabla FYL vía `product_fit_assignments`, no `size_chart_id`) → Abierto/Cerrado sin default → mediciones → resultado → «Asignar tabla al producto» (`saveSizeAnalysis` + `assignProductFit`, `keep_original`).

- Casos predefinidos solo en `<details>` técnico de `fit-module-qa.html`.
- QA local: escrituras bloqueadas; productos de ejemplo en `QA_SAMPLE_PRODUCTS`.
- Motor `fitAnalyze@v2.2` sin cambios.
- Capturas: `docs/assets/fit-ops-v22/01-inicio.png`, `02-producto-resultado.png`.
- Tests: `test/fit-analyzer-ops-ui.test.mjs` + engine (23 OK).
- Sin migraciones / merge / deploy en este paso.
