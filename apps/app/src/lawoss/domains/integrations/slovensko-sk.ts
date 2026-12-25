/**
 * LAWOSS: schránka slovensko.sk (lawoss #722), stav a volania servera bez Reactu.
 * Server kľúč nikdy nevracia; odpoveď sa tu ešte raz zúži na polia, ktoré appka ukazuje.
 */
import { LegalworkServerError } from "@/app/lib/legalwork-server";

export type MailboxEnvironment = "fix" | "prod";
export type MailboxView = { id: string; label: string; environment: MailboxEnvironment; gatewayUrl: string; sub: string; obo: string | null; credentialState: "ok" | "rejected" };
export type FolderView = { id: number; name: string; system: boolean };
export type MessageRow = { id: number; subject: string; deliveredAt: string };
export type ImportResult = { status: "imported" | "already_imported"; inputId: string; folder: string | null };
export type DownloadRow = { name: string; size: number; modifiedAt: string; sourceHost: string };
export type DownloadsView = { supported: boolean; downloads: DownloadRow[] };
export type NewMailbox = { label: string; environment: MailboxEnvironment; gatewayUrl: string; sub: string; obo?: string; privateKeyPem: string };
export type MailboxRequest = (method: "GET" | "POST" | "DELETE", suffix?: string, body?: unknown) => Promise<unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown, key: string): unknown[] => {
  const items = isRecord(value) ? value[key] : null;
  if (!Array.isArray(items)) throw new Error(`Unexpected slovensko.sk answer: ${key}`);
  return items;
};

function parseMailbox(value: unknown): MailboxView | null {
  if (!isRecord(value)) return null;
  const { id, label, environment, gatewayUrl, sub, obo, credentialState } = value;
  if (typeof id !== "string" || typeof label !== "string" || (environment !== "fix" && environment !== "prod") || typeof gatewayUrl !== "string"
    || typeof sub !== "string" || (obo !== undefined && typeof obo !== "string") || (credentialState !== "ok" && credentialState !== "rejected")) return null;
  return { id, label, environment, gatewayUrl, sub, obo: obo ?? null, credentialState };
}

export const parseMailboxes = (value: unknown): MailboxView[] => list(value, "accounts").flatMap(item => { const box = parseMailbox(item); return box ? [box] : []; });

/** Whether this build may connect a production mailbox; anything but an explicit yes means no (alpha builds). */
export const productionAvailable = (value: unknown): boolean => isRecord(value) && Array.isArray(value.environments) && value.environments.includes("prod");

const parseFolders = (value: unknown): FolderView[] => list(value, "folders").flatMap(item =>
  isRecord(item) && typeof item.id === "number" && typeof item.name === "string" && typeof item.system === "boolean" ? [{ id: item.id, name: item.name, system: item.system }] : []);

const parseMessages = (value: unknown): MessageRow[] => list(value, "messages").flatMap(item =>
  isRecord(item) && typeof item.id === "number" && typeof item.subject === "string" && typeof item.deliveredAt === "string"
    ? [{ id: item.id, subject: item.subject, deliveredAt: item.deliveredAt }] : []);

function parseImport(value: unknown): ImportResult {
  if (!isRecord(value) || (value.status !== "imported" && value.status !== "already_imported") || typeof value.inputId !== "string") throw new Error("Unexpected slovensko.sk import answer");
  return { status: value.status, inputId: value.inputId, folder: typeof value.folder === "string" ? value.folder : null };
}

/** Files downloaded from slovensko.sk in a browser (lawoss #729); an unsupported system lists none. */
export function parseDownloads(value: unknown): DownloadsView {
  if (!isRecord(value) || value.supported !== true) return { supported: false, downloads: [] };
  return { supported: true, downloads: list(value, "downloads").flatMap(item =>
    isRecord(item) && typeof item.name === "string" && typeof item.size === "number" && typeof item.modifiedAt === "string" && typeof item.sourceHost === "string"
      ? [{ name: item.name, size: item.size, modifiedAt: item.modifiedAt, sourceHost: item.sourceHost }] : []) };
}

