/**
 * LAWOSS N-A7-8: zapisujúce nástroje editora dokumentov sa pred zápisom pýtajú enginu (`edit`, cesta od koreňa
 * klienta), po zamietnutí do editora nič neodíde a čítanie sa nepýta. Cesty sú syntetické.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import ExtensionsPreview from "./legalwork-extensions-preview.js";
import { allowWordOriginal, isBackgroundOriginal, openedWordDocument } from "./lawoss-word-original.js";
import { nativePluginTools } from "./native-plugin-test-support.js";
import { withFileEditorHandoff } from "../file-editor-handoff.js";

const roots: string[] = [];
let originalFetch: typeof globalThis.fetch | null = null;
let previousDiscovery: string | undefined;
// The fixture has no LegalWork server: an address left by an earlier test file must not reach the plugin.
let previousServerUrl: string | undefined;

afterEach(async () => {
  if (originalFetch) {
    globalThis.fetch = originalFetch;
    if (previousDiscovery === undefined) delete process.env.LEGALWORK_UI_CONTROL_DISCOVERY;
    else process.env.LEGALWORK_UI_CONTROL_DISCOVERY = previousDiscovery;
    if (previousServerUrl === undefined) delete process.env.LEGALWORK_SERVER_URL;
    else process.env.LEGALWORK_SERVER_URL = previousServerUrl;
  }
  originalFetch = null;
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

const SESSION = "ses_m004";
// OpenCode 2: the real Plugin.define setup with the native test runtime; tools ask through ctx.permission.assert.
const LegalWorkExtensionsPreview = () => nativePluginTools(ExtensionsPreview, { sessionID: SESSION });
const PROFILE = "Spisy/M005-syn-neakceptovany-modul/PRACOVNY-PROFIL.md";
const CONTRACT = "Spisy/M005-syn-neakceptovany-modul/01-zmluva.docx";

const surface = (format: string, path: string) => ({
  kind: "document", format, sessionId: SESSION, name: path.split("/").at(-1), path, editable: true, agentEditsTracked: format === "docx",
});

/** A fake UI bridge (replacing an earlier one): every task-document snapshot shows `active`; every other action is recorded. */
async function withBridge(active: object | null) {
  const root = await mkdtemp(join(tmpdir(), "lawoss-editor-approval-"));
  roots.push(root);
  const discovery = join(root, "legalwork-ui-control.json");
  await writeFile(discovery, JSON.stringify({ baseUrl: "http://ui.test", token: "t" }), "utf8");
  if (!originalFetch) {
    previousDiscovery = process.env.LEGALWORK_UI_CONTROL_DISCOVERY;
    previousServerUrl = process.env.LEGALWORK_SERVER_URL;
    originalFetch = globalThis.fetch;
  }
  delete process.env.LEGALWORK_SERVER_URL;
  process.env.LEGALWORK_UI_CONTROL_DISCOVERY = discovery;
  const actions: { actionId: string; args: Record<string, unknown>; editorWrite: boolean }[] = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = input instanceof Request ? input.url : input.toString();
      const snapshot = { ok: true, activeSurface: active, surfaces: active ? [active] : [], openFiles: [] };
      if (url.endsWith("/snapshot")) return Response.json(snapshot);
      if (!url.endsWith("/execute")) return new Response("Not found", { status: 404 });
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      const actionId = String(Reflect.get(Object(body), "actionId"));
      if (actionId === "documents.list") return Response.json({ ok: true, result: snapshot });
      actions.push({ actionId, args: Object(Reflect.get(Object(body), "args")), editorWrite: new Headers(init?.headers).get("x-lawoss-editor-write") === "1" });
      return Response.json({ ok: true, result: { ok: true, saved: true } });
    },
    { preconnect: originalFetch.preconnect },
  );
  return actions;
}

type Card = { permission: string; patterns: string[]; always: string[]; metadata: Record<string, unknown> };

function approver(reply: "once" | "reject" = "once") {
  const cards: Card[] = [];
  const ask = async (card: Card) => {
    cards.push(card);
    if (reply === "reject") throw new Error("The user rejected permission to use this specific tool call.");
  };
  return { cards, context: { sessionID: SESSION, ask } };
}

