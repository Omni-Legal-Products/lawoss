/**
 * LAWOSS: súbor, ktorý advokát sám stiahol z portálu slovensko.sk v Chrome, sa uloží do spisu ako nový vstup
 * (lawoss #727, návrh 87). Volá ho len hostiteľ appky po natívnom potvrdení advokátom; rozšírenie prehliadača
 * portál nečíta ani neovláda (čl. 3 ods. 3 VP ÚPVS).
 *
 * Zápis (IN-00N, `stiahnute.md`, riadok vo `VSTUPY.md`, duplicita podľa SHA-256) je spoločný so Safari cestou (#730,
 * `saveDownloadedFile`). Tu sa len overí cesta a to, že bajty sa zhodujú s odtlačkom, ktorý advokát potvrdil.
 */
import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { ApiError } from "../../errors.js";
import { type DownloadImport, MAX_DOWNLOAD_BYTES, saveDownloadedFile } from "./downloads.js";

const HOST = /^(?:[a-z0-9-]+\.)*slovensko\.sk$/;

/** A file name from a download: one path segment, no control, bidi or Markdown table characters, bounded length. */
export function downloadFileName(value: string): string {
  const cleaned = basename(value.normalize("NFC").replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069|`]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  if (!cleaned || cleaned === "stiahnute.md") return "priloha";
  if (cleaned.length <= 180) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : "";
  return cleaned.slice(0, 180 - extension.length) + extension;
}

/** Reads the downloaded file once, bounded, without following a link, and only if it still has the confirmed hash. */
async function readConfirmed(path: string, expected: string): Promise<Buffer> {
  if (!isAbsolute(path)) throw new ApiError(400, "slovensko_sk_download_path", "The downloaded file path is not absolute.");
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile()) throw new ApiError(404, "slovensko_sk_download_missing", "The downloaded file is no longer there.");
  if (info.size > MAX_DOWNLOAD_BYTES) throw new ApiError(413, "slovensko_sk_download_too_large", "The downloaded file is too large to store in a case.");
  const handle = await open(path, "r");
  try {
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(bytes, 0, info.size, 0);
    const extra = await handle.read(Buffer.alloc(1), 0, 1, info.size);
    if (bytesRead !== info.size || extra.bytesRead !== 0 || createHash("sha256").update(bytes).digest("hex") !== expected) {
      throw new ApiError(409, "slovensko_sk_download_changed", "The downloaded file changed after it was confirmed.");
    }
    return bytes;
  } finally { await handle.close(); }
}

/** Overí cestu z chrome.downloads a potvrdený odtlačok; zápis do prípadu robí spoločné jadro z #730. */
export async function importDownloadedFile(input: {
  root: string; matter: string; path: string; sha256: string; host: string; now?: Date;
}): Promise<DownloadImport> {
  if (!HOST.test(input.host)) throw new ApiError(400, "slovensko_sk_download_host", "Only files downloaded from slovensko.sk are accepted.");
  if (!/^[0-9a-f]{64}$/.test(input.sha256)) throw new ApiError(400, "slovensko_sk_input", "The slovensko.sk request is not valid.");
  const bytes = await readConfirmed(input.path, input.sha256);
  return saveDownloadedFile({ root: input.root, matter: input.matter, name: downloadFileName(input.path), bytes, sourceHost: input.host, ...(input.now ? { now: input.now } : {}) });
}
