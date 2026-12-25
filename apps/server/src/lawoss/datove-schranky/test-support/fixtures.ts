/** Synthetic data only: a hand-built CMS envelope and an in-memory ISDS, so no test opens a network connection. */
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApprovalService } from "../../../approvals.js";
import { ApiError } from "../../../errors.js";
import { matchRoute, type Route } from "../../../routes/registry.js";
import type { Actor, ServerConfig, WorkspaceInfo } from "../../../types.js";
import { syntheticHostConfig } from "../../test-support/host-config.js";
import {
  IsdsFailure, parseDataBoxId, parseMessageId, type CreateMessageInput, type DataBoxId, type IsdsClient, type IsdsClientOptions,
  type IsdsFailureDetail, type MessageEnvelope, type MessageId,
} from "../isds-runtime.js";
import { createDataBoxCache } from "../cache.js";
import { registerDataBoxRoutes } from "../routes.js";

function der(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const content = Buffer.concat(parts);
  const length = content.length < 0x80 ? [content.length]
    : content.length < 0x100 ? [0x81, content.length]
    : content.length < 0x10000 ? [0x82, content.length >> 8, content.length & 0xff]
    : [0x83, content.length >> 16, (content.length >> 8) & 0xff, content.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
}
const OID_SIGNED_DATA = Buffer.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02]);
const OID_DATA = Buffer.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01]);

/** CMS SignedData with no signer around the XML: what `parseZfo` reads, without a real certificate. */
export function syntheticZfo(xml: string): Uint8Array {
  const signedData = der(0x30, Buffer.from([0x02, 0x01, 0x01]), der(0x31), der(0x30, OID_DATA, der(0xa0, der(0x04, Buffer.from(xml, "utf8")))), der(0x31));
  return der(0x30, OID_SIGNED_DATA, der(0xa0, signedData));
}

export type SyntheticFile = { name: string; content: string; mimeType?: string };
const NS = `xmlns:q="http://isds.czechpoint.cz/v20/SignedMessage" xmlns:p="http://isds.czechpoint.cz/v20"`;
const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function dm(id: string, annotation: string, files: readonly SyntheticFile[]): string {
  const items = files.map((file) => `<p:dmFile dmMimeType="${file.mimeType ?? "application/pdf"}" dmFileMetaType="main" dmFileDescr="${escapeXml(file.name)}">`
    + `<p:dmEncodedContent>${Buffer.from(file.content).toString("base64")}</p:dmEncodedContent></p:dmFile>`).join("");
  return `<p:dmDm><p:dmID>${id}</p:dmID><p:dbIDSender>soud001</p:dbIDSender><p:dmSender>Okresní soud Syntetický</p:dmSender>`
    + `<p:dbIDRecipient>adv0001</p:dbIDRecipient><p:dmRecipient>Advokát Zkušební</p:dmRecipient><p:dmAnnotation>${escapeXml(annotation)}</p:dmAnnotation>`
    + `<p:dmSenderRefNumber>10 C 1/2026-15</p:dmSenderRefNumber>${files.length ? `<p:dmFiles>${items}</p:dmFiles>` : ""}</p:dmDm>`;
}

export function messageZfo(id: string, annotation: string, files: readonly SyntheticFile[], options: { accepted?: boolean; deliveryTime?: string } = {}): Uint8Array {
  return syntheticZfo(`<?xml version="1.0" encoding="UTF-8"?><q:MessageDownloadResponse ${NS}><q:dmReturnedMessage>${dm(id, annotation, files)}`
    + `<q:dmDeliveryTime>${options.deliveryTime ?? "2026-04-01T09:00:00.000+02:00"}</q:dmDeliveryTime>${options.accepted === false ? "" : "<q:dmAcceptanceTime>2026-04-02T08:15:00.000+02:00</q:dmAcceptanceTime>"}`
    + `</q:dmReturnedMessage></q:MessageDownloadResponse>`);
}

export function deliveryZfo(id: string, options: { accepted?: string | null } = {}): Uint8Array {
  const namespaces = 'xmlns:q="http://isds.czechpoint.cz/v20/SignedDeliveryInfo" xmlns:p="http://isds.czechpoint.cz/v20"';
  return syntheticZfo(`<?xml version="1.0" encoding="UTF-8"?><q:GetDeliveryInfoResponse ${namespaces}><q:dmDelivery>${dm(id, "Doručenka", [])}`
    + `<p:dmEvents><p:dmEvent><p:dmEventTime>2026-04-01T09:00:00.000+02:00</p:dmEventTime><p:dmEventDescr>EV5: Dodání zprávy</p:dmEventDescr></p:dmEvent>`
    + (options.accepted === null ? "" : `<p:dmEvent><p:dmEventTime>2026-04-02T08:15:00.000+02:00</p:dmEventTime><p:dmEventDescr>EV11: Přihlášení oprávněné osoby</p:dmEventDescr></p:dmEvent>`)
    + `</p:dmEvents>${options.accepted ? `<q:dmAcceptanceTime>${options.accepted}</q:dmAcceptanceTime><q:dmMessageStatus>6</q:dmMessageStatus>` : ""}`
    + `</q:dmDelivery></q:GetDeliveryInfoResponse>`);
}

