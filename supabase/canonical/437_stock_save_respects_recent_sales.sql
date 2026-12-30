-- 437_stock_save_respects_recent_sales.sql
-- Guardar un producto o editar Stock ya no pisa ventas hechas mientras la pantalla estaba abierta.
-- Cada ítem puede traer expected_qty: la cantidad que mostraba la pantalla.
-- Compatible hacia atrás: sin expected_qty, ambas funciones se comportan igual que antes.
-- Parte de 139 y 164, que eran idénticas a producción el 2026-12-30 (md5 comprobado).
-- Aplicar antes de publicar el admin. Rollback: 437_ROLLBACK_*.
begin;

create or replace function public.rpc_save_product_variant_initial_stock(
  p_variant_id uuid,
  p_items jsonb
)
returns json
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_general_id uuid;
  v_product_id uuid;
  v_uid uuid;
  v_old_total int;
  v_new_total int;
  v_deleted int;
  v_any_detail_change boolean := false;
  elem jsonb;
  v_size text;
  v_qty int;
  v_sku text;
  v_prev int;
  v_sizes_json json;
  v_conflicts jsonb;
  v_general_stock jsonb;
begin
  v_uid := auth.uid();
  if v_uid is null then
    raise exception 'No autenticado';
  end if;
  if not exists (select 1 from public.admins where user_id = v_uid) then
    raise exception 'Solo administradores pueden guardar stock inicial desde productos';
  end if;

  select product_id into v_product_id
  from public.product_variants
  where id = p_variant_id;
  if v_product_id is null then
    raise exception 'Variante no encontrada';
  end if;

  select id into v_general_id
  from public.warehouses
  where code = 'general'
  limit 1;
  if v_general_id is null then
    raise exception 'Almacén general no encontrado';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'p_items debe ser un arreglo no vacío';
  end if;
  if jsonb_array_length(p_items) > 200 then
    raise exception 'Demasiados talles en una sola operación (máx 200)';
  end if;

  if exists (
    select 1
    from (
      select trim(both from coalesce(e->>'size', '')) as sz
      from jsonb_array_elements(p_items) as t(e)
      where nullif(trim(both from coalesce(e->>'size', '')), '') is not null
      group by 1
      having count(*) > 1
    ) d
  ) then
    raise exception 'Talles duplicados en p_items';
  end if;

  -- 437) Bloquear los talles del depósito general antes de comparar y escribir.
  perform 1
  from public.variant_size_warehouse_stock
  where variant_id = p_variant_id and warehouse_id = v_general_id
  order by size
  for update;

  -- 437) Con expected_qty (lo que mostraba la pantalla):
  --   talle sin editar (stock_qty = expected_qty)  -> se conserva el stock actual;
  --   talle editado y el stock cambió mientras tanto -> no se guarda nada y se avisa.
  -- Sin expected_qty se mantiene el comportamiento anterior (cantidad absoluta).
  with it as (
    select t.ord, t.e, trim(both from coalesce(t.e->>'size', '')) as sz,
           case when jsonb_typeof(t.e->'expected_qty') = 'number' then (t.e->>'expected_qty')::int end as expected,
           case when jsonb_typeof(t.e->'stock_qty') = 'number' then (t.e->>'stock_qty')::int end as wanted
    from jsonb_array_elements(p_items) with ordinality as t(e, ord)
  ), c as (
    select it.*, coalesce(s.stock_qty, 0) as cur
    from it
    left join public.variant_size_warehouse_stock s
      on s.variant_id = p_variant_id and s.warehouse_id = v_general_id and s.size = it.sz
  )
  select
    jsonb_agg(
      case when c.expected is not null and c.wanted = c.expected
           then c.e || jsonb_build_object('stock_qty', c.cur) else c.e end
      order by c.ord),
    jsonb_agg(
      jsonb_build_object('size', c.sz, 'expected', c.expected, 'current', c.cur, 'wanted', c.wanted)
      order by c.ord)
      filter (where c.expected is not null and c.wanted <> c.expected
                and c.cur <> c.expected and c.cur <> c.wanted)
  into p_items, v_conflicts
  from c;

  if v_conflicts is not null then
    return json_build_object('ok', false, 'code', 'stock_changed', 'conflicts', v_conflicts);
  end if;

  select coalesce(stock_qty, 0) into v_old_total
  from public.variant_warehouse_stock
  where variant_id = p_variant_id and warehouse_id = v_general_id;
  if not found then
    v_old_total := 0;
  end if;

  delete from public.variant_size_warehouse_stock
  where variant_id = p_variant_id
    and warehouse_id = v_general_id
    and size not in (
      select trim(both from coalesce(e->>'size', ''))
      from jsonb_array_elements(p_items) as t(e)
      where nullif(trim(both from coalesce(e->>'size', '')), '') is not null
    );
  get diagnostics v_deleted = row_count;
  if v_deleted > 0 then
    v_any_detail_change := true;
  end if;

  for elem in select * from jsonb_array_elements(p_items)
  loop
    v_size := trim(both from coalesce(elem->>'size', ''));
    if v_size = '' then
      raise exception 'Talle vacío no permitido';
    end if;
    if elem->'stock_qty' is null or jsonb_typeof(elem->'stock_qty') = 'null' then
      raise exception 'stock_qty faltante para talle %', v_size;
    end if;
    begin
      v_qty := (elem->>'stock_qty')::int;
    exception when others then
      raise exception 'stock_qty inválido para talle %', v_size;
    end;
    if v_qty < 0 then
      raise exception 'stock_qty inválido para talle %', v_size;
    end if;
    v_sku := nullif(trim(both from coalesce(elem->>'sku', '')), '');

    select coalesce(stock_qty, 0) into v_prev
    from public.variant_size_warehouse_stock
    where variant_id = p_variant_id
      and warehouse_id = v_general_id
      and size = v_size;
    if not found then
      v_prev := 0;
    end if;
    if v_prev is distinct from v_qty then
      v_any_detail_change := true;
    end if;

    insert into public.variant_size_warehouse_stock (variant_id, size, warehouse_id, stock_qty)
    values (p_variant_id, v_size, v_general_id, v_qty)
    on conflict (variant_id, size, warehouse_id)
    do update set stock_qty = excluded.stock_qty, updated_at = now();
  end loop;

  delete from public.variant_sizes
  where variant_id = p_variant_id
    and size not in (
      select trim(both from coalesce(e->>'size', ''))
      from jsonb_array_elements(p_items) as t(e)
      where nullif(trim(both from coalesce(e->>'size', '')), '') is not null
    );

  for elem in select * from jsonb_array_elements(p_items)
  loop
    v_size := trim(both from coalesce(elem->>'size', ''));
    v_sku := nullif(trim(both from coalesce(elem->>'sku', '')), '');
    update public.variant_sizes
    set
      sku = coalesce(v_sku, sku),
      updated_at = now()
    where variant_id = p_variant_id and size = v_size;
  end loop;

  -- variant_warehouse_stock se actualiza automáticamente via trigger 145
  select coalesce(sum(stock_qty), 0)::int into v_new_total
  from public.variant_size_warehouse_stock
  where variant_id = p_variant_id and warehouse_id = v_general_id;

  if v_old_total is distinct from v_new_total or v_any_detail_change then
    perform public.log_stock_change(
      v_product_id,
      p_variant_id,
      null,
      v_general_id,
      'adjustment',
      v_old_total,
      v_new_total,
      null,
      null,
      'admin/products: rpc_save_product_variant_initial_stock (depósito general)'
    );
  end if;

  select coalesce(
    json_agg(
      json_build_object(
        'id', vs.id,
        'variant_id', vs.variant_id,
        'size', vs.size,
        'stock_qty', vs.stock_qty,
        'sku', vs.sku,
        'qr_code', vs.qr_code
      )
      order by vs.created_at, vs.size
    ),
    '[]'::json
  )
  into v_sizes_json
  from public.variant_sizes vs
  where vs.variant_id = p_variant_id;

  select coalesce(jsonb_object_agg(size, stock_qty), '{}'::jsonb) into v_general_stock
  from public.variant_size_warehouse_stock
  where variant_id = p_variant_id and warehouse_id = v_general_id;

  return json_build_object(
    'ok', true,
    'general_stock', v_general_stock,
    'warehouse_id', v_general_id,
    'total_qty', v_new_total,
    'variant_sizes', coalesce(v_sizes_json, '[]'::json)
  );
