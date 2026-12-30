/** Motivos de baja al desarmar un pedido. Los ids van en el CHECK de `order_dismantle_reasons` (438). */
export const DISMANTLE_REASONS = [
  { id: "no_respondio", label: "No respondió" },
  { id: "ya_no_lo_quiere", label: "Ya no lo quiere" },
  { id: "pago_o_envio", label: "No llegó con el pago o el envío" },
  { id: "falto_producto", label: "Faltó un producto o talle" },
  { id: "rearmado", label: "Se rearmó en otro pedido" },
  { id: "prueba_o_duplicado", label: "Era una prueba o estaba duplicado" },
  { id: "otro", label: "Otro" },
] as const;

export type DismantleReasonId = (typeof DISMANTLE_REASONS)[number]["id"];
