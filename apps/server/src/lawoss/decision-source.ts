import { spawn } from "node:child_process";
import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import type { OfficialTextResult } from "@legalwork/types/lawoss-source-citation";
import { extractPdfText } from "../document-preparation/render.js";
import { runtimeMcpMapForWorkspace } from "../mcp.js";
import { GLOBAL_MCP_ID } from "../runtime-opencode-config-store.js";
import type { ServerConfig } from "../types.js";
import { killProcessTree } from "./process-tree.js";

/**
 * LAWOSS (návrh č. 97, fáza 2): úradný text citovaného slovenského rozhodnutia.
 *
 * Rozhodnutie nájde a PDF stiahne doplnok Judikaty SK z Marketplace, spustený na chvíľu mimo enginu tým istým príkazom,
 * aký má uložený appka. Text číta appka sama, pdftotext netreba. Von ide len spisová značka alebo ECLI; citát nie.
 */
const SERVER_NAME = "judikaty";
const TIMEOUT_MS = 60_000;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_CHARS = 1_000_000;
const MAX_REPLY_CHARS = 8 * 1024 * 1024;
const MAX_QUEUE = 12;
// Doplnok nedostane tokeny appky, len to, čo potrebuje na spustenie a sieť.
const CHILD_ENV = /^(?:PATH|PATHEXT|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_ALL|HTTPS?_PROXY|NO_PROXY|ALL_PROXY|NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY|LAWOSS_CACHE_DIR|LAWOSS_STATE_DIR)$/i;

type Launch = { args: string[]; environment: Record<string, string> };
export type DecisionTools = { call(tool: string, args: Record<string, unknown>): Promise<unknown>; close(): Promise<void> };

const lookupSchema = z.discriminatedUnion("matched", [
  z.object({ matched: z.literal(false), notes: z.array(z.string()).default([]) }),
  z.object({
    matched: z.literal(true),
    resolved: z.object({
      provider: z.string(), providerId: z.string(),
      ecli: z.string().nullish(), spisovaZnacka: z.string().nullish(), sourceUrl: z.string().nullish(),
      notes: z.array(z.string()).default([]),
    }),
    decision: z.object({ court: z.object({ name: z.string().nullish() }).nullish(), dateIssued: z.string().nullish() }).nullish(),
  }),
]);
const documentSchema = z.object({ savedPath: z.string().nullish() });
const rpcReply = z.object({ id: z.number(), result: z.unknown().optional(), error: z.unknown().optional() });
const toolReply = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).default([]),
});

/** Spustí sa len lokálny, zapnutý doplnok z Marketplace; vlastný konektor rovnakého mena nie. */
export function decisionPluginLaunch(entry: Record<string, unknown> | undefined): Launch | null {
  if (!entry || entry.type !== "local" || entry.disabled === true) return null;
  const command = z.tuple([z.string(), z.string()]).rest(z.string()).safeParse(entry.command);
  if (!command.success || command.data[0] !== "node" || !isAbsolute(command.data[1]) || !/[\\/]scripts[\\/]run\.mjs$/.test(command.data[1])) return null;
  const environment = z.record(z.string(), z.string()).safeParse(entry.environment ?? {});
  return environment.success ? { args: command.data.slice(1), environment: environment.data } : null;
}

export function startDecisionTools(node: string, launch: Launch, dataDir: string, signal: AbortSignal): DecisionTools {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => CHILD_ENV.test(name)));
  const child = spawn(node, launch.args, {
    cwd: dataDir, env: { ...inherited, ...launch.environment, JUDIKATY_DATA_DIR: dataDir }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  const closed = new Promise<void>((resolve) => { child.once("close", () => resolve()); child.once("error", () => resolve()); });
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let failure: Error | null = null;
  let buffer = "";
  let nextId = 1;
  const fail = (message: string) => {
    failure ??= new Error(message);
    for (const waiter of pending.values()) waiter.reject(failure);
    pending.clear();
  };
  const abort = () => fail("Judikaty SK did not finish in time.");
  signal.addEventListener("abort", abort, { once: true });
  child.once("error", () => fail("Judikaty SK could not start."));
  child.once("close", () => fail("Judikaty SK exited before answering."));
  child.stdin.on("error", () => fail("Judikaty SK closed its input."));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > MAX_REPLY_CHARS) { buffer = ""; return fail("Judikaty SK sent an oversized reply."); }
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      let message: unknown;
      try { message = JSON.parse(line); } catch { continue; }
      const reply = rpcReply.safeParse(message);
      if (!reply.success) continue;
      const waiter = pending.get(reply.data.id);
      pending.delete(reply.data.id);
      if (reply.data.error) waiter?.reject(new Error("Judikaty SK refused the request."));
      else waiter?.resolve(reply.data.result);
    }
  });
  const send = (message: Record<string, unknown>) => { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); };
  const request = (method: string, params: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
    if (failure) return reject(failure);
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
  const ready = request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "lawoss-citations", version: "1.0.0" } })
    .then(() => send({ method: "notifications/initialized" }));
  ready.catch(() => {});
  return {
    async call(tool, args) {
      await ready;
      const reply = toolReply.parse(await request("tools/call", { name: tool, arguments: args }));
      if (reply.isError) throw new Error(`Judikaty SK failed in ${tool}.`);
      return reply.structuredContent ?? JSON.parse(reply.content.find((part) => part.type === "text")?.text ?? "null");
    },
    async close() {
      signal.removeEventListener("abort", abort);
      await killProcessTree(child.pid);
      child.kill("SIGKILL");
      await closed;
    },
  };
}

