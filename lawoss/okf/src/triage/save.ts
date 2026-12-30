/** Uloženie návrhu, ktorý pripravila appka s lokálnym modelom. Rovnaké miesto a kontrola ako pri návrhu zo skillu. */
import { basename, join } from "node:path";
import { parseClassification } from "./classification.ts";
import { triageSubdirectory, writeNewJson } from "./files.ts";
import type { TriageInventory } from "./types.ts";

const two = (value: number) => String(value).padStart(2, "0");

/** Miestny čas ako v návrhoch zo skillu: appka použije súbor s najnovším menom. */
export async function saveTriageClassification(inventory: TriageInventory, value: unknown, now: Date = new Date()): Promise<string> {
  const classification = parseClassification(value, inventory);
  const directory = await triageSubdirectory(inventory.root, "classifications", true);
  if (!directory) throw new Error("Priečinok návrhov sa nedá pripraviť.");
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const file = join(directory, `${stamp}-lokalny-model.json`);
  await writeNewJson(file, classification);
  return basename(file);
}
