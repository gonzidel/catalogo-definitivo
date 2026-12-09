/**
 * Guardas de identidad de guía ML (Fase 1).
 * Conservador: no recrea guías históricas; bloquea solo altas nuevas incompatibles/indeterminadas.
 * No toca stock ni ítems ya publicados.
 */

export type PublishedGuideRow = {
  id: string;
  ml_chart_id: string | null;
  guide_content_hash: string | null;
  hash_status: string | null;
  status: string;
  size_chart_id: string | null;
};

export type PublishedGuidesSnapshot = {
  listingCount: number;
  meliSizeChartIds: string[];
  mlChartIds: string[];
  guides: PublishedGuideRow[];
  unresolvedGridIds: string[];
};

export type GuideGateResult =
  | { ok: true; reason: "no_published" | "compatible_verified"; reuseGuideId: string | null }
  | { ok: false; kind: string; detail: string };

/** Extrae SIZE_GRID_ID desde ml_response de un listing (atributos ML o texto). */
export function sizeGridIdFromMlResponse(mlResponse: unknown): string | null {
  if (!mlResponse || typeof mlResponse !== "object") return null;
  const attrs = (mlResponse as { attributes?: unknown }).attributes;
  if (Array.isArray(attrs)) {
    for (const a of attrs) {
      if (!a || typeof a !== "object") continue;
      const row = a as { id?: string; value_name?: string; value_id?: string };
      if (row.id === "SIZE_GRID_ID") {
        const v = row.value_name ?? row.value_id;
        if (v != null && String(v).trim() !== "") return String(v).trim();
      }
    }
  }
  return null;
}

/** true si la guía histórica no puede tratarse como identidad verificada alineada al hash actual. */
export function guideNeedsManualVerify(
  g: Pick<PublishedGuideRow, "guide_content_hash" | "hash_status">,
  currentHash: string | null,
): boolean {
  const status = g.hash_status;
  if (status === "pending_verify" || status === "unreconstructable" || status === "incompatible") {
    return true;
  }
  if (!g.guide_content_hash) return true;
  if (currentHash && g.guide_content_hash !== currentHash) return true;
  return false;
}

/**
 * Decide si se puede crear/publicar con la identidad actual.
 * - Sin publicaciones: OK (se puede crear guía nueva).
 * - Con publicaciones: solo OK si todas las guías resueltas están verified y coinciden con currentHash.
 * - Grid en listing sin fila local, o guía pending/incompatible/sin hash: bloquea con issue.
 */
export function evaluateGuideGate(
  snap: PublishedGuidesSnapshot,
  currentHash: string | null,
): GuideGateResult {
  if (snap.listingCount === 0) {
    return { ok: true, reason: "no_published", reuseGuideId: null };
  }

  if (snap.unresolvedGridIds.length > 0) {
    return {
      ok: false,
      kind: "guia_publicada_indeterminada",
      detail: `Publicaciones con SIZE_GRID_ID sin fila local: ${snap.unresolvedGridIds.slice(0, 5).join(",")}. No crear guía nueva; resolver a mano.`,
    };
  }

  if (!snap.guides.length) {
    return {
      ok: false,
      kind: "guia_publicada_indeterminada",
      detail: "Hay publicaciones activas pero no se pudo asociar ninguna guía local (sin meli_size_chart_id ni SIZE_GRID_ID).",
    };
  }

  for (const g of snap.guides) {
    if (guideNeedsManualVerify(g, currentHash)) {
      const st = g.hash_status ?? "sin_hash";
      return {
        ok: false,
        kind: "guia_historica_pendiente_verificar",
        detail: `Guía histórica ${g.ml_chart_id ?? g.id} (${st}) no verificada frente al hash actual. Mantener publicaciones; bloquear altas nuevas.`,
      };
    }
  }

  const hashes = [...new Set(snap.guides.map((g) => g.guide_content_hash).filter(Boolean))];
  if (hashes.length > 1) {
    return {
      ok: false,
      kind: "guia_de_talles_dispar",
      detail: "Publicaciones del producto usan más de una guide_content_hash verificada.",
    };
  }

  if (currentHash && hashes[0] && hashes[0] !== currentHash) {
    return {
      ok: false,
      kind: "guia_de_talles_dispar",
      detail: "El hash actual de la tabla difiere del de las publicaciones existentes.",
    };
  }

  return {
    ok: true,
    reason: "compatible_verified",
    reuseGuideId: snap.guides[0]?.id ?? null,
  };
}

/** Carga publicaciones del producto y resuelve guías por FK o SIZE_GRID_ID histórico. */
export async function loadPublishedGuides(sb: any, productId: string): Promise<PublishedGuidesSnapshot> {
  const { data: variants } = await sb.from("product_variants").select("id").eq("product_id", productId);
  const vids = (variants ?? []).map((v: { id: string }) => v.id);
  if (!vids.length) {
    return { listingCount: 0, meliSizeChartIds: [], mlChartIds: [], guides: [], unresolvedGridIds: [] };
  }

  const { data: pubs } = await sb.from("meli_listings")
    .select("id, meli_size_chart_id, ml_response")
    .eq("status", "published")
    .in("variant_id", vids)
    .limit(200);

  const listings = pubs ?? [];
  const meliSizeChartIds = [...new Set(
    listings.map((l: { meli_size_chart_id?: string | null }) => l.meli_size_chart_id).filter(Boolean),
  )] as string[];

  const mlChartIds = [...new Set(
    listings.map((l: { ml_response?: unknown }) => sizeGridIdFromMlResponse(l.ml_response)).filter(Boolean),
  )] as string[];

  const guidesById = new Map<string, PublishedGuideRow>();

  if (meliSizeChartIds.length) {
    const { data: byFk } = await sb.from("meli_size_charts")
      .select("id, ml_chart_id, guide_content_hash, hash_status, status, size_chart_id")
      .in("id", meliSizeChartIds);
    for (const g of byFk ?? []) guidesById.set(g.id, g);
  }

  if (mlChartIds.length) {
    const { data: byGrid } = await sb.from("meli_size_charts")
      .select("id, ml_chart_id, guide_content_hash, hash_status, status, size_chart_id")
      .in("ml_chart_id", mlChartIds);
    for (const g of byGrid ?? []) guidesById.set(g.id, g);
  }

  const knownMlIds = new Set(
    [...guidesById.values()].map((g) => g.ml_chart_id).filter(Boolean) as string[],
  );
  const unresolvedGridIds = mlChartIds.filter((id) => !knownMlIds.has(id));

  // Listings sin FK ni SIZE_GRID parseable cuentan como indeterminados si hay pubs.
  const anyAssoc = meliSizeChartIds.length > 0 || mlChartIds.length > 0;
  if (listings.length > 0 && !anyAssoc) {
    return {
      listingCount: listings.length,
      meliSizeChartIds,
      mlChartIds,
      guides: [],
      unresolvedGridIds: ["__missing_size_grid__"],
    };
  }

  return {
    listingCount: listings.length,
    meliSizeChartIds,
    mlChartIds,
    guides: [...guidesById.values()],
    unresolvedGridIds,
  };
}

export async function gateNewGuideOrPublish(
  sb: any,
  productId: string,
  currentHash: string | null,
): Promise<GuideGateResult> {
  const snap = await loadPublishedGuides(sb, productId);
  return evaluateGuideGate(snap, currentHash);
}

export async function isGuidePublishPaused(sb: any): Promise<boolean> {
  const { data } = await sb.from("meli_settings").select("pause_guide_and_publish").eq("id", true).maybeSingle();
  return data?.pause_guide_and_publish === true;
}
