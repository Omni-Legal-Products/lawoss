/**
 * LAWOSS: hostiteľ appky spravuje schránky a začína odoslanie. Nástroje agenta môžu v rámci klienta
 * čítať, hľadať a importovať správy. Pred odoslaním právnik potvrdzuje prihlásenie a následne konkrétnu správu.
 */
import { join } from "node:path";
import { z } from "zod";
import type { ApprovalService } from "../../approvals.js";
import { ApiError } from "../../errors.js";
import { addRoute, type RequestContext, type Route } from "../../routes/registry.js";
import type { ServerConfig, TokenScope, WorkspaceInfo } from "../../types.js";
import { createConcurrencyLimiter } from "../concurrency-limiter.js";
import { createHostDecisionPort, type HostDecisionPort } from "../host-decision.js";
import { asApiError } from "./errors.js";
import { createDataBoxCache, type DataBoxCache } from "./cache.js";
import { createPublicDirectory, type PublicDataBoxDirectory } from "./directory.js";
import { importMessage } from "./import.js";
import { createMailbox } from "./mailbox.js";
import { matterFolder, plain, resolveMatter, shownPath, writeCreateOnly } from "./matter.js";
import { confirmSignIn } from "./sign-in.js";
import { attachmentFormat, parseDataBoxId, parseZfo, safeAttachmentName, type DataBoxInfo, type MessageEnvelope } from "./isds-runtime.js";
import {
  accountIdSchema, addAccountSchema, agentAccount, attachmentIndexSchema, cacheQuerySchema, contactsQuerySchema, DIRECTION, directoryQuerySchema,
  directionQuerySchema, draftIdSchema, draftListQuerySchema, findQuerySchema, importBodySchema, listMessagesQuerySchema, mailboxImportBodySchema,
  mailboxStateBodySchema, messageIdSchema, saveDraftBodySchema, sendBodySchema, syncBodySchema, updateAccountSchema, type DataBoxAccount,
} from "./model.js";
import { sendDataMessage, sendResponse } from "./send.js";
import { createDataBoxStore, type DataBoxStore, type IsdsClientFactory } from "./store.js";

const MAX_FOUND = 50;
const ZFO_TYPE = "application/vnd.software602.filler.form-xml-zip";

/** A file for the lawyer to open or save; the name came from the sender, so it is only ever an attachment name. */
function download(bytes: Uint8Array, name: string, type: string | null): Response {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // A stream over the same bytes: no copy of an attachment that can be tens of megabytes.
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });
  return new Response(body, { status: 200, headers: {
    "Content-Type": type && /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream",
    "Content-Length": String(bytes.byteLength),
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  } });
}

function messageRow(envelope: MessageEnvelope) {
  return {
    id: envelope.id, annotation: envelope.annotation, sender: envelope.senderName, senderBoxId: envelope.senderBoxId,
    recipient: envelope.recipientName, recipientBoxId: envelope.recipientBoxId, deliveryTime: envelope.deliveryTime,
    acceptanceTime: envelope.acceptanceTime, status: envelope.statusText,
  };
}

function boxRow(box: DataBoxInfo) {
  return { id: box.id, name: box.name, ic: box.ic, type: box.type, address: box.address, publicAuthority: box.effectiveOvm };
}

