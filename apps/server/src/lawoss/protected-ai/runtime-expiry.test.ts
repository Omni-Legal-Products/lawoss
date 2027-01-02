import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApprovalService } from "../../approvals.js";
import { DocumentPreparation } from "../../document-preparation/service.js";
import { OcrManager } from "../../ocr/manager.js";
import { closeOrgPolicyRuntime } from "../../org-policy.js";
import { GLOBAL_PROVIDERS_ID, writeRuntimeOpencodeConfig } from "../../runtime-opencode-config-store.js";
import { LawossDocuments } from "../documents/service.js";
import { syntheticHostConfig } from "../test-support/host-config.js";
import { nativeRow } from "../test-support/native-config.js";
import { fakeProtectedGuest } from "../test-support/protected-guest.js";
import { ProtectedDocumentRuntime } from "./runtime.js";
import { PROTECTED_VM_LIFETIME_MS } from "./vm-engine.js";

// Audit L073-01: the host closed a session 10 minutes after issuing it, the guest ended itself 10 minutes
// after the VM start. The guest was always gone first, so the chat and its worker slot stayed stuck.
test("an expiring session is captured while its guest still runs and frees its worker", async () => {
  const { config, root } = await syntheticHostConfig();
  const projects = ["first", "second", "third"].map(id => ({ id, name: id, path: join(root, id), preset: "", workspaceType: "local" as const }));
  config.workspaces = projects;
  const ocr = new OcrManager(join(root, "ocr")), preparation = new DocumentPreparation(ocr), documents = new LawossDocuments(config, preparation);
  const approvals = new ApprovalService({ mode: "auto", timeoutMs: 1000 }, async () => "allow");
  const measurements = { engineSha256: "a".repeat(64), runtimeManifestSha256: "b".repeat(64), pluginSha256: "c".repeat(64), configSha256: "d".repeat(64), launcherSha256: "e".repeat(64) };
  const database = new Database(join(root, "checkpoint.sqlite")); database.exec("CREATE TABLE protocol_fixture(id TEXT)"); database.close();
  const bytes = await readFile(join(root, "checkpoint.sqlite"));
  const checkpoint = { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  // Virtual time: the minutes until expiry only move the clock, the test then runs the scheduled callback itself.
  let elapsed = 0;
  const realNow = performance.now.bind(performance);
  const now = spyOn(performance, "now").mockImplementation(() => realNow() + elapsed);
  const timers = spyOn(globalThis, "setTimeout");
  const stopped: string[] = []; let started = 0;
  const runtime = new ProtectedDocumentRuntime({ config, approvals, documents,
    getGuestBundle: async () => ({ directory: root, emptyDirectory: root, measurements, currentBinding: async () => measurements }),
    openEngine: async () => {
      const id = `ses_expiry${++started}`, dies = performance.now() + PROTECTED_VM_LIFETIME_MS;
      const { engine } = fakeProtectedGuest({ sessionId: id, checkpoint, onStop: () => { stopped.push(id); } });
      elapsed += 120_000; // A slow cold start spends the guest's time before the session exists.
      return { stop: engine.stop, fetch: async (request: Request) => {
        if (performance.now() >= dies) throw new Error("Protected engine worker exited (124)");
        return engine.fetch(request);
      } };
    } });
  try {
    await writeRuntimeOpencodeConfig(config, GLOBAL_PROVIDERS_ID, () => nativeRow({ provider: { fixture: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "http://127.0.0.1:47831/v1" }, models: { fixture: {} } } } }));
    for (const [index, project] of projects.entries()) {
      await mkdir(project.path);
      await writeFile(join(project.path, "selected.txt"), `SYNTHETIC-${project.id}`);
      const [source] = await documents.prepare(project, ["selected.txt"]);
      for (let i = 0; i < 200 && (await documents.list(project))[0]?.status !== "readable"; i++) await Bun.sleep(10);
      // Only two workers exist: the third project opens only when both earlier sessions really ended.
      const { session } = await runtime.open({ workspaceId: project.id, providerId: "fixture", modelId: "fixture", sources: [{ id: source.id, hash: source.hash }] }, AbortSignal.timeout(3000));
      const expiry = timers.mock.calls.filter((call) => Number(call[1]) >= 300_000).at(-1);
      if (typeof expiry?.[0] !== "function") throw new Error("The opened session has no scheduled expiry");
      await runtime.submitQueued({ workspaceId: project.id, sessionId: session.id, id: randomUUID(),
        execution: { kind: "prompt", text: "Selected synthetic evidence only", model: { providerID: "fixture", id: "fixture" } } });
      elapsed += expiry[1] ?? 0;
      expiry[0]();
      for (let i = 0; i < 200 && stopped.length <= index; i++) await Bun.sleep(5);
      expect(stopped).toHaveLength(index + 1);
      const read = (suffix: string) => runtime.proxy({ workspaceId: project.id, sessionId: session.id, request: new Request(`http://host/session/${session.id}/${suffix}`) });
      expect(await (await read("protected-transport")).json()).toMatchObject({ runtimeState: "captured" });
      const messages: { data: unknown[] } = await (await read("message?order=asc")).json();
      expect(messages.data).toHaveLength(3);
    }
  } finally {
    now.mockRestore(); timers.mockRestore();
    await runtime.close(); approvals.dispose(); await documents.stop(); preparation.stop(); ocr.stop();
    await closeOrgPolicyRuntime(config); await rm(root, { recursive: true, force: true });
  }
});
