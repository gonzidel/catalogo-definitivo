/**
 * Miniatura de 200px para fotos de Cloudinary. Solo toca originales
 * (/image/upload/v123/…), que pesan 1-5 MB; cualquier otra URL se devuelve igual.
 * Usa t_fyl_thumb, la misma versión que ya genera el catálogo, para no sumar transformaciones.
 */
export function thumbnailUrl(url) {
  if (typeof url !== "string") return url || "";
  return url.replace(
    /(res\.cloudinary\.com\/[^/]+\/image\/upload\/)(v\d+\/)/,
    "$1t_fyl_thumb/f_auto/q_auto/$2"
  );
}
