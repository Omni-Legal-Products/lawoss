import { setTimeout as delay } from "node:timers/promises";
import type { Canvas } from "@napi-rs/canvas";
import { nativeCanvas, pdfAsset } from "./lazy-assets.js";
import type { OcrContent, OcrPage } from "../ocr/types.js";
import { pdfQuoteRegions } from "./highlights.js";
import { ApiError } from "../errors.js";

export type RenderedPage = { image: OcrPage; nativeText: string; highlights?: OcrContent["regions"][number]["box"][] };
export type RenderedDocument = { pageCount: number; page: (number: number, signal: AbortSignal, quote?: string) => Promise<RenderedPage>; close: () => Promise<void> };
function canvasFactory({ createCanvas }: Awaited<ReturnType<typeof nativeCanvas>>) {
  return class CanvasFactory {
    create(width: number, height: number) { const canvas = createCanvas(width, height); return { canvas, context: canvas.getContext("2d") }; }
    reset(target: { canvas: Canvas }, width: number, height: number) { target.canvas.width = width; target.canvas.height = height; }
    destroy(target: { canvas: Canvas }) { target.canvas.width = 0; target.canvas.height = 0; }
  };
}
class BinaryDataFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const directories: Record<string, string> = { cMapUrl: "cmaps", standardFontDataUrl: "standard_fonts", wasmUrl: "wasm" };
    const directory = directories[kind];
    if (!directory) throw new Error("Unsupported PDF asset kind");
    return pdfAsset(`${directory}/${filename}`);
  }
}
// LAWOSS: quote spans for generic sans text (Helvetica/Arial without embedded data, which PDF.js draws
// with its metric-compatible Liberation Sans) are measured with that same bundled font under a private
// family name. The host's generic fallback differs by platform and changes once any other code in the
// process registers a canvas font (OCR token drawing registers Liberation Sans Bold).
let measureSans: Promise<string> | undefined;
function measureSansFamily(): Promise<string> {
  return measureSans ??= (async () => {
    const { GlobalFonts } = await nativeCanvas();
    return GlobalFonts.register(Buffer.from(await pdfAsset("standard_fonts/LiberationSans-Regular.ttf")), "LegalWork Measure Sans") ? `"LegalWork Measure Sans"` : "sans-serif";
  })();
}
let renderer: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | undefined;
function loadRenderer() {
  renderer ??= (async () => {
    const { DOMMatrix, Path2D } = await nativeCanvas();
    if (!Reflect.has(globalThis, "DOMMatrix")) Reflect.set(globalThis, "DOMMatrix", DOMMatrix);
    if (!Reflect.has(globalThis, "Path2D")) Reflect.set(globalThis, "Path2D", Path2D);
    // Static module paths let Bun embed the worker instead of loading a sibling file.
    Reflect.set(globalThis, "pdfjsWorker", await import("pdfjs-dist/legacy/build/pdf.worker.mjs"));
    // PDF.js runs its worker on this thread. Separate the two cold module
    // evaluations and the first document parse so pending requests can run.
    await delay(0);
    const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
    await delay(0);
    return pdf;
  })();
  return renderer;
}
const MAX_PIXELS = 16_000_000;

/** Render at 144 dpi, bounded per page. PDF.js applies the page's crop and rotation. */
export async function openDocument(bytes: Uint8Array, kind: "pdf" | "image"): Promise<RenderedDocument> {
  const canvasModule = await nativeCanvas(), { createCanvas, loadImage } = canvasModule;
  if (kind === "image") {
    const source = await loadImage(Buffer.from(bytes));
    if (!source.width || !source.height || source.width * source.height > 40_000_000) throw new Error("Image exceeds 40 million pixels.");
    return {
      pageCount: 1,
      async page(number, signal) {
        signal.throwIfAborted();
        const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (source.width * source.height)));
        const width = Math.max(1, Math.floor(source.width * scale)), height = Math.max(1, Math.floor(source.height * scale));
        const canvas = createCanvas(width, height);
        canvas.getContext("2d").drawImage(source, 0, 0, width, height);
        return { nativeText: "", image: { pageNumber: number, mimeType: "image/png", width, height, data: new Uint8Array(await canvas.encode("png")) } };
      },
      async close() {},
    };
  }
  const { getDocument } = await loadRenderer();
  const loading = getDocument({
    data: new Uint8Array(bytes), useSystemFonts: true, verbosity: 0, stopAtErrors: true,
    CanvasFactory: canvasFactory(canvasModule), BinaryDataFactory, useWorkerFetch: false,
  });
  let pdf;
  try { pdf = await loading.promise; } catch (error) { await loading.destroy(); throw error; }
  if (pdf.numPages > 1000) { await loading.destroy(); throw new Error("Review documents must contain at most 1000 pages."); }
  return {
    pageCount: pdf.numPages,
    async page(number, signal, quote) {
      signal.throwIfAborted();
      const page = await pdf.getPage(number);
      const unit = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, Math.sqrt(MAX_PIXELS / (unit.width * unit.height))) });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      // PDF.js types describe a browser canvas, but its supported Node renderer uses napi canvas.
      const task = page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport });
      const abort = () => task.cancel();
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (signal.aborted) task.cancel();
        await task.promise;
        const content = await page.getTextContent();
        const nativeText = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
        const context = canvas.getContext("2d");
        const sans = quote ? await measureSansFamily() : "sans-serif";
        const highlights = quote ? pdfQuoteRegions(content, viewport, quote, (text, family, size) => {
          context.font = `${size}px ${family === "sans-serif" ? sans : family}`;
          return context.measureText(text).width;
        }) : undefined;
        signal.throwIfAborted();
        return { nativeText, highlights, image: { pageNumber: number, mimeType: "image/png", width: canvas.width, height: canvas.height, data: new Uint8Array(await canvas.encode("png")) } };
      } finally { signal.removeEventListener("abort", abort); page.cleanup(); }
    },
    close: () => loading.destroy(),
  };
}

