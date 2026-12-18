/** User-Agent del navegador interno de Facebook / Instagram. */
export function isMetaInAppBrowser(ua: string): boolean {
  return /FBAN|FBAV|FB_IAB|FBIOS|Instagram|IABMV/i.test(ua);
}
