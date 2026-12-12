/**
 * LAWOSS: vlastné uložené výsledky nástrojov enginu (alfa 2ca0534, 11. 12. 2026).
 *
 * Veľký výsledok nástroja (napr. Slov-Lex MCP) engine uloží do `<XDG_DATA_HOME>/opencode/tool-output`
 * a model ho potom prehľadáva. Ten priečinok leží v `engine-home` (lawoss/engine-home.ts), teda mimo
 * priečinka klienta, a pravidlo `external_directory * ask` sa preto zakaždým pýtalo na „externý priečinok“.
 * Je to pamäť enginu, nie priečinok advokáta: povolí sa ako v upstream OpenCode (`Truncate.GLOB`).
 * Pravidlo ide hneď za predvolené `ask`, takže pravidlá advokáta a firmy pre `external_directory` vyhrávajú.
 */
import path from "node:path";
import { engineStorageDir } from "../engine-storage.js";
import type { ServerConfig } from "../types.js";
import { isolatedEngineXdgEnv } from "./engine-home.js";
import type { LawossPermissionRule } from "./tool-permission-defaults.js";

export function engineToolOutputDirectory(config: ServerConfig, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === "win32" ? path.win32 : path.posix;
  return p.join(isolatedEngineXdgEnv(p.join(engineStorageDir(config), "engine-home"), env, platform).XDG_DATA_HOME, "opencode", "tool-output");
}

export function engineToolOutputRules(config: ServerConfig | undefined, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): LawossPermissionRule[] {
  if (!config) return [];
  const directory = engineToolOutputDirectory(config, env, platform).replaceAll("\\", "/").replace(/\/$/, "");
  return [{ action: "external_directory", resource: `${directory}/*`, effect: "allow" }];
}
