import Image from "next/image";
import Link from "next/link";
import { resolveImageSrc } from "@/lib/cloudinary";
import { formatARS } from "@/lib/utils/catalog";
import { getColorEffectivePrice } from "@/lib/utils/variant-price";
import type { OfertaBannerItem } from "@/lib/banners/ofertas-destacadas";

/**
 * Tarjeta del banner de Ofertas: foto principal (con el código del artículo), precio de lista tachado,
 * precio de oferta y porcentaje de descuento. Sin rebaja real no se muestran el tachado ni el porcentaje.
 * Sin círculos de colores ni leyenda "Precio por Mayor". El color mostrado es siempre el que está
 * en oferta, así que el precio coincide con el de la ficha (`?color=`).
 */
export function OfertaCarouselCard({ item }: { item: OfertaBannerItem }) {
  const { product, color, price } = item;
  const { normalPrice, savings } = getColorEffectivePrice(color, product);
  const discountPct = savings > 0 ? Math.floor((savings / normalPrice) * 100) : 0;
  const oldPriceLabel = savings > 0 ? `, antes ${formatARS(normalPrice)}` : "";
  const src = resolveImageSrc(color.images?.[0] ?? product.VariantePrincipal);
  const href = `/producto/${encodeURIComponent(product.Articulo)}?color=${encodeURIComponent(color.color)}`;

  return (
    <Link
      href={href}
      className="fyl-originals-card ofertas-card"
      data-ga-product={product.Articulo}
      aria-label={`${product.Articulo} en oferta a ${formatARS(price)}${oldPriceLabel}`}
    >
      <div className="fyl-originals-card-image ofertas-card__image">
        {src ? (
          <Image
            src={src}
            alt={product.Articulo}
            fill
            sizes="(min-width: 1024px) 220px, 110px"
            style={{ objectFit: "cover" }}
          />
        ) : (
          <div className="skeleton-shimmer" style={{ width: "100%", height: "100%" }} />
        )}
        <div className="fyl-originals-badge">{product.Articulo}</div>
        {discountPct > 0 && <span className="ofertas-card__discount">-{discountPct}%</span>}
      </div>
      <div className="fyl-originals-card-content ofertas-card__content">
        {savings > 0 && <s className="ofertas-card__old-price">{formatARS(normalPrice)}</s>}
        <div className="fyl-originals-card-price fyl-originals-card-price--offer ofertas-card__price">
          {formatARS(price)}
        </div>
      </div>
    </Link>
  );
}