const WRITES = new Set(["markdown.create", "markdown.agent_tool", "office.agent_tool", "document.agent_tool", "documents.open"]);
const writesSent = (actions: { actionId: string; args: Record<string, unknown>; editorWrite: boolean }[]) =>
  actions.filter(({ actionId, args }) => WRITES.has(actionId) && (actionId !== "documents.open" || args.copyTo));

describe("editor writes ask with the native edit card first", () => {
  test("a Markdown replacement shows the client-relative path and the change, then edits", async () => {
    const actions = await withBridge(surface("md", PROFILE));
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver();
    await plugin.tool.inapp_md_replace_text.execute({ path: PROFILE, search: "Telefón: —", replacement: "Telefón: 0900 000 000" }, context);
    expect(cards).toEqual([{ permission: "edit", patterns: [PROFILE], always: [],
      metadata: { filepath: PROFILE, diff: "- Telefón: —\n+ Telefón: 0900 000 000" } }]);
    expect(actions).toEqual([{ actionId: "markdown.agent_tool", args: expect.objectContaining({ sessionId: SESSION, path: PROFILE, toolName: "replace_text" }) , editorWrite: true }]);
  });

  test("a Word edit without a path asks for the task's document and addresses exactly that document", async () => {
    const actions = await withBridge(surface("docx", CONTRACT));
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver();
    await plugin.tool.inapp_docx_suggest_change.execute({ documentId: "doc-1", draftRevision: 1, paraId: "p1", search: "30 dní", replaceWith: "15 dní" }, context);
    expect(cards.map((card) => [card.permission, card.patterns, card.metadata])).toEqual([["edit", [CONTRACT], { filepath: CONTRACT, diff: "- 30 dní\n+ 15 dní" }]]);
    expect(actions).toEqual([{ actionId: "document.agent_tool", args: expect.objectContaining({ path: CONTRACT, toolName: "suggest_change" }) , editorWrite: true }]);
  });

  test("every writing tool asks; a new copy or file asks for its own name", async () => {
    const calls: [string, () => Promise<unknown>, object | null, string][] = [];
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver();
    const xlsx = surface("xlsx", "Spisy/M004-syn/Trovy.xlsx"), pptx = surface("pptx", "Spisy/M004-syn/Prednes.pptx");
    const md = surface("md", PROFILE), docx = surface("docx", CONTRACT);
    const identity = { documentId: "doc-1", draftRevision: 1 };
    calls.push(
      ["inapp_md_save", () => plugin.tool.inapp_md_save.execute({ path: PROFILE }, context), md, PROFILE],
      ["inapp_office_save", () => plugin.tool.inapp_office_save.execute({ path: xlsx.path }, context), xlsx, xlsx.path],
      ["inapp_xlsx_write", () => plugin.tool.inapp_xlsx_write.execute({ path: xlsx.path, sheet: "Hárok1", range: "A1", values: [[1]] }, context), xlsx, xlsx.path],
      ["inapp_pptx_add_slide", () => plugin.tool.inapp_pptx_add_slide.execute({ path: pptx.path, templateSlideIndex: 0 }, context), pptx, pptx.path],
      ["inapp_pptx_replace_text", () => plugin.tool.inapp_pptx_replace_text.execute({ path: pptx.path, slideIndex: 0, elementId: "t", search: "a", replaceWith: "b" }, context), pptx, pptx.path],
      ["inapp_pptx_update_layout", () => plugin.tool.inapp_pptx_update_layout.execute({ path: pptx.path, slideIndex: 0, elementId: "t", fontSize: 20 }, context), pptx, pptx.path],
      ["inapp_pptx_prepare_file_edit", () => plugin.tool.inapp_pptx_prepare_file_edit.execute({ path: pptx.path }, context), pptx, pptx.path],
      ["inapp_docx_prepare_file_edit", () => plugin.tool.inapp_docx_prepare_file_edit.execute({ path: CONTRACT }, context), docx, CONTRACT],
      ["inapp_docx_edit", () => plugin.tool.inapp_docx_edit.execute({ ...identity, action: "save" }, context), docx, CONTRACT],
      ["inapp_docx_add_comment", () => plugin.tool.inapp_docx_add_comment.execute({ paraId: "p1", text: "Overiť" }, context), docx, CONTRACT],
      ["inapp_docx_fill_template", () => plugin.tool.inapp_docx_fill_template.execute({ paraId: "p1", placeholder: "[DÁTUM]", value: "28. 10. 2026" }, context), docx, CONTRACT],
      ["inapp_docx_reply_comment", () => plugin.tool.inapp_docx_reply_comment.execute({ commentId: 1, text: "Áno" }, context), docx, CONTRACT],
      ["inapp_docx_accept_changes", () => plugin.tool.inapp_docx_accept_changes.execute({ changeIds: [1] }, context), docx, CONTRACT],
      ["inapp_docx_reject_changes", () => plugin.tool.inapp_docx_reject_changes.execute({ changeIds: [1] }, context), docx, CONTRACT],
      ["inapp_docx_compare_documents", () => plugin.tool.inapp_docx_compare_documents.execute({ ...identity, fileName: "Porovnanie.docx", versions: [{ path: "Vratene.docx", author: "Protistrana" }] }, context), docx, "Porovnanie.docx"],
      ["inapp_docx_inspect_document", () => plugin.tool.inapp_docx_inspect_document.execute({ ...identity, fileName: "Odchadzajuca.docx", categories: ["comments"] }, context), docx, "Odchadzajuca.docx"],
      ["inapp_documents_open", () => plugin.tool.inapp_documents_open.execute({ path: "Sablony/Plnomocenstvo.docx", copy_to: "Spisy/M004-syn/Plnomocenstvo.docx" }, context), null, "Spisy/M004-syn/Plnomocenstvo.docx"],
      ["inapp_markdown_create", () => plugin.tool.inapp_markdown_create.execute({ path: "Spisy/M004-syn/Poznamka.md", content: "# Poznámka\n", complete: true }, context), null, "Spisy/M004-syn/Poznamka.md"],
    );
    for (const [name, call, active, path] of calls) {
      const actions = await withBridge(active);
      await call();
      expect([name, cards.at(-1)?.permission, cards.at(-1)?.patterns]).toEqual([name, "edit", [path]]);
      expect([name, writesSent(actions).length]).toEqual([name, 1]);
    }
    expect(cards).toHaveLength(calls.length);
  });
});

