/**
 * Precios del carrito vs precio vigente.
 *
 * `cart_items.price_snapshot` / `CartItem.price_snapshot` se copia una sola vez al agregar.
 * Si una oferta termina (o empieza) después, el carrito sigue mostrando el precio viejo
 * aunque el checkout cobre `get_effective_price`. Este módulo es la parte pura (sin red)
 * que compara el carrito con los precios vigentes, para avisar a la clienta y que acepte.
 *
 * Fuente de los precios vigentes: `fn_effective_price_batch` (misma autoridad que el checkout).
 */

/** Diferencias menores a esto (en pesos) no se avisan: ruido de decimales. */
export const PRICE_CHANGE_TOLERANCE = 0.5;

export type FreshVariantPrice = {
  list_price: number;
  effective_price: number;
  is_offer: boolean;
};

export type FreshPriceByVariant = Map<string, FreshVariantPrice>;

export type PricedCartLine = {
  variant_id: string;
  product_name: string;
  color: string;
  price_snapshot: number;
  is_offer?: boolean;
  synced?: boolean;
};

export type CartPriceChange = {
  variantId: string;
  productName: string;
  color: string;
  oldPrice: number;
  newPrice: number;
  oldWasOffer: boolean;
  newIsOffer: boolean;
  direction: "up" | "down";
};

function isUsableFreshPrice(fresh: FreshVariantPrice | undefined): fresh is FreshVariantPrice {
  return (
    fresh !== undefined &&
    Number.isFinite(fresh.effective_price) &&
    fresh.effective_price > 0
  );
}

function priceDiffers(a: number, b: number): boolean {
  return Math.abs(Number(a) - Number(b)) >= PRICE_CHANGE_TOLERANCE;
}

/**
 * Cambios de precio por variante (un aviso por color, no por talle).
 * Sin precio vigente utilizable para una variante: no hay cambio que avisar
 * (variante inactiva, respuesta incompleta). El checkout igual cobra el vigente.
 */
export function diffCartPrices(
  items: readonly PricedCartLine[],
  fresh: FreshPriceByVariant
): CartPriceChange[] {
  const changes: CartPriceChange[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const row = fresh.get(item.variant_id);
    if (!isUsableFreshPrice(row)) continue;
    if (!priceDiffers(item.price_snapshot, row.effective_price)) continue;

    const key = `${item.variant_id}__${Number(item.price_snapshot)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    changes.push({
      variantId: item.variant_id,
      productName: item.product_name,
      color: item.color,
      oldPrice: Number(item.price_snapshot),
      newPrice: row.effective_price,
      oldWasOffer: item.is_offer === true,
      newIsOffer: row.is_offer,
      direction: row.effective_price > Number(item.price_snapshot) ? "up" : "down",
    });
  }

  return changes;
}

/** Texto corto del motivo, para mostrar bajo el producto en el aviso. */
export function describePriceChange(change: CartPriceChange): string {
  if (change.oldWasOffer && !change.newIsOffer) return "Terminó la oferta";
  if (!change.oldWasOffer && change.newIsOffer) return "Ahora está en oferta";
  return change.direction === "down" ? "Bajó el precio" : "Subió el precio";
}

/**
 * Aplica los precios vigentes a TODAS las líneas con precio utilizable:
 * `price_snapshot` y `is_offer` salen del precio vigente. Solo marca `synced:false`
 * las líneas cuyo precio cambió. Se usa cuando la clienta acepta el aviso.
 */
export function applyFreshPrices<T extends PricedCartLine>(
  items: readonly T[],
  fresh: FreshPriceByVariant
): T[] {
  return items.map((item) => {
    const row = fresh.get(item.variant_id);
    if (!isUsableFreshPrice(row)) return item;
    const priceChanged = priceDiffers(item.price_snapshot, row.effective_price);
    const offerChanged = (item.is_offer === true) !== row.is_offer;
    if (!priceChanged && !offerChanged) return item;
    return {
      ...item,
      price_snapshot: priceChanged ? row.effective_price : item.price_snapshot,
      is_offer: row.is_offer,
      synced: priceChanged ? false : item.synced,
    };
  });
}

/**
 * Corrige solo la marca de oferta (🔥) en líneas cuyo precio NO cambió.
 * Cubre el carrito cargado en otro dispositivo: `is_offer` no existe en la base y
 * antes solo sobrevivía en localStorage. Devuelve la MISMA referencia si no hay nada
 * que corregir (evita ciclos al guardar en el store).
 */
export function reconcileOfferFlags<T extends PricedCartLine>(
  items: readonly T[],
  fresh: FreshPriceByVariant
): readonly T[] {
  let changed = false;
  const next = items.map((item) => {
    const row = fresh.get(item.variant_id);
    if (!isUsableFreshPrice(row)) return item;
    if (priceDiffers(item.price_snapshot, row.effective_price)) return item;
    if ((item.is_offer === true) === row.is_offer) return item;
    changed = true;
    return { ...item, is_offer: row.is_offer };
  });
  return changed ? next : items;
}
