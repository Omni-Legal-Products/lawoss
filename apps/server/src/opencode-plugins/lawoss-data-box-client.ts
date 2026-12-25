/**
 * LAWOSS: volania servera pre datové schránky z pluginov enginu. Engine nemá heslo ani token schránky: každé
 * volanie nesie len preukaz chatu (`workspaceToolHeaders`) a server ho pustí len ku klientovi toho chatu.
 */
import { z } from "zod";
import { chatWorkspace } from "./lawoss-file-paths.js";
import { listWorkspaces, serverUrl, workspaceToolHeaders, type OpenCodeContext } from "./office-plugin-shared.js";

export const dataBoxAccount = z.object({
  id: z.string(), label: z.string(), environment: z.enum(["production", "test"]), ownDbId: z.string(), ownName: z.string().nullable(),
  allowSend: z.boolean(), credentialState: z.enum(["ok", "password_expired", "rejected"]),
});
export type DataBoxAccount = z.output<typeof dataBoxAccount>;

export type ChatClient = { id: string; path: string; directory: string };

/** The registered client folder this chat runs in. */
export async function chatClient(context: OpenCodeContext): Promise<ChatClient> {
  const directory = context.directory;
  if (!context.sessionID || !directory) throw new Error("Data boxes need a chat in a client's folder.");
  const own = chatWorkspace(await listWorkspaces(context), directory);
  if (!own) throw new Error("This chat is not in a registered client's folder.");
  return { id: own.id, path: own.path, directory };
}

export type ServerAnswer = { ok: true; data: unknown } | { ok: false; status: number; code: string; message: string; details: unknown };

const refusal = z.object({ code: z.string().optional(), message: z.string().optional(), details: z.unknown().optional() });

export async function dataBoxRequest(context: OpenCodeContext, client: ChatClient, method: "GET" | "POST", suffix: string, options: { body?: unknown; timeoutMs?: number } = {}): Promise<ServerAnswer> {
  // Reading, searching and importing can wait for native sign-in confirmation.
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 30 * 60_000);
  const response = await fetch(`${serverUrl()}/workspace/${encodeURIComponent(client.id)}/datove-schranky${suffix}`, {
    method,
    headers: { ...await workspaceToolHeaders(context), ...(options.body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    signal: context.abort ? AbortSignal.any([context.abort, timeout]) : timeout,
  });
  const text = await response.text();
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* A non-JSON answer is reported by its status below. */ }
  if (response.ok) return { ok: true, data: parsed };
  const error = refusal.safeParse(parsed);
  return {
    ok: false, status: response.status, code: error.success ? error.data.code ?? "request_failed" : "request_failed",
    message: error.success ? (error.data.message ?? "").slice(0, 500) : "", details: error.success ? error.data.details : undefined,
  };
}

export async function listDataBoxes(context: OpenCodeContext, client: ChatClient): Promise<DataBoxAccount[]> {
  const answer = await dataBoxRequest(context, client, "GET", "", { timeoutMs: 8_000 });
  if (!answer.ok) throw new Error(`Data boxes could not be listed (${answer.status} ${answer.code}).`);
  return z.object({ accounts: z.array(dataBoxAccount) }).parse(answer.data).accounts;
}

const STATE: Record<DataBoxAccount["credentialState"], string> = {
  ok: "connected", password_expired: "password expired", rejected: "sign-in refused",
};

export type DataBoxStatus = { name: string; box: string; state: string; sending: "allowed" | "off"; test?: true };

export function dataBoxStatus(account: DataBoxAccount): DataBoxStatus {
  return { name: account.label, box: account.ownDbId, state: STATE[account.credentialState], sending: account.allowSend ? "allowed" : "off",
    ...(account.environment === "test" ? { test: true as const } : {}) };
}

/** For `lawoss_integrations`: the connected boxes, or none when the server cannot say. Never throws. */
export async function dataBoxStatuses(context: OpenCodeContext): Promise<DataBoxStatus[]> {
  if (!serverUrl()) return [];
  try { return (await listDataBoxes(context, await chatClient(context))).map(dataBoxStatus); }
  catch { return []; }
}