export function boxId(value: string): DataBoxId {
  const id = parseDataBoxId(value);
  if (id === null) throw new Error(`Bad fixture box id ${value}`);
  return id;
}
export function messageId(value: string): MessageId {
  const id = parseMessageId(value);
  if (id === null) throw new Error(`Bad fixture message id ${value}`);
  return id;
}

export const PASSWORD = "Synteticke-Heslo-7f3a91";
export const USERNAME = "syntuser";
export const OWN_BOX = "adv0001";

const pragueDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", year: "numeric", month: "2-digit", day: "2-digit" });

// Compare unzoned ISDS clocks in Prague, including both occurrences of a repeated hour.
// Explicit offsets and the pinned UTC cursor already identify an exact instant.
const pragueOffset = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Prague", timeZoneName: "longOffset" });
function pragueInstant(value: string, deliveryTs: number): number {
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return Date.parse(value);
  const zone = pragueOffset.formatToParts(deliveryTs).find((part) => part.type === "timeZoneName")?.value;
  return Date.parse(value + (zone?.replace("GMT", "") || "Z"));
}

export type FakeIsds = {
  clientFor: (credentials: Pick<IsdsClientOptions, "environment" | "username" | "password">) => IsdsClient;
  /** Every operation any client was asked for, in order. */
  calls: string[];
  created: CreateMessageInput[];
  messages: Map<string, Uint8Array>;
  delivery: Map<string, Uint8Array>;
  /** Synthetic pages in wire order, subject to the requested date range, offset and limit. */
  sent: { id: string; deliveryTime: string; acceptanceTime: string | null }[];
  received: FakeIsds["sent"];
  listings: Parameters<IsdsClient["listMessages"]>[0][];
  /** Makes the next `times` calls of that operation fail (once by default). */
  failNext(operation: string, detail: IsdsFailureDetail, times?: number): void;
  directory: Map<string, string>;
  /** What ownerInfo says about the box these credentials open. */
  owner: { name: string };
  /** The next send fails while uploading a large message's attachments, before the creating request. */
  createFailsBeforeDispatch: IsdsFailureDetail | null;
};

