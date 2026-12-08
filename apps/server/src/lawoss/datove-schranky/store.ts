/**
 * LAWOSS: pripojené datové schránky v šifrovanom trezore servera (`OAuthVault`, ako prihlásenia konektorov).
 * Heslo opúšťa tento modul len v uzávere klienta ISDS (`use`), nikdy ako hodnota.
 */
import { randomBytes } from "node:crypto";
import pkg from "../../../package.json" with { type: "json" };
import { ApiError } from "../../errors.js";
import { OAuthVault, oauthVaultPath, vaultLock } from "../../file-storage/oauth/vault.js";
import type { ServerConfig } from "../../types.js";
import { IsdsFailure, createIsdsClient, type IsdsClient, type IsdsClientOptions } from "./isds-runtime.js";
import {
  MAX_ACCOUNTS, environmentsFor, parseAccountId, publicAccount, vaultRecordSchema, type AddAccountInput, type CredentialState, type DataBoxAccount,
  type DataBoxAccountId, type DataBoxEnvironment, type StoredDataBoxAccount, type UpdateAccountInput,
} from "./model.js";

export type IsdsClientFactory = (credentials: Pick<IsdsClientOptions, "environment" | "username" | "password">) => IsdsClient;

const ENTRY = JSON.stringify(["datove-schranky", 1]);

export type DataBoxStore = {
  /** Where this build may sign in; the only gate in front of every ISDS client this store creates. */
  environments: readonly DataBoxEnvironment[];
  list(): Promise<DataBoxAccount[]>;
  get(id: DataBoxAccountId): Promise<DataBoxAccount>;
  add(input: AddAccountInput): Promise<DataBoxAccount>;
  update(id: DataBoxAccountId, patch: UpdateAccountInput): Promise<DataBoxAccount>;
  remove(id: DataBoxAccountId): Promise<void>;
  /** Runs ISDS work for one box. A refused or expired password is remembered so Settings can say so. */
  use<T>(id: DataBoxAccountId, work: (client: IsdsClient, account: DataBoxAccount) => Promise<T>): Promise<T>;
};

const missing = () => new ApiError(404, "data_box_account_not_found", "This data box is not connected.");

/** ISDS passwords expire after 90 days; a refused login near that age is most likely the expiry. */
const PASSWORD_EXPIRY_HINT_MS = 85 * 24 * 60 * 60 * 1000;

/** The failure as the lawyer should read it: a plain refusal of an old password says the password expired. */
function explained(error: unknown, account: StoredDataBoxAccount, at: Date): unknown {
  const old = at.getTime() - Date.parse(account.passwordSavedAt) > PASSWORD_EXPIRY_HINT_MS;
  return error instanceof IsdsFailure && error.detail.kind === "auth" && old
    ? new IsdsFailure({ kind: "password_expired", message: "The password is over 85 days old; ISDS passwords expire after 90 days." })
    : error;
}

function credentialStateOf(error: unknown): CredentialState | null {
  if (!(error instanceof IsdsFailure)) return null;
  if (error.detail.kind === "password_expired") return "password_expired";
  return error.detail.kind === "auth" ? "rejected" : null;
}

