import { expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { closeRuntimeOpencodeConfig } from "../runtime-opencode-config-store.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { readMatterMemoryForChat, writeMatterMemoryForChat } from "./matter-memory.js";
import { WIKI_AGENT_TICKET_PATH } from "./engine-agent-contract.js";
import { startScriptedEngine } from "./test-support/scripted-engine.js";

/**
 * Alfa 2 (N-A3-3, MČ 23. 10. 2026: čítanie pamäte bez karty) with the shipped engine, the production permission
 * map on a clean profile (YOLO off) and the bundled okf-pamat skill installed in a synthetic client folder:
 * a case summary loads the skill, reads the preamble and the memory through lawoss_memory, looks at the case
 * folder with glob and read, and is refused (without a name and without a card) for another client's case.
 * Zero approval cards, no change to the client's files; the ban-list and the case facts reach the model.
 * The model is scripted: this proves the engine, skill, tool and permissions, not that a real LLM follows the skill.
 * Engine v2 (2.1.4): the production rules and the built plugin through `test-support/scripted-engine.ts`; plugin tools
 * are offered directly (not through Code Mode) so the scripted model can name them.
 * Opt-in: pnpm --filter legalwork-server build
 *   LAWOSS_PAMAT_ENGINE=1 LEGALWORK_TEST_OPENCODE_BIN=/Applications/LAWOSS.app/Contents/Resources/sidecars/opencode \
 *     pnpm --filter legalwork-server exec bun test src/lawoss/okf-pamat-citanie.integration.test.ts
 */
const binary = process.env.LEGALWORK_TEST_OPENCODE_BIN;
const repo = join(import.meta.dir, "../../../..");
type ToolCall = { tool: string; args: Record<string, unknown> };
const requestSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
});
const D = "2026-10-23";
const record = (id: string, type: string, layer: string, title: string, description: string, truth: string, status = "active") =>
  `---\nokf: 1\nid: ${id}\ntype: ${type}\ntitle: ${title}\ndescription: ${description}\nlayer: ${layer}\njurisdiction: sk\nstatus: ${status}\ncreated: ${D}\nupdated: ${D}\n---\n\n## Truth\n\n${truth}\n\n## History\n\n- ${D} — založené\n`;

async function tree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name), rel = relative(root, path);
      if (rel === ".opencode" || rel === ".legalwork") continue;
      if (entry.isDirectory()) { out[`${rel}/`] = "dir"; await walk(path); } else out[rel] = Buffer.from(await readFile(path)).toString("base64");
    }
  };
  await walk(root);
  return out;
}

