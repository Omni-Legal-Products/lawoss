/** An ordinary data message (vyhláška č. 194/2009 Sb.); anything larger goes as a large-volume message (VoDZ). */
export const MAX_MESSAGE_BYTES = 20 * 1024 * 1024;
/** A large-volume data message (VoDZ): all attachments together, at most 100 of them. */
export const MAX_BIG_MESSAGE_BYTES = 100 * 1024 * 1024;
export const MAX_BIG_MESSAGE_FILES = 100;
export const MAX_FILE_NAME_LENGTH = 255;
// File systems count a name in UTF-8 bytes (255 at most); 200 leaves room for a " (N)" counter.
export const MAX_FILE_NAME_BYTES = 200;

export type AttachmentFormat = {
  readonly mimeType: string;
  readonly source: "decree" | "unverified";
};

const decree = (mimeType: string): AttachmentFormat => ({ mimeType, source: "decree" });
const unverified = (mimeType: string): AttachmentFormat => ({ mimeType, source: "unverified" });

export const ATTACHMENT_FORMATS: Readonly<Record<string, AttachmentFormat>> = {
  pdf: decree("application/pdf"),
  doc: decree("application/msword"),
  docx: decree("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
  xls: decree("application/vnd.ms-excel"),
  xlsx: decree("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
  ppt: decree("application/vnd.ms-powerpoint"),
  pptx: decree("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
  odt: decree("application/vnd.oasis.opendocument.text"),
  ods: decree("application/vnd.oasis.opendocument.spreadsheet"),
  odp: decree("application/vnd.oasis.opendocument.presentation"),
  txt: decree("text/plain"),
  rtf: decree("application/rtf"),
  xml: decree("application/xml"),
  xsd: decree("application/xml"),
  fo: decree("application/xml"),
  isdoc: decree("application/x-isdoc"),
  isdocx: decree("application/x-isdocx"),
  zfo: decree("application/vnd.software602.filler.form-xml-zip"),
  edi: decree("application/edifact"),
  jpg: decree("image/jpeg"),
  jpeg: decree("image/jpeg"),
  png: decree("image/png"),
  tif: decree("image/tiff"),
  tiff: decree("image/tiff"),
  gif: decree("image/gif"),
  mpeg: decree("video/mpeg"),
  mp2: decree("audio/mpeg"),
  mp3: decree("audio/mpeg"),
  wav: decree("audio/x-wav"),
  dwg: decree("application/acad"),
  shp: decree("application/octet-stream"),
  dbf: decree("application/octet-stream"),
  shx: decree("application/octet-stream"),
  prj: decree("application/octet-stream"),
  qix: decree("application/octet-stream"),
  sbn: decree("application/octet-stream"),
  sbx: decree("application/octet-stream"),
  gml: decree("application/gml+xml"),
  gfs: decree("application/xml"),
  csv: unverified("text/csv"),
  zip: unverified("application/zip"),
  mp4: unverified("video/mp4"),
  odg: unverified("application/vnd.oasis.opendocument.graphics"),
  dxf: unverified("application/dxf"),
  asics: unverified("application/vnd.etsi.asic-s+zip"),
  asice: unverified("application/vnd.etsi.asic-e+zip"),
  sce: unverified("application/octet-stream"),
};

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function attachmentFormat(name: string): AttachmentFormat | null {
  const extension = extensionOf(name);
  return Object.hasOwn(ATTACHMENT_FORMATS, extension) ? (ATTACHMENT_FORMATS[extension] ?? null) : null;
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\u0080-\u009f\u200b-\u200d\ufeff<>:"|?*]/g;

function splitExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? { stem: name, extension: "" } : { stem: name.slice(0, dot), extension: name.slice(dot) };
}

/** The longest prefix of whole characters that fits into `budget` UTF-8 bytes. */
function withinBytes(value: string, budget: number): string {
  let used = 0;
  let kept = "";
  for (const character of value) {
    used += Buffer.byteLength(character, "utf8");
    if (used > budget) break;
    kept += character;
  }
  return kept;
}

// File names are chosen by the message sender, so they are untrusted input for any path we write to.
export function safeAttachmentName(name: string | null | undefined, index = 0): string {
  const lastComponent = (name ?? "").normalize("NFC").replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = lastComponent.replace(FORBIDDEN_CHARS, "_").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (cleaned === "") return `attachment_${index}`;

  const { stem, extension } = splitExtension(cleaned);
  const limitedExtension = extension.slice(0, 16);
  const limitedStem = withinBytes(stem, MAX_FILE_NAME_BYTES - Buffer.byteLength(limitedExtension, "utf8"));
  const firstSegment = limitedStem.split(".")[0] ?? "";
  const safeStem = RESERVED_NAMES.test(firstSegment) ? `_${limitedStem}` : limitedStem;
  return `${safeStem}${limitedExtension}`;
}

export function dedupeNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    const { stem, extension } = splitExtension(name);
    for (let counter = 2; used.has(candidate.toLowerCase()); counter += 1) {
      candidate = `${stem} (${counter})${extension}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
