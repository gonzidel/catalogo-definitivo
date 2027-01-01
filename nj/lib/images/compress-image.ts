const MAX_SIDE = 2000;
const QUALITY = 0.88;
const SKIP_UNDER_BYTES = 400 * 1024;

/**
 * Achica una foto antes de subirla a Cloudinary: máximo 2000 px de lado, en JPEG.
 * La web y los anuncios usan hasta 1200 px. Si la foto ya es liviana, no se gana nada
 * o el navegador no puede procesarla, devuelve el archivo original.
 */
export async function compressImage(file: File): Promise<File> {
  if (file.size <= SKIP_UNDER_BYTES) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    // JPEG no tiene transparencia: sin esto el fondo de un PNG recortado sale negro.
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
    if (!blob || blob.type !== "image/jpeg" || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch (err) {
    console.warn("No se pudo achicar la foto, se sube la original:", err);
    return file;
  }
}