describe("an original the user does not have open", () => {
  const background = (path: string) => ({ ...surface("docx", path), openForUser: false });
  const change = { documentId: "doc-1", draftRevision: 1, paraId: "p1", search: "30 dní", replaceWith: "45 dní" };
  const COPY = CONTRACT.replace(".docx", ".redlined.docx");

  test("is not changed and shows no card; the answer says how to open a copy", async () => {
    const actions = await withBridge(background(CONTRACT));
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver();
    for (const write of [
      () => plugin.tool.inapp_docx_suggest_change.execute(change, context),
      () => plugin.tool.inapp_docx_edit.execute({ documentId: "doc-1", draftRevision: 1, action: "save" }, context),
      () => plugin.tool.inapp_docx_accept_changes.execute({ path: CONTRACT, changeIds: [1] }, context),
      () => plugin.tool.inapp_docx_prepare_file_edit.execute({ path: CONTRACT }, context),
    ]) await expect(write()).rejects.toThrow(`copy_to "${COPY}"`);
    expect(cards).toEqual([]);
    expect(actions).toEqual([]);
    // Reading it and writing a separate comparison copy stay possible.
    await plugin.tool.inapp_docx_find_text.execute({ query: "30 dní" }, context);
    await plugin.tool.inapp_docx_compare_documents.execute({ documentId: "doc-1", draftRevision: 1, fileName: "Porovnanie.docx", versions: [{ path: "Vratene.docx", author: "Protistrana" }] }, context);
    expect(cards.map((card) => card.patterns)).toEqual([["Porovnanie.docx"]]);
  });

  test("the copy is changed, and so is a document this chat created or was asked to change", async () => {
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver();
    const edit = async (path: string) => {
      const actions = await withBridge(background(path));
      await plugin.tool.inapp_docx_suggest_change.execute(change, context);
      expect(writesSent(actions).map(({ args }) => args.path)).toEqual([path]);
    };
    await edit(COPY);
    await edit(COPY.replace(".redlined", ".redlined-2"));

    const TEMPLATE_COPY = "Spisy/M004-syn/Splnomocnenie-klienta.docx", ASKED = "Spisy/M004-syn/Vyzva.docx", CREATED = "Spisy/M004-syn/03_Drafty/List.docx";
    for (const path of [TEMPLATE_COPY, ASKED, CREATED]) {
      await withBridge(background(path));
      await expect(plugin.tool.inapp_docx_suggest_change.execute(change, context)).rejects.toThrow("Nothing was changed");
    }
    await plugin.tool.inapp_documents_open.execute({ path: "Sablony/Plnomocenstvo.docx", copy_to: TEMPLATE_COPY }, context);
    await plugin.tool.inapp_documents_open.execute({ path: ASKED, edit_original: true }, context);
    expect(cards.at(-1)).toEqual({ permission: "lawoss_word_original", patterns: [ASKED], always: [], metadata: { lawossWordOriginal: { path: ASKED } } });
    allowWordOriginal(SESSION, `/praca/SYN Klient/${CREATED}`); // lawoss_files knows the absolute path
    const before = cards.length;
    for (const path of [TEMPLATE_COPY, ASKED, CREATED]) await edit(path);
    expect(cards.slice(before).map((card) => card.patterns)).toEqual([[TEMPLATE_COPY], [ASKED], [CREATED]]);

    // The permission belongs to this chat and this file only.
    await withBridge(background(CONTRACT));
    await expect(plugin.tool.inapp_docx_suggest_change.execute(change, context)).rejects.toThrow("Nothing was changed");
    expect(isBackgroundOriginal("ses_iny", { format: "docx", sessionId: SESSION, name: "Vyzva.docx", path: ASKED, editable: true, agentEditsTracked: true, openForUser: false })).toBe(true);
  });

  test("edit_original opens nothing and stays refused until the user confirms the original on its own card", async () => {
    const path = "Spisy/M004-syn/Neziadana.docx";
    const actions = await withBridge(background(path));
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver("reject");
    await expect(plugin.tool.inapp_documents_open.execute({ path, edit_original: true }, context)).rejects.toThrow("rejected");
    expect(cards.map((card) => [card.permission, card.patterns])).toEqual([["lawoss_word_original", [path]]]);
    expect(actions).toEqual([]);
    await expect(plugin.tool.inapp_docx_suggest_change.execute(change, approver().context)).rejects.toThrow("Nothing was changed");
  });

  test("the original's card is not shown for a copy, for a document the user has open, or twice for one file", async () => {
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver();
    const open = async (active: object | null, args: Record<string, unknown>) => {
      await withBridge(active);
      await plugin.tool.inapp_documents_open.execute(args, context);
    };
    const OPEN = "Spisy/M004-syn/Otvorena.docx", FIRST = "Spisy/M004-syn/Prva.docx";
    await open(null, { path: COPY, edit_original: true });
    await open({ ...surface("docx", OPEN), openForUser: true }, { path: OPEN, edit_original: true });
    await open(null, { path: FIRST, copy_to: "Spisy/M004-syn/Prva-kopia.docx", edit_original: true });
    expect(cards.map((card) => card.permission)).toEqual(["edit"]);
    await open(null, { path: FIRST, edit_original: true });
    await open(null, { path: FIRST, edit_original: true });
    expect(cards.map((card) => card.permission)).toEqual(["edit", "lawoss_word_original"]);
  });

  test("a refused or failed copy gives no permission to an existing file of that name", async () => {
    const existing = "Spisy/M004-syn/Existujuca.docx";
    const plugin = await LegalWorkExtensionsPreview();
    const rejected = approver("reject");
    await withBridge(background(existing));
    await expect(plugin.tool.inapp_documents_open.execute({ path: "Sablona.docx", copy_to: existing }, rejected.context)).rejects.toThrow("rejected");
    openedWordDocument(SESSION, { path: "Sablona.docx", copy_to: existing }, { ok: false, error: "The file already exists." });
    await expect(plugin.tool.inapp_docx_suggest_change.execute(change, approver().context)).rejects.toThrow("Nothing was changed");
  });

  test("a document open beside the chat is changed in place, also in a window that does not report it", async () => {
    const plugin = await LegalWorkExtensionsPreview();
    for (const open of [{ ...surface("docx", CONTRACT), openForUser: true }, surface("docx", CONTRACT)]) {
      const actions = await withBridge(open);
      await plugin.tool.inapp_docx_suggest_change.execute(change, approver().context);
      expect(writesSent(actions)).toHaveLength(1);
    }
  });
});

