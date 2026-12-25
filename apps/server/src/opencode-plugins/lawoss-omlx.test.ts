import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LawossOmlx, OMLX_PROVIDER_ID, parseOmlxModels, readOmlxSource } from "./lawoss-omlx.js";

const roots: string[] = [];
const previousHome = process.env.OPENCODE_TEST_HOME;
afterEach(async () => {
  if (previousHome === undefined) delete process.env.OPENCODE_TEST_HOME; else process.env.OPENCODE_TEST_HOME = previousHome;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const tempHome = async () => { const root = await mkdtemp(join(tmpdir(), "lawoss-omlx-")); roots.push(root); return root; };

test("keeps only oMLX chat models and ignores other servers on the same port", () => {
  expect(parseOmlxModels({ data: [
    { id: "qwen3-8b", owned_by: "omlx", model_type: "llm", max_model_len: 32768 },
    { id: "qwen2.5-vl", owned_by: "omlx", model_type: "vlm" },
    { id: "bge-m3", owned_by: "omlx", model_type: "embedding" },
    { id: "markitdown", owned_by: "omlx", model_type: "markitdown" },
  ] })).toEqual([{ id: "qwen3-8b", vision: false, context: 32768 }, { id: "qwen2.5-vl", vision: true }]);
  expect(parseOmlxModels({ data: [{ id: "meta-llama", owned_by: "vllm" }] })).toEqual([]);
  expect(parseOmlxModels({ error: "API key required" })).toEqual([]);
  expect(parseOmlxModels(null)).toEqual([]);
});

test("reads the port and key from the oMLX settings, default 8000 without them", async () => {
  const root = await tempHome();
  expect(await readOmlxSource(root)).toEqual({ baseURL: "http://127.0.0.1:8000/v1" });
  await mkdir(join(root, ".omlx"));
  await writeFile(join(root, ".omlx", "settings.json"), JSON.stringify({ server: { port: 11435 }, auth: { api_key: "sk-omlx-test" } }));
  expect(await readOmlxSource(root)).toEqual({ baseURL: "http://127.0.0.1:11435/v1", apiKey: "sk-omlx-test" });
  // The macOS app's moved data root wins, as in oMLX itself.
  const moved = join(root, "moved");
  await mkdir(join(root, "Library", "Application Support", "oMLX"), { recursive: true });
  await writeFile(join(root, "Library", "Application Support", "oMLX", "base-path"), `${moved}\n`);
  await mkdir(moved);
  await writeFile(join(moved, "settings.json"), JSON.stringify({ server: { port: 9001 } }));
  expect(await readOmlxSource(root)).toEqual({ baseURL: "http://127.0.0.1:9001/v1" });
});

test("adds a running oMLX as an enabled provider with its key, and leaves a user's own provider alone", async () => {
  const authorizations: (string | null)[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    authorizations.push(request.headers.get("authorization"));
    if (new URL(request.url).pathname !== "/v1/models") return new Response(null, { status: 404 });
    return Response.json({ object: "list", data: [{ id: "qwen3-8b", object: "model", owned_by: "omlx", model_type: "llm", max_model_len: 40960 }] });
  } });
  const root = await tempHome();
  process.env.OPENCODE_TEST_HOME = root;
  await mkdir(join(root, ".omlx"));
  await writeFile(join(root, ".omlx", "settings.json"), JSON.stringify({ server: { port: server.port }, auth: { api_key: "sk-omlx-test" } }));

  type Transform = (editor: unknown) => void;
  let transform: Transform | undefined;
  let reloads = 0;
  const ctx = {
    options: { force: true },
    provider: { transform: async (fn: Transform) => { transform = fn; return { dispose: async () => undefined }; }, reload: async () => { reloads++; } },
    model: { reload: async () => undefined },
  };
  try {
    const stop = await LawossOmlx.setup(ctx as never);
    expect(reloads).toBe(1);
    expect(authorizations).toEqual(["Bearer sk-omlx-test"]);

    const editor = (existing?: { settings: Record<string, unknown> }) => {
      const providers = new Map<string, Record<string, unknown>>(existing ? [[OMLX_PROVIDER_ID, { id: OMLX_PROVIDER_ID, settings: existing.settings }]] : []);
      const models = new Map<string, Record<string, unknown>>();
      return { providers, models, api: {
        get: (id: string) => providers.has(id) ? { provider: providers.get(id), models: new Map() } : undefined,
        update: (id: string, fn: (value: Record<string, unknown>) => void) => { const value = providers.get(id) ?? { id }; fn(value); providers.set(id, value); },
        models: {
          remove: () => undefined,
          update: (_: string, id: string, fn: (value: Record<string, unknown>) => void) => { const value = models.get(id) ?? { id, limit: { context: 0, output: 0 } }; fn(value); models.set(id, value); },
        },
      } };
    };
    const fresh = editor();
    transform!(fresh.api);
    expect(fresh.providers.get(OMLX_PROVIDER_ID)).toMatchObject({ name: "oMLX", activation: "enabled", package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: `http://127.0.0.1:${server.port}/v1`, provider: OMLX_PROVIDER_ID, apiKey: "sk-omlx-test" } });
    expect(fresh.models.get("qwen3-8b")).toMatchObject({ modelID: "qwen3-8b", capabilities: { tools: true, input: ["text"] }, limit: { context: 40960 } });

    const userOwned = editor({ settings: { baseURL: "http://studio.local:8000/v1" } });
    transform!(userOwned.api);
    expect(userOwned.providers.get(OMLX_PROVIDER_ID)).toEqual({ id: OMLX_PROVIDER_ID, settings: { baseURL: "http://studio.local:8000/v1" } });
    expect(userOwned.models.size).toBe(0);
    await (stop as () => Promise<void>)();
  } finally {
    await server.stop(true);
  }
});

test("does nothing outside Apple Silicon macOS", async () => {
  if (process.platform === "darwin" && process.arch === "arm64") return;
  let registered = false;
  const ctx = { options: {}, provider: { transform: async () => { registered = true; return { dispose: async () => undefined }; } } };
  expect(await LawossOmlx.setup(ctx as never)).toBeUndefined();
  expect(registered).toBe(false);
});
