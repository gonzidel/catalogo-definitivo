import { NextRequest, NextResponse } from "next/server";
import { findSoldOut } from "@/lib/search/sold-out-server";

export const dynamic = "force-dynamic";

const MAX_QUERY = 60;

/** Modelos agotados que coinciden con la búsqueda (solo lectura pública). */
export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  if (q.length < 2 || q.length > MAX_QUERY) return NextResponse.json({ products: [] });

  try {
    const products = await findSoldOut(q);
    return NextResponse.json(
      { products },
      { headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300" } }
    );
  } catch (err) {
    console.error("[/api/search/sin-stock] error:", err);
    return NextResponse.json({ products: [] }, { status: 500 });
  }
}
