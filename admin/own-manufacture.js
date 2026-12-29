// admin/own-manufacture.js
// FYL es fabricación propia: su stock (unas 1.000 unidades por talle) es a propósito,
// se fabrica a pedido. Un faltante puntual no debe vaciar el talle en la web.
// El control que manda está en rpc_admin_zero_variant_size_stock (SQL 435); esto
// solo evita hacer una pregunta que el servidor va a ignorar.
export const OWN_MANUFACTURE_SUPPLIER_CODE = "FYL";

export async function isOwnManufactureVariant(supabase, variantId) {
  if (!variantId) return false;
  const { data, error } = await supabase
    .from("product_variants")
    .select("products(suppliers(code))")
    .eq("id", variantId)
    .maybeSingle();
  if (error) return false;
  return data?.products?.suppliers?.code === OWN_MANUFACTURE_SUPPLIER_CODE;
}