/** Text-only extraction avoids image rendering and OCR for searchable PDFs. */
export async function extractPdfText(bytes: Uint8Array, signal: AbortSignal, selectedPages?: number[]) {
  const result = await inspectPdfPages(bytes, signal, false, selectedPages);
  return { pageCount: result.pageCount, pages: result.pages.map(({ page, text }) => ({ page, text })) };
}

/** Native text is sufficient only when no visual additions need recognition.
 * Images, drawn paths and annotations can carry handwritten amendments even on
 * an otherwise searchable page. Text length alone cannot establish coverage. */
export type PdfPageCoverage = { page: number; nativeTextCoverage: "complete" | "missing" | "damaged"; visualReasons: Array<"images" | "drawn-paths" | "shading" | "annotations"> };
export async function inspectPdfText(bytes: Uint8Array, signal: AbortSignal, inspectVisualAdditions = true): Promise<Array<PdfPageCoverage & { text: string; needsOcr: boolean }>> {
  return (await inspectPdfPages(bytes, signal, inspectVisualAdditions)).pages;
}

async function inspectPdfPages(bytes: Uint8Array, signal: AbortSignal, inspectVisualAdditions: boolean, selectedPages?: number[]) {
  const { getDocument, OPS } = await loadRenderer();
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0, stopAtErrors: true, useSystemFonts: true, useWorkerFetch: false, BinaryDataFactory });
  const abort = () => { void loading.destroy(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const pdf = await loading.promise;
    if (pdf.numPages > 1000) throw new Error("PDFs must contain at most 1000 pages.");
    const selected = [...new Set(selectedPages ?? Array.from({ length: pdf.numPages }, (_, i) => i + 1))].sort((a, b) => a - b);
    if (selected.some(page => !Number.isInteger(page) || page < 1 || page > pdf.numPages))
      throw new ApiError(400, "pdf_page", `This PDF has ${pdf.numPages} pages. Choose existing page numbers.`);
    const pages: Array<PdfPageCoverage & { text: string; needsOcr: boolean }> = []; let size = 0;
    let turnStarted = performance.now();
    for (const i of selected) {
      // Text-only scans may finish every page through chained microtasks.
      // Give other routes a turn after opening the file and during long scans.
      if (!inspectVisualAdditions && (!pages.length || performance.now() - turnStarted >= 8)) {
        await delay(0);
        turnStarted = performance.now();
      }
      signal.throwIfAborted();
      const page = await pdf.getPage(i), content = await page.getTextContent();
      const text = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("");
      size += text.length;
      if (size > 2_000_000) throw new ApiError(400, "pdf_text_size", "PDF text exceeds 2 million characters. Select fewer source pages with pages. offset/limit only paginate returned text and do not reduce extraction work.");
      const nativeTextCoverage = !text.trim() ? "missing" : /[\uFFFD\u0000-\u0008\u000B\u000E-\u001F]/u.test(text) ? "damaged" : "complete";
      // LAWOSS: text-only reads (extractPdfText) never inspect visuals; their caller keeps only page and text.
      if (!inspectVisualAdditions) { pages.push({ page: i, text, nativeTextCoverage, visualReasons: [], needsOcr: !text.trim() }); page.cleanup(); continue; }
      const [operators, annotations] = await Promise.all([page.getOperatorList(), page.getAnnotations()]);
      const visualReasons: PdfPageCoverage["visualReasons"] = [];
      if (operators.fnArray.some(op => [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(op))) visualReasons.push("images");
      if (operators.fnArray.includes(OPS.constructPath)) visualReasons.push("drawn-paths");
      if (operators.fnArray.includes(OPS.shadingFill)) visualReasons.push("shading");
      if (annotations.some(annotation => annotation.subtype !== "Link")) visualReasons.push("annotations");
      // Paths can be borders or handwriting. Keep their review gate separate
      // from text extraction; only a human inspecting these bytes can decide.
      pages.push({ page: i, text, nativeTextCoverage, visualReasons, needsOcr: nativeTextCoverage !== "complete" || visualReasons.length > 0 }); page.cleanup();
    }
    return { pageCount: pdf.numPages, pages };
  } finally { signal.removeEventListener("abort", abort); await loading.destroy(); }
}

/** Embedded content is data only. Callers generate scratch filenames; names are provenance. */
export async function inspectPdfAttachments(bytes: Uint8Array, signal: AbortSignal, limits: { count: number; bytes: number }): Promise<Array<{ name: string; bytes: Uint8Array }>> {
  const { getDocument } = await loadRenderer();
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0, stopAtErrors: true, useWorkerFetch: false, BinaryDataFactory });
  const abort = () => { void loading.destroy(); }; signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted(); const pdf = await loading.promise;
    const attachments = await pdf.getAttachments(); signal.throwIfAborted();
    const entries = [...(attachments?.entries() ?? [])];
    if (entries.length > limits.count) throw new Error("Portfolio attachment count exceeds 32.");
    let size = 0; const result: Array<{ name: string; bytes: Uint8Array }> = [];
    for (const [id, attachment] of entries) {
      signal.throwIfAborted();
      const content = attachment.content ?? await pdf.getAttachmentContent(id);
      if (!content) throw new Error("Portfolio attachment content is unavailable.");
      size += content.length;
      if (size > limits.bytes) throw new Error("Portfolio attachment bytes exceed 64 MiB.");
      result.push({ name: attachment.rawFilename || attachment.filename, bytes: content });
    }
    return result;
  } finally { signal.removeEventListener("abort", abort); await loading.destroy(); }
}