describe("a rejected or impossible card changes nothing", () => {
  test("after a rejection no editor write is sent", async () => {
    for (const [active, run] of [
      [surface("md", PROFILE), (plugin, context) => plugin.tool.inapp_md_replace_text.execute({ path: PROFILE, search: "a", replacement: "b" }, context)],
      [surface("docx", CONTRACT), (plugin, context) => plugin.tool.inapp_docx_suggest_change.execute({ documentId: "doc-1", draftRevision: 1, paraId: "p1", search: "a", replaceWith: "b" }, context)],
      [surface("xlsx", "Trovy.xlsx"), (plugin, context) => plugin.tool.inapp_xlsx_write.execute({ path: "Trovy.xlsx", sheet: "H", range: "A1", values: [[1]] }, context)],
      [null, (plugin, context) => plugin.tool.inapp_documents_open.execute({ path: "Sablona.docx", copy_to: "Kopia.docx" }, context)],
      [null, (plugin, context) => plugin.tool.inapp_markdown_create.execute({ path: "Nova.md", content: "x", complete: true }, context)],
    ] satisfies [object | null, (plugin: Awaited<ReturnType<typeof LegalWorkExtensionsPreview>>, context: ReturnType<typeof approver>["context"]) => Promise<unknown>][]) {
      const actions = await withBridge(active);
      const { cards, context } = approver("reject");
      await expect(run(await LegalWorkExtensionsPreview(), context)).rejects.toThrow("rejected");
      expect(cards).toHaveLength(1);
      expect(writesSent(actions)).toEqual([]);
    }
  });

  test("the native card is asked before the write, and without a selected document nothing is written", async () => {
    // OpenCode 2 always offers native approval requests: the card is recorded before the editor write leaves.
    let actions = await withBridge(surface("md", PROFILE));
    const plugin = await LegalWorkExtensionsPreview();
    await plugin.tool.inapp_md_replace_text.execute({ path: PROFILE, search: "a", replacement: "b" }, { sessionID: SESSION });
    expect(plugin.runtime.permissions).toContainEqual(expect.objectContaining({ action: "edit" }));
    expect(writesSent(actions)).toHaveLength(1);
    actions = await withBridge(null);
    const { cards, context } = approver();
    await expect(plugin.tool.inapp_docx_suggest_change.execute({ documentId: "doc-1", draftRevision: 1, paraId: "p1", search: "a", replaceWith: "b" }, context)).rejects.toThrow("No Word document is selected");
    // A selected workbook or an unprepared path is not a Word document: no card that the editor would then refuse.
    actions = await withBridge(surface("xlsx", "Trovy.xlsx"));
    await expect(plugin.tool.inapp_docx_suggest_change.execute({ documentId: "doc-1", draftRevision: 1, paraId: "p1", search: "a", replaceWith: "b" }, context)).rejects.toThrow("No Word document is selected");
    actions = await withBridge(surface("docx", CONTRACT));
    await expect(plugin.tool.inapp_docx_accept_changes.execute({ path: "Spisy/M004-syn/Iny.docx", changeIds: [1] }, context)).rejects.toThrow("No Word document is selected");
    expect(cards).toEqual([]);
    expect(writesSent(actions)).toEqual([]);
  });

  test("only the approved editor calls carry the editor-write header; the general UI action tool never does", async () => {
    // The desktop bridge refuses an editor write without it (apps/desktop/electron/lawoss-editor-write-gate.mjs).
    const markdown = await withBridge(surface("md", PROFILE));
    const plugin = await LegalWorkExtensionsPreview();
    const { context } = approver();
    await plugin.tool.inapp_md_replace_text.execute({ path: PROFILE, search: "a", replacement: "b" }, context);
    const word = await withBridge(surface("docx", CONTRACT));
    await plugin.tool.inapp_docx_suggest_change.execute({ documentId: "doc-1", draftRevision: 1, paraId: "p1", search: "a", replaceWith: "b" }, context);
    const general = await withBridge(null);
    await plugin.tool.inapp_documents_open.execute({ path: "Sablona.docx", copy_to: "Kopia.docx" }, context);
    await plugin.tool.inapp_markdown_create.execute({ path: "Nova.md", content: "x", complete: true }, context);
    for (const [actionId, args] of [
      ["markdown.agent_tool", { sessionId: SESSION, path: PROFILE, toolName: "replace_text", args: { search: "a", replacement: "b" } }],
      ["document.agent_tool", { sessionId: SESSION, toolName: "suggest_change" }],
      ["documents.open", { sessionId: SESSION, path: "Sablona.docx", copyTo: "Kopia.docx" }],
      ["documents.begin_file_edit", { sessionId: SESSION, operationId: "x" }],
    ] as const) await plugin.tool.legalwork_ui_execute_action.execute({ actionId, args }, { agent: "legalwork", sessionID: SESSION });
    expect([...markdown, ...word, ...general].map((action) => [action.actionId, action.editorWrite])).toEqual([
      ["markdown.agent_tool", true], ["document.agent_tool", true], ["documents.open", true], ["markdown.create", true],
      ["markdown.agent_tool", false], ["document.agent_tool", false], ["documents.open", false], ["documents.begin_file_edit", false],
    ]);
  });

  test("saving open editors before a file write carries the editor-write header", async () => {
    const headers: unknown[] = [];
    await withFileEditorHandoff({ write: true, sessionID: SESSION }, async () => "written", async (_path, options) => { headers.push(options?.headers); return { ok: true }; });
    expect(headers).toEqual([{ "x-lawoss-editor-write": "1" }, { "x-lawoss-editor-write": "1" }]);
  });
});

