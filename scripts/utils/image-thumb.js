/**
 * Miniatura (200px por defecto) para fotos de Cloudinary. Solo toca originales
 * (/image/upload/v123/…), que pesan 1-5 MB; cualquier otra URL se devuelve igual.
 * Usa t_fyl_thumb / t_fyl_pdp, las mismas versiones que ya genera el catálogo, para no sumar transformaciones.
 */
export function thumbnailUrl(url, width = 200) {
  if (typeof url !== "string") return url || "";
  const name = width > 200 ? "fyl_pdp" : "fyl_thumb"; // 800px o 200px
  return url.replace(
    /(res\.cloudinary\.com\/[^/]+\/image\/upload\/)(v\d+\/)/,
    `$1t_${name}/f_auto/q_auto/$2`
  );
}
