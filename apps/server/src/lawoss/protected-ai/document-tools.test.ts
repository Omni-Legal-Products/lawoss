import { expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LawossDocuments } from "../documents/service.js";
import type { DocumentRecord } from "../documents/types.js";
import { DocumentPreparation } from "../../document-preparation/service.js";
import { OcrManager } from "../../ocr/manager.js";
import type { WorkspaceInfo } from "../../types.js";
import { ProtectedDocumentTools } from "./document-tools.js";

test("a protected selection drains the active pair on failure and keeps the first input error", async () => {
  const root = await mkdtemp(join(tmpdir(), "protected-document-pairs-"));
  const workspace: WorkspaceInfo = { id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local" };
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  let check: (() => Promise<void>) | undefined;
  const documents = new LawossDocuments({ configPath: join(root, "config.json") }, preparation, undefined, async () => {
    await check?.();
    return [];
  });
  const held = Promise.withResolvers<void>();
  try {
    const names = ["first.txt", "second.txt", "third.txt"];
    for (const name of names) await writeFile(join(root, name), name);
    const prepared = await documents.prepare(workspace, names);
    for (let attempt = 0; attempt < 200; attempt++) {
      if ((await documents.list(workspace)).every(record => record.status === "readable")) break;
      await Bun.sleep(10);
    }
    const sources = prepared.map(({ id, hash }) => ({ id, hash }));
    const tools = await ProtectedDocumentTools.open({ documents, workspace, sources });
    const refusal = new Error("Nested client check failed");
    let checks = 0, pending = false, overlap = false;
    check = async () => {
      if (++checks === 1) {
        pending = true;
        await held.promise;
        pending = false;
      } else {
        overlap = pending;
        setImmediate(() => held.resolve());
        throw refusal;
      }
    };
    // A serial implementation must fail the overlap assertion without hanging.
    const watchdog = setTimeout(() => held.resolve(), 1_000);
    try {
      await expect(tools.currentBinding()).rejects.toBe(refusal);
      expect(pending).toBe(false);
      expect(overlap).toBe(true);
      expect(checks).toBe(2);
    } finally { clearTimeout(watchdog); held.resolve(); }

    checks = 0;
    check = async () => {
      if (++checks === 3) await writeFile(join(root, names[0]), "Changed after the first pair");
    };
    await expect(tools.currentBinding()).rejects.toMatchObject({ code: "document_stale" });
    expect(checks).toBe(3);
    check = undefined;
    await rm(join(root, names[1]));
    const ids = sources.map(source => source.id);
    await expect(documents.selectedEvidence(workspace, ids)).rejects.toMatchObject({ code: "document_stale" });
    await expect(documents.selectedEvidence(workspace, [ids[1], ids[0]])).rejects.toMatchObject({ code: "document_missing" });
  } finally { await documents.stop(); preparation.stop(); ocr.stop(); await rm(root, { recursive: true, force: true }); }
});

test("a protected binding checks each original once, includes every attachment and rejects changes during inspection", async () => {
  const root = await mkdtemp(join(tmpdir(), "protected-document-batch-"));
  const workspace: WorkspaceInfo = { id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local" };
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  let checks = 0, onSecond: (() => Promise<void>) | undefined;
  const documents = new LawossDocuments({ configPath: join(root, "config.json") }, preparation, undefined, async () => {
    if (++checks === 2) await onSecond?.();
    return [];
  });
  try {
    await writeFile(join(root, "mail.eml"), [
      "From: sender@example.invalid", "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="parts"', "",
      "--parts", "Content-Type: text/plain", "", "Synthetic mail",
      "--parts", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="child.txt"', "",
      "Synthetic attachment", "--parts--", "",
    ].join("\r\n"));
    await writeFile(join(root, "other.txt"), "Second original");
    const [mail, other] = await documents.prepare(workspace, ["mail.eml", "other.txt"]);
    for (let attempt = 0; attempt < 200; attempt++) {
      if ((await documents.list(workspace)).every(record => record.status === "readable")) break;
      await Bun.sleep(10);
    }
    const child = (await documents.list(workspace)).find(record => record.provenance.parentId === mail.id);
    if (!child) throw new Error("Missing prepared attachment");
    const sources = [mail, child, other].map(({ id, hash }) => ({ id, hash }));
    await expect(ProtectedDocumentTools.open({ documents, workspace, sources: sources.filter(source => source.id !== child.id) })).rejects.toMatchObject({ code: "protected_source_selection" });
    const tools = await ProtectedDocumentTools.open({ documents, workspace, sources });
    checks = 0;
    const before = await tools.currentBinding();
    expect(checks).toBe(2);
    const signal = new AbortController().signal;
    await tools.invoke("lawoss_documents_export", {
      path: "mail-summary.md", kind: "summary", outputLanguage: "cs", documentIds: [mail.id, other.id], entries: [],
    }, signal);
    const saved = await readFile(join(root, "mail-summary.md"), "utf8");
    const summary: unknown = JSON.parse(saved.slice(saved.lastIndexOf("```json\n") + 8, saved.lastIndexOf("```")));
    expect(summary).toMatchObject({ sources: [
      { documentId: mail.id, coverage: { children: [{ hash: child.hash, provenance: child.provenance }] } },
      { documentId: other.id, coverage: { children: [] } },
    ] });
    const path = join(root, ".legalwork", "lawoss-documents", "records.json");
    const original = await readFile(path, "utf8");
    checks = 0;
    onSecond = async () => {
      const records: DocumentRecord[] = JSON.parse(original);
      records[0].updatedAt++;
      await writeFile(path, JSON.stringify(records));
    };
    await expect(tools.currentBinding()).rejects.toMatchObject({ code: "document_stale" });
    await writeFile(path, original);
    expect(await tools.currentBinding()).toEqual(before);
    const mailPath = join(root, "mail.eml"), originalMail = await readFile(mailPath);
    checks = 0;
    onSecond = () => writeFile(mailPath, "Changed while inspecting second original");
    await expect(tools.currentBinding()).rejects.toMatchObject({ code: "document_stale" });
    await writeFile(mailPath, originalMail);
    onSecond = undefined;
    await writeFile(join(root, "other.txt"), "Changed original");
    await expect(tools.currentBinding()).rejects.toMatchObject({ code: "document_stale" });
  } finally { await documents.stop(); preparation.stop(); ocr.stop(); await rm(root, { recursive: true, force: true }); }
});

test("protected document tools read only the selected prepared evidence and reject a foreign source and arbitrary execution", async () => {
  const root = await mkdtemp(join(tmpdir(), "protected-document-tools-"));
  const workspace: WorkspaceInfo = { id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local" };
  const ocr = new OcrManager(join(root, "ocr"));
  const preparation = new DocumentPreparation(ocr);
  let inspections = 0;
  let mutate = false;
  const documents = new LawossDocuments({ configPath: join(root, "config.json") }, preparation, undefined, async () => {
    if (++inspections === 2 && mutate) await writeFile(join(root, "selected.txt"), "Modified during the protected read");
    return [];
  });
  try {
    await writeFile(join(root, "selected.txt"), "SELECTED-SYNTHETIC-EVIDENCE");
    await writeFile(join(root, "other.txt"), "UNSELECTED-SYNTHETIC-CANARY");
    const [selected, other] = await documents.prepare(workspace, ["selected.txt", "other.txt"]);
    for (let attempt = 0; attempt < 200; attempt++) {
      if ((await documents.list(workspace)).every(record => record.status === "readable")) break;
      await Bun.sleep(10);
    }
    expect((await documents.list(workspace)).every(record => record.status === "readable")).toBe(true);
    const tools = await ProtectedDocumentTools.open({ documents, workspace, sources: [{ id: selected.id, hash: selected.hash }] });
    const signal = new AbortController().signal;
    expect(await tools.invoke("lawoss_documents_list", {}, signal)).toMatchObject({ documents: [{ id: selected.id }], nextOffset: null });
    inspections = 0;
    expect(JSON.stringify(await tools.invoke("lawoss_documents_read", { id: selected.id }, signal))).toContain("SELECTED-SYNTHETIC-EVIDENCE");
    expect(inspections).toBe(2);
    expect(await tools.invoke("lawoss_documents_read", { id: selected.id, offset: 9, limit: 9 }, signal))
      .toMatchObject({ text: "SYNTHETIC", nextOffset: 18 });
    await expect(tools.invoke("lawoss_documents_read", { id: other.id }, signal)).rejects.toMatchObject({ code: "protected_source_denied" });
    await expect(tools.invoke("legalwork_shell", { command: "echo SHOULD-NOT-RUN" }, signal)).rejects.toMatchObject({ code: "protected_tool_denied" });
    const input = { path: "summary.md", kind: "summary", outputLanguage: "cs", documentIds: [selected.id], entries: [{ documentId: selected.id, summary: "Synthetic summary" }] };
    await expect(tools.invoke("lawoss_documents_export", { ...input, documentIds: [other.id] }, signal)).rejects.toMatchObject({ code: "protected_source_denied" });
    expect(await tools.invoke("lawoss_documents_export", input, signal)).toMatchObject({ path: "summary.md", verified: false, legalApproval: false });
    expect(await tools.invoke("lawoss_documents_validate", { paths: ["summary.md"], documentIds: [selected.id], outputLanguage: "cs" }, signal)).toMatchObject({ valid: true });
    await expect(tools.invoke("lawoss_documents_validate", { paths: ["other.txt"], documentIds: [selected.id], outputLanguage: "cs" }, signal)).rejects.toMatchObject({ code: "protected_output_denied" });
    inspections = 0;
    mutate = true;
    await expect(tools.invoke("lawoss_documents_read", { id: selected.id }, signal)).rejects.toMatchObject({ code: "document_stale" });
    await expect(tools.invoke("lawoss_documents_read", { id: selected.id }, signal)).rejects.toBeDefined();
  } finally {
    await documents.stop(); preparation.stop(); ocr.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("a selected case cannot admit another case's prepared evidence or export outside its physical directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "protected-document-case-"));
  const workspace: WorkspaceInfo = {id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local"};
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  const documents = new LawossDocuments({configPath: join(root, "config.json")}, preparation);
  try {
    await mkdir(join(root, "case-a")); await mkdir(join(root, "case-b"));
    await writeFile(join(root, "case-a/source.txt"), "SELECTED-CASE-EVIDENCE");
    await writeFile(join(root, "case-b/other.txt"), "FOREIGN-CASE-CANARY");
    await symlink(join(root, "case-b/other.txt"), join(root, "case-a/alias.txt"));
    await symlink(join(root, "case-b"), join(root, "case-a/foreign-directory"), "junction");
    const [selected, foreign, alias] = await documents.prepare(workspace, ["case-a/source.txt", "case-b/other.txt", "case-a/alias.txt"]);
    for (let attempt = 0; attempt < 200; attempt++) {if ((await documents.list(workspace)).every(record => record.status === "readable")) break; await Bun.sleep(10);}
    const directory = join(root, "case-a");
    for (const source of [foreign, alias]) await expect(ProtectedDocumentTools.open({documents, workspace, directory, sources: [{id: source.id, hash: source.hash}]})).rejects.toMatchObject({code: "protected_source_denied"});
    const tools = await ProtectedDocumentTools.open({documents, workspace, directory, sources: [{id: selected.id, hash: selected.hash}]});
    const signal = new AbortController().signal;
    const output = {kind: "summary", outputLanguage: "cs", documentIds: [selected.id], entries: [{documentId: selected.id, summary: "Synthetic selected-case summary"}]};
    await expect(tools.invoke("lawoss_documents_export", {...output, path: "case-b/foreign.md"}, signal)).rejects.toMatchObject({code: "protected_output_denied"});
    await expect(access(join(root, "case-b/foreign.md"))).rejects.toBeDefined();
    await expect(tools.invoke("lawoss_documents_export", {...output, path: "case-a/foreign-directory/aliased.md"}, signal)).rejects.toMatchObject({code: "protected_output_denied"});
    await expect(access(join(root, "case-b/aliased.md"))).rejects.toBeDefined();
    expect(await tools.invoke("lawoss_documents_export", {...output, path: "case-a/summary.md"}, signal)).toMatchObject({path: "case-a/summary.md", legalApproval: false});
    expect(await tools.invoke("lawoss_documents_validate", {paths: ["case-a/summary.md"], documentIds: [selected.id], outputLanguage: "cs"}, signal)).toMatchObject({valid: true});
    await writeFile(join(root, "case-b/copied.md"), await readFile(join(root, "case-a/summary.md")));
    await rm(join(root, "case-a/summary.md"));
    await symlink(join(root, "case-b/copied.md"), join(root, "case-a/summary.md"));
    await expect(tools.invoke("lawoss_documents_validate", {paths: ["case-a/summary.md"], documentIds: [selected.id], outputLanguage: "cs"}, signal)).rejects.toMatchObject({code: "protected_output_denied"});
  } finally {await documents.stop(); preparation.stop(); ocr.stop(); await rm(root, {recursive: true, force: true});}
});

test("credential, application instructions and their innocently named aliases are never admitted as protected evidence", async () => {
  const root = await mkdtemp(join(tmpdir(), "protected-document-secrets-"));
  const workspace: WorkspaceInfo = {id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local"};
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  const documents = new LawossDocuments({configPath: join(root, "config.json")}, preparation);
  try {
    await mkdir(join(root, ".git"));
    for (const path of [".env", ".git/config", "AGENTS.md", "CLAUDE.md"]) await writeFile(join(root, path), "SYNTHETIC-CONFIG-CANARY");
    await symlink(join(root, "AGENTS.md"), join(root, "ordinary.txt"));
    const selected = await documents.prepare(workspace, [".env", ".git/config", "AGENTS.md", "CLAUDE.md", "ordinary.txt"]);
    for (let attempt = 0; attempt < 200; attempt++) {if ((await documents.list(workspace)).every(record => !["uploaded", "preparing"].includes(record.status))) break; await Bun.sleep(10);}
    for (const source of selected) await expect(ProtectedDocumentTools.open({documents, workspace, sources: [{id: source.id, hash: source.hash}]})).rejects.toMatchObject({code: "protected_source_denied"});
  } finally {await documents.stop(); preparation.stop(); ocr.stop(); await rm(root, {recursive: true, force: true});}
});

test("readmitting unchanged prepared evidence preserves its binding while preparation revisions and source changes remain binding", async () => {
  const root = await mkdtemp(join(tmpdir(), "protected-document-readmission-"));
  const workspace: WorkspaceInfo = { id: "synthetic", name: "Synthetic", path: root, preset: "", workspaceType: "local" };
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr);
  const documents = new LawossDocuments({ configPath: join(root, "config.json") }, preparation);
  try {
    await writeFile(join(root, "selected.txt"), "SELECTED-SYNTHETIC-EVIDENCE");
    const [selected] = await documents.prepare(workspace, ["selected.txt"]);
    for (let attempt = 0; attempt < 200; attempt++) { if ((await documents.list(workspace))[0]?.status === "readable") break; await Bun.sleep(10); }
    const tools = await ProtectedDocumentTools.open({ documents, workspace, sources: [{ id: selected.id, hash: selected.hash }] });
    const before = await tools.currentBinding(), original = await documents.evidence(workspace, selected.id);
    const [readmitted] = await documents.prepare(workspace, ["selected.txt"]);
    expect(readmitted.id).toBe(selected.id); expect(readmitted.admittedAt!).toBeGreaterThan(original.admittedAt!);
    expect(await tools.currentBinding()).toEqual(before);
    expect(await tools.invoke("lawoss_documents_list", {}, new AbortController().signal)).toMatchObject({ documents: [{ id: selected.id, admittedAt: readmitted.admittedAt }] });
    // Controlled host-store fixture changes: none is a new approval. Every
    // semantic preparation field must still change the operation fingerprint.
    const path = join(root, ".legalwork", "lawoss-documents", "records.json"), bytes = await readFile(path, "utf8");
    for (const revise of [
      (record: Record<string, unknown>) => { record.updatedAt = Number(record.updatedAt) + 1; },
      (record: Record<string, unknown>) => { record.extraction = "ocr"; },
      (record: Record<string, unknown>) => { record.pages = [{ page: null, text: "SELECTED-SYNTHETIC-EVIDENCE", source: "ocr", status: "needs-review" }]; },
      (record: Record<string, unknown>) => { record.provenance = { sourcePath: "selected.txt", depth: 1 }; },
    ]) {
      const records: Array<Record<string, unknown>> = JSON.parse(bytes); revise(records[0]); await writeFile(path, JSON.stringify(records));
      expect((await tools.currentBinding()).sourceSetSha256).not.toBe(before.sourceSetSha256);
    }
    await writeFile(path, bytes);
    await writeFile(join(root, "selected.txt"), "CHANGED-SYNTHETIC-SOURCE");
    await expect(tools.currentBinding()).rejects.toMatchObject({ code: "document_stale" });
  } finally { await documents.stop(); preparation.stop(); ocr.stop(); await rm(root, { recursive: true, force: true }); }
});
