// LAWOSS (MČ 19. 12. 2026, návrh #89): Chevron7 pre asistenta. Výsledky MCP nástrojov chevron7_* sú karty v chate,
// karta v Integráciách zapína rovnaký MCP server ako plugin pre Codex a Claude Code, ale len v priečinku klienta.
import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DynamicToolUIPart } from "ai";
import { setLocale } from "../src/i18n";
import { getAssistantRenderGroups } from "../src/components/chat/utils";
import { Chevron7ChatCard, Chevron7JobsProvider, chevron7Jobs, chevron7CardOf, chevron7Job, chevron7JobId, chevron7Name, chevron7Proof, chevron7SignOutput, chevron7Time, chevron7ToolOf, chevron7WatchedJob, shouldNotifyChevron7 } from "../src/lawoss/chat/chevron7-card";
import { chatToolResult, codeModeWidgetResults } from "@legalwork/types/chat-tool-results";
import { chevron7FailureOf } from "@legalwork/types/lawoss-chat-cards";
import { chevron7AssistantMode, chevron7McpCommand, isChevron7Helper, setChevron7Assistant } from "../src/lawoss/domains/integrations/chevron7-assistant";
import { Chevron7AssistantRows } from "../src/lawoss/domains/integrations/chevron7-assistant-section";

afterEach(() => setLocale("en"));

const envelope = (result: Record<string, unknown>, ok = true) => JSON.stringify({ apiVersion: 1, ok, requestId: "r", result, error: ok ? null : { code: "failed", message: "Chevron7 odmietol súbor." } });
const tool = (id: string, name: string, input: Record<string, unknown>, output: string): DynamicToolUIPart =>
  ({ type: "dynamic-tool", toolName: name, toolCallId: id, state: "output-available", input, output });

const SIGNER = { signerDisplayName: "Ján Novák OPRÁVNENIE advokát", state: "valid", certificateQualification: "QESIG", hasTimestamp: true,
  hasQualifiedTimestamp: true, signatureTimestamp: { time: "2026-12-19T10:00:00Z", authority: "TSA" }, format: "PAdES_BASELINE_T" };
const VALID = { validationPerformed: true, validationError: null, validationState: "valid", signatureCount: 1, unverifiedDocumentCount: 0,
  tree: { signatures: [SIGNER], documents: [] } };

