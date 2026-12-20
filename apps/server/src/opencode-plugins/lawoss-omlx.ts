/**
 * LAWOSS: oMLX na Macu s Apple Silicon sa objaví v modeloch sám, ako Ollama a LM Studio (MČ 19. 12. 2026).
 *
 * Engine 2.1.4 deteguje Ollamu (11434) a LM Studio (1234) vlastným pluginom; oMLX (https://github.com/jundot/omlx,
 * Apache-2.0) nepozná. Tento plugin robí to isté pre oMLX: zo `settings.json` oMLX (priečinok podľa jeho
 * `resolve_default_base_path`: súbor `base-path` aplikácie, inak `~/.omlx`) vezme port a kľúč API, len na loopbacku
 * načíta `GET /v1/models` a pridá poskytovateľa `omlx` s jazykovými modelmi. Server oMLX spoznáme podľa
 * `owned_by: "omlx"`, takže vLLM na tom istom porte 8000 sa nepridá. Kľúč ide iba na 127.0.0.1 do tej istej
 * aplikácie, neukladá sa ani nezapisuje do logu.
 *
 * Rozpočet: len macOS arm64, jedna požiadavka s limitom 1 s najviac raz za 30 s pre celý proces enginu (spoločná
 * cache pre všetky lokácie), časovač je `unref` a zastaví sa s lokáciou. Poskytovateľa, ktorého si používateľ
 * nastavil sám (šablóna „oMLX“ alebo vzdialená adresa), plugin nemení.
 */
import { Plugin } from "@opencode/plugin";
import { Model } from "@opencode/schema/model";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const OMLX_PROVIDER_ID = "omlx";
const REFRESH_MS = 30_000;
const REQUEST_TIMEOUT_MS = 1_000;
const CHAT_TYPES = new Set(["llm", "vlm"]);
const CACHE = Symbol.for("lawoss.plugins.omlx-discovery.v1");

export type OmlxModel = { id: string; vision: boolean; context?: number };
type Source = { baseURL: string; apiKey?: string };
type Discovery = { key: string; checked: number; models: OmlxModel[]; pending?: Promise<OmlxModel[]> };

const home = () => process.env.OPENCODE_TEST_HOME || homedir();
const record = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Port a kľúč z nastavení oMLX; bez súboru predvolený port 8000 a bez kľúča. */
export async function readOmlxSource(root = home()): Promise<Source> {
  const custom = (await readFile(join(root, "Library", "Application Support", "oMLX", "base-path"), "utf8").catch(() => "")).trim();
  const base = !custom ? join(root, ".omlx") : custom.startsWith("~/") ? join(root, custom.slice(2)) : custom;
  const settings = record(await readFile(join(base, "settings.json"), "utf8").then(JSON.parse, () => null));
  const port = record(settings.server).port;
  const apiKey = record(settings.auth).api_key;
  return {
    baseURL: `http://127.0.0.1:${Number.isInteger(port) && Number(port) > 0 && Number(port) < 65536 ? port : 8000}/v1`,
    ...(typeof apiKey === "string" && apiKey ? { apiKey } : {}),
  };
}

/** Jazykové modely zo zoznamu oMLX; iný server (napr. vLLM) alebo chyba vráti prázdny zoznam. */
export function parseOmlxModels(body: unknown): OmlxModel[] {
  const data = record(body).data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((entry) => {
    const item = record(entry);
    if (item.owned_by !== "omlx" || typeof item.id !== "string" || !item.id) return [];
    if (typeof item.model_type === "string" && !CHAT_TYPES.has(item.model_type)) return [];
    const context = typeof item.max_model_len === "number" && item.max_model_len > 0 ? item.max_model_len : undefined;
    return [{ id: item.id, vision: item.model_type === "vlm", ...(context ? { context } : {}) }];
  });
}

async function fetchModels(source: Source): Promise<OmlxModel[]> {
  try {
    const response = await fetch(`${source.baseURL}/models`, {
      headers: source.apiKey ? { Authorization: `Bearer ${source.apiKey}` } : {},
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) { await response.body?.cancel(); return []; }
    return parseOmlxModels(await response.json());
  } catch {
    return [];
  }
}

/** Jedna spoločná požiadavka za 30 s pre všetky lokácie procesu enginu. */
async function discover(source: Source): Promise<OmlxModel[]> {
  const key = `${source.baseURL}\0${source.apiKey ?? ""}`;
  const cached: unknown = Reflect.get(globalThis, CACHE);
  const entry = cached && typeof cached === "object" && Reflect.get(cached, "key") === key ? cached as Discovery : undefined;
  if (entry?.pending) return entry.pending;
  if (entry && Date.now() - entry.checked < REFRESH_MS) return entry.models;
  const next: Discovery = { key, checked: Date.now(), models: entry?.models ?? [] };
  next.pending = fetchModels(source).then((models) => { next.models = models; next.checked = Date.now(); return models; })
    .finally(() => { delete next.pending; });
  Reflect.set(globalThis, CACHE, next);
  return next.pending;
}

export const LawossOmlx = Plugin.define({
  id: "lawoss.omlx",
  async setup(ctx) {
    if (ctx.options.force !== true && (process.platform !== "darwin" || process.arch !== "arm64")) return;
    let source: Source | undefined;
    let models: OmlxModel[] = [];
    let hash = "";
    const registration = await ctx.provider.transform((editor) => {
      if (!source || models.length === 0) return;
      const own = editor.get(OMLX_PROVIDER_ID);
      if (own && own.provider.settings?.provider !== OMLX_PROVIDER_ID) return; // nastavený používateľom
      for (const model of own?.models.values() ?? []) editor.models.remove(OMLX_PROVIDER_ID, model.id);
      const settings = { baseURL: source.baseURL, provider: OMLX_PROVIDER_ID, apiKey: source.apiKey ?? "" };
      editor.update(OMLX_PROVIDER_ID, (provider) => {
        provider.name = "oMLX";
        provider.activation = "enabled";
        provider.package = "@opencode/ai/providers/openai-compatible";
        provider.settings = settings;
        provider.integrationID = undefined;
      });
      for (const entry of models) editor.models.update(OMLX_PROVIDER_ID, entry.id, (model) => {
        model.modelID = Model.ID.make(entry.id);
        model.name = entry.id;
        model.capabilities = { tools: true, input: entry.vision ? ["text", "image"] : ["text"], output: ["text"] };
        if (entry.context) model.limit.context = entry.context;
      });
    });
    let stopped = false;
    const refresh = async () => {
      const nextSource = await readOmlxSource();
      const next = await discover(nextSource);
      const nextHash = JSON.stringify([nextSource, next]);
      if (stopped || nextHash === hash || (next.length === 0 && models.length === 0)) return;
      source = nextSource; models = next; hash = nextHash;
      await ctx.provider.reload();
      await ctx.model.reload();
    };
    await refresh().catch(() => undefined);
    const timer = setInterval(() => { void refresh().catch(() => undefined); }, REFRESH_MS);
    timer.unref?.();
    return async () => { stopped = true; clearInterval(timer); await registration.dispose(); };
  },
});
export default LawossOmlx;
