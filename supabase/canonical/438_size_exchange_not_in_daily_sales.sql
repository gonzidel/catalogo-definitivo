-- 438: los cambios directos de talle no suman en Ventas Diarias.
-- NO APLICADO. Requiere OK de Gonzalo.
-- Solo omite ventas de $0 marcadas [SIZE_EXCHANGE]. El resto, incluidos los cambios
-- por otro producto marcados [EXCHANGE], se registra igual que antes.
-- No modifica filas existentes. Reversión: 438_ROLLBACK_size_exchange_not_in_daily_sales.sql
CREATE OR REPLACE FUNCTION public.register_local_sale_to_daily_sales()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_customer_name text;
  v_sale_time time;
  v_total_items int;
begin
  -- Cambio directo de talle desde Caja: mueve stock, no es una venta.
  if NEW.total_amount = 0 and position('[SIZE_EXCHANGE]' in coalesce(NEW.notes, '')) > 0 then
    return NEW;
  end if;

  if NEW.customer_id is not null then
    select coalesce(
      nullif(trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''),
      'Cliente sin nombre'
    )
    into v_customer_name
    from public.public_sales_customers
    where id = NEW.customer_id;
  else
    v_customer_name := 'Cliente sin nombre';
  end if;

  v_sale_time := ((NEW.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::time);
  v_total_items := NEW.item_count;

  insert into public.daily_sales (
    public_sale_id,
    sale_date,
    sale_type,
    sale_time,
    customer_name,
    product_quantity,
    sale_amount,
    created_by
  ) values (
    NEW.id,
    (NEW.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
    'local',
    v_sale_time,
    v_customer_name,
    v_total_items,
    NEW.total_amount,
    NEW.sold_by
  )
  on conflict (public_sale_id) do nothing;

  return NEW;
end;
$function$;
