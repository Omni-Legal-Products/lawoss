/**
 * LAWOSS: datové schránky (ISDS) v Nastaveniach › Integrácie – stav a volania servera bez Reactu.
 * Server heslo nikdy nevracia; tu sa odpoveď ešte raz zúži na polia, ktoré panel ukazuje.
 */
import { LegalworkServerError } from "@/app/lib/legalwork-server";

export type DataBoxCredentialState = "ok" | "password_expired" | "rejected";
export type DataBoxView = {
  id: string; label: string; environment: "production" | "test"; username: string; ownDbId: string; ownName: string | null;
  allowSend: boolean; passwordSavedAt: string; credentialState: DataBoxCredentialState;
};

export type DataBoxRequest = (method: "GET" | "POST" | "PATCH" | "DELETE", suffix?: string, body?: unknown) => Promise<unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isState = (value: unknown): value is DataBoxCredentialState => value === "ok" || value === "password_expired" || value === "rejected";

function parseBox(value: unknown): DataBoxView | null {
  if (!isRecord(value)) return null;
  const { id, label, environment, username, ownDbId, ownName, allowSend, passwordSavedAt, credentialState } = value;
  if (typeof id !== "string" || typeof label !== "string" || (environment !== "production" && environment !== "test") || typeof username !== "string"
    || typeof ownDbId !== "string" || (ownName !== null && typeof ownName !== "string") || typeof allowSend !== "boolean"
    || typeof passwordSavedAt !== "string" || !isState(credentialState)) return null;
  return { id, label, environment, username, ownDbId, ownName, allowSend, passwordSavedAt, credentialState };
}

export function parseBoxes(value: unknown): DataBoxView[] {
  const accounts = isRecord(value) && Array.isArray(value.accounts) ? value.accounts : null;
  if (!accounts) throw new Error("Unexpected data box list");
  return accounts.flatMap((account) => { const box = parseBox(account); return box ? [box] : []; });
}

function parseOne(value: unknown): DataBoxView {
  const box = isRecord(value) ? parseBox(value.account) : null;
  if (!box) throw new Error("Unexpected data box answer");
  return box;
}

export type NewDataBox = { label: string; environment: "production" | "test"; username: string; password: string };

/** Whether this build may connect a production box; anything but an explicit yes from the server means no (alpha builds). */
export function productionAvailable(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value.environments) && value.environments.includes("production");
}

export const dataBoxApi = (request: DataBoxRequest) => ({
  load: async () => { const answer = await request("GET"); return { boxes: parseBoxes(answer), productionAvailable: productionAvailable(answer) }; },
  list: async () => parseBoxes(await request("GET")),
  add: async (input: NewDataBox) => parseOne(await request("POST", "", input)),
  update: async (id: string, patch: { allowSend?: boolean; password?: string }) => parseOne(await request("PATCH", `/${encodeURIComponent(id)}`, patch)),
  remove: async (id: string) => { await request("DELETE", `/${encodeURIComponent(id)}`); },
});

/** Static keys only: the i18n audit refuses keys built at run time. */
const ERROR_KEYS = {
  data_box_auth: "lawoss.datove_schranky.error_auth",
  data_box_password_expired: "lawoss.datove_schranky.error_password_expired",
  data_box_network: "lawoss.datove_schranky.error_network",
  data_box_account_exists: "lawoss.datove_schranky.error_exists",
  data_box_account_mismatch: "lawoss.datove_schranky.error_mismatch",
  data_box_account_limit: "lawoss.datove_schranky.error_limit",
  data_box_environment_unavailable: "lawoss.datove_schranky.test_only",
  data_box_http: "lawoss.datove_schranky.error_service",
  data_box_isds: "lawoss.datove_schranky.error_service",
  data_box_malformed_response: "lawoss.datove_schranky.error_service",
} as const;
export type DataBoxErrorKey = (typeof ERROR_KEYS)[keyof typeof ERROR_KEYS] | "lawoss.datove_schranky.error_generic";

const isKnownCode = (code: string): code is keyof typeof ERROR_KEYS => Object.hasOwn(ERROR_KEYS, code);

export function dataBoxErrorKey(error: unknown): DataBoxErrorKey {
  return error instanceof LegalworkServerError && isKnownCode(error.code) ? ERROR_KEYS[error.code] : "lawoss.datove_schranky.error_generic";
}

export const STATE_KEYS = {
  ok: "lawoss.datove_schranky.state_ok",
  password_expired: "lawoss.datove_schranky.state_password_expired",
  rejected: "lawoss.datove_schranky.state_rejected",
} as const satisfies Record<DataBoxCredentialState, string>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** ISDS passwords last 90 days; the reminder starts two weeks before, counted from when the password was saved here. */
export const PASSWORD_AGE_WARNING_DAYS = 76;

export function passwordAgeDays(box: Pick<DataBoxView, "passwordSavedAt">, now: Date): number | null {
  const saved = Date.parse(box.passwordSavedAt);
  return Number.isNaN(saved) ? null : Math.max(0, Math.floor((now.getTime() - saved) / DAY_MS));
}

export type PasswordHint =
  | { key: "lawoss.datove_schranky.password_expired_hint" }
  | { key: "lawoss.datove_schranky.password_rejected_hint" }
  | { key: "lawoss.datove_schranky.password_age_hint"; days: number }
  | null;

export function passwordHint(box: DataBoxView, now: Date): PasswordHint {
  if (box.credentialState === "password_expired") return { key: "lawoss.datove_schranky.password_expired_hint" };
  if (box.credentialState === "rejected") return { key: "lawoss.datove_schranky.password_rejected_hint" };
  const days = passwordAgeDays(box, now);
  return days !== null && days >= PASSWORD_AGE_WARNING_DAYS ? { key: "lawoss.datove_schranky.password_age_hint", days } : null;
}
