// Installed Chevron7 discovery and the identity shared by the desktop integrations.
import { readdir, readFile, stat, open } from "node:fs/promises";
import path from "node:path";

export const CHEVRON7_BUNDLE_ID = "app.slovensko.chevron7";
// Pin the Developer ID team for both the signing handoff and the inspection helper.
export const CHEVRON7_REQUIREMENT = '=identifier "app.slovensko.chevron7" and anchor apple generic and certificate leaf[subject.OU] = "Q7AU96CW7H"';

const XML_BUNDLE_ID = /<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/;

/**
 * True when an Info.plist declares the Chevron7 bundle identifier. XML plists
 * are matched on the `CFBundleIdentifier` key. Binary plists (bplist00) store
 * an ASCII string of 15 or more bytes as 0x5F, an int marker 0x10, a one-byte
 * length and the bytes, so that exact object is matched instead of running
 * `plutil`; a longer identifier with the same prefix has a different length.
 */
const BPLIST_BUNDLE_ID = Buffer.concat([
  Buffer.from([0x5f, 0x10, CHEVRON7_BUNDLE_ID.length]),
  Buffer.from(CHEVRON7_BUNDLE_ID, "latin1"),
]);

export function plistDeclaresChevron7(buffer) {
  if (buffer.subarray(0, 6).toString("latin1") === "bplist") {
    return buffer.includes(BPLIST_BUNDLE_ID);
  }
  const match = XML_BUNDLE_ID.exec(buffer.toString("utf8"));
  return match?.[1] === CHEVRON7_BUNDLE_ID;
}

export async function listAppBundles(root) {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".app"))
      .map((entry) => path.join(root, entry.name))
      // The usual bundle name first, then any renamed copy.
      .sort((a, b) => Number(path.basename(b) === "Chevron7.app") - Number(path.basename(a) === "Chevron7.app"));
  } catch {
    return [];
  }
}

/** Scans the top level of `roots` for an app bundle with the Chevron7 bundle id. */
export async function findChevron7App({ platform, roots }) {
  if (platform !== "darwin") return { installed: false };
  for (const root of roots) {
    for (const bundle of await listAppBundles(root)) {
      try {
        if (plistDeclaresChevron7(await readFile(path.join(bundle, "Contents", "Info.plist")))) {
          return { installed: true };
        }
      } catch {
        // Unreadable or missing Info.plist: not Chevron7, keep looking.
      }
    }
  }
  return { installed: false };
}

const pdfHeader = Buffer.from("%PDF-");

export async function isSigningPdf(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== ".pdf") return false;
  const info = await stat(file);
  if (!info.isFile() || info.size < 5) return false;
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(5);
    await handle.read(header, 0, 5, 0);
    return header.equals(pdfHeader);
  } finally { await handle.close(); }
}
