/**
 * Mínimo de compra web: 1 producto, de forma PERMANENTE.
 * Decisión de Gonzalo del 2026-12-30 (docs/02_MODELO_NEGOCIO.md).
 *
 * Nació como promo de Cyber Monday: por eso los nombres TEMP_*. No hay fecha de
 * fin y no hay que apagarlos. Los flags y los textos con 4 quedan solo como
 * vuelta atrás si el negocio cambia de decisión.
 */

/** false = vuelve el mínimo 4 (salvo zona retiro local corto, que ya es 1). */
export const TEMP_MIN_ONE_ENABLED = true;

/** false = recomendados solo si falta mínimo (o retiro diferido). */
export const TEMP_RECOMMENDED_ALWAYS_ON = true;

/** false = textos públicos con mínimo 4. */
export const TEMP_PUBLIC_COPY_MIN_ONE = true;

/** false = banner original "COMPRA MÍNIMA / 4 productos combinables". */
export const TEMP_CYBER_BANNER = true;

/** Copys públicos vigentes (solo se usan si TEMP_PUBLIC_COPY_MIN_ONE). */
export const TEMP_PUBLIC_COPY = {
  howtoTitle: "Comprá por mayor desde 1 producto",
  howtoLead:
    "Podés comprar desde 1 producto y combinar modelos, talles y colores. Elegís en la web y después coordinamos el pago y la entrega.",
  howtoStep3:
    "Podés seguir agregando productos a tu pedido durante 7 días sin costo. Cuando tengas todo lo que querés, cerralo para que lo preparemos.",
  howtoFinalCta:
    "Entrá al catálogo, elegí tus productos y cerrá el pedido cuando quieras.",
  guideCloseStep:
    "Cuando ya no quieras sumar productos, cerrás el pedido. Podés cerrarlo desde 1 producto.",
  faqCombine:
    "Sí. Podés comprar desde 1 producto y combinar lo que quieras.",
  seoMinPhrase: "compra mínima de 1 producto",
} as const;

export const TEMP_PUBLIC_COPY_ORIGINAL = {
  howtoTitle: "Comprá por mayor desde 4 productos",
  howtoLead:
    "Mínimo 4 productos: combinás modelos, talles y colores como quieras. Elegís en la web y después coordinamos el pago y la entrega.",
  howtoStep3:
    "Podés seguir agregando productos a tu pedido durante 7 días sin costo. Cuando llegues al mínimo de 4 unidades, cerralo para que lo preparemos.",
  howtoFinalCta:
    "Entrá al catálogo, elegí tus productos y cerrá el pedido cuando llegues al mínimo.",
  guideCloseStep:
    "Cuando llegues al mínimo y ya no quieras sumar productos, cerrás el pedido.",
  faqCombine: "Sí. El mínimo es 4 productos y los combinás como quieras.",
  seoMinPhrase: "compra mínima de 4 productos surtidos",
} as const;

export function getPublicMinCopy() {
  return TEMP_PUBLIC_COPY_MIN_ONE ? TEMP_PUBLIC_COPY : TEMP_PUBLIC_COPY_ORIGINAL;
}

export const TEMP_CYBER_BANNER_COPY = {
  titleLead: "Comprá por mayor",
  titleStrong: "desde 1 producto",
  lineFull: "Combiná modelos, talles y colores. Tenés 7 días para sumar más.",
  lineCatalog: "Consultá por WhatsApp y coordinamos tu pedido",
  cta: "Ver cómo comprar",
  /** El control de producción busca este texto en el inicio (test/smoke-prod-nj-markers.mjs). */
  ariaLabel: "Comprá por mayor desde 1 producto. Ver cómo comprar",
  imageSrc: "/assets/promo-bolsa.webp",
} as const;
