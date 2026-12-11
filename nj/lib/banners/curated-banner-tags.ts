export const CURATED_TAG = "__curated__";
export const CURATED_SPECIAL_TAG = "__curated_special__";
export const CURATED_PUBLIC_TAGS = [CURATED_TAG, CURATED_SPECIAL_TAG] as const;

export type SpecialBannerMeta = {
  overline: string;
  ctaLabel: string;
  /** Fondo del banner (hex #rrggbb). */
  bgColor: string;
  /** Color de etiqueta, subtítulo y fondo del botón (hex #rrggbb). */
  accentColor: string;
};

export const DEFAULT_SPECIAL_BANNER_COLORS = {
  bgColor: "#3d2b1f",
  accentColor: "#d4a373",
} as const;

const DEFAULT_SPECIAL_META: SpecialBannerMeta = {
  overline: "OCASIÓN ESPECIAL",
  ctaLabel: "Ver selección",
  bgColor: DEFAULT_SPECIAL_BANNER_COLORS.bgColor,
  accentColor: DEFAULT_SPECIAL_BANNER_COLORS.accentColor,
};

/** Normaliza a #rrggbb o null si no es un hex válido. */
export function normalizeBannerHexColor(
  value: string | null | undefined
): string | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const withHash = raw.startsWith("#") ? raw : `#${raw}`;
  const short = /^#([0-9a-fA-F]{3})$/.exec(withHash);
  if (short) {
    const [r, g, b] = short[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(withHash)) return withHash.toLowerCase();
  return null;
}

export function parseSpecialBannerMeta(
  description: string | null | undefined
): SpecialBannerMeta {
  if (!description?.trim()) return { ...DEFAULT_SPECIAL_META };

  try {
    const parsed = JSON.parse(description) as Partial<SpecialBannerMeta>;
    return {
      overline: String(parsed.overline ?? DEFAULT_SPECIAL_META.overline).trim(),
      ctaLabel: String(parsed.ctaLabel ?? DEFAULT_SPECIAL_META.ctaLabel).trim(),
      bgColor:
        normalizeBannerHexColor(parsed.bgColor) || DEFAULT_SPECIAL_META.bgColor,
      accentColor:
        normalizeBannerHexColor(parsed.accentColor) ||
        DEFAULT_SPECIAL_META.accentColor,
    };
  } catch {
    return {
      overline: description.trim(),
      ctaLabel: DEFAULT_SPECIAL_META.ctaLabel,
      bgColor: DEFAULT_SPECIAL_META.bgColor,
      accentColor: DEFAULT_SPECIAL_META.accentColor,
    };
  }
}

export function serializeSpecialBannerMeta(meta: SpecialBannerMeta): string {
  return JSON.stringify({
    overline: meta.overline.trim() || DEFAULT_SPECIAL_META.overline,
    ctaLabel: meta.ctaLabel.trim() || DEFAULT_SPECIAL_META.ctaLabel,
    bgColor:
      normalizeBannerHexColor(meta.bgColor) || DEFAULT_SPECIAL_META.bgColor,
    accentColor:
      normalizeBannerHexColor(meta.accentColor) ||
      DEFAULT_SPECIAL_META.accentColor,
  });
}

/** Estilos inline para `--csb-bg` / `--csb-accent` en el root del banner. */
export function specialBannerColorStyle(
  meta: Pick<SpecialBannerMeta, "bgColor" | "accentColor">
): { ["--csb-bg"]: string; ["--csb-accent"]: string } {
  return {
    "--csb-bg":
      normalizeBannerHexColor(meta.bgColor) || DEFAULT_SPECIAL_META.bgColor,
    "--csb-accent":
      normalizeBannerHexColor(meta.accentColor) ||
      DEFAULT_SPECIAL_META.accentColor,
  };
}