describe("Chevron7 v chate", () => {
  test("rozpozná nástroje Chevron7 s predponou servera aj bez nej", () => {
    expect(chevron7ToolOf("chevron7_validate")).toBe("validate");
    expect(chevron7ToolOf("chevron7_chevron7_sign")).toBe("sign");
    expect(chevron7ToolOf("chevron7_overenie_chevron7_pdfa_check")).toBe("pdfa_check");
    expect(chevron7ToolOf("chevron7_choose_document")).toBeNull();
    expect(chevron7ToolOf("other_validate")).toBeNull();
  });

  test("bez platnej obálky API v1 nie je karta", () => {
    expect(chevron7CardOf(tool("a", "chevron7_validate", {}, "not json"))).toBeNull();
    expect(chevron7CardOf(tool("a", "chevron7_validate", {}, JSON.stringify({ ok: true })))).toBeNull();
    expect(chevron7CardOf(tool("a", "chevron7_validate", { file: "/k/zmluva.pdf" }, envelope(VALID)))?.file).toBe("/k/zmluva.pdf");
  });

  test("KEP len pri overenom platnom kvalifikovanom podpise", () => {
    const proof = chevron7Proof(VALID);
    expect(proof.complete).toBe(true);
    expect(proof.signatures[0]).toMatchObject({ signer: "Ján Novák", role: "OPRÁVNENIE advokát", qualified: true, qualifiedTimestamp: true, format: "PAdES-T" });
    const structure = chevron7Proof({ ...VALID, validationPerformed: false });
    expect(structure.complete).toBe(false);
    expect(structure.signatures[0]).toMatchObject({ state: "notValidated", qualified: false });
    const failed = chevron7Proof({ ...VALID, validationError: "TSL" });
    expect(failed.tone).toBe("warn");
    expect(failed.signatures[0]?.qualified).toBe(false);
    expect(chevron7Proof({ validationPerformed: true, validationState: "invalid", tree: { signatures: [{ ...SIGNER, state: "invalid" }] } }).tone).toBe("bad");
    expect(chevron7Proof({ validationPerformed: true, validationState: "unsigned", signatureCount: 0, tree: { signatures: [] } }).tone).toBe("muted");
  });

  test("podpisy v prílohách sa počítajú a označia", () => {
    const proof = chevron7Proof({ ...VALID, signatureCount: 2, tree: { signatures: [SIGNER], documents: [{ name: "priloha.pdf", nested: { signatures: [SIGNER] } }] } });
    expect(proof.complete).toBe(true);
    expect(proof.signatures[1]?.source).toBe("priloha.pdf");
  });

  test("úloha podpisu prejde krokmi a neistý výsledok sa neopakuje naslepo", () => {
    setLocale("sk");
    const card = (result: Record<string, unknown>, ok = true) => ({ tool: "job_get" as const, ok, result });
    expect(chevron7Job(card({ state: "awaitingConfirmation" }))).toMatchObject({ step: 1, terminal: false });
    expect(chevron7Job(card({ state: "completed", result: { verification: VALID } }))).toMatchObject({ step: 3, tone: "good" });
    expect(chevron7Job(card({ state: "completed", result: {} }))).toMatchObject({ step: 2, tone: "warn" });
    expect(chevron7Job(card({ state: "cancelled" }))).toMatchObject({ tone: "muted", terminal: true });
    const unknown = chevron7Job(card({ state: "outcomeUnknown" }));
    expect(unknown.tone).toBe("warn");
    expect(unknown.detail).toContain("neopakujte");
  });

  test("volania jednej úlohy sú jedna karta s posledným stavom", () => {
    const sign = tool("s", "chevron7_chevron7_sign", { file: "/k/zmluva.pdf" }, envelope({ jobId: "J1", state: "awaitingConfirmation" }));
    const done = tool("g", "chevron7_chevron7_job_get", { jobId: "J1" }, envelope({ jobId: "J1", state: "completed", result: { verification: VALID } }));
    expect(chevron7JobId(sign)).toBe("J1");
    const groups = getAssistantRenderGroups([sign, done], false);
    expect(groups.map(group => group.kind)).toEqual(["chevron7"]);
    const [group] = groups;
    expect(group?.kind === "chevron7" ? group.part.toolCallId : null).toBe("g");
    expect(group?.kind === "chevron7" ? group.origin?.toolCallId : null).toBe("s");
  });

  test("podpis a stav úlohy v dvoch krokoch: karta stavu pozná výstup a súbor, staršia karta sa skryje", () => {
    setLocale("sk");
    const sign = tool("s", "chevron7_chevron7_sign", { file: "/k/zmluva.pdf", output: "/k/zmluva-podpisane.pdf" }, envelope({ jobId: "J1", state: "awaitingConfirmation" }));
    const get = tool("g", "chevron7_chevron7_job_get", { jobId: "J1" }, envelope({ jobId: "J1", state: "awaitingConfirmation" }));
    const say = (role: "user" | "assistant", parts: DynamicToolUIPart[]) => ({ role, parts });
    const messages = [say("user", []), say("assistant", [sign]), say("assistant", [get]), say("assistant", [])];
    const groups = getAssistantRenderGroups([get], false);
    expect(groups[0]?.kind === "chevron7" ? groups[0].origin : "none").toBeUndefined();
    const jobs = chevron7Jobs(messages);
    expect(jobs.get("J1")).toEqual({ output: "/k/zmluva-podpisane.pdf", file: "/k/zmluva.pdf", latest: "g", current: true });
    const earlier = chevron7Jobs([...messages, say("user", [])]);
    expect(earlier.get("J1")?.current).toBe(false);
    // Server markup without the message list: the earlier turn has no prompt buttons.
    const html = (part: DynamicToolUIPart) => renderToStaticMarkup(<Chevron7JobsProvider value={earlier}><Chevron7ChatCard part={part} active={false} /></Chevron7JobsProvider>);
    expect(html(sign)).toBe("");
    const card = html(get);
    expect(card).toContain("zmluva.pdf");
    expect(card).toContain("Čaká na vás");
    expect(card).toContain("lw-c7-foot");
  });

  test("sleduje sa len absolútny PDF výstup žiadosti o podpis", () => {
    const sign = (output: unknown) => tool("s", "chevron7_chevron7_sign", { file: "/k/zmluva.pdf", output }, envelope({ jobId: "J1", state: "awaitingConfirmation" }));
    expect(chevron7SignOutput(sign("/k/zmluva_podpisane.pdf"))).toBe("/k/zmluva_podpisane.pdf");
    expect(chevron7SignOutput(sign("zmluva_podpisane.pdf"))).toBeNull();
    expect(chevron7SignOutput(sign("/k/zmluva.asice"))).toBeNull();
    expect(chevron7SignOutput(tool("g", "chevron7_chevron7_job_get", { output: "/k/a.pdf" }, envelope({ jobId: "J1" })))).toBeNull();
    expect(chevron7SignOutput(undefined)).toBeNull();
  });

  test("nájdená a overená kópia je posledný krok úlohy", () => {
    setLocale("sk");
    expect(chevron7WatchedJob(undefined)).toBeNull();
    expect(chevron7WatchedJob({ status: "timeout" })).toBeNull();
    const valid = chevron7WatchedJob({ status: "signed", output: "zmluva_podpisane.pdf", validation: { status: "validated", validationState: "valid", fullyValid: true, signatureCount: 1 } });
    expect(valid).toMatchObject({ step: 3, tone: "good", terminal: true, title: "Podpísané a overené." });
    expect(chevron7WatchedJob({ status: "signed", output: "a.pdf", validation: { status: "validated", validationState: "invalid", fullyValid: false, signatureCount: 1 } })?.tone).toBe("bad");
    expect(chevron7WatchedJob({ status: "signed", output: "a.pdf", validation: { status: "busy" } })).toMatchObject({ step: 2, tone: "warn" });
  });

  test("karta overenia ukáže podpisujúceho, KEP a kvalifikovanú pečiatku", () => {
    setLocale("sk");
    const html = renderToStaticMarkup(<Chevron7ChatCard part={tool("v", "chevron7_chevron7_validate", { file: "/k/zmluva.pdf" }, envelope(VALID))} active={false} />);
    expect(html).toContain("Chevron7 · Podpisy");
    expect(html).toContain("zmluva.pdf");
    expect(html).toContain("Ján Novák");
    expect(html).toContain("KEP");
    expect(html).toContain("S kvalifikovanou pečiatkou");
    expect(html).toContain("Platný podpis");
    expect(html).toContain("Detail");
    expect(html).toContain('data-tone="good"');
    expect(html).not.toContain("lw-c7-dots");
  });

  test("karta podpisu čaká na potvrdenie v Chevron7, nie na PIN v chate", () => {
    setLocale("sk");
    const html = renderToStaticMarkup(<Chevron7ChatCard part={tool("s", "chevron7_chevron7_sign", { file: "/k/zmluva.pdf" }, envelope({ jobId: "J1", state: "awaitingConfirmation" }))} active={false} />);
    expect(html).toContain("Žiadosť o podpis");
    expect(html).toContain("Potvrďte podpis v Chevron7<");
    expect(html).toContain("Čaká na vás");
    expect(html).toContain("PIN nikdy nepíšte do chatu");
  });
});

