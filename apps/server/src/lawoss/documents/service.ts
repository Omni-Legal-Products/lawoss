import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { CORPUS_EXTENSIONS, extractCorpusText, type CorpusAttachment } from "../../corpus/extract.js";
import type { DocumentPreparation } from "../../document-preparation/service.js";
import { within } from "../../reviews/storage.js";
import type { ServerConfig, WorkspaceInfo } from "../../types.js";
import { workspaceAppFilesRoot } from "../workspace-app-files.js";
import { canonicalPath } from "../linked-folders-rules.js";
import { foldedPath, isPathWithin } from "../path-within.js";
import { DOCUMENT_LIMITS as LIMIT, documentRecordSchema, type DocumentEvidence, type DocumentRead, type DocumentRecord, type DocumentSummary } from "./types.js";

const outputRecordSchema = z.object({ sourceKind:z.enum(["isir","workspace"]), identityPath:z.string().nullable(), identityHash:z.string().nullable(), documentIds:z.array(z.string().uuid()).min(1).max(20), owned:z.boolean(), workspaceId:z.string(), path:z.string(), hash:z.string().regex(/^[a-f0-9]{64}$/), sourceHash:z.string(), verifiedHash:z.string().nullable(), kind:z.enum(["registry","summary"]), outputLanguage:z.enum(["cs","sk","en"]), verified:z.literal(false), legalApproval:z.literal(false), identity:z.object({caseNumber:z.string().nullable(),company:z.string().nullable(),sourceUrl:z.string().nullable(),project:z.string()}) });
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export async function documentFileHash(absolute: string) {
  const digest = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(absolute)) {
    size += chunk.length;
    if (size > LIMIT.bytes) throw new ApiError(400, "document_size", "Document exceeds 64 MiB.");
    digest.update(chunk);
  }
  return digest.digest("hex");
}
/** Bound open files per inspection. Drain both reads before propagating the
 * first error in selection order or admitting the next pair. */
export async function inspectDocumentPairs<T, R>(items: readonly T[], inspect: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += 2) {
    if (start + 1 === items.length) {
      results.push(await inspect(items[start], start));
      break;
    }
    const pair = items.slice(start, start + 2);
    const settled = await Promise.allSettled(pair.map(async (item, index) => inspect(item, start + index)));
    for (const result of settled) {
      if (result.status === "rejected") throw result.reason;
      results.push(result.value);
    }
  }
  return results;
}
const summary = ({ pages, ...record }: DocumentRecord): DocumentSummary => ({ ...record, pageCount: new Set(pages.map(page => page.page).filter(page => page !== null)).size || (pages.length ? 1 : 0), readablePages: new Set(pages.filter(page => page.status === "complete").map(page => page.page)).size });
const evidenceOf = (record: DocumentRecord): DocumentEvidence => ({
  ...summary(record), pages: record.pages.map(({ text, ...page }) => page),
});
export type DocumentPageRequest = { id: string; offset: number; limit: number };
function validatePage({ id, offset, limit }: DocumentPageRequest) {
  z.string().uuid().parse(id);
  z.number().int().nonnegative().parse(offset);
  z.number().int().min(1).max(LIMIT.read).parse(limit);
}

// Offsets run across page text and the two newlines between pages. Copy only
// the requested window so paging never builds a second full document string.
function documentPage(record: DocumentRecord, offset: number, limit: number): DocumentRead {
  const end = offset + limit, pages: DocumentRecord["pages"] = [];
  let start = 0, text = "";
  for (const [index, page] of record.pages.entries()) {
    if (index) {
      if (start + 2 > offset && start < end) text += "\n\n".slice(Math.max(0, offset - start), end - start);
      start += 2;
    }
    const pageEnd = start + page.text.length;
    if (pageEnd > offset && start < end) {
      const fragment = page.text.slice(Math.max(0, offset - start), end - start);
      text += fragment;
      pages.push({ ...page, text: fragment });
    }
    start = pageEnd;
  }
  if (offset > start) throw new ApiError(400, "document_offset", "Offset exceeds document text.");
  return { ...summary(record), text, pages, offset, nextOffset: end < start ? end : null, untrusted: true };
}