const PAGE_FURNITURE = /^(?:-\s*)?(?:(?:strana|str\.)\s*)?\d{1,4}(?:\s*(?:\/|z|zo)\s*\d{1,4})?(?:\s*-)?$/i;
const POINT_START = /^(?:\d\s?){1,3}\.\s+["„]?\p{Lu}/u;

/**
 * Text strán ako súvislé odseky: bez čísla strany a opakovaného záhlavia, aby citát cez zlom strany sedel, a bez zalomenia
 * riadkov PDF. Slová sa nemenia.
 */
export function decisionText(pages: readonly string[]): string {
  const lines = pages.map((page) => page.normalize("NFC").split("\n").map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim()).filter(Boolean));
  const repeated = new Map<string, number>();
  if (lines.length > 2) for (const page of lines) for (const line of new Set([page[0], page.at(-1)])) if (line) repeated.set(line, (repeated.get(line) ?? 0) + 1);
  const furniture = (line: string | undefined) => line !== undefined && (PAGE_FURNITURE.test(line) || (repeated.get(line) ?? 0) > lines.length / 2);
  for (const page of lines) {
    for (let left = 2; left > 0 && furniture(page[0]); left--) page.shift();
    for (let left = 2; left > 0 && furniture(page.at(-1)); left--) page.pop();
  }
  const flat = lines.flat();
  const widths = flat.map((line) => line.length).sort((a, b) => a - b);
  const full = (widths[Math.floor(widths.length * 0.9)] ?? 0) * 0.75;
  let text = "";
  flat.forEach((line, index) => {
    const previous = flat[index - 1];
    if (previous !== undefined) text += previous.length >= full && !POINT_START.test(line) ? " " : "\n";
    text += line;
  });
  return text;
}

const same = (left: string, right: string): boolean => left.replace(/\s+/g, "").toLowerCase() === right.replace(/\s+/g, "").toLowerCase();
/** „1 Cdo 23/2019“ a „1Cdo/23/2019“ sú tá istá značka. Chýbajúce označenie súdu nevadí, rôzne („K1-“ a „K2-“) sú dve veci. */
function sameCase(left: string, right: string): boolean {
  const [a, b] = [left, right].map((reference) => {
    const plain = reference.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const court = /^([a-z]{1,2}\d{0,2})\s*-\s*(?=\d)/.exec(plain);
    return { court: court?.[1], number: plain.slice(court?.[0].length ?? 0).replace(/[^a-z0-9]+/g, "") };
  });
  return a.number === b.number && (!a.court || !b.court || a.court === b.court);
}
/** Nenájdené je len vtedy, keď odpovedali všetky databázy. Čokoľvek nejasné ostáva neoverené. */
const inconclusive = (notes: readonly string[]): boolean =>
  !notes.some((note) => /^No matching /i.test(note)) || notes.some((note) => /did not answer|could not be confirmed|further candidates|does not support/i.test(note));
const severalDecisions = (notes: readonly string[]): boolean =>
  notes.some((note) => /^Ambiguous reference:|\bhas \d+ decisions\b/i.test(note));

