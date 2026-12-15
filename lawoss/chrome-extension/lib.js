// LAWOSS rozšírenie pre schránku slovensko.sk (lawoss #727). Čisté funkcie, bez prístupu k prehliadaču.
// Rozšírenie sa stránky portálu nedotýka: pracuje len so súbormi, ktoré advokát sám stiahol (čl. 3 ods. 3 VP ÚPVS).

export const NATIVE_HOST = "sk.lawoss.slovensko_sk";
export const RECENT_LIMIT = 20;
export const MAX_BYTES = 50 * 1024 * 1024;

/** https adresa portálu slovensko.sk alebo jeho subdomény (nove.slovensko.sk, schranka.slovensko.sk…). */
export function slovenskoSkHost(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /^(?:[a-z0-9-]+\.)*slovensko\.sk$/.test(url.hostname) ? url.hostname : null;
  } catch { return null; }
}

/** Host, z ktorého súbor naozaj prišiel: konečná adresa po presmerovaní, inak pôvodná. */
export const downloadHost = item => slovenskoSkHost(item?.finalUrl || item?.url || "");

/** Stiahnuté a stále existujúce súbory zo slovensko.sk, najnovšie prvé. */
export function recentPortalDownloads(items, limit = RECENT_LIMIT) {
  return (items ?? [])
    .filter(item => item?.state === "complete" && item.exists !== false && typeof item.filename === "string" && item.filename && downloadHost(item))
    .sort((a, b) => String(b.endTime ?? b.startTime ?? "").localeCompare(String(a.endTime ?? a.startTime ?? "")))
    .slice(0, limit);
}

/** Jediné údaje, ktoré idú do appky: cesta, ktorú hlási Chrome, host a veľkosť. Nič zo stránky portálu. */
export function saveRequest(item) {
  const host = downloadHost(item);
  if (!host || typeof item.filename !== "string") return null;
  return { command: "saveToMatter", download: { id: Number(item.id), path: item.filename, host, size: Number(item.fileSize ?? item.totalBytes ?? -1) } };
}

export const fileLabel = path => String(path ?? "").split(/[\\/]/).pop() || "?";

export function formatSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} kB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}
