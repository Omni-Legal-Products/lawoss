/**
 * LAWOSS: lokálny stav pošty, ktorý ISDS nevedie: prečítané v LAWOSS a stav vybavenia správy. Leží vedľa trezoru
 * v dátach appky, nie v spise; neobsahuje predmety ani mená, len ID schránky a správy.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { oauthVaultPath, vaultLock } from "../../file-storage/oauth/vault.js";
import type { ServerConfig } from "../../types.js";

export const PROCESS_STATES = ["nevyrizeno", "vyrizuje-se", "vyrizeno"] as const;
export type ProcessState = (typeof PROCESS_STATES)[number];
export type MessageState = { read: boolean; process: ProcessState };
/** Older entries go first; a busy office reaches this after years of mail. */
export const MAX_STATE_ENTRIES = 20_000;

const entrySchema = z.strictObject({ read: z.boolean(), process: z.enum(PROCESS_STATES) });
const fileSchema = z.strictObject({ version: z.literal(1), entries: z.record(z.string().max(64), entrySchema) });
const DEFAULT: MessageState = { read: false, process: "nevyrizeno" };

export const mailboxStatePath = (config: Pick<ServerConfig, "configPath">) => join(dirname(oauthVaultPath(config)), "datove-schranky-posta.json");
const keyOf = (ownDbId: string, messageId: string) => `${ownDbId}:${messageId}`;

export function createMailboxState(config: Pick<ServerConfig, "configPath">) {
  const path = mailboxStatePath(config);
  const read = async (): Promise<Record<string, MessageState>> => {
    try {
      const parsed = fileSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
      return parsed.success ? parsed.data.entries : {};
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
      if (error instanceof SyntaxError) return {};
      throw error;
    }
  };
  const write = async (entries: Record<string, MessageState>) => {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(temporary, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
  };
  return {
    async get(ownDbId: string, messageIds: readonly string[]): Promise<Record<string, MessageState>> {
      const entries = await read();
      return Object.fromEntries(messageIds.map((id) => [id, entries[keyOf(ownDbId, id)] ?? DEFAULT]));
    },
    async set(ownDbId: string, messageId: string, change: Partial<MessageState>): Promise<MessageState> {
      return vaultLock(`${path}:state`, async () => {
        const entries = await read();
        const key = keyOf(ownDbId, messageId);
        const next = { ...(entries[key] ?? DEFAULT), ...change };
        delete entries[key];
        entries[key] = next;
        const keys = Object.keys(entries);
        for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_STATE_ENTRIES))) delete entries[stale];
        await write(entries);
        return next;
      });
    },
  };
}

export type MailboxState = ReturnType<typeof createMailboxState>;
