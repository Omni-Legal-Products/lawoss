/**
 * LAWOSS test support (engine v2): tests written against v1 runtime rows describe their fixtures in the
 * v1 shape (`permission` maps, `provider` blocks with `npm`/`options`). They are converted through the
 * same upstream upgrade the app uses for saved v1 rows, so a fixture never invents its own v2 mapping.
 */
import { upgradeRuntimeConfigRecord } from "../../runtime-config-upgrade.js";
import type { RuntimeOpencodeConfig } from "../../runtime-opencode-config-store.js";

/** `host` keeps tool rules (global rows); `workspace` keeps only folder grants, like a saved workspace row. */
export function nativeRow(v1: Record<string, unknown>, scope: "host" | "workspace" = "host"): RuntimeOpencodeConfig {
  return { ...upgradeRuntimeConfigRecord(v1, { scope }).configuration };
}

type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" };

/** Native rules as a v1-like map for assertions: last rule per action wins; a `*`-only action reads as its effect. */
export function v1Permissions(rules: readonly Rule[] | undefined): Record<string, unknown> {
  const map: Record<string, Record<string, string>> = {};
  for (const rule of rules ?? []) {
    const entry = map[rule.action] ?? {};
    delete entry[rule.resource];
    entry[rule.resource] = rule.effect;
    delete map[rule.action];
    map[rule.action] = entry;
  }
  return Object.fromEntries(Object.entries(map).map(([action, entry]) => {
    const keys = Object.keys(entry);
    return [action, keys.length === 1 && keys[0] === "*" ? entry["*"] : entry];
  }));
}

import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { buildLegalworkRuntimeSettings } from "../../legalwork-runtime-config.js";
import { legalworkPluginPath } from "../../legalwork-extensions-plugin-path.js";
import { COMBINED_PLUGIN_ENTRIES } from "../../combined-plugin-layout.js";
import { LAWOSS_LOAD_WIKI_TOOLS } from "../hidden-upstream-tools.js";
import type { ServerConfig } from "../../types.js";

/** Engine v2: the complete built configuration of one workspace (rules, agents, plugin specs) as the engine receives it. */
export async function engineSettings(config: ServerConfig, workspaceId: string) {
  return (await buildLegalworkRuntimeSettings(config, workspaceId)).configuration;
}

/** #706: the plugin modules a combined engine plugin bundles (its source module), with the wiki switch applied. */
async function combinedMembers(entry: string): Promise<string[]> {
  const source = await readFile(join(import.meta.dir, "..", "..", "opencode-plugins", `${entry}.ts`), "utf8").catch(() => "");
  const list = source.slice(source.lastIndexOf("combinedPlugin(")).replace(/LAWOSS_LOAD_WIKI_TOOLS \? (\w+) : (\w+)/g, (_, wiki: string, view: string) => LAWOSS_LOAD_WIKI_TOOLS ? wiki : view);
  return [...source.matchAll(/^import (\w+) from "\.\/([\w-]+)\.js";$/gm)].flatMap(([, name, file]) => name && file && new RegExp(`\\b${name}\\b`).test(list) ? [file] : []);
}

/** Engine v2 plugin specs are content-addressed directories; a bundle is identified by its built source.
 * A combined engine plugin (#706) runs `name` when it bundles it and, with a plugin list in its options, lists its id. */
export async function hasBundledPlugin(plugins: readonly unknown[] | undefined, name: string): Promise<boolean> {
  const original = await readFile(legalworkPluginPath(name), "utf8");
  const specs = (plugins ?? []).flatMap(plugin => typeof plugin === "string" ? [{ target: plugin, options: undefined }]
    : plugin && typeof plugin === "object" && "package" in plugin && typeof plugin.package === "string"
      ? [{ target: plugin.package, options: "options" in plugin ? plugin.options : undefined }] : []);
  for (const { target, options } of specs.filter(item => isAbsolute(item.target))) {
    if (await readFile(join(target, "index.js"), "utf8").then(source => source === original, () => false)) return true;
    const entry = basename(target);
    if (!(entry in COMBINED_PLUGIN_ENTRIES) || !(await combinedMembers(entry)).includes(name)) continue;
    const listed: unknown = options && typeof options === "object" && "plugins" in options ? options.plugins : undefined;
    if (!Array.isArray(listed)) return true;
    const id: unknown = Reflect.get(Object((await import(`../../opencode-plugins/${name}.js`)).default), "id");
    if (listed.some(item => item && typeof item === "object" && "id" in item && item.id === id)) return true;
  }
  return false;
}