async function readPdf(path: string, dataDir: string, signal: AbortSignal): Promise<string> {
  const [file, root] = await Promise.all([realpath(path), realpath(dataDir)]);
  const inside = relative(root, file);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new Error("The decision was saved outside the citation folder.");
  const handle = await open(file, "r");
  let bytes: Buffer;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_PDF_BYTES) throw new Error("The decision document is too large.");
    bytes = await handle.readFile({ signal });
  } finally { await handle.close(); }
  const { pages } = await extractPdfText(bytes, signal);
  // Skenovaná strana bez textu by spravila z pravého citátu „text nesedí“.
  if (!pages.length || pages.some((page) => !page.text.trim())) throw new Error("The decision has a page without readable text.");
  const text = decisionText(pages.map((page) => page.text));
  if (text.length > MAX_TEXT_CHARS) throw new Error("The decision text is too long.");
  return text;
}

export async function lookUpDecision(tools: DecisionTools, reference: string, dataDir: string, signal: AbortSignal): Promise<OfficialTextResult> {
  const base = {
    source: "judikaty", citation: reference, lawTitle: null, text: null, date: "",
    effectiveFrom: null, effectiveTo: null, sourceUrl: null, checkedAt: new Date().toISOString(),
  } as const;
  try {
    const found = lookupSchema.parse(await tools.call("get_decision_by_reference", { reference, view: "compact" }));
    if (!found.matched) {
      if (severalDecisions(found.notes)) return { ...base, status: "ambiguous" };
      return { ...base, status: inconclusive(found.notes) ? "unavailable" : "decision_not_found" };
    }
    const { resolved, decision } = found;
    const url = resolved.sourceUrl && URL.canParse(resolved.sourceUrl) && new URL(resolved.sourceUrl).protocol === "https:" ? resolved.sourceUrl : null;
    const identity = {
      ...base, citation: resolved.spisovaZnacka || reference, lawTitle: decision?.court?.name ?? null,
      date: /^\d{4}-\d{2}-\d{2}/.exec(decision?.dateIssued ?? "")?.[0] ?? "", sourceUrl: url,
    };
    // Iné rozhodnutie, než na aké odkaz mieri, sa s citátom porovnať nesmie.
    if (/^ecli:/i.test(reference)) {
      if (!resolved.ecli || !same(resolved.ecli, reference)) return { ...base, status: "unavailable" };
    } else if (!resolved.spisovaZnacka || !sameCase(resolved.spisovaZnacka, reference)) return { ...base, status: "unavailable" };
    else if (severalDecisions(resolved.notes)) return { ...base, status: "ambiguous" };
    try {
      const document = documentSchema.parse(await tools.call("download_decision_document", { provider: resolved.provider, id: resolved.providerId }));
      if (!document.savedPath) return { ...identity, status: "unavailable" };
      return { ...identity, status: "found", text: await readPdf(document.savedPath, dataDir, signal) };
    } catch {
      return { ...identity, status: "unavailable" };
    }
  } catch {
    return { ...base, status: "unavailable" };
  }
}

/** Jedno rozhodnutie naraz: beží najviac jeden proces doplnku a po odpovedi skončí. */
export class DecisionSourceService {
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(private readonly config: ServerConfig, private readonly node: () => string = () => process.execPath) {}

  async officialText(reference: string, caller: AbortSignal): Promise<OfficialTextResult> {
    const empty = {
      source: "judikaty", citation: reference, lawTitle: null, text: null, date: "",
      effectiveFrom: null, effectiveTo: null, sourceUrl: null, checkedAt: new Date().toISOString(),
    } as const;
    const launch = decisionPluginLaunch((await runtimeMcpMapForWorkspace(this.config, GLOBAL_MCP_ID))[SERVER_NAME]);
    if (!launch) return { ...empty, status: "plugin_missing" };
    if (this.waiting >= MAX_QUEUE) return { ...empty, status: "unavailable" };
    this.waiting++;
    const run = this.tail.then(async () => {
      if (caller.aborted) return { ...empty, status: "unavailable" } as const;
      const signal = AbortSignal.any([caller, AbortSignal.timeout(TIMEOUT_MS)]);
      const dataDir = await mkdtemp(join(tmpdir(), "lawoss-rozhodnutie-"));
      try {
        const tools = startDecisionTools(this.node(), launch, dataDir, signal);
        try { return await lookUpDecision(tools, reference, dataDir, signal); } finally { await tools.close(); }
      } catch {
        return { ...empty, status: "unavailable" } as const;
      } finally {
        await rm(dataDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      }
    }).finally(() => { this.waiting--; });
    this.tail = run.catch(() => undefined);
    return run;
  }
}