/** An ISDS that accepts exactly one user name and password and remembers what it was asked. */
export function fakeIsds(): FakeIsds {
  const calls: string[] = [], created: CreateMessageInput[] = [];
  const messages = new Map<string, Uint8Array>(), delivery = new Map<string, Uint8Array>();
  const directory = new Map<string, string>([["soud001", "Okresní soud Syntetický"]]);
  const failures = new Map<string, { detail: IsdsFailureDetail; times: number }>();
  const state: { createFailsBeforeDispatch: IsdsFailureDetail | null } = { createFailsBeforeDispatch: null };
  const owner = { name: "Advokát Zkušební" };
  const sent: FakeIsds["sent"] = [];
  const received: FakeIsds["received"] = [];
  const listings: FakeIsds["listings"] = [];
  const step = (operation: string, password: string) => {
    calls.push(operation);
    if (password !== PASSWORD) throw new IsdsFailure({ kind: "auth" });
    const failure = failures.get(operation);
    if (failure) {
      if (--failure.times === 0) failures.delete(operation);
      throw new IsdsFailure(failure.detail);
    }
  };
  const clientFor: FakeIsds["clientFor"] = ({ environment, username, password }) => {
    const secret = username === USERNAME ? password : "";
    return {
      environment,
      async ownerInfo() { step("ownerInfo", secret); return { id: boxId(OWN_BOX), name: owner.name, type: "PFO_ADVOK" }; },
      async listMessages(input) {
        listings.push(input);
        step(`listMessages:${input.direction}`, secret);
        const template = {
          id: messageId("9001"), senderName: "Okresní soud Syntetický", senderBoxId: boxId("soud001"), recipientName: "Advokát Zkušební",
          recipientBoxId: boxId(OWN_BOX), annotation: "Usnesení", senderRefNumber: null, recipientRefNumber: null, senderIdent: null, recipientIdent: null,
          deliveryTime: "2026-04-01T09:00:00.000+02:00", acceptanceTime: null, status: 4, statusText: "Dodána do schránky adresáta",
          largeVolume: false, messageType: null, senderAddress: "Syntetická 1, Praha", senderType: 10, recipientAddress: null,
          ambiguousRecipient: null, senderOrgUnit: null, recipientOrgUnit: null, toHands: null, personalDelivery: false,
          allowSubstDelivery: true, legalTitle: null, attachmentSizeKb: 12,
        } satisfies MessageEnvelope;
        const items = input.direction === "sent" ? sent : received;
        if (items.length > 0) {
          const { from, to } = input;
          const inRange = items.filter((item) => {
            const ts = Date.parse(item.deliveryTime);
            if (from && (from.includes("T") ? ts < pragueInstant(from, ts) : pragueDay.format(ts) < from)) return false;
            if (to && (to.includes("T") ? ts > pragueInstant(to, ts) : pragueDay.format(ts) > to)) return false;
            return true;
          });
          const offset = input.offset ?? 0;
          const limit = input.limit ?? 100;
          const page = inRange.slice(offset, offset + limit);
          return { messages: page.map((item) => ({
            ...template, id: messageId(item.id), deliveryTime: item.deliveryTime, acceptanceTime: item.acceptanceTime,
            ...(item.acceptanceTime ? { status: 6 as const, statusText: "Doručena přihlášením" } : {}),
          })), nextOffset: page.length === limit ? offset + limit : null };
        }
        return { messages: [template], nextOffset: null };
      },
      async downloadSignedMessage(id, direction) {
        step(`downloadSignedMessage:${direction}:${id}`, secret);
        const bytes = messages.get(id);
        if (!bytes) throw new IsdsFailure({ kind: "not_found", message: "Zpráva nenalezena" });
        return bytes;
      },
      async downloadSignedDeliveryInfo(id) {
        step(`downloadSignedDeliveryInfo:${id}`, secret);
        const bytes = delivery.get(id);
        if (!bytes) throw new IsdsFailure({ kind: "not_found", message: "Doručenka nenalezena" });
        return bytes;
      },
      async markDownloaded(id) { step(`markDownloaded:${id}`, secret); },
      async findDataBox(input) {
        step("findDataBox", secret);
        return [...directory].filter(([id]) => input.dbId === undefined || input.dbId === id)
          .map(([id, name]) => ({ id: boxId(id), name, ic: null, type: "OVM", state: "1", effectiveOvm: true, address: null }));
      },
      async searchDataBoxes(input) {
        step("searchDataBoxes", secret);
        const q = input.text.trim().toLowerCase();
        const boxes = [...directory]
          .filter(([id, name]) => input.type === "DBID" ? id === q : id === q || name.toLowerCase().includes(q))
          .map(([id, name]) => ({ id: boxId(id), name, ic: null, type: "OVM", state: "ALL", effectiveOvm: true, address: null }));
        return { boxes, totalCount: boxes.length, lastPage: true };
      },
      async createMessage(input, hooks) {
        const early = state.createFailsBeforeDispatch;
        if (early) { state.createFailsBeforeDispatch = null; calls.push("uploadAttachment"); throw new IsdsFailure(early); }
        hooks?.beforeCreate?.();
        step("createMessage", secret);
        created.push(input);
        const id = String(7000 + created.length);
        messages.set(id, messageZfo(id, input.annotation, []));
        return messageId(id);
      },
    };
  };
  return { clientFor, calls, created, messages, delivery, directory, owner, sent, received, listings,
    get createFailsBeforeDispatch() { return state.createFailsBeforeDispatch; },
    set createFailsBeforeDispatch(detail) { state.createFailsBeforeDispatch = detail; },
    failNext: (operation, detail, times = 1) => { failures.set(operation, { detail, times }); } };
}

export type NativeAnswer = "allow" | "deny";
type DialogAnswer = NativeAnswer | (() => Promise<NativeAnswer>);

export type Harness = {
  root: string; clientDir: string; config: ServerConfig; isds: FakeIsds; approvals: ApprovalService;
  /** Native dialogs shown so far (the request the host would display). */
  dialogs: Array<{ action: string; summary: string; description?: string; paths: string[] }>;
  /** What the lawyer answers next; a function may change files before answering. */
  answer: { next: DialogAnswer; signIn: DialogAnswer };
  /** Waits the send asked for before fetching the signed copy; the harness does not actually wait. */
  waits: number[];
  /** Moves the mailbox clock forward without waiting. */
  clock: { offsetMs: number };
  call(method: string, path: string, options?: { body?: unknown; actor?: Actor; signal?: AbortSignal }): Promise<{ status: number; json: unknown; text: string }>;
  dispose(): Promise<void>;
};

