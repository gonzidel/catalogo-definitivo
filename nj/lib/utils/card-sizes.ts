import { compareCatalogSizes, normalizeSize } from "@/lib/utils/size-normalizer";

const MAX_VISIBLE = 6;

/**
 * Talles disponibles para la tarjeta del catálogo.
 * Solo usa "35 al 40" si están todos los del medio: con huecos los lista,
 * para no prometer un talle que no hay.
 */
export function formatCardSizes(talles: string[]): string {
  const sizes = [...new Set(talles.map((t) => normalizeSize(t)).filter(Boolean))].sort(
    compareCatalogSizes
  );
  if (sizes.length === 0) return "";
  // Talle único no ayuda a decidir: no ocupa lugar en la tarjeta.
  if (sizes.length === 1 && /^(u|[uú]nic[oa])$/i.test(sizes[0])) return "";
  const allNumeric = sizes.every((s) => /^\d+$/.test(s));
  const contiguous =
    allNumeric && sizes.every((s, i) => i === 0 || Number(s) === Number(sizes[i - 1]) + 1);
  if (contiguous && sizes.length >= 3) return `${sizes[0]} al ${sizes[sizes.length - 1]}`;
  if (sizes.length <= MAX_VISIBLE) return sizes.join(" · ");
  return `${sizes.slice(0, MAX_VISIBLE).join(" · ")} +${sizes.length - MAX_VISIBLE}`;
}
