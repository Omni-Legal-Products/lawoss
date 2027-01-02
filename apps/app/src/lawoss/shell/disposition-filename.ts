/**
 * Názov súboru z `Content-Disposition`. Prednosť má `filename*` (UTF-8, s diakritikou); obyčajný `filename` je doslovný
 * text a neprekódúva sa, lebo „Zľava 50% zmluva.pdf“ nie je zápis v percentách.
 */
export function dispositionFilename(disposition: string): string | null {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]?.trim();
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch { /* poškodený zápis: použije sa obyčajný názov */ }
  }
  return /filename="([^"]+)"/i.exec(disposition)?.[1] ?? /filename=([^";]+)/i.exec(disposition)?.[1]?.trim() ?? null;
}