function originalRecord(records: DocumentRecord[], record: DocumentRecord): DocumentRecord {
  const seen = new Set<string>();
  while (record.provenance.parentId) {
    if (seen.has(record.id)) throw new Error("Cyclic document provenance."); seen.add(record.id);
    const parent = records.find(item => item.id === record.provenance.parentId);
    if (!parent) throw new Error("Document provenance is missing."); record = parent;
  }
  return record;
}
function readableSubtree(records: DocumentRecord[], record: DocumentRecord): boolean {
  const pending = [record], seen = new Set<string>();
  while (pending.length) {
    const current = pending.pop()!;
    if (seen.has(current.id)) continue;
    seen.add(current.id);
    if (current.pages.some(page => page.text.trim())) return true;
    pending.push(...records.filter(child => child.provenance.parentId === current.id));
  }
  return false;
}
/** One serialized worker bounds PDF rendering, OCR and portfolio expansion across workspaces. */
export class LawossDocuments {
  private pending: Promise<unknown> = Promise.resolve();
  private mutations: Promise<unknown> = Promise.resolve();
  private active = new Map<string, { controller: AbortController; done: Promise<unknown>; workspaceId: string; bytes: number }>();
  private stopped = false;
  /**
   * @param linkedFolders LAWOSS: kanonické pripojené priečinky klienta (`documentLinkedFolders`), čítané pri každom
   * prístupe k zdroju. Zdroj v nich sa ukladá s absolútnou kanonickou cestou: kód, ktorý cestu rieši voči koreňu
   * klienta (export, chránené prostredie), ho tak odmietne namiesto čítania iného súboru.
   * @param nestedClients LAWOSS (N-A3-1): kanonické korene klientov zaregistrovaných vnútri tohto klienta
   * (`nestedClientRoots`), čítané pri každom prístupe. Ich súbory sú cudzí klient, ako v `lawoss_files`.
   */
  constructor(private readonly config: Pick<ServerConfig, "configPath">, private readonly preparation: DocumentPreparation,
    private readonly linkedFolders: (workspace: WorkspaceInfo) => Promise<readonly string[]> = async () => [],
    private readonly nestedClients: (workspace: WorkspaceInfo) => Promise<readonly string[]> = async () => []) {}
  private lock<T>(action: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(action); this.mutations = result.catch(() => {}); return result;
  }
  private async directory(workspace: WorkspaceInfo) {
    const base = workspaceAppFilesRoot(this.config, workspace);
    // Reject existing symlinks before creating or reading app-owned storage.
    let directory = resolve(base);
    if (workspace.appFiles === "outside") await mkdir(directory, { recursive: true });
    directory = await realpath(directory);
    for (const segment of [".legalwork", "lawoss-documents"]) {
      directory = join(directory, segment);
      try { const entry = await lstat(directory); if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error("Document storage is not a directory."); }
      catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; await mkdir(directory); }
    }
    return directory;
  }
  private async records(workspace: WorkspaceInfo): Promise<DocumentRecord[]> {
    const file = join(await this.directory(workspace), "records.json");
    try {
      const info = await lstat(file); if (info.isSymbolicLink() || info.size > 128 * 1024 * 1024) throw new Error("Invalid document storage.");
      const records = z.array(documentRecordSchema).max(LIMIT.records).parse(JSON.parse(await readFile(file, "utf8")));
      if (records.some(record => record.workspaceId !== workspace.id)) throw new Error("Document storage belongs to another workspace.");
      return records;
    } catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return []; throw error; }
  }
  private async save(workspace: WorkspaceInfo, records: DocumentRecord[]) {
    const directory = await this.directory(workspace), temp = join(directory, `${randomUUID()}.tmp`);
    const bytes = JSON.stringify(records);
    if (Buffer.byteLength(bytes) > 128 * 1024 * 1024) throw new Error("Document storage limit reached.");
    await writeFile(temp, bytes, { flag: "wx", mode: 0o600 }); await rename(temp, join(directory, "records.json"));
  }
  /** LAWOSS: zdroj mimo koreňa klienta smie byť len v jeho práve pripojenom priečinku; inak sa nič nečíta. */
  private async linkedSource(workspace: WorkspaceInfo, requested: string): Promise<string> {
    const notLinked = () => new ApiError(403, "document_folder_not_linked", "This file is outside this client's folder and its linked folders. Nothing was read. If the folder belongs to this client, the user can link it under Pripojené priečinky (Připojené složky) on the client's overview; otherwise work only with this client's own folders.");
    const canonical = await canonicalPath(requested);
    const folders = await this.linkedFolders(workspace);
    if (!folders.some(folder => within(folder, canonical))) throw notLinked();
    // Odkaz vnútri pripojeného priečinka smie viesť len do neho (nie k inému klientovi).
    const absolute = (await realpath(requested).catch(() => { throw new ApiError(404, "document_missing", "Document was not found."); })).normalize("NFC");
    if (!folders.some(folder => within(folder, absolute))) throw notLinked();
    return absolute;
  }
  private async sourceFile(workspace: WorkspaceInfo, path: string, availableBytes = LIMIT.bytes) {
    const root = await realpath(workspace.path), requested = resolve(root, path);
    // Klient zaregistrovaný vnútri tohto klienta (N-A3-1): požadovaná cesta sa overí pred čítaním, cieľ odkazu po `realpath`;
    // na macOS a Windows bez ohľadu na veľkosť písmen. Nič sa nečíta.
    const nested = await this.nestedClients(workspace);
    const inNestedClient = (candidate: string) => nested.some(other => isPathWithin(foldedPath(other), foldedPath(candidate.normalize("NFC"))));
    const nestedClient = () => new ApiError(403, "document_nested_client", "This file belongs to another client whose folder lies inside this client's folder. Nothing was read. Work with it in that client's own chat.");
    if (inNestedClient(requested)) throw nestedClient();
    const linked = within(root, requested) ? null : await this.linkedSource(workspace, requested);
    // #255 E1: chýbajúci súbor v koreni klienta je 404 ako v pripojenom priečinku, nie 500.
    const absolute = linked ?? await realpath(requested).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
        throw new ApiError(404, "document_missing", "Document was not found.");
      }
      throw error;
    });
    if (!linked && !within(root, absolute)) throw new ApiError(403, "document_path", "Document is outside this workspace.");
    if (inNestedClient(absolute)) throw nestedClient();
    const info = await stat(absolute);
    // N-A7-5: priečinok nie je „príliš veľký dokument“; model má vypísať jeho súbory a pripraviť každý zvlášť.
    if (info.isDirectory()) throw new ApiError(400, "document_not_file", "This path is a folder, not a file. Nothing was read. List the folder's files and prepare each file you need.");
    if (!info.isFile()) throw new ApiError(400, "document_not_file", "This path is not a regular file. Nothing was read. Prepare a regular file instead.");
    if (info.size > LIMIT.bytes) throw new ApiError(400, "document_size", "Document exceeds 64 MiB.");
    if (info.size > availableBytes) throw new ApiError(429, "document_queue_bytes", "Queued documents exceed 128 MiB; narrow the batch.");
    return { absolute, requested, info, path: linked ?? relative(root, requested).replaceAll("\\", "/") };
  }
  private async source(workspace: WorkspaceInfo, path: string, availableBytes = LIMIT.bytes) {
    const { absolute, path: sourcePath } = await this.sourceFile(workspace, path, availableBytes);
    const bytes = await readFile(absolute);
    if (bytes.length > availableBytes) throw new ApiError(429, "document_queue_bytes", "Queued documents exceed 128 MiB; narrow the batch.");
    if (bytes.length > LIMIT.bytes) throw new Error("Document exceeds 64 MiB.");
    return { path: sourcePath, bytes, hash: hash(bytes), extension: extname(absolute).toLowerCase() };
  }
  private async recoveredRecords(workspace: WorkspaceInfo) {
    const records = await this.records(workspace); let changed = false;
    for (const record of records) if (["uploaded", "preparing"].includes(record.status) && !this.active.has(originalRecord(records, record).id)) {
      record.status = record.pages.length ? "partial" : "failed"; record.complete = false; record.issue = "Preparation interrupted; retry the original source."; changed = true;
    }
    if (changed) {
      const directory = await this.directory(workspace);
      for (const record of records) if (!record.provenance.parentId && !this.active.has(record.id)) await rm(join(directory, `scratch-${record.id}`), { recursive: true, force: true });
      await this.save(workspace, records);
    }
    return records;
  }
  async list(workspace: WorkspaceInfo): Promise<DocumentSummary[]> {
    return this.lock(async () => {
      const records = await this.recoveredRecords(workspace);
      const hashes = new Map<string, string | undefined>();
      const reviewedRoots = new Set(records.filter(item => item.visualReview).map(item => originalRecord(records, item).id));
      for (const record of records.filter(item => reviewedRoots.has(item.id))) {
        if (!hashes.has(record.path)) hashes.set(record.path, await this.source(workspace, record.path).then(source => source.hash, () => undefined));
      }
      return records.map(record => {
        const original = originalRecord(records, record);
        if (this.active.has(original.id)) return { ...summary(record), status: "preparing" as const, complete: false };
        // A read-time overlay retracts stale decisions without rewriting review
        // history or racing extraction's persisted mutation lifecycle.
        if (hashes.has(original.path) && hashes.get(original.path) !== original.hash) return { ...summary(record), visualReview: undefined, pdfCoverage: undefined, readablePages: 0, complete: false, status: "partial" as const, issue: "Source has changed; prepare it again." };
        return summary(record);
      });
    });
  }
  async prepare(workspace: WorkspaceInfo, paths: string[]): Promise<DocumentSummary[]> {
    await this.list(workspace);
    return this.lock(async () => {
      if (this.stopped) throw new ApiError(503, "documents_stopped", "Document preparation is stopping.");
      const inputs = z.array(z.string().min(1).max(4096)).min(1).max(LIMIT.sources).parse(paths);
      if (this.active.size + inputs.length > LIMIT.active) throw new ApiError(429, "document_limit", "Wait for current preparations.");
      let available = LIMIT.queuedBytes - [...this.active.values()].reduce((sum, job) => sum + job.bytes, 0);
      const sources: Array<Awaited<ReturnType<LawossDocuments["source"]>>> = [];
      for (const path of inputs) { const source = await this.source(workspace, path, Math.min(LIMIT.bytes, available)); sources.push(source); available -= source.bytes.length; }
      const records = await this.records(workspace), result: DocumentSummary[] = [];
      const launches: Array<{ id: string; source: Awaited<ReturnType<LawossDocuments["source"]>> }> = [];
      const plannedIds = new Set<string>();
      // Admission, not asynchronous extraction updates, selects the current
      // original. Advance past legacy timestamps and ties under a coarse clock.
      let admittedAt = records.filter(record => !record.provenance.parentId).reduce((latest, record) => Math.max(latest, record.admittedAt ?? record.updatedAt), Date.now());
      // Plan against the final record set, before persisting or launching work.
      // Reuse consumes no slot; retries free their old attachment descendants.
      for (const source of sources) {
        let record = records.find(record => !record.provenance.parentId && record.path === source.path && record.hash === source.hash);
        if (record) record.admittedAt = ++admittedAt;
        if (record && (this.active.has(record.id) || record.status === "readable" || plannedIds.has(record.id))) { result.push(summary(record)); continue; }
        if (record) {
          const descendants = new Set([record.id]);
          for (const item of records) if (item.provenance.parentId && descendants.has(item.provenance.parentId)) descendants.add(item.id);
          for (let i = records.length - 1; i >= 0; i--) if (descendants.has(records[i].id) && records[i].id !== record.id) records.splice(i, 1);
          record.pages = []; record.issue = undefined; record.extraction = undefined; record.pdfCoverage = undefined; record.visualReview = undefined; record.ownComplete = undefined; record.attachmentCoverageComplete = undefined; record.complete = false; record.status = "uploaded";
        } else {
          record = { id: randomUUID(), workspaceId: workspace.id, path: source.path, hash: source.hash, status: "uploaded", pages: [], complete: false, updatedAt: Date.now(), admittedAt: ++admittedAt, provenance: { sourcePath: source.path, depth: 0 } }; records.push(record);
        }
        launches.push({ id: record.id, source }); plannedIds.add(record.id); result.push(summary(record));
      }
      if (records.length > LIMIT.records) throw new ApiError(429, "document_limit", "Document storage record limit reached.");
      await this.save(workspace, records);
      for (const { id, source } of launches) {
        const controller = new AbortController();
        const done = this.pending.then(() => this.run(workspace, id, source, controller.signal)).catch(() => {}).finally(() => this.active.delete(id));
        this.pending = done; this.active.set(id, { controller, done, workspaceId: workspace.id, bytes: source.bytes.length });
      }
      return result;
    });
  }
  private async update(workspace: WorkspaceInfo, id: string, update: Partial<DocumentRecord>) {
    await this.lock(async () => { const records = await this.records(workspace), record = records.find(record => record.id === id); if (!record) throw new Error("Document no longer exists."); Object.assign(record, update, { updatedAt: Date.now() }); await this.save(workspace, records); });
  }
  private async run(workspace: WorkspaceInfo, id: string, source: Awaited<ReturnType<LawossDocuments["source"]>>, signal: AbortSignal) {
    let scratch: string | undefined;
    try {
      signal.throwIfAborted(); await this.update(workspace, id, { status: "preparing" });
      const directory = await this.directory(workspace);
      scratch = join(directory, `scratch-${id}`); await mkdir(scratch, { mode: 0o700 });
      const record = (await this.lock(() => this.records(workspace))).find(record => record.id === id)!;
      const budget = { count: 0, bytes: 0, text: 0 };
      const result = await this.extract(workspace, record, source.bytes, source.extension, scratch, signal, budget, new Set());
      const current = await this.source(workspace, source.path);
      if (current.hash !== source.hash) throw new Error("Source changed during preparation; retry.");
      signal.throwIfAborted();
      await this.update(workspace, id, { status: result.complete ? "readable" : result.readable ? "partial" : "failed", complete: result.complete });
    } catch (error) {
      await this.lock(async () => {
        const records = await this.records(workspace), descendants = new Set([id]);
        for (const record of records) if (record.provenance.parentId && descendants.has(record.provenance.parentId)) descendants.add(record.id);
        for (const record of records) if (descendants.has(record.id)) { record.status = "failed"; record.complete = false; record.pages = []; record.issue = signal.aborted ? "Preparation cancelled or interrupted; retry the original source." : error instanceof Error ? error.message : "Preparation failed."; }
        await this.save(workspace, records);
      });
    } finally { if (scratch) await rm(scratch, { recursive: true, force: true }); }
  }
  private async extract(workspace: WorkspaceInfo, record: DocumentRecord, bytes: Uint8Array, extension: string, scratch: string, signal: AbortSignal, budget: { count: number; bytes: number; text: number }, ancestors: Set<string>): Promise<{ complete: boolean; readable: boolean }> {
    signal.throwIfAborted();
    if (ancestors.has(record.hash)) { await this.update(workspace, record.id, { status: "failed", issue: "Cyclic attachment content.", complete: false }); return { complete: false, readable: false }; }
    const seen = new Set(ancestors); seen.add(record.hash);
    if (!CORPUS_EXTENSIONS.has(extension)) { await this.update(workspace, record.id, { status: "failed", issue: "Unsupported attachment or document format.", complete: false }); return { complete: false, readable: false }; }
    const file = `${record.id}${extension}`; await writeFile(join(scratch, file), bytes, { flag: "wx", mode: 0o600 });
    let result;
    try { result = await extractCorpusText(scratch, file, this.preparation, signal, { retry: true, attachments: true }); }
    catch (error) { signal.throwIfAborted(); await this.update(workspace, record.id, { status: "failed", issue: error instanceof Error ? error.message : "Extraction failed.", complete: false }); return { complete: false, readable: false }; }
    budget.text += result.text.length;
    if (budget.text > LIMIT.text) {
      await this.update(workspace, record.id, { status: "failed", complete: false, issue: "Portfolio text exceeds 2 million characters; narrow the source." }); return { complete: false, readable: false };
    }
    let readable = !!result.text.trim();
    // Empty MIME bodies are valid containers when attachments supply evidence.
    // Readability is accumulated only from this node's own recursive children.
    let complete = result.attachments ? (readable || result.attachments.length > 0) && result.pages.every(page => page.status === "complete") : result.complete;
    let issue = result.attachments?.length && complete ? undefined : result.issue;
    await this.update(workspace, record.id, { pages: result.pages.map(({ page, text, source, status }) => ({ page, text, source, status })), extraction: result.extraction, pdfCoverage: result.pdfCoverage, ownComplete: complete });
    let attachmentCoverageComplete = true;
    if (extension === ".pdf" || result.attachments) {
      try {
        const { inspectPdfAttachments } = await import("../../document-preparation/render.js");
        const attachments: CorpusAttachment[] = result.attachments ?? await inspectPdfAttachments(bytes, signal, { count: LIMIT.attachments - budget.count, bytes: LIMIT.attachmentBytes - budget.bytes });
        if (attachments.length > LIMIT.attachments - budget.count) throw new Error("Document attachment count exceeds the tree limit.");
        if (attachments.reduce((sum, attachment) => sum + attachment.bytes.length, 0) > LIMIT.attachmentBytes - budget.bytes) throw new Error("Document attachment bytes exceed the tree limit.");
        // Reserve all immediate siblings before recursion. A nested subtree
        // must not spend bytes/count already needed by later siblings.
        budget.count += attachments.length;
        budget.bytes += attachments.reduce((sum, attachment) => sum + attachment.bytes.length, 0);
        for (const attachment of attachments) {
          signal.throwIfAborted();
          if (record.provenance.depth >= LIMIT.depth) throw new Error("Document attachment nesting exceeds 3 levels.");
          const child: DocumentRecord = { id: randomUUID(), workspaceId: workspace.id, path: record.path, hash: hash(attachment.bytes), status: "preparing", pages: [], complete: false, updatedAt: Date.now(), provenance: { sourcePath: record.provenance.sourcePath, parentId: record.id, parentHash: record.hash, attachmentName: attachment.name.slice(0, 4096), depth: record.provenance.depth + 1 } };
          await this.lock(async () => { const records = await this.records(workspace); if (records.length >= LIMIT.records) throw new Error("Document record limit reached."); records.push(child); await this.save(workspace, records); });
          const extracted = await this.extract(workspace, child, attachment.bytes, attachment.extension ?? extname(attachment.name).toLowerCase(), scratch, signal, budget, seen);
          readable ||= extracted.readable;
          if (!extracted.complete) { complete = false; issue = "Some document attachments are unreadable or incomplete."; }
        }
      } catch (error) { signal.throwIfAborted(); complete = false; attachmentCoverageComplete = false; issue = error instanceof Error ? error.message : "Portfolio discovery failed."; }
    }
    signal.throwIfAborted();
    await this.update(workspace, record.id, { status: record.provenance.depth === 0 ? "preparing" : complete ? "readable" : readable ? "partial" : "failed", complete: record.provenance.depth === 0 ? false : complete, attachmentCoverageComplete, issue }); return { complete, readable };
  }
  async read(workspace: WorkspaceInfo, id: string, offset = 0, limit = LIMIT.read): Promise<DocumentRead> {
    validatePage({ id, offset, limit });
    const { records: [record] } = await this.inspectSelection(workspace, [id]);
    return documentPage(record, offset, limit);
  }
  async evidence(workspace: WorkspaceInfo, id: string): Promise<DocumentEvidence> {
    return (await this.selectedEvidence(workspace, [id])).evidence[0];
  }
  async selectedEvidence(workspace: WorkspaceInfo, ids: readonly string[], options: { includeDescendants?: boolean; read?: DocumentPageRequest } = {}) {
    const { read, includeDescendants } = options;
    if (read) validatePage(read);
    const { records, descendants } = await this.inspectSelection(workspace, ids, includeDescendants);
    const evidence = records.map(evidenceOf);
    if (!read) return { evidence, descendants };
    const selected = records.find(record => record.id === read.id);
    if (!selected || !ids.includes(read.id)) throw new ApiError(404, "document_missing", "Document record not found.");
    return { evidence, descendants, page: documentPage(selected, read.offset, read.limit) };
  }
  /** Reads and bindings share one inspection. Hash only the requested originals,
   * outside the lock, and check the selected records and ancestors again. */
  private async inspectSelection(workspace: WorkspaceInfo, ids: readonly string[], includeDescendants = false) {
    const selection = z.array(z.string().uuid()).min(1).max(LIMIT.records).parse(ids);
    const selected = new Set(selection);
    const capture = () => this.lock(async () => {
      const records = await this.recoveredRecords(workspace);
      const byId = new Map(records.map(record => [record.id, record]));
      if (byId.size !== records.length) throw new ApiError(409, "document_stale", "Duplicate document identity.");
      const descendants = new Map<string, string>();
      for (const record of records) {
        if (!record.provenance.parentId) continue;
        const owner = originalRecord(records, record);
        if (selected.has(owner.id)) descendants.set(record.id, owner.id);
      }
      const include = includeDescendants ? new Set([...selection, ...descendants.keys()]) : selected;
      const originals = new Map<string, { path: string; hash: string }>();
      const revisions = new Map<string, Omit<DocumentRecord, "admittedAt">>();
      const chosen = [...include].map(id => {
        const record = byId.get(id);
        if (!record) throw new ApiError(404, "document_missing", "Document record not found.");
        const original = originalRecord(records, record);
        if (this.active.has(original.id) || ["uploaded", "preparing"].includes(record.status))
          throw new ApiError(409, "document_pending", "Preparation is not finished.");
        if (original.path !== record.provenance.sourcePath)
          throw new ApiError(409, "document_stale", "Document provenance changed.");
        originals.set(original.id, { path: original.path, hash: original.hash });
        // Ancestry was validated above. Re-admission affects list order only.
        let current: DocumentRecord | undefined = record;
        while (current && !revisions.has(current.id)) {
          const { admittedAt: _admittedAt, ...revision } = current;
          revisions.set(current.id, revision);
          current = current.provenance.parentId ? byId.get(current.provenance.parentId) : undefined;
        }
        return record;
      });
      return { chosen, revisions, originals, descendants };
    });
    const before = await capture();
    const files = await inspectDocumentPairs([...before.originals.values()], async original => {
      const file = await this.sourceFile(workspace, original.path);
      if (await documentFileHash(file.absolute) !== original.hash) throw new ApiError(409, "document_stale", "Source has changed; prepare it again.");
      return file;
    });
    const after = await capture();
    if (!isDeepStrictEqual(before.revisions, after.revisions) ||
        !isDeepStrictEqual(before.originals, after.originals) || !isDeepStrictEqual(before.descendants, after.descendants))
      throw new ApiError(409, "document_stale", "Evidence changed during inspection.");
    await inspectDocumentPairs(files, async ({ requested, absolute, info }) => {
      const current = await stat(absolute);
      if (current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size ||
          current.mtimeMs !== info.mtimeMs || current.ctimeMs !== info.ctimeMs ||
          (await realpath(requested)).normalize("NFC") !== absolute.normalize("NFC"))
        throw new ApiError(409, "document_stale", "Source changed during inspection.");
    });
    return { records: after.chosen, descendants: after.descendants };
  }
  async reviewDecorativePages(workspace: WorkspaceInfo, id: string, input: { expectedHash: string; expectedUpdatedAt: number; pages: number[]; confirmation: "decorative-only" }) {
    return this.lock(async () => {
      const records = await this.records(workspace), record = records.find(item => item.id === id);
      if (!record) throw new ApiError(404, "document_missing", "Document record not found.");
      const original = originalRecord(records, record);
      if (this.active.has(original.id) || record.hash !== input.expectedHash || record.updatedAt !== input.expectedUpdatedAt || (await this.source(workspace, original.path)).hash !== original.hash)
        throw new ApiError(409, "document_stale", "Source or preparation changed; reload before reviewing.");
      const pending = record.pdfCoverage?.filter(page => page.visualReasons.length && !record.visualReview?.pages.includes(page.page)) ?? [];
      if (!pending.length || new Set(input.pages).size !== input.pages.length || input.pages.length !== pending.length || pending.some(page => !input.pages.includes(page.page) || page.nativeTextCoverage !== "complete" || page.visualReasons.some(reason => reason !== "drawn-paths") || !record.pages.some(evidence => evidence.page === page.page && evidence.source === "native" && evidence.text.trim())) || new Set(record.pages.map(page => page.page).filter(page => page !== null)).size !== record.pdfCoverage?.length || record.pages.some(page => page.status !== "complete" && !(page.page === null && !page.text) && !pending.some(coverage => coverage.page === page.page)))
        throw new ApiError(409, "document_visual_review", "This action only resolves decorative paths on pages with complete native text. Images, annotations, missing text and unreadable attachments still need preparation or review.");
      record.visualReview = { sourceHash: record.hash, revision: record.updatedAt, reviewedAt: Math.max(Date.now(), record.updatedAt + 1), reviewer: "authenticated-host", pages: [...input.pages].sort((a, b) => a - b), confirmation: input.confirmation };
      // Review changes coverage, never the available native or OCR evidence.
      record.pages = record.pages.map(page => page.page !== null && input.pages.includes(page.page) ? { ...page, status: "complete" } : page);
      // prepareReviewEvidence adds this empty, unnumbered incomplete marker;
      // it contains no evidence and is superseded by exact numbered coverage.
      record.pages = record.pages.filter(page => page.page !== null || page.text !== "");
      record.ownComplete = record.pages.every(page => page.status === "complete");
      let current: DocumentRecord | undefined = record;
      while (current) {
        current.complete = (current.ownComplete ?? current.complete) && current.attachmentCoverageComplete === true && records.filter(child => child.provenance.parentId === current!.id).every(child => child.complete);
        current.status = current.complete ? "readable" : readableSubtree(records, current) ? "partial" : "failed";
        current.issue = current.complete ? undefined : "Some document attachments are unreadable or incomplete.";
        current.updatedAt = Math.max(Date.now(), current.updatedAt + 1);
        current = records.find(parent => parent.id === current!.provenance.parentId);
      }
      if ((await this.source(workspace, original.path)).hash !== original.hash) throw new ApiError(409, "document_stale", "Source changed during review; reload.");
      await this.save(workspace, records);
      return summary(record);
    });
  }
  async cancel(workspace: WorkspaceInfo, id: string) {
    const job = this.active.get(id); if (!job || job.workspaceId !== workspace.id) throw new ApiError(404, "document_job", "Active document preparation not found.");
    job.controller.abort(); await job.done; return { id, cancelled: true };
  }
  async outputRecords(workspace: WorkspaceInfo) {
    return this.lock(async () => {
      await realpath(workspace.path);
      const file = join(await this.directory(workspace), "outputs.json");
      try {
        const info = await lstat(file); if (info.isSymbolicLink() || info.size > 4 * 1024 * 1024) throw new Error("Invalid output storage.");
        const records=z.array(outputRecordSchema).max(500).parse(JSON.parse(await readFile(file, "utf8")));
        if(records.some(record=>record.workspaceId!==workspace.id)) throw new Error("Output storage belongs to another workspace.");
        return records;
      } catch (error) { if (error instanceof Error && "code" in error && error.code === "ENOENT") return []; throw error; }
    });
  }
  async outputRecord(workspace:WorkspaceInfo,path:string) { return (await this.outputRecords(workspace)).find(record=>record.path===path); }
  async saveOutputRecord(workspace: WorkspaceInfo, input: Omit<z.infer<typeof outputRecordSchema>, "workspaceId">) {
    // The caller has already resolved the existing workspace root; never recreate a moved root.
    await realpath(workspace.path);
    return this.lock(async () => {
      const directory = await this.directory(workspace), file = join(directory, "outputs.json");
      let records: z.infer<typeof outputRecordSchema>[] = [];
      try { const info = await lstat(file); if (info.isSymbolicLink() || info.size > 4 * 1024 * 1024) throw new Error("Invalid output storage."); records = z.array(outputRecordSchema).max(500).parse(JSON.parse(await readFile(file,"utf8"))); }
      catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
      const record = outputRecordSchema.parse({ ...input, workspaceId: workspace.id });
      records = records.filter(item => !(item.workspaceId === workspace.id && item.path === input.path)); records.push(record);
      if (records.length > 500) throw new Error("Output record limit reached.");
      const bytes=JSON.stringify(records); if(Buffer.byteLength(bytes)>4*1024*1024) throw new Error("Output metadata exceeds 4 MiB.");
      const temp = join(directory, `${randomUUID()}.tmp`);
      try { await writeFile(temp, bytes, {flag:"wx",mode:0o600}); await rename(temp,file); } finally { await rm(temp,{force:true}); }
    });
  }
  async stop() { this.stopped = true; for (const job of this.active.values()) job.controller.abort(); await Promise.all([...this.active.values()].map(job => job.done)); }
}