test.skipIf(!binary || process.env.LAWOSS_PAMAT_ENGINE !== "1")("a real engine: a case summary reads memory and folders without any approval card", async () => {
  if (!binary) return;
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-pamat-engine-")));
  const memory = async (dir: string, file: string, text: string) => { await mkdir(join(dir, "memory"), { recursive: true }); await writeFile(join(dir, "memory", file), text); };
  await memory(join(root, "Office"), "A-301.md", record("A-301", "authority", "L3", "Prekonaný výklad SYN", "SYN 1 VSPH 1/2024 necitovať", "t", "banned"));
  const client = join(root, "C001-SYN-Tatran"), matter = join(client, "Spisy", "M001");
  await mkdir(join(matter, "01_Podklady", "IN-001"), { recursive: true });
  await writeFile(join(client, "client.md"), "---\ntype: klient\n---\n");
  await memory(matter, "M-001.md", record("M-001", "matter", "L2", "Stav veci SYN", "SYN nájom", "SYN fakt 7311: nájomca je v omeškaní."));
  await writeFile(join(matter, "VSTUPY.md"), "# Vstupy\n\n| SYN-IN-001 | pending |\n");
  await writeFile(join(matter, "01_Podklady", "IN-001", "zmluva-SYN.txt"), "SYN nájomná zmluva");
  const other = join(root, "C002-SYN-Hron"), otherMatter = join(other, "Spisy", "M002");
  await mkdir(otherMatter, { recursive: true });
  await writeFile(join(other, "client.md"), "---\ntype: klient\n---\n");
  await memory(otherMatter, "M-002.md", record("M-002", "matter", "L2", "Cudzí SYN", "iný klient", "SECRET-OTHER-5502"));
  // The bundled skill as the app installs it.
  await mkdir(join(client, ".opencode", "skills", "okf-pamat"), { recursive: true });
  await cp(join(repo, "lawoss/okf-pamat/SKILL.md"), join(client, ".opencode", "skills", "okf-pamat", "SKILL.md"));

  const previousDb = process.env.LEGALWORK_RUNTIME_DB;
  process.env.LEGALWORK_RUNTIME_DB = join(root, "private", "runtime.sqlite");
  const workspace: WorkspaceInfo = { id: "client", name: "C001", path: client, preset: "starter", workspaceType: "local" };
  const otherWorkspace: WorkspaceInfo = { id: "other", name: "C002", path: other, preset: "starter", workspaceType: "local" };
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture-host", configPath: join(root, "private", "server.json"),
    approval: { mode: "auto", timeoutMs: 5000 }, corsOrigins: [], workspaces: [workspace, otherWorkspace], authorizedRoots: [client, other], agentSandboxEnabled: true,
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "pretty", logRequests: false,
  };

  let script: ToolCall[] = [];
  const answer = "Zhrnutie spisu M001.";
  const toolResults: string[] = [];
  const systems = new Set<string>();
  let advertisedTools: string[] = [];
  const memoryRequests: unknown[] = [];
  const fixture = Bun.serve({ port: 0, idleTimeout: 120, async fetch(request) {
    if (new URL(request.url).pathname === WIKI_AGENT_TICKET_PATH) return Response.json({ secret: "fixture" });
    const path = new URL(request.url).pathname;
    if (path === "/workspaces") return Response.json({ items: [{ id: workspace.id, path: client }, { id: otherWorkspace.id, path: other }] });
    if (path === "/workspace/client/lawoss/memory/read") {
      try {
        const body: unknown = await request.json();
        memoryRequests.push(body);
        return Response.json(await readMatterMemoryForChat(config, workspace, body));
      } catch (error) {
        return Response.json({ code: error instanceof ApiError ? error.code : "failed", message: error instanceof Error ? error.message : String(error) }, { status: error instanceof ApiError ? error.status : 500 });
      }
    }
    // MČ 10. 11. 2026: lawoss_memory_write (scope client) and lawoss_memory_deadline go through the same server boundary.
    if (path === "/workspace/client/lawoss/memory/write") {
      try {
        return Response.json(await writeMatterMemoryForChat(config, workspace, await request.json()));
      } catch (error) {
        return Response.json({ code: error instanceof ApiError ? error.code : "failed", message: error instanceof Error ? error.message : String(error) }, { status: error instanceof ApiError ? error.status : 500 });
      }
    }
    if (!path.endsWith("/chat/completions")) return Response.json({ code: "not_found" }, { status: 404 });
    const input = requestSchema.parse(await request.json());
    advertisedTools = (input.tools ?? []).map(tool => tool.function.name).sort();
    for (const message of input.messages) if (message.role === "system") systems.add(typeof message.content === "string" ? message.content : JSON.stringify(message.content));
    const lastUser = input.messages.map(message => message.role).lastIndexOf("user");
    const since = input.messages.slice(lastUser + 1).filter(message => message.role === "tool");
    const last = input.messages.at(-1);
    if (last?.role === "tool") toolResults.push(typeof last.content === "string" ? last.content : JSON.stringify(last.content));
    const next = script[since.length];
    const delta = next ? { tool_calls: [{ index: 0, id: `call_${toolResults.length}_${Date.now()}`, type: "function", function: { name: next.tool, arguments: JSON.stringify(next.args) } }] } : { content: answer };
    const chunk = (value: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: "fixture", choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk({ role: "assistant", ...delta }, null) + chunk({}, next ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });

  const cleanups: (() => Promise<unknown> | unknown)[] = [];
  try {
    const { chat } = await startScriptedEngine({ binary, config, workspaceId: workspace.id, home: join(root, "engine"), cleanups,
      plugins: ["lawoss-memory-tools"], pluginIds: ["lawoss.memory-tools"], serverUrl: fixture.url.origin, modelUrl: fixture.url.origin + "/v1" });
    const session = await chat(client);
    const before = await tree(client);
    script = [
      { tool: "skill", args: { id: "okf-pamat" } },
      { tool: "lawoss_memory", args: { action: "preamble", matter: "Spisy/M001" } },
      { tool: "lawoss_memory", args: { action: "read", matter: "Spisy/M001" } },
      { tool: "glob", args: { pattern: "Spisy/M001/**/*" } },
      { tool: "read", args: { path: join(matter, "01_Podklady", "IN-001") } },
      { tool: "lawoss_memory", args: { action: "read", matter: otherMatter } },
    ];
    // Každá karta sa zaznamená a zamietne (ostala by pre advokáta).
    const cards = await session.turn("Zhrň spis M001.");
    const evidence = { cards, toolResults: toolResults.map(result => result.slice(0, 300)), memoryRequests,
      tools: advertisedTools.filter(name => ["lawoss_memory", "glob", "grep", "list", "read", "bash", "legalwork_shell", "skill"].includes(name)) };
    console.log(JSON.stringify(evidence));
    expect(cards).toEqual([]);
    expect(advertisedTools).toContain("lawoss_memory");
    expect(toolResults).toHaveLength(script.length);
    const [skill, preamble, read, glob, folder, foreign] = toolResults;
    expect(skill).toContain("lawoss_memory");
    expect(preamble).toContain("Necitovať");
    expect(preamble).toContain("Prekonaný výklad SYN");
    expect(read).toContain("SYN fakt 7311");
    expect(read).toContain("SYN-IN-001");
    expect(glob).toContain("zmluva-SYN.txt");
    expect(folder).toContain("zmluva-SYN.txt");
    expect(foreign).toContain("memory_folder_not_own");
    expect(foreign).not.toContain("SECRET-OTHER");
    expect(foreign).not.toContain("Hron\"");
    expect(memoryRequests).toEqual([
      { action: "preamble", matter },
      { action: "read", matter },
      { action: "read", matter: otherMatter },
    ]);
    expect(await tree(client)).toEqual(before);
    // The fixed guidance reached the model: memory and folder listing without the shell.
    const system = [...systems].join("\n");
    expect(system).toContain("read it with lawoss_memory");
    expect(system).toContain("instead of ls");

    // MČ 10. 11. 2026 (prehliadka s vetami advokáta): poznámka pre celého klienta a lehota z pokynu advokáta, každá
    // jednou kartou skutočného enginu; zamietnutá karta nič nezapíše, schválená zapíše.
    expect(advertisedTools).toEqual(expect.arrayContaining(["lawoss_memory_write", "lawoss_memory_deadline"]));
    expect(system).toContain("call lawoss_memory_write with scope client");
    expect(system).toContain("call lawoss_memory_deadline once");
    expect(system).toContain("Speak to the lawyer in plain language.");
    await writeFile(join(matter, "matter.md"), "---\ntitle: Spor o úhradu dodávok SYN\njurisdiction: sk\n---\n");
    const now = new Date(), day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const note = record("CN-001", "client_note", "L2", "Komunikácia s klientom", "SYN spôsob komunikácie", "Klient chce komunikovať len e-mailom, nie telefonicky.").split(D).join(day);
    const sentence = "Pri spore o úhradu dodávok máme odpovedať protistrane do 25. novembra, zapíš mi tú lehotu.";
    const writes: ToolCall[] = [
      { tool: "lawoss_memory_write", args: { record: note, reason: "Pokyn advokáta v chate", scope: "client" } },
      { tool: "lawoss_memory_deadline", args: { date: "2026-11-25", what: "Odpoveď protistrane", instruction: sentence, matter: "Spisy/M001" } },
    ];
    const untouched = await tree(client);
    // A declined card ends the turn (the engine's rejection), so each tool is declined in its own turn.
    for (const call of writes) {
      script = [call];
      const declined = await session.turn("Poznač si to.");
      expect(declined.map(card => card.action)).toEqual(["lawoss_file_change"]);
      expect(await tree(client)).toEqual(untouched);
    }
    script = writes;
    toolResults.length = 0;
    const approved = await session.turn("Poznač si, že klient chce len e-mail, a zapíš lehotu do 25. novembra.", () => "once");
    console.log(JSON.stringify({ writeCards: approved.map(card => ({ action: card.action, resources: card.resources, metadata: card.metadata })), writeResults: toolResults.map(result => result.slice(0, 300)) }));
    expect(approved).toHaveLength(2);
    expect(approved[0]).toMatchObject({ action: "lawoss_file_change", resources: ["memory/CN-001-komunikacia-s-klientom.md", "memory/index.md", "memory/log.md"],
      metadata: { lawossMemory: { scope: "client", type: "client_note", truth: "Klient chce komunikovať len e-mailom, nie telefonicky." } } });
    expect(approved[1]).toMatchObject({ action: "lawoss_file_change", resources: ["Spisy/M001/memory/T-001-odpoved-protistrane.md", "Spisy/M001/VSTUPY.md", "Spisy/M001/memory/index.md", "Spisy/M001/memory/log.md"],
      metadata: { lawossMemory: { deadline: { case: "Spor o úhradu dodávok SYN", date: "2026-11-25", what: "Odpoveď protistrane", basis: "lawyer_instruction", register: "Spisy/M001/VSTUPY.md" } } } });
    expect(toolResults).toHaveLength(2);
    for (const result of toolResults) expect(result).toContain("written");
    expect(await readFile(join(client, "memory", "CN-001-komunikacia-s-klientom.md"), "utf8")).toContain("len e-mailom");
    const task = await readFile(join(matter, "memory", "T-001-odpoved-protistrane.md"), "utf8");
    expect(task).toContain('deadlines: ["2026-11-25 Odpoveď protistrane"]');
    expect(task).toContain("deadline_basis: lawyer_instruction");
    expect(task).not.toContain("verified");
    expect(await readFile(join(matter, "VSTUPY.md"), "utf8")).toMatch(/\| IN-001 \| \S+ \| pokyn advokáta v chate \(LAWOSS\): „Pri spore .*“ \| — \| processed \| T-001 \|/);
    // The case reads the client's note and the deadline in one complete read.
    const reread = await readMatterMemoryForChat(config, workspace, { action: "read", matter });
    expect(reread.complete).toBe(true);
    expect(reread.text).toContain("Klient chce komunikovať len e-mailom, nie telefonicky.");
    expect(reread.text).toContain("2026-11-25 Odpoveď protistrane");
  } finally {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    fixture.stop(true);
    await closeRuntimeOpencodeConfig(config); Bun.gc(true);
    if (previousDb === undefined) delete process.env.LEGALWORK_RUNTIME_DB; else process.env.LEGALWORK_RUNTIME_DB = previousDb;
    await rm(root, { recursive: true, force: true });
  }
}, 240000);
