import Link from "next/link";
import Image from "next/image";
import { resolveImageSrc } from "@/lib/cloudinary";
import { formatPosterTitle } from "@/lib/banners/promo-posters";
import type { OfertaCampaignBanner } from "@/lib/banners/ofertas-destacadas";

/**
 * Afiche de una oferta. Abre la lista filtrada a los productos de esa campaña.
 * Va sin franja de texto: el precio ya está en la imagen. El título queda para lectores de pantalla.
 */
export function OfertaCampaignCard({ campaign }: { campaign: OfertaCampaignBanner }) {
  const src = resolveImageSrc(campaign.imageUrl);
  if (!src) return null;
  const title = formatPosterTitle(campaign.title);

  return (
    <Link
      href={campaign.href}
      className="fyl-originals-card ofertas-card ofertas-campaign-card"
      aria-label={title}
      data-ga-promo={campaign.title}
    >
      <div className="fyl-originals-card-image">
        <Image
          src={src}
          alt={title}
          fill
          sizes="(min-width: 1024px) 220px, 110px"
          style={{ objectFit: "cover" }}
        />
      </div>
    </Link>
  );
}
