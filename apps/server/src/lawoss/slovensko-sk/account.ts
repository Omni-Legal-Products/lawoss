/**
 * LAWOSS: pripojené schránky slovensko.sk. Kľúč na podpis API tokenu existuje len v `StoredMailboxAccount`
 * (šifrovaný trezor) a v klientovi brány. Verejná projekcia sa skladá vymenovaním polí, takže nové tajné pole
 * sa do odpovede samo nedostane.
 */
import { z } from "zod";
import { normalizeGatewayUrl } from "./client.js";
import { loadSigningKey, validateIdentity } from "./api-token.js";
import { SlovenskoSkFailure } from "./errors.js";

declare const accountIdBrand: unique symbol;
export type MailboxAccountId = string & { readonly [accountIdBrand]: true };
const ACCOUNT_ID = /^sk-[0-9a-f]{12}$/;
const isAccountId = (value: string): value is MailboxAccountId => ACCOUNT_ID.test(value);
export const parseAccountId = (value: string): MailboxAccountId | null => (isAccountId(value) ? value : null);

export const accountIdSchema = z.string().max(32).transform((value, context): MailboxAccountId => {
  const id = parseAccountId(value);
  if (id !== null) return id;
  context.addIssue({ code: "custom", message: "Invalid mailbox account id" });
  return z.NEVER;
});

/** `fix` is the UPVS test environment, `prod` the live one. The lawyer declares it; the gateway decides what it reaches. */
export const environmentSchema = z.enum(["fix", "prod"]);
export type MailboxEnvironment = z.infer<typeof environmentSchema>;

/** Alpha builds reach only UPVS FIX: alpha testers work with synthetic data (same rule as the ISDS czebox gate). */
export const environmentsFor = (version: string): readonly MailboxEnvironment[] => (/-alpha\./.test(version) ? ["fix"] : ["fix", "prod"]);

const gatewayUrlSchema = z.string().max(500).refine(value => {
  try { normalizeGatewayUrl(value); return true; } catch { return false; }
}, "Invalid gateway URL").transform(value => normalizeGatewayUrl(value).href);
const subjectSchema = z.string().max(256).refine(sub => { try { validateIdentity({ sub }); return true; } catch { return false; } }, "Invalid subject");
const oboSchema = z.uuid().optional();
const privateKeySchema = z.string().max(16 * 1024).refine(pem => {
  try { loadSigningKey(pem); return true; } catch (error) { if (error instanceof SlovenskoSkFailure) return false; throw error; }
}, "Invalid RSA private key");

export const credentialStateSchema = z.enum(["ok", "rejected"]);
export type CredentialState = z.infer<typeof credentialStateSchema>;

export const storedAccountSchema = z.strictObject({
  id: accountIdSchema,
  label: z.string().min(1).max(80),
  environment: environmentSchema,
  gatewayUrl: gatewayUrlSchema,
  sub: subjectSchema,
  obo: oboSchema,
  privateKeyPem: privateKeySchema,
  savedAt: z.iso.datetime(),
  credentialState: credentialStateSchema,
});
export type StoredMailboxAccount = z.output<typeof storedAccountSchema>;

export const MAX_ACCOUNTS = 10;
export const vaultRecordSchema = z.strictObject({ version: z.literal(1), accounts: z.array(storedAccountSchema).max(MAX_ACCOUNTS) });

export const addAccountSchema = z.strictObject({
  label: z.string().trim().min(1).max(80),
  environment: environmentSchema,
  gatewayUrl: gatewayUrlSchema,
  sub: subjectSchema,
  obo: oboSchema,
  privateKeyPem: privateKeySchema,
});
export type AddAccountInput = z.output<typeof addAccountSchema>;

export type MailboxAccount = Omit<StoredMailboxAccount, "privateKeyPem">;

export const publicAccount = (stored: StoredMailboxAccount): MailboxAccount => ({
  id: stored.id, label: stored.label, environment: stored.environment, gatewayUrl: stored.gatewayUrl, sub: stored.sub,
  ...(stored.obo ? { obo: stored.obo } : {}), savedAt: stored.savedAt, credentialState: stored.credentialState,
});
