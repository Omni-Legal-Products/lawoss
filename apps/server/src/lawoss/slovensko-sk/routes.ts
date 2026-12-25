/**
 * LAWOSS: schránka slovensko.sk v appke, fáza 1 len na čítanie (lawoss #722). Všetky trasy volá len hostiteľ appky
 * (host token): advokát pripojí schránku v Nastaveniach, prezerá správy a vlastným klikom ich importuje do spisu.
 * Presun, mazanie, autorizácia doručenky ani podanie tu nie sú. Prílohy stiahnuté v Safari ukladá `./downloads.ts` (#729).
 */
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { addRoute, type RequestContext, type Route } from "../../routes/registry.js";
import type { ServerConfig, WorkspaceInfo } from "../../types.js";
import { createConcurrencyLimiter } from "../concurrency-limiter.js";
import { accountIdSchema, addAccountSchema } from "./account.js";
import { SlovenskoSkFailure } from "./errors.js";
import { importDownloadedFile } from "./file-import.js";
import { defaultDownloadsFolder, importDownload, listMailboxDownloads, type WhereFromsReader } from "./downloads.js";
import { importMessage } from "./import.js";
import { decodeObject, type EdeskMessage } from "./model.js";
import { createMailboxStore, type MailboxStore } from "./store.js";

const STATUS: Readonly<Record<SlovenskoSkFailure["code"], number>> = {
  invalid_config: 400, unauthorized: 502, forbidden: 502, not_found: 404, rate_limited: 429, gateway_unavailable: 503,
  timeout: 504, network: 502, cancelled: 499, body_too_large: 502, invalid_response: 502,
};

/** Gateway failures keep their closed code; nothing from the gateway's response reaches the client. */
export const asApiError = (error: unknown): unknown =>
  error instanceof SlovenskoSkFailure ? new ApiError(STATUS[error.code], `slovensko_sk_${error.code}`, error.message) : error;

const positiveInt = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const listQuerySchema = z.strictObject({ page: z.coerce.number().int().min(1).max(1_000_000).default(1), perPage: z.coerce.number().int().min(10).max(200).default(50) });
const importBodySchema = z.strictObject({ workspaceId: z.string().min(1).max(200), spis: z.string().max(1000).default("") });
const downloadBodySchema = importBodySchema.extend({ path: z.string().min(1).max(4096), sha256: z.string().regex(/^[0-9a-f]{64}$/), host: z.string().min(1).max(253) });
const downloadImportSchema = importBodySchema.extend({ name: z.string().min(1).max(255) });

/** What the lawyer sees before importing: metadata and hashes, never the decoded bytes. */
const messageSummary = (message: EdeskMessage) => ({
  id: message.id, subject: message.subject, deliveredAt: message.deliveredAt, sender: message.senderUri, recipient: message.recipientUri,
  type: message.type, messageClass: message.messageClass, parseError: message.parseError,
  deliveryNotification: message.deliveryNotification,
  objects: message.objects.map(object => {
    const { bytes, sha256 } = decodeObject(object);
    return { name: object.name, objectClass: object.objectClass, mimeType: object.mimeType, signed: object.signed, size: bytes.byteLength, sha256 };
  }),
});

