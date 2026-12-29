import Image from "next/image";
import { resolveImageSrc } from "@/lib/cloudinary";
import type { GroupedProduct } from "@/types/catalog";

/** Modelo agotado en resultados de búsqueda: no es link, sin precio ni carrito. */
export default function SoldOutCard({ product }: { product: GroupedProduct }) {
  const src = resolveImageSrc(product.VariantePrincipal);
  return (
    <div
      className="card producto sold-out-card"
      role="group"
      aria-label={`Art. ${product.Articulo}, sin stock`}
    >
      <div className="main-image-wrapper">
        {src && (
          <Image
            className="main-image"
            src={src}
            alt=""
            fill
            sizes="(max-width: 480px) 50vw, (max-width: 1024px) 33vw, 25vw"
            style={{ objectFit: "cover", objectPosition: "center" }}
          />
        )}
        <div className="card-stock-overlay">
          <span className="card-stock-overlay__label">Sin stock</span>
        </div>
        <div className="product-name-badge product-art-badge">Art. {product.Articulo}</div>
      </div>
      <div className="sold-out-card__note">Este modelo se agotó</div>
    </div>
  );
}