end;
$$;

create or replace function public.rpc_set_variant_size_stock_batch(
  p_items  jsonb,
  p_source text default 'manual_edit'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_user_id uuid;
  v_is_admin boolean;

  v_source text;
  v_allowed_sources constant text[] := array[
    'manual_edit',
    'bulk_edit',
    'import',
    'complete_incomplete',
    'initial_load'
  ];

  v_total_items   int := 0;
  v_changed_items int := 0;
  v_skipped       int := 0;

  v_details jsonb := '[]'::jsonb;

  -- Cursor ordenado determinísticamente sobre el jsonb de entrada.
  -- ordinality preserva la posición original para reportes de error.
  v_rec record;

  v_variant_id   uuid;
  v_warehouse_id uuid;
  v_product_id   uuid;
  v_size_raw     text;
  v_size_norm    text;
  v_stock_new    int;
  v_stock_before int;

  v_variant_exists   boolean;
  v_warehouse_exists boolean;
  v_variant_has_sizes boolean;

  v_change_type text;
  v_conflicts jsonb;
  v_kept jsonb;
begin
  -- 2.1) Autenticación + autorización: solo admins.
  v_user_id := auth.uid();
  if v_user_id is null then
    raise exception 'rpc_set_variant_size_stock_batch: usuario no autenticado';
  end if;

  select exists (
    select 1 from public.admins where user_id = v_user_id
  ) into v_is_admin;

  if not v_is_admin then
    raise exception 'rpc_set_variant_size_stock_batch: forbidden (solo admins)';
  end if;

  -- 2.2) Validar payload raíz.
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'rpc_set_variant_size_stock_batch: p_items debe ser un array jsonb';
  end if;

  if jsonb_array_length(p_items) = 0 then
    return jsonb_build_object(
      'ok', true,
      'applied_items', 0,
      'changed_items', 0,
      'skipped_unchanged', 0,
      'details', '[]'::jsonb,
      'source', p_source
    );
  end if;

  -- 2.3) Normalizar/validar source.
  v_source := coalesce(nullif(trim(p_source), ''), 'manual_edit');
  if not (v_source = any (v_allowed_sources)) then
    raise exception
      'rpc_set_variant_size_stock_batch: source inválido "%". Permitidos: %',
      v_source, array_to_string(v_allowed_sources, ', ');
  end if;

  -- 437) Solo si la pantalla manda expected_qty (lo que mostraba al abrirse).
  if exists (
    select 1 from jsonb_array_elements(p_items) as t(e)
    where jsonb_typeof(t.e->'expected_qty') = 'number'
  ) then
    -- Bloquear en el mismo orden en que se escribe más abajo.
    perform 1
    from public.variant_size_warehouse_stock s
    join (
      select distinct (t.e->>'variant_id')::uuid as vid, (t.e->>'warehouse_id')::uuid as wid,
             case when trim(both ' ' from coalesce(t.e->>'size', '')) ~ '^\d+(\.\d+)?$'
                then split_part(trim(both ' ' from t.e->>'size'), '.', 1)
                else trim(both ' ' from coalesce(t.e->>'size', '')) end as sz
      from jsonb_array_elements(p_items) as t(e)
    ) k on k.vid = s.variant_id and k.wid = s.warehouse_id and k.sz = s.size
    order by s.variant_id, s.size, s.warehouse_id
    for update of s;

    -- Sin editar -> se conserva el stock actual. Editado y con otro stock -> aviso, sin guardar nada.
    with it as (
      select t.ord, t.e, (t.e->>'variant_id')::uuid as vid, (t.e->>'warehouse_id')::uuid as wid,
             case when trim(both ' ' from coalesce(t.e->>'size', '')) ~ '^\d+(\.\d+)?$'
                then split_part(trim(both ' ' from t.e->>'size'), '.', 1)
                else trim(both ' ' from coalesce(t.e->>'size', '')) end as sz,
             case when jsonb_typeof(t.e->'expected_qty') = 'number' then (t.e->>'expected_qty')::int end as expected,
             case when jsonb_typeof(t.e->'stock_qty') = 'number' then (t.e->>'stock_qty')::int end as wanted
      from jsonb_array_elements(p_items) with ordinality as t(e, ord)
    ), c as (
      select it.*, coalesce(s.stock_qty, 0) as cur
      from it
      left join public.variant_size_warehouse_stock s
        on s.variant_id = it.vid and s.warehouse_id = it.wid and s.size = it.sz
    ), r as (
      select c.*, jsonb_build_object('variant_id', c.vid, 'size', c.sz, 'warehouse_id', c.wid,
                                     'expected', c.expected, 'current', c.cur, 'wanted', c.wanted) as info
      from c
    )
    select
      jsonb_agg(
        case when r.expected is not null and r.wanted = r.expected
             then r.e || jsonb_build_object('stock_qty', r.cur) else r.e end
        order by r.ord),
      jsonb_agg(r.info order by r.ord)
        filter (where r.expected is not null and r.wanted <> r.expected
                  and r.cur <> r.expected and r.cur <> r.wanted),
      jsonb_agg(r.info order by r.ord)
        filter (where r.expected is not null and r.wanted = r.expected and r.cur <> r.expected)
    into p_items, v_conflicts, v_kept
    from r;

    if v_conflicts is not null then
      return jsonb_build_object('ok', false, 'code', 'stock_changed', 'conflicts', v_conflicts);
    end if;
  end if;

  -- 2.4) Procesar ítems en orden determinístico.
  for v_rec in
    select
      (item->>'variant_id')::uuid   as variant_id,
      nullif(item->>'product_id','')::uuid as product_id,
      item->>'size'                 as size_raw,
      (item->>'warehouse_id')::uuid as warehouse_id,
      (item->>'stock_qty')::int     as stock_qty,
      ord                           as original_index
    from jsonb_array_elements(p_items) with ordinality as t(item, ord)
    order by
      (item->>'variant_id')::uuid,
      item->>'size',
      (item->>'warehouse_id')::uuid
  loop
    v_total_items := v_total_items + 1;

    v_variant_id   := v_rec.variant_id;
    v_warehouse_id := v_rec.warehouse_id;
    v_product_id   := v_rec.product_id;
    v_size_raw     := v_rec.size_raw;
    v_stock_new    := v_rec.stock_qty;

    -- 2.4.1) Validaciones por ítem.
    if v_variant_id is null then
      raise exception
        'rpc_set_variant_size_stock_batch: item #% sin variant_id',
        v_rec.original_index;
    end if;

    if v_warehouse_id is null then
      raise exception
        'rpc_set_variant_size_stock_batch: item #% (variant_id=%) sin warehouse_id',
        v_rec.original_index, v_variant_id;
    end if;

    if v_stock_new is null then
      raise exception
        'rpc_set_variant_size_stock_batch: item #% (variant_id=%, warehouse_id=%) sin stock_qty',
        v_rec.original_index, v_variant_id, v_warehouse_id;
    end if;

    if v_stock_new < 0 then
      raise exception
        'rpc_set_variant_size_stock_batch: stock_qty negativo (%) en item #% (variant_id=%, warehouse_id=%)',
        v_stock_new, v_rec.original_index, v_variant_id, v_warehouse_id;
    end if;

    -- Normalizar size como lo hace rpc_move_size_stock para consistencia.
    v_size_norm := trim(both ' ' from coalesce(v_size_raw, ''));
    if v_size_norm ~ '^\d+(\.\d+)?$' then
      v_size_norm := split_part(v_size_norm, '.', 1);
    end if;

    if v_size_norm is null or v_size_norm = '' then
      raise exception
        'rpc_set_variant_size_stock_batch: size vacío en item #% (variant_id=%, warehouse_id=%). Para variantes sin talle usar rpc_set_variant_warehouse_stock_batch.',
        v_rec.original_index, v_variant_id, v_warehouse_id;
    end if;

    -- Existencia de variante.
    select exists (
      select 1 from public.product_variants where id = v_variant_id
    ) into v_variant_exists;

    if not v_variant_exists then
      raise exception
        'rpc_set_variant_size_stock_batch: variant_id % inexistente (item #%)',
        v_variant_id, v_rec.original_index;
    end if;

    -- Existencia de warehouse.
    select exists (
      select 1 from public.warehouses where id = v_warehouse_id
    ) into v_warehouse_exists;

    if not v_warehouse_exists then
      raise exception
        'rpc_set_variant_size_stock_batch: warehouse_id % inexistente (item #%)',
        v_warehouse_id, v_rec.original_index;
    end if;

    -- Consistencia: la variante debe admitir talles (tener al menos una fila
    -- en variant_sizes). Si no, es una variante sin talle y debe usar la RPC
    -- específica sin talle. Esto previene corrupción por uso equivocado.
    select exists (
      select 1 from public.variant_sizes vs where vs.variant_id = v_variant_id
    ) into v_variant_has_sizes;

    if not v_variant_has_sizes then
      raise exception
        'rpc_set_variant_size_stock_batch: variant_id % no tiene filas en variant_sizes; usar rpc_set_variant_warehouse_stock_batch (item #%).',
        v_variant_id, v_rec.original_index;
    end if;

    -- 2.4.2) Capturar stock_before con lock pesimista.
    -- Si la fila no existe, no hay nada que lockear; la inserción posterior
    -- se serializa por el unique(variant_id, size, warehouse_id) + ON CONFLICT.
    select stock_qty
      into v_stock_before
      from public.variant_size_warehouse_stock
      where variant_id   = v_variant_id
        and size         = v_size_norm
        and warehouse_id = v_warehouse_id
      for update;

    if not found then
      v_stock_before := 0;

      insert into public.variant_size_warehouse_stock
        (variant_id, size, warehouse_id, stock_qty)
      values
        (v_variant_id, v_size_norm, v_warehouse_id, v_stock_new)
      on conflict (variant_id, size, warehouse_id) do update
        set stock_qty  = excluded.stock_qty,
            updated_at = now();
    else
      if v_stock_before <> v_stock_new then
        update public.variant_size_warehouse_stock
          set stock_qty  = v_stock_new,
              updated_at = now()
          where variant_id   = v_variant_id
            and size         = v_size_norm
            and warehouse_id = v_warehouse_id;
      end if;
    end if;

    -- 2.4.3) Log en stock_history solo si hubo cambio real.
    if v_stock_before <> v_stock_new then
      v_change_type := case
        when v_stock_new > v_stock_before then 'load'
        else 'adjustment'
      end;

      insert into public.stock_history (
        product_id,
        variant_id,
        size,
        warehouse_id,
        change_type,
        stock_before,
        stock_after,
        quantity_changed,
        user_id,
        notes,
        source
      ) values (
        v_product_id,
        v_variant_id,
        v_size_norm,
        v_warehouse_id,
        v_change_type,
        v_stock_before,
        v_stock_new,
        v_stock_new - v_stock_before,
        v_user_id,
        null,
        v_source
      );

      v_changed_items := v_changed_items + 1;

      v_details := v_details || jsonb_build_object(
        'variant_id',   v_variant_id,
        'size',         v_size_norm,
        'warehouse_id', v_warehouse_id,
        'before',       v_stock_before,
        'after',        v_stock_new,
        'change_type',  v_change_type
      );
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'applied_items',     v_total_items,
    'changed_items',     v_changed_items,
    'skipped_unchanged', v_skipped,
    'details',           v_details,
    'kept',              coalesce(v_kept, '[]'::jsonb),
    'source',            v_source
  );
end
$$;

select pg_notify('pgrst', 'reload schema');

commit;