export function registerSlovenskoSkRoutes(options: {
  routes: Route[]; config: ServerConfig;
  jsonResponse: (data: unknown, status?: number) => Response;
  readJsonBodyLimited: (request: Request, maxBytes: number) => Promise<Record<string, unknown>>;
  ensureWritable: (config: ServerConfig) => void;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  /** Test injection only; never sourced from HTTP or configuration. */
  store?: MailboxStore;
  /** Test injection only: the downloads folder (null: not supported here) and its origin reader. */
  downloads?: { folder: string | null; readWhereFroms?: WhereFromsReader };
}): void {
  const { routes, config, jsonResponse } = options;
  const store = options.store ?? createMailboxStore(config);
  // A message with attachments is decoded whole; a second one waits instead of doubling that (RAM budget).
  const oneAtATime = createConcurrencyLimiter(1);
  const parsed = <Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> => {
    const result = schema.safeParse(value);
    if (!result.success) throw new ApiError(400, "slovensko_sk_input", "The slovensko.sk request is not valid.", { fields: result.error.issues.map(issue => issue.path.join(".")) });
    return result.data;
  };
  const route = (method: string, path: string, handler: (ctx: RequestContext) => Promise<Response>) =>
    addRoute(routes, method, path, "host-token", async ctx => {
      try { return await handler(ctx); } catch (error) { throw asApiError(error); }
    });
  const box = (ctx: RequestContext) => parsed(accountIdSchema, ctx.params.box);
  const message = (ctx: RequestContext) => parsed(positiveInt, ctx.params.message);

  const base = "/lawoss/slovensko-sk";
  // Files the lawyer downloaded from slovensko.sk in Safari (lawoss #729); no gateway or mailbox account needed.
  const downloads = options.downloads ?? { folder: defaultDownloadsFolder() };
  route("GET", `${base}/stiahnute`, async () => jsonResponse(downloads.folder === null
    ? { supported: false, downloads: [] }
    : { supported: true, downloads: await listMailboxDownloads({ folder: downloads.folder, readWhereFroms: downloads.readWhereFroms }) }));
  route("POST", `${base}/stiahnute/import`, async ctx => {
    options.ensureWritable(config);
    if (downloads.folder === null) throw new ApiError(404, "slovensko_sk_download_not_found", "Downloads are not supported on this system.");
    const folder = downloads.folder;
    const input = parsed(downloadImportSchema, await options.readJsonBodyLimited(ctx.request, 8 * 1024));
    const workspace = await options.resolveWorkspace(config, input.workspaceId);
    return jsonResponse(await oneAtATime(() =>
      importDownload({ folder, name: input.name, root: workspace.path, matter: input.spis, readWhereFroms: downloads.readWhereFroms })));
  });
  route("GET", base, async () => jsonResponse({ accounts: await store.list(), environments: store.environments }));
  route("POST", base, async ctx => {
    options.ensureWritable(config);
    return jsonResponse({ account: await store.add(parsed(addAccountSchema, await options.readJsonBodyLimited(ctx.request, 32 * 1024))) }, 201);
  });
  route("DELETE", `${base}/:box`, async ctx => {
    options.ensureWritable(config);
    await store.remove(box(ctx));
    return jsonResponse({ removed: true });
  });
  // Súbor, ktorý advokát sám stiahol v Chrome; hostiteľ appky ho posiela až po natívnom potvrdení (lawoss #727).
  route("POST", `${base}/stiahnuty-subor`, async ctx => {
    options.ensureWritable(config);
    const input = parsed(downloadBodySchema, await options.readJsonBodyLimited(ctx.request, 16 * 1024));
    const workspace = await options.resolveWorkspace(config, input.workspaceId);
    return jsonResponse(await oneAtATime(() => importDownloadedFile({ root: workspace.path, matter: input.spis, path: input.path, sha256: input.sha256, host: input.host })), 201);
  });
  route("GET", `${base}/:box/priecinky`, async ctx =>
    jsonResponse({ folders: await store.use(box(ctx), client => client.listFolders(ctx.request.signal)) }));
  route("GET", `${base}/:box/priecinky/:folder/spravy`, async ctx => {
    const folder = parsed(positiveInt, ctx.params.folder);
    const query = parsed(listQuerySchema, Object.fromEntries(ctx.url.searchParams));
    const messages = await store.use(box(ctx), client => client.listMessages(folder, { ...query, signal: ctx.request.signal }));
    return jsonResponse({ messages, page: query.page, nextPage: messages.length === query.perPage ? query.page + 1 : null });
  });
  route("GET", `${base}/:box/spravy/:message`, async ctx => {
    const id = message(ctx);
    return jsonResponse({ message: await oneAtATime(() => store.use(box(ctx), async client => messageSummary(await client.getMessage(id, ctx.request.signal)))) });
  });
  route("POST", `${base}/:box/spravy/:message/import`, async ctx => {
    options.ensureWritable(config);
    const id = box(ctx), messageId = message(ctx);
    const input = parsed(importBodySchema, await options.readJsonBodyLimited(ctx.request, 8 * 1024));
    const workspace = await options.resolveWorkspace(config, input.workspaceId);
    return jsonResponse(await oneAtATime(() => store.use(id, (client, account) =>
      importMessage({ client, account, root: workspace.path, matter: input.spis, messageId, signal: ctx.request.signal }))));
  });
}
