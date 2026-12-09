// admin/fit-order-equivalences.js — Anexa factory_size a order_items sin mutar históricos.
import { supabase as supabaseClient } from "../scripts/supabase-client.js?v=m260607";
import { getSizeEquivalences } from "./fit-module-api.js?v=m260607";
import { buildFactoryLookup } from "./fit-size-labels-display.js?v=m260607";

/**
 * Devuelve el pedido con `product_id` y `factory_size` informativos en cada ítem.
 * Si 422 no está o falla la lectura, regresa el pedido original.
 */
export async function attachFactorySizesToOrder(order, client = supabaseClient) {
  if (!order?.order_items?.length) return order;

  const variantIds = [
    ...new Set(order.order_items.map((item) => item.variant_id).filter(Boolean)),
  ];
  if (!variantIds.length) return order;

  try {
    const { data: variants, error: variantsError } = await client
      .from("product_variants")
      .select("id, product_id")
      .in("id", variantIds);
    if (variantsError) throw variantsError;

    const productIdByVariant = new Map(
      (variants || []).map((variant) => [variant.id, variant.product_id])
    );
    const productIds = [
      ...new Set((variants || []).map((variant) => variant.product_id).filter(Boolean)),
    ];
    const equivalences = productIds.length ? await getSizeEquivalences(productIds) : {};
    const factoryLookup = buildFactoryLookup(equivalences);

    return {
      ...order,
      order_items: order.order_items.map((item) => {
        const productId = productIdByVariant.get(item.variant_id);
        const factorySize = factoryLookup
          .get(String(productId || ""))
          ?.get(String(item.size || "").trim());
        return {
          ...item,
          product_id: productId || null,
          factory_size: factorySize || null,
        };
      }),
    };
  } catch (error) {
    console.warn("Equivalencias de fábrica no disponibles para el pedido:", error);
    return order;
  }
}
