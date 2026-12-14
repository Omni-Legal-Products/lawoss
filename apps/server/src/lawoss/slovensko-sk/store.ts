/**
 * LAWOSS: schránky slovensko.sk v šifrovanom trezore servera (`OAuthVault`, ako prihlásenia konektorov).
 * Kľúč opúšťa tento modul len v klientovi brány (`use`), nikdy ako hodnota.
 */
import { randomBytes } from "node:crypto";
import pkg from "../../../package.json" with { type: "json" };
import { ApiError } from "../../errors.js";
import { OAuthVault, oauthVaultPath, vaultLock } from "../../file-storage/oauth/vault.js";
import type { ServerConfig } from "../../types.js";
import {
  MAX_ACCOUNTS, environmentsFor, parseAccountId, publicAccount, vaultRecordSchema,
  type AddAccountInput, type MailboxAccount, type MailboxAccountId, type MailboxEnvironment, type StoredMailboxAccount,
} from "./account.js";
import { createSlovenskoSkClient, type SlovenskoSkClient, type SlovenskoSkClientConfig } from "./client.js";
import { SlovenskoSkFailure } from "./errors.js";

export type ClientFactory = (config: SlovenskoSkClientConfig) => SlovenskoSkClient;

const ENTRY = JSON.stringify(["slovensko-sk", 1]);
const missing = (): never => { throw new ApiError(404, "slovensko_sk_account_not_found", "This slovensko.sk mailbox is not connected."); };

export type MailboxStore = {
  environments: readonly MailboxEnvironment[];
  list(): Promise<MailboxAccount[]>;
  get(id: MailboxAccountId): Promise<MailboxAccount>;
  add(input: AddAccountInput): Promise<MailboxAccount>;
  remove(id: MailboxAccountId): Promise<void>;
  /** Runs gateway work for one mailbox. A refused key is remembered so Settings can say so. */
  use<T>(id: MailboxAccountId, work: (client: SlovenskoSkClient, account: MailboxAccount) => Promise<T>): Promise<T>;
};

export function createMailboxStore(
  config: Pick<ServerConfig, "configPath">,
  options: { clientFor?: ClientFactory; now?: () => Date; environments?: readonly MailboxEnvironment[] } = {},
): MailboxStore {
  const environments = options.environments ?? environmentsFor(pkg.version);
  const factory = options.clientFor ?? createSlovenskoSkClient;
  const now = options.now ?? (() => new Date());
  const vault = new OAuthVault(oauthVaultPath(config));
  const lockKey = `${vault.path}:slovensko-sk`;

  const clientFor = (account: Pick<StoredMailboxAccount, "environment" | "gatewayUrl" | "sub" | "obo" | "privateKeyPem">) => {
    if (!environments.includes(account.environment)) {
      throw new ApiError(403, "slovensko_sk_environment_unavailable", "This build of the app connects only to the slovensko.sk test environment (UPVS FIX).");
    }
    return factory({
      baseUrl: account.gatewayUrl, privateKeyPem: account.privateKeyPem,
      identity: { sub: account.sub, ...(account.obo ? { obo: account.obo } : {}) },
    });
  };
  const read = async (): Promise<StoredMailboxAccount[]> => (await vault.getEntry(ENTRY, vaultRecordSchema))?.accounts ?? [];
  const write = (accounts: StoredMailboxAccount[]) => vault.setEntry(ENTRY, vaultRecordSchema, accounts.length ? { version: 1, accounts } : undefined);
  const stored = async (id: MailboxAccountId) => (await read()).find(account => account.id === id) ?? missing();
  const setState = (id: MailboxAccountId, credentialState: StoredMailboxAccount["credentialState"]) => vaultLock(lockKey, async () => {
    const accounts = await read();
    if (!accounts.some(account => account.id === id && account.credentialState !== credentialState)) return;
    await write(accounts.map(account => (account.id === id ? { ...account, credentialState } : account)));
  });
  const newId = (): MailboxAccountId => parseAccountId(`sk-${randomBytes(6).toString("hex")}`) ?? missing();

  return {
    environments,
    list: async () => (await read()).map(publicAccount),
    get: async id => publicAccount(await stored(id)),
    async add(input) {
      // The gateway must accept the key before it is saved: a folder list is the cheapest read-only proof.
      await clientFor(input).listFolders();
      return vaultLock(lockKey, async () => {
        const accounts = await read();
        if (accounts.some(account => account.gatewayUrl === input.gatewayUrl && account.sub === input.sub && account.obo === input.obo)) {
          throw new ApiError(409, "slovensko_sk_account_exists", "This mailbox is already connected through this gateway.");
        }
        if (accounts.length >= MAX_ACCOUNTS) throw new ApiError(409, "slovensko_sk_account_limit", `At most ${MAX_ACCOUNTS} mailboxes can be connected.`);
        const account: StoredMailboxAccount = { id: newId(), ...input, savedAt: now().toISOString(), credentialState: "ok" };
        await write([...accounts, account]);
        return publicAccount(account);
      });
    },
    remove: id => vaultLock(lockKey, async () => {
      const accounts = await read();
      if (!accounts.some(account => account.id === id)) throw missing();
      await write(accounts.filter(account => account.id !== id));
    }),
    async use(id, work) {
      const account = await stored(id);
      try {
        const result = await work(clientFor(account), publicAccount(account));
        if (account.credentialState !== "ok") await setState(id, "ok");
        return result;
      } catch (error) {
        if (error instanceof SlovenskoSkFailure && (error.code === "unauthorized" || error.code === "forbidden")) await setState(id, "rejected");
        throw error;
      }
    },
  };
}
