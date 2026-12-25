/**
 * LAWOSS: cesty pre nástroje, ktoré ich berú od koreňa klienta (`inapp_documents_open`, `inapp_markdown_create`,
 * `lawoss_documents_prepare`, `_export`, `_validate`). Chat prípadu beží v podpriečinku (`…/Spisy/M022`) a model
 * aj advokát píšu „03_Drafty/zmluva.docx“ od neho. Nástroj ju hľadal v koreni klienta, ktorý má priečinky
 * s rovnakými menami, súbor nenašiel a úprava Wordu skončila (alfa 47, 25. 12. 2026).
 *
 * Cesta, ktorá platí v priečinku chatu (súbor tam je, pri novom súbore jeho priečinok), sa zapíše od koreňa
 * klienta. Inak ostane, ako prišla, a platí koreň klienta ako predtým. Hranice a povolenia overuje appka a server.
 */
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { chatFilePath } from "./lawoss-file-paths.js";
import { resolveWorkspaceInfo, type OpenCodeContext } from "./office-plugin-shared.js";

/** `new`: súbor ešte nie je, stačí jeho priečinok. */
type Target = "existing" | "new";

const canonical = (path: string) => realpath(path).catch(() => resolve(path));

export async function clientRootPath(value: string, directory: string, clientRoot: string, target: Target = "existing"): Promise<string> {
  if (isAbsolute(value)) return value;
  // Chat môže mať priečinok zapísaný cez odkaz alebo pripojený disk, klient inak.
  const [chat, root] = await Promise.all([canonical(directory), canonical(clientRoot)]);
  const file = chatFilePath(value, chat, root), path = relative(root, file);
  if (chat === root || !path || isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) return value;
  const entry = await stat(target === "new" ? dirname(file) : file).catch(() => null);
  return (target === "new" ? entry?.isDirectory() : entry?.isFile()) ? path.split(sep).join("/") : value;
}

/** Cesty jedného volania nástroja; keď klienta chatu nemožno zistiť, ostanú, ako prišli. */
export async function chatToolPaths(context: OpenCodeContext, values: readonly string[], target: Target = "existing"): Promise<string[]> {
  const { directory } = context;
  if (!directory || values.every(isAbsolute)) return [...values];
  const client = await resolveWorkspaceInfo(context, { requireDirectory: true }).catch(() => null);
  return client ? Promise.all(values.map(value => clientRootPath(value, directory, client.path, target))) : [...values];
}

export async function chatToolPath(context: OpenCodeContext, value: string, target: Target = "existing"): Promise<string> {
  return (await chatToolPaths(context, [value], target))[0] ?? value;
}
