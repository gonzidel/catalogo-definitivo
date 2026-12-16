import { NextResponse } from "next/server";
import { getPublicCatalogClient } from "@/lib/supabase/public-catalog";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const fields = 'variant_id,Articulo,Descripcion,Color,Categoria,FechaPublicacion,Precio,"Imagen Principal","Imagen 1","Imagen 2","Imagen 3",OfertaActiva,PrecioOferta,PromoActiva,OfferCampaignId,OfferImageUrl,OfferTitle,ColorHex,ColorDisplayNumber';
const pageSize = 500;

type Row = {
  variant_id: string;
  Color: string;
  PromoActiva: string;
  OfertaActiva: boolean;
  PrecioOferta: string;
  FechaPublicacion: string | null;
};

export async function GET() {
  try {
    const db = getPublicCatalogClient();
    const now = new Date();
    const day = now.toLocaleDateString("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" });
    const start = new Date(day + "T00:00:00-03:00");
    const rows: Row[] = [];
    // Apply the filter before pagination: a campaign may contain old articles.
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await db.from("catalog_public_available_view")
        .select(fields)
        .or(`FechaPublicacion.gte.${start.toISOString()},OfertaActiva.eq.true,PromoActiva.neq.`)
        .order("variant_id").range(offset, offset + pageSize - 1);
      if (error) throw error;
      rows.push(...(data as unknown as Row[]));
      if (data.length < pageSize) break;
    }

    // The view coalesces the product timestamp. Only the variants of the
    // colors selected in admin/publications.js were actually marked.
    const variants = new Map<string, {product_id: string; last_published_at: string | null}>();
    for (let i = 0; i < rows.length; i += 100) {
      const { data, error } = await db.from("product_variants")
        .select("id,product_id,last_published_at")
        .in("id", rows.slice(i, i + 100).map(r => r.variant_id));
      if (error) throw error;
      for (const variant of data) variants.set(variant.id, variant);
    }

    // Match the view's most recent active offer per product/color. Never
    // derive the actual price or eligibility from this auxiliary query.
    const created = new Map<string, string>();
    if (rows.some(row => row.OfertaActiva)) {
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await db.from("color_price_offers")
          .select("product_id,color,created_at")
          .eq("status", "active").lte("start_date", "today").gte("end_date", "today")
          .order("created_at", {ascending:false}).order("id")
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        for (const item of data) {
          const key = item.product_id + "|" + item.color;
          if (!created.has(key)) created.set(key, item.created_at);
        }
        if (data.length < pageSize) break;
      }
    }
    const result = rows.flatMap(row => {
      const variant = variants.get(row.variant_id);
      const stamp = variant?.last_published_at;
      const today = stamp && Date.parse(stamp) >= +start && Date.parse(stamp) <= +now;
      if (!today && !row.PromoActiva && !row.OfertaActiva) return [];
      return [{
        ...row,
        FechaPublicacion: today ? stamp : null,
        OfferCreatedAt: row.OfertaActiva ? created.get(variant?.product_id + "|" + row.Color) : null,
      }];
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[tv] catalog", error);
    return NextResponse.json({ error: "catalog_fetch_failed" }, { status: 502 });
  }
}