describe("reading never asks", () => {
  test("read tools, opening without a copy and an unfinished Markdown draft show no card", async () => {
    const plugin = await LegalWorkExtensionsPreview();
    const { cards, context } = approver("reject");
    const reads: [object | null, () => Promise<unknown>][] = [
      [surface("md", PROFILE), () => plugin.tool.inapp_md_read.execute({ path: PROFILE }, context)],
      [surface("xlsx", "Trovy.xlsx"), () => plugin.tool.inapp_xlsx_read.execute({ path: "Trovy.xlsx" }, context)],
      [surface("pptx", "Prednes.pptx"), () => plugin.tool.inapp_pptx_read.execute({ path: "Prednes.pptx" }, context)],
      [surface("pptx", "Prednes.pptx"), () => plugin.tool.inapp_pptx_read_presentation.execute({ path: "Prednes.pptx" }, context)],
      [surface("pptx", "Prednes.pptx"), () => plugin.tool.inapp_pptx_preview.execute({ path: "Prednes.pptx" }, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_docx_read_document.execute({}, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_docx_read_selection.execute({}, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_docx_find_text.execute({ query: "zmluva" }, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_docx_read_changes.execute({}, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_docx_read_comments.execute({}, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_docx_inspect_document.execute({}, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_documents_list.execute({}, context)],
      [surface("docx", CONTRACT), () => plugin.tool.inapp_documents_select.execute({ path: CONTRACT }, context)],
      [null, () => plugin.tool.inapp_documents_open.execute({ path: CONTRACT }, context)],
      [null, () => plugin.tool.inapp_markdown_create.execute({ path: "Nova.md", content: "# Nová\n" }, context)],
    ];
    for (const [active, read] of reads) {
      await withBridge(active);
      await read();
    }
    expect(cards).toEqual([]);
  });

  test("every in-app tool is classified, so a tool added by an upstream sync cannot skip the card unnoticed", async () => {
    const tools = Object.keys((await LegalWorkExtensionsPreview()).tool).filter((name) => name.startsWith("inapp_")).sort();
    expect(tools).toEqual([
      // Ask before saving (or for copy_to / complete / fileName).
      "inapp_docx_accept_changes", "inapp_docx_add_comment", "inapp_docx_compare_documents", "inapp_docx_edit", "inapp_docx_fill_template",
      "inapp_docx_inspect_document", "inapp_docx_prepare_file_edit", "inapp_docx_reject_changes", "inapp_docx_reply_comment", "inapp_docx_suggest_change",
      "inapp_documents_open", "inapp_markdown_create", "inapp_md_replace_text", "inapp_md_save", "inapp_office_save",
      "inapp_pptx_add_slide", "inapp_pptx_prepare_file_edit", "inapp_pptx_replace_text", "inapp_pptx_update_layout", "inapp_xlsx_write",
      // Only read or select.
      "inapp_docx_find_text", "inapp_docx_preview", "inapp_docx_read_changes", "inapp_docx_read_comments", "inapp_docx_read_document", "inapp_docx_read_selection",
      "inapp_documents_list", "inapp_documents_navigate", "inapp_documents_select", "inapp_md_read",
      "inapp_pptx_preview", "inapp_pptx_read", "inapp_pptx_read_presentation", "inapp_xlsx_read",
    ].sort());
  });
});