/** The inbox is the system folder UPVS names „Inbox“; without one, the first system folder. */
export const inboxOf = (folders: readonly FolderView[]): FolderView | null =>
  folders.find(folder => folder.system && folder.name.toLowerCase() === "inbox") ?? folders.find(folder => folder.system) ?? null;

const box = (id: string) => `/${encodeURIComponent(id)}`;

export const mailboxApi = (request: MailboxRequest) => ({
  load: async () => { const answer = await request("GET"); return { mailboxes: parseMailboxes(answer), productionAvailable: productionAvailable(answer) }; },
  add: async (input: NewMailbox) => { const answer = await request("POST", "", input); const added = isRecord(answer) ? parseMailbox(answer.account) : null; if (!added) throw new Error("Unexpected slovensko.sk answer"); return added; },
  remove: async (id: string) => { await request("DELETE", box(id)); },
  folders: async (id: string) => parseFolders(await request("GET", `${box(id)}/priecinky`)),
  messages: async (id: string, folder: number) => parseMessages(await request("GET", `${box(id)}/priecinky/${folder}/spravy?page=1&perPage=50`)),
  importMessage: async (id: string, message: number, workspaceId: string, spis: string) =>
    parseImport(await request("POST", `${box(id)}/spravy/${message}/import`, { workspaceId, spis })),
  downloads: async () => parseDownloads(await request("GET", "/stiahnute")),
  importDownload: async (name: string, workspaceId: string, spis: string) => parseImport(await request("POST", "/stiahnute/import", { workspaceId, spis, name })),
});

/** Static keys only: the i18n audit refuses keys built at run time. */
const ERROR_KEYS = {
  slovensko_sk_unauthorized: "lawoss.slovensko_sk.error_auth",
  slovensko_sk_forbidden: "lawoss.slovensko_sk.error_auth",
  slovensko_sk_gateway_unavailable: "lawoss.slovensko_sk.error_unavailable",
  slovensko_sk_timeout: "lawoss.slovensko_sk.error_unavailable",
  slovensko_sk_network: "lawoss.slovensko_sk.error_unavailable",
  slovensko_sk_rate_limited: "lawoss.slovensko_sk.error_unavailable",
  slovensko_sk_invalid_response: "lawoss.slovensko_sk.error_service",
  slovensko_sk_body_too_large: "lawoss.slovensko_sk.error_service",
  slovensko_sk_input: "lawoss.slovensko_sk.error_input",
  slovensko_sk_invalid_config: "lawoss.slovensko_sk.error_input",
  slovensko_sk_account_exists: "lawoss.slovensko_sk.error_exists",
  slovensko_sk_account_limit: "lawoss.slovensko_sk.error_limit",
  slovensko_sk_environment_unavailable: "lawoss.slovensko_sk.fix_only",
  slovensko_sk_matter_not_found: "lawoss.slovensko_sk.error_matter",
  slovensko_sk_matter_profile: "lawoss.slovensko_sk.error_matter",
  slovensko_sk_download_not_found: "lawoss.slovensko_sk.error_download_missing",
  slovensko_sk_download_refused: "lawoss.slovensko_sk.error_download_refused",
} as const;
export type MailboxErrorKey = (typeof ERROR_KEYS)[keyof typeof ERROR_KEYS] | "lawoss.slovensko_sk.error_generic";
const isKnownCode = (code: string): code is keyof typeof ERROR_KEYS => Object.hasOwn(ERROR_KEYS, code);
export const mailboxErrorKey = (error: unknown): MailboxErrorKey =>
  error instanceof LegalworkServerError && isKnownCode(error.code) ? ERROR_KEYS[error.code] : "lawoss.slovensko_sk.error_generic";
