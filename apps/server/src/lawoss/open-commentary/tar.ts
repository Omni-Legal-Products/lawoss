import { gunzipSync } from "fflate";
import { posix } from "node:path";

export interface TarMarkdownFile {
  path: string;
  content: string;
  sizeBytes: number;
}

const MAX_COMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;
// Komentár OZ 89/2012 má 2006 súborov (1967 kariet judikatúry, MČ 16. 12. 2026); veľkosť strážia limity bajtov vyššie.
const MAX_FILES = 10_000;
const HEADER_BYTES = 512;

function readCString(bytes: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const limit = offset + length;
  while (end < limit && bytes[end] !== 0) end++;
  return Buffer.from(bytes.subarray(offset, end)).toString("utf8");
}

function readOctal(bytes: Uint8Array, offset: number, length: number): number {
  const raw = readCString(bytes, offset, length).trim();
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function isZeroBlock(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < HEADER_BYTES; i++) {
    if (bytes[offset + i] !== 0) return false;
  }
  return true;
}

/**
 * Bezpečné rozbalenie `.tar.gz` repozitára z `codeload.github.com` v pamäti.
 * Extrahuje výlučne bezpečné `.md` súbory bez path traversalu a bez symlinkov.
 */
export function extractMarkdownFromTarGz(compressed: Uint8Array): TarMarkdownFile[] {
  if (compressed.byteLength > MAX_COMPRESSED_BYTES) {
    throw new Error(`Tarball exceeds max compressed size (${MAX_COMPRESSED_BYTES} B).`);
  }
  const tar = gunzipSync(compressed);
  if (tar.byteLength > MAX_UNCOMPRESSED_BYTES) {
    throw new Error(`Tarball exceeds max uncompressed size (${MAX_UNCOMPRESSED_BYTES} B).`);
  }

  const files: TarMarkdownFile[] = [];
  let offset = 0;
  let paxPath: string | null = null;

  while (offset + HEADER_BYTES <= tar.byteLength) {
    if (isZeroBlock(tar, offset)) break;

    const rawName = readCString(tar, offset, 100);
    const size = readOctal(tar, offset + 124, 12);
    const typeFlag = String.fromCharCode(tar[offset + 156] || 48);
    const prefix = readCString(tar, offset + 345, 155);
    const dataOffset = offset + HEADER_BYTES;
    const paddedSize = Math.ceil(size / HEADER_BYTES) * HEADER_BYTES;

    if (dataOffset + size > tar.byteLength) {
      throw new Error("Truncated tar entry.");
    }

    if (typeFlag === "x") {
      // PAX extended header: môže niesť dlhšiu cestu `path=...`
      const paxText = Buffer.from(tar.subarray(dataOffset, dataOffset + size)).toString("utf8");
      const match = paxText.match(/\d+\s+path=([^\n]+)\n/);
      paxPath = match ? match[1] : null;
      offset = dataOffset + paddedSize;
      continue;
    }

    const combinedName = paxPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;

    if (typeFlag === "0" || typeFlag === "\0") {
      if (files.length >= MAX_FILES) {
        throw new Error(`Tarball contains too many files (> ${MAX_FILES}).`);
      }
      const rawPath = combinedName.replace(/^\.\//, "");
      if (!rawPath || rawPath.startsWith("/") || rawPath.includes("\\") || rawPath.split("/").some((seg) => seg === "..")) {
        offset = dataOffset + paddedSize;
        continue;
      }
      const normalized = posix.normalize(rawPath);
      const slash = normalized.indexOf("/");
      // GitHub tarball má koreňový priečinok `<repo>-<branch>/...`
      const relative = slash >= 0 ? normalized.slice(slash + 1) : normalized;
      const segments = relative.split("/");
      const safe =
        Boolean(relative) &&
        !relative.startsWith("/") &&
        !relative.includes("\\") &&
        segments.every((seg) => seg !== "" && seg !== "." && seg !== ".." && !seg.startsWith("."));

      if (safe && /\.md$/i.test(relative) && size <= 8 * 1024 * 1024) {
        const content = Buffer.from(tar.subarray(dataOffset, dataOffset + size)).toString("utf8");
        files.push({ path: relative, content, sizeBytes: size });
      }
    }

    offset = dataOffset + paddedSize;
  }

  return files;
}
