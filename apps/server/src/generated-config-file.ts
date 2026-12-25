import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { renameWithRetry } from "./lawoss/windows-rename-retry.js"; // 🟡 LAWOSS: engine na Windows cieľ krátko drží

/** Native config watchers reload plugins on publication, even for identical bytes. */
export async function writeGeneratedConfigFile(path: string, content: string): Promise<void> {
  try {
    if (await readFile(path, "utf8") === content) return;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
    await renameWithRetry(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