test("čas podpisu v tvare z návrhu", () => {
  expect(chevron7Time("2026-12-19T16:08:42Z")).toBe("19. 12. 2026 · 16:08:42 UTC");
  expect(chevron7Time("2026-12-19T16:08:43.120Z")).toBe("19. 12. 2026 · 16:08:43 UTC");
  expect(chevron7Time("včera")).toBe("včera");
});

describe("Chevron7 v Code Mode", () => {
  // Skutočný tvar z appky 19. 12.: asistent volá tools.chevron7.chevron7_job_get vnútri `execute`.
  const DONE = { apiVersion: 1, ok: true, requestId: "R", result: { createdAt: "2026-12-19T18:39:08Z", done: true, finishedAt: "2026-12-19T18:39:34Z",
    jobId: "A4C3", state: "completed", result: { format: "pades", inputs: [{ name: "zmluva.pdf" }], output: { path: "/k/zmluva-podpisane.pdf" },
      signed: true, verification: VALID } } };
  const content = [{ type: "text", text: JSON.stringify(DONE, null, 2) }];

  test("výsledok MCP z obsahu text sa zaznamená ako karta", () => {
    expect(chatToolResult("chevron7.chevron7_job_get", { jobId: "A4C3" }, content)).toMatchObject({ apiVersion: 1, ok: true });
    expect(chatToolResult("chevron7.chevron7_job_get", {}, JSON.stringify(DONE))).toMatchObject({ ok: true });
    expect(chatToolResult("chevron7.chevron7_job_get", {}, { structuredContent: DONE })).toMatchObject({ ok: true });
    expect(chatToolResult("chevron7.chevron7_job_get", {}, "nie JSON")).toBeUndefined();
    expect(chatToolResult("chevron7.chevron7_status", {}, content)).toBeUndefined();
    const metadata = { toolCalls: [{ tool: "chevron7.chevron7_job_get", status: "completed", input: { jobId: "A4C3" } }],
      legalworkToolResults: [{ tool: "chevron7.chevron7_job_get", input: { jobId: "A4C3" }, output: chatToolResult("chevron7.chevron7_job_get", {}, content) }] };
    const [widget] = codeModeWidgetResults("call", metadata, "script output");
    expect(widget?.tool).toBe("chevron7.chevron7_job_get");
    const part = tool("call", widget!.tool, { jobId: "A4C3" }, JSON.stringify(widget!.output));
    const card = chevron7CardOf(part);
    expect(card?.tool).toBe("job_get");
    expect(chevron7Name(card!)).toBe("zmluva-podpisane.pdf");
    expect(chevron7Job(card!).tone).toBe("good");
  });

  test("skutočné názvy z appky: toolCalls s bodkou, záznam servera s podčiarkovníkom, dve volania v jednom execute", () => {
    const sign = { apiVersion: 1, ok: true, requestId: "S", result: { createdAt: "2026-12-19T19:08:00Z", done: false, jobId: "6A18", state: "awaitingConfirmation" } };
    const check = { apiVersion: 1, ok: true, requestId: "V", result: VALID };
    const signInput = { file: "/k/zmluva.pdf", output: "/k/zmluva-podpisane.pdf", format: "pades", level: "T", requestKey: "k1" };
    const metadata = {
      toolCalls: [
        { tool: "chevron7.chevron7_sign", status: "completed", input: signInput },
        { tool: "chevron7.chevron7_validate", status: "completed", input: { file: "/k/zmluva-podpisane.pdf" } },
      ],
      legalworkToolResults: [
        { tool: "chevron7_chevron7_sign", input: signInput, output: chatToolResult("chevron7_chevron7_sign", signInput, sign) },
        { tool: "chevron7_chevron7_validate", input: { file: "/k/zmluva-podpisane.pdf" }, output: chatToolResult("chevron7_chevron7_validate", {}, check) },
      ],
    };
    const widgets = codeModeWidgetResults("call", metadata, "script output");
    expect(widgets.map(widget => widget.tool)).toEqual(["chevron7_chevron7_sign", "chevron7_chevron7_validate"]);
    const signPart = tool("call:0", widgets[0]!.tool, signInput, JSON.stringify(widgets[0]!.output));
    expect(chevron7Job(chevron7CardOf(signPart)!).title).toBeTruthy();
    expect(chevron7SignOutput(signPart)).toBe("/k/zmluva-podpisane.pdf");
    const checkPart = tool("call:1", widgets[1]!.tool, { file: "/k/zmluva-podpisane.pdf" }, JSON.stringify(widgets[1]!.output));
    expect(chevron7CardOf(checkPart)?.tool).toBe("validate");
  });

  test("TIMEOUT z alfy 50 (27. 12.): zlyhané volanie v execute je karta s pokynom, nie prázdny krok", () => {
    // Skutočný tvar: toolCalls so stavom error, obálka len v správe chyby.
    const timeout = { ok: false, error: { message: "Chevron7 did not answer before the deadline. No signing request was retried.", retryable: false, code: "TIMEOUT" },
      requestId: "F5CB", apiVersion: 1 };
    const failure = chevron7FailureOf("chevron7_overenie_chevron7_inspect", `MCP error: ${JSON.stringify(timeout)}`);
    expect(failure).toMatchObject({ ok: false });
    expect(chevron7FailureOf("chevron7_overenie_chevron7_inspect", JSON.stringify({ ...timeout, ok: true }))).toBeUndefined();
    expect(chevron7FailureOf("chevron7_overenie_chevron7_inspect", "plain error")).toBeUndefined();
    expect(chevron7FailureOf("legalwork_assistant_react", JSON.stringify(timeout))).toBeUndefined();
    const call = { tool: "chevron7_overenie.chevron7_inspect", status: "error", input: { file: "/k/podpisany.pdf" } };
    const recorded = [{ tool: "chevron7_overenie_chevron7_inspect", input: { file: "/k/podpisany.pdf" }, output: failure }];
    const [widget] = codeModeWidgetResults("call", { toolCalls: [call], legalworkToolResults: recorded }, "script output");
    expect(widget?.tool).toBe("chevron7_overenie_chevron7_inspect");
    const card = chevron7CardOf(tool("call", widget!.tool, { file: "/k/podpisany.pdf" }, JSON.stringify(widget!.output)));
    expect(card).toMatchObject({ tool: "inspect", ok: false });
    setLocale("sk");
    expect(chevron7CardOf(tool("call", widget!.tool, {}, JSON.stringify(failure)))?.error).toContain("Ukončite a znova otvorte");
    // Úspešný záznam nesmie spárovať zlyhané volanie.
    const ok = [{ ...recorded[0]!, output: { ...timeout, ok: true, error: null, result: VALID } }];
    expect(codeModeWidgetResults("call", { toolCalls: [call], legalworkToolResults: ok }, "")).toEqual([]);
  });

  test("notifikácia raz a len pre čerstvý výsledok", () => {
    const card = { tool: "job_get" as const, ok: true, result: DONE.result };
    const finished = Date.parse("2026-12-19T18:39:34Z");
    expect(shouldNotifyChevron7(card, finished + 5_000, [])).toBe("A4C3");
    expect(shouldNotifyChevron7(card, finished + 5_000, ["A4C3"])).toBeNull();
    expect(shouldNotifyChevron7(card, finished + 60 * 60_000, [])).toBeNull();
    expect(shouldNotifyChevron7({ ...card, result: { ...DONE.result, state: "awaitingConfirmation" } }, finished, [])).toBeNull();
  });
});

