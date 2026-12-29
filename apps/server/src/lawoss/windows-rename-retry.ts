/**
 * LAWOSS: atómové nahradenie súboru cez `renameSync` s krátkym opakovaním na Windows.
 *
 * Na Windows `rename` cez existujúci cieľ zlyhá s `EPERM`/`EACCES`/`EBUSY`, kým má cieľ otvorený
 * iný proces (súbežné čítanie značky, antivírus). Na CI windows-11-arm tak padol test súbežných
 * procesov v `native-config-state.test.ts` (lawoss#396). Pomôcka zopakuje premenovanie s rastúcim
 * odstupom do pevného limitu; po limite a pri iných chybách alebo platformách vráti pôvodnú chybu.
 * `renameSyncWithRetry` je pre volajúcich vo vnútri synchrónnej transakcie, inak `renameWithRetry`.
 */

import { renameSync } from "node:fs";
import { rename as renameAsync } from "node:fs/promises";
import { setTimeout as sleepAsync } from "node:timers/promises";

export const WINDOWS_RENAME_RETRY_DEADLINE_MS = 2_000;
const RETRY_DELAYS_MS = [10, 20, 40, 80, 160] as const;
const RETRYABLE_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

type Options<Result> = {
  platform?: NodeJS.Platform;
  rename?: (from: string, to: string) => Result;
  now?: () => number;
  sleep?: (ms: number) => Result;
  deadlineMs?: number;
};

const sleepSync = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code: unknown = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

/** Odstup pred ďalším pokusom; ak sa už skúšať nemá, vyhodí pôvodnú chybu. */
function retryDelay(error: unknown, attempt: number, now: number, deadline: number): number {
  const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
  if (!RETRYABLE_CODES.has(errorCode(error) ?? "") || now + delay > deadline) throw error;
  return delay;
}

/** `renameSync`, ktorý na Windows počká, kým iný proces pustí cieľ. */
export function renameSyncWithRetry(from: string, to: string, options: Options<void> = {}): void {
  const rename = options.rename ?? renameSync;
  if ((options.platform ?? process.platform) !== "win32") return rename(from, to);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? sleepSync;
  const deadline = now() + (options.deadlineMs ?? WINDOWS_RENAME_RETRY_DEADLINE_MS);
  for (let attempt = 0; ; attempt += 1) {
    try { return rename(from, to); }
    catch (error) { sleep(retryDelay(error, attempt, now(), deadline)); }
  }
}

export type AsyncRenameOptions = Options<Promise<void>>;
type RetryChecks = {
  canRetry?: (error: unknown) => boolean;
  beforeRetry?: (error: unknown) => Promise<void>;
};

/** `rename`, ktorý na Windows počká, kým iný proces pustí cieľ, a neblokuje server. */
export async function renameWithRetry(from: string, to: string, options: AsyncRenameOptions & RetryChecks = {}): Promise<void> {
  const rename = options.rename ?? renameAsync;
  if ((options.platform ?? process.platform) !== "win32") return rename(from, to);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => sleepAsync(ms));
  const deadline = now() + (options.deadlineMs ?? WINDOWS_RENAME_RETRY_DEADLINE_MS);
  for (let attempt = 0; ; attempt += 1) {
    try { return await rename(from, to); }
    catch (error) {
      if (options.canRetry && !options.canRetry(error)) throw error;
      await sleep(retryDelay(error, attempt, now(), deadline));
      // Guard errors must escape the retry loop unchanged.
      if (options.beforeRetry) {
        await options.beforeRetry(error);
        if (now() > deadline) throw error;
      }
    }
  }
}