export function registerDataBoxRoutes(options: {
  routes: Route[]; config: ServerConfig; approvals: ApprovalService;
  jsonResponse: (data: unknown, status?: number) => Response;
  readJsonBodyLimited: (request: Request, maxBytes: number) => Promise<Record<string, unknown>>;
  ensureWritable: (config: ServerConfig) => void;
  requireClientScope: (ctx: RequestContext, scope: TokenScope) => void;
  resolveWorkspace: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  /** Test injection only; never sourced from HTTP or configuration. */
  host?: HostDecisionPort; clientFor?: IsdsClientFactory; store?: DataBoxStore; cache?: DataBoxCache; directory?: PublicDataBoxDirectory; wait?: (ms: number) => Promise<void>; now?: () => number;
}): void {
  const { routes, config, jsonResponse } = options;
  const store = options.store ?? createDataBoxStore(config, { ...(options.clientFor ? { clientFor: options.clientFor } : {}) });
  const host = options.host ?? createHostDecisionPort(options.approvals, config);
  // One message is tens of megabytes while it is decoded; a second download waits instead of doubling that (RAM budget).
  const oneAtATime = createConcurrencyLimiter(1);
  // A send holds its attachments and waits for the lawyer, possibly for minutes; a second one is refused, not queued.
  let sending = false;
  const sendAlone = async <T>(work: () => Promise<T>): Promise<T> => {
    if (sending) throw new ApiError(409, "data_box_send_busy", "Another data message is being sent from this app. Wait until it is finished, then try again.");
    sending = true;
    try { return await work(); } finally { sending = false; }
  };

  /** The request's own input; only its failure is the caller's invalid input. */
  const parsed = <Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> => {
    const result = schema.safeParse(value);
    if (!result.success) throw new ApiError(400, "data_box_input", "The data box request is not valid.", { fields: result.error.issues.map((issue) => issue.path.join(".")) });
    return result.data;
  };
  /** Handlers speak ISDS only through here, so its failures get one shape. A schema failure past `parsed` is ours. */
  const route = (method: string, path: string, auth: "client" | "host-token", handler: (ctx: RequestContext) => Promise<Response>) =>
    addRoute(routes, method, path, auth, async (ctx) => {
      try { return await handler(ctx); }
      catch (error) {
        if (error instanceof z.ZodError) throw new ApiError(500, "data_box_internal", "The app could not process its data box records.");
        throw asApiError(error);
      }
    });
  const body = (ctx: RequestContext) => options.readJsonBodyLimited(ctx.request, 64 * 1024);
  const query = (ctx: RequestContext) => Object.fromEntries(ctx.url.searchParams);
  const workspaceOf = (ctx: RequestContext) => {
    options.requireClientScope(ctx, "collaborator");
    return options.resolveWorkspace(config, ctx.params.id ?? "");
  };
  const box = (ctx: RequestContext) => parsed(accountIdSchema, ctx.params.box);

  const cache = options.cache ?? createDataBoxCache(config, { ...(options.now ? { now: options.now } : {}) });
  const directory = options.directory ?? createPublicDirectory(config, { ...(options.now ? { now: options.now } : {}) });
  const mailbox = createMailbox({ store, host, cache, ...(options.now ? { now: options.now } : {}) });
  const signIn = (ctx: RequestContext, workspace: WorkspaceInfo, account: DataBoxAccount, purpose: string) =>
    confirmSignIn({ host, workspaceId: workspace.id, account, currentAccount: () => store.get(account.id), purpose, signal: ctx.request.signal });

  const settings = "/lawoss/datove-schranky";
  route("GET", settings, "host-token", async () => jsonResponse({ accounts: await store.list(), environments: store.environments }));
  route("GET", `${settings}/rejstrik`, "host-token", async (ctx) => {
    const input = parsed(directoryQuerySchema, query(ctx));
    return jsonResponse(await directory.search(input.q, input.limit));
  });
  route("GET", `${settings}/koncepty`, "host-token", async (ctx) => {
    const input = parsed(draftListQuerySchema, query(ctx));
    return jsonResponse({
      drafts: await cache.listDrafts({
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.spis !== undefined ? { matterPath: input.spis } : {}),
      }),
    });
  });
  route("POST", `${settings}/koncepty`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    return jsonResponse({ draft: await cache.upsertDraft(parsed(saveDraftBodySchema, await body(ctx))) });
  });
  route("DELETE", `${settings}/koncepty/:draft`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    const id = parsed(draftIdSchema, ctx.params.draft);
    return jsonResponse({ deleted: await cache.deleteDraft(id) });
  });
  route("POST", settings, "host-token", async (ctx) => {
    options.ensureWritable(config);
    return jsonResponse({ account: await store.add(parsed(addAccountSchema, await body(ctx))) }, 201);
  });
  route("PATCH", `${settings}/:box`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    return jsonResponse({ account: await store.update(box(ctx), parsed(updateAccountSchema, await body(ctx))) });
  });
  route("DELETE", `${settings}/:box`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    const id = box(ctx);
    mailbox.close(id);
    await store.remove(id);
    await cache.wipeAccount(id);
    return jsonResponse({ removed: true });
  });
  route("GET", `${settings}/:box/kontakty`, "host-token", async (ctx) => {
    const id = box(ctx);
    await store.get(id);
    const input = parsed(contactsQuerySchema, query(ctx));
    return jsonResponse({ contacts: await cache.searchContacts(id, input.q, input.limit) });
  });

  // Pošta advokáta v appke: jeden natívny súhlas otvorí schránku na 15 minút (mailbox.ts).
  const posta = `${settings}/:box/posta`;
  const message = (ctx: RequestContext) => parsed(messageIdSchema, ctx.params.message);
  const direction = (ctx: RequestContext) => DIRECTION[parsed(directionQuerySchema, query(ctx)).smer];
  route("GET", posta, "host-token", async (ctx) => jsonResponse(mailbox.status(box(ctx))));
  route("POST", posta, "host-token", async (ctx) => jsonResponse(await mailbox.open(await store.get(box(ctx)), ctx.request.signal)));
  route("DELETE", posta, "host-token", async (ctx) => { mailbox.close(box(ctx)); return jsonResponse({ openUntil: null }); });
  route("GET", `${posta}/cache`, "host-token", async (ctx) => {
    const id = box(ctx), input = parsed(cacheQuerySchema, query(ctx));
    await store.get(id);
    const result = await mailbox.listCached(id, {
      direction: DIRECTION[input.smer],
      ...(input.dny === undefined ? {} : { periodDays: input.dny }),
      ...(input.q === undefined ? {} : { q: input.q }),
      ...(input.neprectene ? { unreadOnly: true } : {}),
      ...(input.vyrizeni ? { process: input.vyrizeni } : {}),
      ...(input.nezarazene ? { unimportedOnly: true } : {}),
      offset: input.offset,
      limit: input.limit,
    });
    return jsonResponse({ ...result, openUntil: mailbox.status(id).openUntil });
  });
  route("POST", `${posta}/sync`, "host-token", async (ctx) => {
    const id = box(ctx), input = parsed(syncBodySchema, await body(ctx));
    await store.get(id);
    return jsonResponse(await mailbox.sync(id, { direction: DIRECTION[input.smer], days: input.dny }));
  });
  route("DELETE", `${posta}/cache`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    const id = box(ctx);
    await store.get(id);
    await cache.wipeAccount(id);
    return jsonResponse({ cleared: true });
  });
  route("GET", `${posta}/zpravy`, "host-token", async (ctx) => {
    const id = box(ctx), input = parsed(listMessagesQuerySchema, query(ctx));
    const page = await mailbox.list(id, {
      direction: DIRECTION[input.smer], offset: input.offset, limit: input.limit,
      ...(input.od ? { from: input.od } : {}), ...(input.do ? { to: input.do } : {}),
    });
    const account = await store.get(id);
    const known = page.messages.flatMap((item) => item.id ? [item.id] : []);
    const local = await cache.getLocalStates(id, account.ownDbId, known);
    return jsonResponse({
      messages: page.messages.map((item) => ({ ...item, local: item.id ? local[item.id] : null })),
      nextOffset: page.nextOffset, openUntil: mailbox.status(id).openUntil,
    });
  });
  route("GET", `${posta}/zpravy/:message`, "host-token", async (ctx) => {
    const id = box(ctx), dmId = message(ctx);
    const detail = await mailbox.detail(id, direction(ctx), dmId);
    const account = await store.get(id);
    return jsonResponse({ ...detail, local: (await cache.getLocalStates(id, account.ownDbId, [dmId]))[dmId] });
  });
  route("GET", `${posta}/zpravy/:message/prilohy/:index`, "host-token", async (ctx) => {
    const file = await mailbox.attachment(box(ctx), direction(ctx), message(ctx), parsed(attachmentIndexSchema, ctx.params.index));
    return download(file.bytes, file.name, file.mimeType);
  });
  route("GET", `${posta}/zpravy/:message/zfo`, "host-token", async (ctx) => {
    const dir = direction(ctx), dmId = message(ctx);
    return download(await mailbox.signedMessage(box(ctx), dir, dmId), `${dir === "received" ? "DDZ" : "ODZ"}_${dmId}.zfo`, ZFO_TYPE);
  });
  route("GET", `${posta}/zpravy/:message/dorucenka`, "host-token", async (ctx) => {
    const dmId = message(ctx);
    return download(await mailbox.deliveryInfo(box(ctx), direction(ctx), dmId), `DOD_${dmId}.zfo`, ZFO_TYPE);
  });
  route("GET", `${posta}/zpravy/:message/dorucenka.pdf`, "host-token", async (ctx) => {
    const dmId = message(ctx);
    return download(await mailbox.deliveryPdf(box(ctx), direction(ctx), dmId), `DOD_${dmId}.pdf`, "application/pdf");
  });
  route("PATCH", `${posta}/zpravy/:message/stav`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    const id = box(ctx), dmId = message(ctx), change = parsed(mailboxStateBodySchema, await body(ctx));
    const account = await store.get(id);
    return jsonResponse({ local: await cache.setLocalState(id, account.ownDbId, dmId, {
      ...(change.precteno === undefined ? {} : { read: change.precteno }), ...(change.vyrizeni === undefined ? {} : { process: change.vyrizeni }),
    }) });
  });
  route("POST", `${posta}/zpravy/:message/import`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    const id = box(ctx), dmId = message(ctx), input = parsed(mailboxImportBodySchema, await body(ctx));
    const dir = DIRECTION[input.smer];
    const prefetched = await mailbox.getCachedBytes(id, dir, dmId);
    if (!prefetched) mailbox.requireOpen(id);
    const workspace = await options.resolveWorkspace(config, input.workspaceId);
    const outcome = await oneAtATime(async () => {
      if (prefetched) {
        const account = await store.get(id);
        return importMessage({
          account, root: workspace.path, matter: input.spis, messageId: dmId, direction: dir,
          confirmSignIn: async () => undefined, prefetched,
        });
      }
      return store.use(id, (client, account) => importMessage({
        client, account, root: workspace.path, matter: input.spis, messageId: dmId, direction: dir,
        // The open mailbox session is the lawyer's consent to sign in; the import itself is their explicit action.
        confirmSignIn: async () => mailbox.requireOpen(id),
      }));
    });
    await cache.markImported(id, dir, dmId, { workspaceId: input.workspaceId, matterPath: input.spis, inputId: outcome.inputId }).catch(() => undefined);
    return jsonResponse(outcome);
  });
  route("POST", `${posta}/zpravy/:message/preposlat-priprava`, "host-token", async (ctx) => {
    options.ensureWritable(config);
    const id = box(ctx), dmId = message(ctx), input = parsed(mailboxImportBodySchema, await body(ctx));
    const dir = DIRECTION[input.smer];
    const zfo = await mailbox.signedMessage(id, dir, dmId);
    const parsedMsg = parseZfo(zfo);
    const workspace = await options.resolveWorkspace(config, input.workspaceId);
    const matter = await resolveMatter(workspace.path, input.spis);
    const subfolder = `Preposlani_${dmId}`;
    const targetDir = await matterFolder(workspace.path, matter, join(matter.correspondence, subfolder));
    const files: { path: string; size: number }[] = [];
    const skipped: string[] = [];
    const usedNames = new Set<string>();
    for (const file of parsedMsg.files) {
      const base = safeAttachmentName(file.name);
      if (file.bytes.byteLength === 0 || !attachmentFormat(base)) {
        skipped.push(file.originalName || file.name);
        continue;
      }
      let name = base;
      let n = 2;
      while (usedNames.has(name.toLowerCase())) {
        const dot = base.lastIndexOf(".");
        name = dot > 0 ? `${base.slice(0, dot)}_${n}${base.slice(dot)}` : `${base}_${n}`;
        n += 1;
      }
      usedNames.add(name.toLowerCase());
      await writeCreateOnly(join(targetDir, name), file.bytes);
      files.push({ path: shownPath(matter, matter.correspondence, subfolder, name), size: file.bytes.byteLength });
    }
    return jsonResponse({ files, skipped, unreadableFiles: parsedMsg.unreadableFiles });
  });

  const scoped = "/workspace/:id/datove-schranky";
  route("GET", scoped, "client", async (ctx) => {
    await workspaceOf(ctx);
    return jsonResponse({ accounts: (await store.list()).map(agentAccount) });
  });
  route("GET", `${scoped}/:box/zpravy`, "client", async (ctx) => {
    const workspace = await workspaceOf(ctx);
    const input = parsed(listMessagesQuerySchema, query(ctx));
    const page = await store.use(box(ctx), async (client, account) => {
      const direction = input.smer === "prijate" ? "přijaté" : "odeslané";
      const range = [input.od && `od ${input.od}`, input.do && `do ${input.do}`].filter(Boolean).join(" ");
      await signIn(ctx, workspace, account, `Vypsat ${direction} zprávy${range ? " " + range : ""} (přeskočit ${input.offset}, nejvýše ${input.limit}).`);
      return client.listMessages({
        direction: DIRECTION[input.smer], offset: input.offset, limit: input.limit,
        ...(input.od ? { from: input.od } : {}), ...(input.do ? { to: input.do } : {}),
      });
    });
    return jsonResponse({ messages: page.messages.map(messageRow), nextOffset: page.nextOffset });
  });
  route("GET", `${scoped}/:box/hledat`, "client", async (ctx) => {
    const id = box(ctx);
    const workspace = await workspaceOf(ctx);
    const input = parsed(findQuerySchema, query(ctx));
    const searchText = input.dbId ?? input.ic ?? input.q ?? input.nazev ?? "";
    let truncated = false;
    const found = await store.use(id, async (client, account) => {
      const criteria = [
        input.dbId && `ID ${input.dbId}`,
        input.ic && `IČO ${input.ic}`,
        (input.q ?? input.nazev) && `dotaz „${plain(input.q ?? input.nazev)}“`,
        input.typ && input.typ !== "ALL" && `typ ${input.typ}`,
      ].filter(Boolean);
      if (mailbox.status(id).openUntil === null) {
        await signIn(ctx, workspace, account, `Vyhledat datovou schránku: ${criteria.join(", ")}.`);
      }
      if (typeof client.searchDataBoxes === "function" && (input.q !== undefined || input.typ !== undefined || input.nazev !== undefined)) {
        const parsedId = input.dbId ?? parseDataBoxId(searchText);
        const type = parsedId ? "DBID" : (input.ic || /^\d{1,8}$/.test(searchText.trim())) ? "ICO" : "GENERAL";
        const result = await client.searchDataBoxes({
          text: parsedId ? String(parsedId) : searchText.trim(),
          type,
          scope: input.typ ?? "ALL",
          page: 0,
          pageSize: MAX_FOUND,
        });
        truncated = !result.lastPage || result.totalCount > result.boxes.length;
        return result.boxes;
      }
      return client.findDataBox({
        ...(input.dbId ? { dbId: input.dbId } : {}),
        ...(input.ic ? { ic: input.ic } : {}),
        ...((input.nazev ?? input.q) ? { name: input.nazev ?? input.q } : {}),
      });
    });
    const rows = found.slice(0, MAX_FOUND).map(boxRow);
    truncated = truncated || found.length > MAX_FOUND;
    await cache.upsertContacts(id, rows.flatMap((row) => (row.id ? [{ ...row, id: row.id }] : []))).catch(() => undefined);
    return jsonResponse({ boxes: rows, truncated });
  });
  route("POST", `${scoped}/:box/zpravy/:message/import`, "client", async (ctx) => {
    options.ensureWritable(config);
    const workspace = await workspaceOf(ctx);
    const input = parsed(importBodySchema, await body(ctx));
    const messageId = parsed(messageIdSchema, ctx.params.message);
    return jsonResponse(await oneAtATime(() => store.use(box(ctx), (client, account) => importMessage({
      client, account, root: workspace.path, matter: input.spis, messageId, direction: DIRECTION[input.smer],
      confirmSignIn: (matter) => signIn(ctx, workspace, account, `Importovat ${input.smer === "prijate" ? "přijatou" : "odeslanou"} zprávu ${messageId} do složky „${plain(matter || ".")}“.`),
    }))));
  });
  route("POST", `${scoped}/:box/odeslat`, "host-token", async (ctx) => {
    let dispatched = false;
    try {
      options.ensureWritable(config);
      const workspace = await workspaceOf(ctx);
      const input = parsed(sendBodySchema, await body(ctx));
      const id = box(ctx);
      const outcome = await sendAlone(() => store.use(id, (client, account) => sendDataMessage({
        host, client, account, currentAccount: () => store.get(id), workspace, signal: ctx.request.signal,
        onDispatch: () => { dispatched = true; }, ...(options.wait ? { wait: options.wait } : {}),
      }, input)));
      return jsonResponse(sendResponse(outcome));
    } catch (error) {
      const failure = asApiError(error);
      if (dispatched || !(failure instanceof ApiError)) throw failure;
      const details = typeof failure.details === "object" && failure.details !== null ? failure.details : {};
      throw new ApiError(failure.status, failure.code, failure.message, { ...details, delivery: "not_sent" });
    }
  });
}