describe("Chevron7 pre asistenta", () => {
  const HELPER = "/Applications/Chevron7.app/Contents/Helpers/chevron7";

  test("príkaz MCP je pomocník Chevron7 obmedzený na priečinok klienta", () => {
    expect(chevron7McpCommand(HELPER, "full")).toEqual([HELPER, "mcp", "--root", "."]);
    expect(chevron7McpCommand(HELPER, "read-only")).toEqual([HELPER, "mcp", "--root", ".", "--read-only"]);
    expect(isChevron7Helper(HELPER)).toBe(true);
    expect(isChevron7Helper("/tmp/chevron7")).toBe(false);
    expect(isChevron7Helper("/Applications/Chevron7.app/Contents/Helpers/chevron7; rm -rf ~")).toBe(false);
  });

  test("režim podľa zapnutého servera", () => {
    expect(chevron7AssistantMode(["github"])).toBe("off");
    expect(chevron7AssistantMode(["chevron7"])).toBe("full");
    expect(chevron7AssistantMode(["chevron7_overenie"])).toBe("read-only");
  });

  test("prepnutie na Len overovanie odstráni plný server a reštartuje engine", async () => {
    const calls: string[] = [];
    const client = {
      listMcp: async () => ({ items: [{ name: "chevron7" }] }),
      removeMcp: async (_: string, name: string) => { calls.push(`remove:${name}`); },
      addMcp: async (_: string, input: { name: string; config: { command: string[] } }) => { calls.push(`add:${input.name}:${input.config.command.at(-1)}`); },
      upsertSkill: async (_: string, input: { name: string }) => { calls.push(`skill:${input.name}`); },
      reloadEngine: async () => { calls.push("reload"); },
    };
    // @ts-expect-error minimal test double for the four connector calls the helper uses
    await setChevron7Assistant(client, "w", HELPER, "read-only");
    expect(calls).toEqual(["remove:chevron7", "add:chevron7_overenie:--read-only", "skill:chevron7", "reload"]);
  });

  test("karta v Integráciách ukáže prepínače a upozornenie na súkromie", () => {
    setLocale("sk");
    const html = renderToStaticMarkup(<Chevron7AssistantRows locale="sk" mode="full" busy={false} canEnable onChange={() => undefined} />);
    expect(html).toContain("Chevron7 pre asistenta");
    expect(html).toContain("Len overovanie");
    expect(html).toContain("PIN zadávate len v Chevron7");
  });
});
