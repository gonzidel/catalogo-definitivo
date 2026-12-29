/** npx tsx lib/search/sold-out.selftest.ts */
import type { GroupedProduct } from "@/types/catalog";
import { isOffersQuery } from "@/lib/search/base-synonyms";
import { buildSeedSearchDictionary } from "@/lib/search/seed-data";
import {
  codeSearchPatterns,
  matchSoldOutByCode,
  matchSoldOutByWords,
  shouldLookupSoldOut,
  similarInStock,
  soldOutFromRow,
} from "@/lib/search/sold-out";
import { searchProductsDetailed } from "@/lib/utils/search";

let failed = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
  if (!ok) failed += 1;
}

const row = (name: string, tag1: string, tag2: string, extra: { price?: number; url?: string | null; active?: boolean } = {}) => ({
  name,
  description: "",
  category: "Calzado",
  last_published_at: "2026-12-01T00:00:00Z",
  product_variants: [{
    color: "Negro",
    price: extra.price ?? 20000,
    active: extra.active ?? true,
    variant_images: [{ url: extra.url === undefined ? "https://x/y.jpg" : extra.url, position: 1 }],
  }],
  product_tags: [{ tag1: { name: tag1 }, tag2: { name: tag2 } }],
});

const inStock = (art: string, tag1: string, tag2: string, talles = ["36", "37"]): GroupedProduct => ({
  ...soldOutFromRow(row(art, tag1, tag2))!,
  Precio: 20000,
  hasAnyStock: true,
  DetalleColor: [{
    color: "Negro", hex_color: null, ColorDisplayNumber: null, talles, images: ["https://x/y.jpg"],
    Precio: 20000, OfertaActiva: false, PrecioOferta: "", PromoActiva: "", hasStock: true,
  }],
});

const dict = buildSeedSearchDictionary();
const stock = [
  inStock("R3167", "Remera", "Lisa"),
  inStock("A301", "Zapatilla", "Pancha"),
  inStock("66", "Sandalia", "Bajita"),
  inStock("1100", "Bota", "Caña Alta"),
  inStock("140", "Estileto", "Taco Alto"),
  inStock("Z97", "Niños", "Guillermina"),
  inStock("2100", "Calzado", "Guillermina"),
];
const codes = (q: string) =>
  searchProductsDetailed(stock, q, dict).hits.map((h) => h.product.Articulo);

// Lo que sí hay
check("art. 301 → A301", codes("art. 301")[0] === "A301");
check("art301 pegado → A301", codes("art301")[0] === "A301");
check("3167 → R3167", codes("3167")[0] === "R3167");
check("66 es artículo, no talle", codes("66")[0] === "66");
check("zandalias → sandalia", codes("zandalias").includes("66"));
check("botas largas → caña alta", codes("botas largas").includes("1100"));
check("taco aguja → estileto", codes("taco aguja").includes("140"));
check("nena → niños", codes("nena").includes("Z97"));
const size = searchProductsDetailed(stock, "zapatilla talle 45", dict);
check("sin ese talle: muestra y avisa", size.mode === "relaxed" && size.dropped.includes("talle 45"));
check("texanas bajas no trae sandalias bajas", codes("texanas bajas").length === 0);
check("2 por 24 no busca 'por'", isOffersQuery("2 por 24"));

// Ofertas
for (const q of ["promo", "Ofertas", "2x1", "2x24min", "2 pares×$24000"]) {
  check(`ofertas: ${q}`, isOffersQuery(q));
}
for (const q of ["sandalias en oferta", "2100", "2 xl", "remera"]) {
  check(`no es ofertas: ${q}`, !isOffersQuery(q));
}

// Agotados
check("sin foto no se muestra", soldOutFromRow(row("X1", "Bota", "", { url: null })) === null);
check("precio 0 no se muestra", soldOutFromRow(row("X2", "Bota", "", { price: 0 })) === null);
check("variante de baja no se muestra", soldOutFromRow(row("X3", "Bota", "", { active: false })) === null);
const pool = [row("CLARA", "Texanas", "Caña Alta"), row("R3149", "Vestido", "Largo"), row("DOUF", "Ojota", "Full Plastic")]
  .map((r) => soldOutFromRow(r)!);
check("agotado nunca es comprable", pool.every((p) => p.hasAnyStock === false && p.Precio === null));
check("r3149 por código", matchSoldOutByCode(pool, "art. r3149")[0]?.Articulo === "R3149");
check("3149 por código", matchSoldOutByCode(pool, "3149")[0]?.Articulo === "R3149");
check("botas texanas por palabras", matchSoldOutByWords(pool, "botas texanas", dict)[0]?.Articulo === "CLARA");
check("texanas 35 por palabras", matchSoldOutByWords(pool, "texanas 35", dict)[0]?.Articulo === "CLARA");
const asObject = soldOutFromRow({ ...row("X4", "Bota", "Baja"), product_tags: { tag1: { name: "Bota" }, tag2: null } });
check("tags como objeto (respuesta real)", asObject?.Filtro1 === "Bota");
check("301 no muestra 3011", matchSoldOutByWords([soldOutFromRow(row("3011", "Bota", ""))!], "301", dict).length === 0);
check("patrón de código", codeSearchPatterns("R3149").join() === "r%3149");
check("patrón seguro", codeSearchPatterns("a,b)").every((p) => /^[a-z0-9ñ%]+$/.test(p)));
check("no consulta si ya hay", !shouldLookupSoldOut("sandalias", stock, "exact"));
check("consulta si no hay", shouldLookupSoldOut("texanas", [], "suggest"));
check("consulta código que no está", shouldLookupSoldOut("r3149", stock, "exact"));
check("no consulta si falta el talle", !shouldLookupSoldOut("zapatilla talle 45", stock, "relaxed"));
const similar = similarInStock(pool[0], stock);
check("texanas → botas con stock", similar.sameType && similar.products[0]?.Articulo === "1100");

if (failed) {
  console.error(`${failed} FAIL`);
  process.exit(1);
}
console.log("ALL PASS");
