import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentPreparation } from "../../document-preparation/service.js";
import { OcrManager } from "../../ocr/manager.js";
import type { WorkspaceInfo } from "../../types.js";
import { LawossDocuments } from "./service.js";
import type { DocumentRecord } from "./types.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "document-read-")));
  const workspace: WorkspaceInfo = { id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local" };
  const storage = join(root, ".legalwork", "lawoss-documents");
  await mkdir(storage, { recursive: true });
  const registry = join(storage, "records.json");
  const save = (records: DocumentRecord[]) => writeFile(registry, JSON.stringify(records));
  const original: DocumentRecord = {
    id: randomUUID(), workspaceId: workspace.id, path: "source.pdf", hash: hash("Synthetic source"),
    status: "readable", complete: true, updatedAt: 10, provenance: { sourcePath: "source.pdf", depth: 0 },
    pages: [{ page: 1, source: "native", status: "complete", text: "Synthetic evidence" }],
    visualReview: { sourceHash: hash("Synthetic source"), revision: 9, reviewedAt: 10,
      reviewer: "authenticated-host", pages: [1], confirmation: "decorative-only" },
  };
  await writeFile(join(root, original.path), "Synthetic source");
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  const access = { nested: async (): Promise<string[]> => [] };
  const service = new LawossDocuments({ configPath: join(root, "config.json") }, preparation, undefined, () => access.nested());
  const close = async () => { await service.stop(); preparation.stop(); ocr.stop(); await rm(root, { recursive: true, force: true }); };
  return { root, workspace, registry, save, original, access, service, close };
}

test("document pages preserve empty pages, separators, Unicode and exact cursor boundaries", async () => {
  const { workspace, save, original, service, close } = await fixture();
  try {
    const texts = ["Žilina", "", "🗂", "A", ""];
    original.pages = texts.map((text, i) => ({ page: i + 1, text }));
    await save([original]);
    const full = texts.join("\n\n");
    for (let offset = 0; offset <= full.length; offset++) {
      const expected = full.slice(offset, offset + 3);
      const next = offset + 3 < full.length ? offset + 3 : null;
      const direct = await service.read(workspace, original.id, offset, 3);
      expect(direct).toMatchObject({ text: expected, nextOffset: next, offset });
      const read = { id: original.id, offset, limit: 3 };
      expect((await service.selectedEvidence(workspace, [original.id], { read })).page).toEqual(direct);
    }
    await expect(service.selectedEvidence(workspace, [original.id], {
      read: { id: randomUUID(), offset: 0, limit: 1 },
    })).rejects.toMatchObject({ code: "document_missing" });
    await expect(service.read(workspace, original.id, full.length + 1)).rejects.toMatchObject({ code: "document_offset" });
  } finally { await close(); }
});

test("reading a reviewed source checks only its bytes and still refuses stale or unauthorized reads before offsets", async () => {
  const { root, workspace, save, original, access, service, close } = await fixture();
  try {
    const unrelated = { ...original, id: randomUUID(), path: "missing.pdf", provenance: { sourcePath: "missing.pdf", depth: 0 } };
    await save([original, unrelated]);
    let checks = 0;
    access.nested = async () => { checks++; return []; };
    const page = await service.read(workspace, original.id, 0, 9);
    expect(page).toMatchObject({ text: "Synthetic", nextOffset: 9, visualReview: original.visualReview, complete: true });
    expect(checks).toBe(1);
    await writeFile(join(root, original.path), "Different source");
    await expect(service.read(workspace, original.id, 100)).rejects.toMatchObject({ code: "document_stale" });
    expect((await service.list(workspace))[0]).toMatchObject({ complete: false, status: "partial", visualReview: undefined });
    access.nested = async () => [root];
    await expect(service.read(workspace, original.id, 100)).rejects.toMatchObject({ code: "document_nested_client" });
  } finally { await close(); }
});

test("an attachment read rejects revisions to the selected record or its ancestor during source inspection", async () => {
  const { root, workspace, save, original, access, service, close } = await fixture();
  try {
    delete original.visualReview;
    const child: DocumentRecord = { ...original, id: randomUUID(), hash: hash("Attachment"),
      provenance: { sourcePath: original.path, parentId: original.id, parentHash: original.hash, depth: 1, attachmentName: "child.txt" },
      pages: [{ page: 1, text: "Attachment" }] };
    await save([original, child]);
    expect((await service.read(workspace, child.id)).text).toBe("Attachment");
    for (const revised of [
      [original, { ...child, pages: [{ page: 1, text: "Replaced" }] }],
      [{ ...original, updatedAt: 11 }, child],
    ]) {
      access.nested = async () => { await save(revised); return []; };
      await expect(service.read(workspace, child.id)).rejects.toMatchObject({ code: "document_stale" });
      await save([original, child]);
    }
    access.nested = async () => [];
    await writeFile(join(root, original.path), "Changed attachment container");
    await expect(service.read(workspace, child.id)).rejects.toMatchObject({ code: "document_stale" });
  } finally { await close(); }
});

test("direct reads recover interrupted preparations and reject broken ancestry", async () => {
  const { workspace, registry, save, original, service, close } = await fixture();
  try {
    delete original.visualReview;
    await save([{ ...original, status: "preparing" }]);
    expect(await service.read(workspace, original.id)).toMatchObject({ status: "partial", complete: false, text: "Synthetic evidence" });
    expect(JSON.parse(await readFile(registry, "utf8"))[0].issue).toContain("interrupted");
    await save([{ ...original, provenance: { ...original.provenance, parentId: randomUUID() } }]);
    await expect(service.read(workspace, original.id)).rejects.toThrow("Document provenance is missing");
  } finally { await close(); }
});