export function createDataBoxStore(
  config: ServerConfig,
  options: { clientFor?: IsdsClientFactory; now?: () => Date; environments?: readonly DataBoxEnvironment[] } = {},
): DataBoxStore {
  const environments = options.environments ?? environmentsFor(pkg.version);
  const factory = options.clientFor ?? createIsdsClient;
  const clientFor: IsdsClientFactory = (credentials) => {
    if (!environments.includes(credentials.environment)) {
      throw new ApiError(403, "data_box_environment_unavailable", "This build of the app signs in only to the ISDS test environment (czebox.cz).");
    }
    return factory(credentials);
  };
  const now = options.now ?? (() => new Date());
  const vault = new OAuthVault(oauthVaultPath(config));
  // The vault takes its own lock per write; this one covers the read-modify-write of the account list.
  const lockKey = `${vault.path}:datove-schranky`;

  const read = async (): Promise<StoredDataBoxAccount[]> => (await vault.getEntry(ENTRY, vaultRecordSchema))?.accounts ?? [];
  const write = async (accounts: StoredDataBoxAccount[]) => {
    await vault.setEntry(ENTRY, vaultRecordSchema, accounts.length ? { version: 1, accounts } : undefined);
  };
  const change = (id: DataBoxAccountId, next: (current: StoredDataBoxAccount) => StoredDataBoxAccount) => vaultLock(lockKey, async () => {
    const accounts = await read();
    const index = accounts.findIndex((account) => account.id === id);
    const current = accounts[index];
    if (!current) throw missing();
    const updated = next(current);
    if (updated === current) return publicAccount(current);
    await write(accounts.map((account, position) => position === index ? updated : account));
    return publicAccount(updated);
  });
  const stored = async (id: DataBoxAccountId) => {
    const account = (await read()).find((item) => item.id === id);
    if (!account) throw missing();
    return account;
  };
  /** Proves the credentials against ISDS and returns the box they open. */
  const verify = async (credentials: Pick<StoredDataBoxAccount, "environment" | "username" | "password">) => {
    const owner = await clientFor(credentials).ownerInfo();
    if (owner.id === null) throw new ApiError(502, "data_box_malformed_response", "The data box service did not say which box these credentials open.");
    return { ownDbId: owner.id, ownName: owner.name };
  };
  const newId = (): DataBoxAccountId => {
    const id = parseAccountId(`ds-${randomBytes(6).toString("hex")}`);
    if (id === null) throw new Error("Generated account id is invalid");
    return id;
  };

  return {
    environments,
    list: async () => (await read()).map(publicAccount),
    get: async (id) => publicAccount(await stored(id)),
    async add(input) {
      const owner = await verify(input);
      return vaultLock(lockKey, async () => {
        const accounts = await read();
        if (accounts.some((account) => account.environment === input.environment && account.ownDbId === owner.ownDbId && account.username === input.username)) {
          throw new ApiError(409, "data_box_account_exists", "This data box is already connected with this user name.");
        }
        if (accounts.length >= MAX_ACCOUNTS) throw new ApiError(409, "data_box_account_limit", `At most ${MAX_ACCOUNTS} data boxes can be connected.`);
        const account: StoredDataBoxAccount = {
          id: newId(), label: input.label, environment: input.environment, username: input.username, password: input.password, ...owner,
          allowSend: false, passwordSavedAt: now().toISOString(), passwordRevision: 0, credentialState: "ok",
        };
        await write([...accounts, account]);
        return publicAccount(account);
      });
    },
    async update(id, patch) {
      const password = patch.password;
      if (password !== undefined) {
        const current = await stored(id);
        const owner = await verify({ environment: current.environment, username: current.username, password });
        if (owner.ownDbId !== current.ownDbId) throw new ApiError(409, "data_box_account_mismatch", "This password opens a different data box.");
      }
      return change(id, (current) => ({
        ...current,
        ...(patch.label === undefined ? {} : { label: patch.label }),
        ...(patch.allowSend === undefined ? {} : { allowSend: patch.allowSend }),
        ...(password === undefined ? {} : { password, passwordSavedAt: now().toISOString(), passwordRevision: current.passwordRevision + 1, credentialState: "ok" as const }),
      }));
    },
    async remove(id) {
      await vaultLock(lockKey, async () => {
        const accounts = await read();
        if (!accounts.some((account) => account.id === id)) throw missing();
        await write(accounts.filter((account) => account.id !== id));
      });
    },
    async use(id, work) {
      const account = await stored(id);
      // Repeated logins with a refused password can lock the box in ISDS; Settings asks for the new one.
      if (account.credentialState === "password_expired") {
        throw new ApiError(422, "data_box_password_expired", "The data box password has expired. Change it in the ISDS portal, then save the new one in Settings › Integrations › Datové schránky; until then the app does not sign in to this box.");
      }
      if (account.credentialState === "rejected") {
        throw new ApiError(422, "data_box_credentials_rejected", "The data box refused the saved password. Save the current password in Settings › Integrations › Datové schránky; until then the app does not sign in to this box.");
      }
      const client = clientFor({ environment: account.environment, username: account.username, password: account.password });
      try {
        return await work(client, publicAccount(account));
      } catch (caught) {
        const error = explained(caught, account, now());
        const state = credentialStateOf(error);
        if (state !== null) {
          await change(id, (current) => current.passwordRevision === account.passwordRevision && current.credentialState === "ok"
            ? { ...current, credentialState: state } : current).catch(() => undefined);
        }
        throw error;
      }
    },
  };
}

/** Whether the engine should get the data box tools at all (legalwork-runtime-config.ts). Never throws. */
export async function hasDataBoxAccounts(config: ServerConfig): Promise<boolean> {
  return createDataBoxStore(config).list().then((accounts) => accounts.length > 0, () => false);
}