const HOST: Actor = { type: "host", scope: "owner" };

/** The real routes over a temporary client folder, the real vault and the real native-decision port. */
export async function harness(options: { approvalTimeoutMs?: number } = {}): Promise<Harness> {
  const { root: temporary, config } = await syntheticHostConfig();
  const root = await realpath(temporary);
  config.configPath = join(root, "config", "server.json");
  config.authorizedRoots = [root];
  const clientDir = join(root, "Klient");
  await mkdir(clientDir, { recursive: true });
  const workspace: WorkspaceInfo = { id: "ws_ds", name: "Klient", path: clientDir, preset: "starter", workspaceType: "local" };
  const dialogs: Harness["dialogs"] = [];
  const answer: Harness["answer"] = { next: "deny", signIn: "deny" };
  const approvals = new ApprovalService({ mode: "auto", timeoutMs: options.approvalTimeoutMs ?? 5_000 }, async (request) => {
    dialogs.push({ action: request.action, summary: request.summary, ...(request.description ? { description: request.description } : {}), paths: request.paths });
    const reply = request.action === "isds.signIn" ? answer.signIn : answer.next;
    return typeof reply === "function" ? reply() : reply;
  });
  const isds = fakeIsds();
  const waits: number[] = [];
  const clock = { offsetMs: 0 };
  const routes: Route[] = [];
  const cache = createDataBoxCache(config, { now: () => Date.now() + clock.offsetMs });
  registerDataBoxRoutes({
    routes, config, approvals, cache, clientFor: isds.clientFor, wait: async (ms) => { waits.push(ms); }, now: () => Date.now() + clock.offsetMs,
    jsonResponse: (data, status = 200) => Response.json(data, { status }),
    readJsonBodyLimited: async (request) => {
      const parsed: unknown = await request.json();
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ApiError(400, "invalid_json", "JSON object required");
      return Object.fromEntries(Object.entries(parsed));
    },
    ensureWritable: () => {},
    requireClientScope: (ctx) => { if (!ctx.actor?.scope) throw new ApiError(401, "unauthorized", "Missing token scope"); },
    resolveWorkspace: async (_config, id) => { if (id !== workspace.id) throw new ApiError(404, "workspace_not_found", "Unknown workspace"); return workspace; },
  });
  return {
    root, clientDir, config, isds, approvals, dialogs, answer, waits, clock,
    async call(method, path, options = {}) {
      const url = new URL(`http://fixture${path}`);
      const matched = matchRoute(routes, method, url.pathname);
      if (!matched) throw new Error(`No route ${method} ${url.pathname}`);
      const actor = options.actor ?? HOST;
      if (matched.auth === "host-token" && actor.type !== "host") return { status: 401, json: { code: "unauthorized" }, text: "" };
      const request = new Request(url, { method, signal: options.signal, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body), headers: { "content-type": "application/json" } }) });
      const context = { request, url, params: matched.params, config, approvals, actor };
      try {
        // The data box handlers read only these fields of the request context.
        const response = await matched.handler(context as Parameters<typeof matched.handler>[0]);
        const text = await response.text();
        // Downloads (attachments, ZFO) are not JSON; their text is the body.
        const json: unknown = response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null;
        return { status: response.status, json, text };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const json = { code: error.code, message: error.message, details: error.details };
        return { status: error.status, json, text: JSON.stringify(json) };
      }
    },
    async dispose() { cache.close(); approvals.dispose(); },
  };
}

export async function connectedBox(h: Harness, options: { allowSend?: boolean } = {}): Promise<string> {
  const added = await h.call("POST", "/lawoss/datove-schranky", { body: { label: "Kancelář", environment: "test", username: USERNAME, password: PASSWORD } });
  if (added.status !== 201) throw new Error(`Fixture box was not added: ${added.text}`);
  const id = String(Reflect.get(Object(Reflect.get(Object(added.json), "account")), "id"));
  if (options.allowSend) await h.call("PATCH", `/lawoss/datove-schranky/${id}`, { body: { allowSend: true } });
  return id;
}

/** A Czech matter with the default working profile roles written out. */
export async function matter(h: Harness, name = "Spisy/2026-001"): Promise<string> {
  const dir = join(h.clientDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "spis.md"), "---\ntype: matter\ntitle: \"Syntetická věc\"\n---\n");
  return name;
}
