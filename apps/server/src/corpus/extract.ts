import { createHash } from "node:crypto";
import type { JobOrigin } from "../background-work/scheduler.js";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname } from "node:path";
import { unzipSync } from "fflate";
import { within } from "../reviews/storage.js";
import { docxEvidence, prepareReviewEvidence } from "../reviews/evidence.js";
import { inspectPdfText, type PdfPageCoverage } from "../document-preparation/render.js";
import type { EvidencePage } from "../reviews/chunks.js";
import type { DocumentPreparation } from "../document-preparation/service.js";
import { resolveWorkspaceFile, type WorkspaceRoots } from "../project-storage-paths.js";

const TEXT = new Set(["", ".rtf", ".js", ".ts", ".tsx", ".jsx", ".py", ".css", ".sql", ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".xml", ".yaml", ".yml", ".html", ".htm", ".log"]);
export const CORPUS_EXTENSIONS = new Set([...TEXT, ".eml", ".pdf", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp", ".png", ".jpg", ".jpeg", ".webp"]);
const MAX_TEXT = 2_000_000;
// LAWOSS: Office splits one word into several runs when its formatting or language changes, so run and other
// inline tags go without a space. Breaks, tabs and `text:s` stay separators like every other tag.
const RUN_PROPERTIES = /<((?:\w+:)?rPr)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/g;
const INLINE_TAGS = /<\/?(?:(?:\w+:)?[rt]|text:(?:span|a|bookmark|bookmark-start|bookmark-end|soft-page-break)|span|b|i|em|strong|u|s|sub|sup|font|mark|small)(?=[\s/>])[^>]*>/gi;
function xmlText(value: string) {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<\/(?:\w+:)?(?:p|row|tr|table-row|h[1-6])>/g, "\n").replace(RUN_PROPERTIES, "").replace(INLINE_TAGS, "").replace(/<[^>]*>/g, " ")
    .replace(/&#(x[\da-f]+|\d+);/gi, (_, code: string) => { const n = code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code); return n <= 0x10ffff ? String.fromCodePoint(n) : "�"; })
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").trim();
}
export type CorpusAttachment = { name: string; bytes: Uint8Array; extension?: string };
async function emailEvidence(bytes: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted();
  // LAWOSS v0.3.26: loaded with the first e-mail, not with the server import (startup-import.test.ts).
  const { default: PostalMime } = await import("postal-mime");
  const message = await PostalMime.parse(bytes, { attachmentEncoding: "arraybuffer", maxNestingDepth: 32, maxHeadersSize: 256 * 1024, forceRfc822Attachments: true, maxRfc822NestingDepth: 0 });
  signal.throwIfAborted();
  // Plain alternative is authoritative. HTML is converted to inert text only;
  // it is never rendered, executed or fetched (including remote images).
  const body = message.text?.trim() || xmlText((message.html ?? "").replace(/<(script|style|iframe|object|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ""));
  const extensions: Record<string, string> = { "application/pdf": ".pdf", "message/rfc822": ".eml", "text/plain": ".txt", "text/html": ".html", "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" };
  const attachments: CorpusAttachment[] = message.attachments.map((attachment, index) => {
    if (typeof attachment.content === "string") throw new Error("Unexpected MIME attachment encoding.");
    const extension = extname(attachment.filename ?? "").toLowerCase() || extensions[attachment.mimeType] || ".bin";
    return { name: attachment.filename || `attachment-${index + 1}${extension}`, extension, bytes: attachment.content instanceof Uint8Array ? attachment.content : new Uint8Array(attachment.content) };
  });
  return { body, attachments };
}
export function officeText(bytes: Uint8Array, extension: string) {
  let total = 0;
  const files = unzipSync(bytes, { filter: entry => {
    const wanted = extension === ".xlsx" ? /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(entry.name)
      : extension === ".pptx" ? /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(entry.name) : entry.name === "content.xml";
    if (!wanted) return false;
    total += entry.originalSize;
    if (total > 16 * 1024 * 1024) throw new Error("Office content exceeds the 16 MiB extraction limit.");
    return true;
  } });
  const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  // SpreadsheetML smie mať prefix menného priestoru (`<x:row>`, `<ns0:c>` z openpyxl/lxml); bez neho by hárok ostal bez buniek.
  const strings = files["xl/sharedStrings.xml"] ? [...decode(files["xl/sharedStrings.xml"]).matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(match => xmlText(match[1])) : [];
  return Object.entries(files).filter(([name]) => name !== "xl/sharedStrings.xml").sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([name, bytes]) => {
    const xml = decode(bytes);
    if (extension !== ".xlsx") return `[${name}]\n${xmlText(xml)}`;
    return `[${name}]\n` + [...xml.matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)].map(row => [...row[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)].map(cell => {
      const body = cell[2] ?? "";
      const value = body.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
      if (/\bt="s"/.test(cell[1])) return strings[Number(value)] ?? "";
      return value === undefined ? xmlText(body) : xmlText(value);
    }).join("\t")).join("\n");
  }).join("\n\n");
}
export type CorpusText = { text: string; pages: EvidencePage[]; complete: boolean; extraction: "native" | "ocr"; hash: string; preparationPath?: string; issue?: string; attachments?: CorpusAttachment[]; pdfCoverage?: PdfPageCoverage[] };
/** `origin`: who waits for OCR this read may start. Agent tools wait inside a chat turn ("interactive", the
 * default); content search prepares documents the user asked for ("user"). */
export async function extractCorpusText(workspace: string | WorkspaceRoots, path: string, preparation: DocumentPreparation, signal: AbortSignal, options: { retry?: boolean; attachments?: boolean; scans?: "prepare" | "native-only"; origin?: JobOrigin } = {}): Promise<CorpusText> {
  signal.throwIfAborted();
  const roots = typeof workspace === "string" ? { path: workspace } : workspace;
  const location = resolveWorkspaceFile(roots, path);
  const root = await realpath(location.root), absolute = await realpath(location.path);
  if (!within(root, absolute)) throw new Error("The file is outside this project.");
  const size = await stat(absolute);
  if (!size.isFile() || size.size > 64 * 1024 * 1024) throw new Error("Files must be at most 64 MiB.");
  const bytes = await readFile(absolute), extension = extname(absolute).toLowerCase();
  if (bytes.length > 64 * 1024 * 1024) throw new Error("The file exceeds 64 MiB.");
  const hash = createHash("sha256").update(bytes).digest("hex");
  let text = "", complete = true;
  let pages: EvidencePage[] = [];
  let issue: string | undefined;
  let preparationPath: string | undefined;
  let needsOcr = [".png", ".jpg", ".jpeg", ".webp"].includes(extension);
  let extraction: "native" | "ocr" = "native";
  let attachments: CorpusAttachment[] | undefined;
  let pdfCoverage: PdfPageCoverage[] | undefined;
  const requiredOcrPages = new Set<number>();
  const nativeOnly = options.scans === "native-only";
  let visualsUnchecked = false;
  if (extension === ".pdf") {
    // 🟡 LAWOSS #465: pri hľadaní len text strán; kontrola obrázkov dekóduje skeny na hlavnom vlákne.
    const inspected = await inspectPdfText(bytes, signal, !nativeOnly);
    visualsUnchecked = nativeOnly;
    pdfCoverage = inspected.map(({ page, nativeTextCoverage, visualReasons }) => ({ page, nativeTextCoverage, visualReasons }));
    pages = inspected.map((page, index) => ({ page: index + 1, text: page.text, source: "native", status: page.needsOcr || page.visualReasons.length ? "needs-review" : "complete" }));
    inspected.forEach((page, index) => { if (page.needsOcr) requiredOcrPages.add(index + 1); });
    // 🟡 LAWOSS #465: pri hľadaní sa už pripravený dokument (OCR obrázkov a dodatkov) použije vždy, ak existuje.
    needsOcr = requiredOcrPages.size > 0 || nativeOnly;
  } else if (extension === ".eml") {
    const message = await emailEvidence(bytes, signal); text = message.body; attachments = message.attachments;
    // Corpus-only readers do not recursively prepare attachments. The document
    // service upgrades coverage only after all descendants have been inspected.
    if (attachments.length) { complete = false; issue = "Email attachments require document preparation and separate reads."; }
  } else if (extension === ".docx") {
    pages = docxEvidence(bytes);
  } else if ([".xlsx", ".pptx", ".odt", ".ods", ".odp"].includes(extension)) text = officeText(bytes, extension);
  else if (TEXT.has(extension)) {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw new Error("The file is binary, not readable text.");
    if ([".html", ".htm", ".xml"].includes(extension)) text = xmlText(text);
  }
  // 🟡 LAWOSS #465: hľadanie na pozadí (`native-only`) nevykresľuje ani nečíta skeny, len použije už pripravený
  // dokument (vykreslenie strán blokovalo server); inak ostane neúplný s natívnym textom.
  if (needsOcr) {
    try {
      const evidence = await prepareReviewEvidence({ workspace: roots.path, contentPath: location.root, path: location.relativePath, preparation, signal, force: options.retry ?? false, cachedOnly: nativeOnly, origin: options.origin ?? "interactive", onProgress: async () => {} });
      pages = evidence.pages; preparationPath = evidence.preparationPath; complete = evidence.complete;
      extraction = pages.some(page => page.source === "ocr" && page.text.trim()) ? "ocr" : "native";
      // Text-only preparation can keep long native passages, but it cannot cover
      // images, additions or damaged Unicode detected in the original PDF.
      const missingOcr = new Set([...requiredOcrPages].filter(number => !pages.some(page => page.page === number && page.source === "ocr" && page.text.trim() && page.status === "complete")));
      if (missingOcr.size) {
        complete = false;
        pages = pages.map(page => page.page !== null && missingOcr.has(page.page) ? { ...page, status: "needs-review" } : page);
      }
    } catch (error) {
      signal.throwIfAborted();
      // Keep searchable native passages, but never present partial coverage as a
      // reliable negative. UI and agents receive the same incomplete document.
      complete = false;
      issue = nativeOnly ? "Scanned pages are not read during search. Open or prepare the document to search its scanned text."
        : error instanceof Error ? error.message : "Document preparation failed.";
    }
  }
  if (visualsUnchecked) { complete = false; issue ??= "Images in this PDF are not checked during search. Open or prepare the document to read them."; }
  // OCR cannot certify whether an unrecognized signature/path is decorative.
  if (pdfCoverage?.some(page => page.visualReasons.length)) {
    pages = pages.map(page => pdfCoverage!.some(coverage => coverage.page === page.page && coverage.visualReasons.length) ? { ...page, status: "needs-review" } : page);
  }
  if (!pages.length && text) pages = [{ page: null, text, source: "native", status: "complete" }];
  complete = complete && pages.length > 0 && pages.every(page => page.status === "complete");
  text = pages.map(page => page.text).join("\n\n");
  if (!text.trim()) { complete = false; issue ??= "No readable text could be extracted. Check OCR settings and retry."; }
  if (!complete) issue ??= "Some document regions are unreadable or unprocessed. Matches may be incomplete.";
  if (text.length > MAX_TEXT) throw new Error("Extracted text exceeds 2 million characters; narrow the source. Nothing was silently truncated.");
  signal.throwIfAborted();
  if (createHash("sha256").update(await readFile(absolute)).digest("hex") !== hash) throw new Error("The source changed during extraction. Retry this file.");
  return { text, pages, complete, extraction, hash, preparationPath, issue, ...(pdfCoverage ? { pdfCoverage } : {}), ...(options.attachments && attachments ? { attachments } : {}) };
}
