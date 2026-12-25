// LAWOSS: PDF signing on Windows through the official Autogram app
// (github.com/slovensko-digital/autogram). Autogram owns the document preview,
// certificate selection (e.g. the Slovak eID card) and PIN entry; LAWOSS only
// hands it the exact confirmed PDF over its loopback HTTP API and stores the
// returned PAdES copy beside the original. The original is never overwritten.
import { open, readFile, realpath, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { selectedPdf } from "./lawoss-chevron7-signing.mjs";

export const AUTOGRAM_PROTOCOL_URL = "autogram://go";
const AUTOGRAM_HOSTS = ["127.0.0.1", "::1"];
const AUTOGRAM_PORT = 37200;
export const AUTOGRAM_MAX_PDF_BYTES = 50 * 1024 * 1024;
const SIGN_TIMEOUT_MS = 15 * 60_000;
const START_TIMEOUT_MS = 45_000;
const pdfHeader = Buffer.from("%PDF-");

/**
 * One bounded loopback request. Never logs or retains the response beyond the
 * caller: a signing response carries the signer's certificate subject.
 * @returns {Promise<{ status: number, body: Buffer } | null>} null when nothing answers.
 */
export function autogramRequest({ host, port, method, path: route, body, timeout, maxBytes, signal }) {
  return new Promise(resolve => {
    let settled = false;
    const done = value => { if (!settled) { settled = true; signal?.removeEventListener("abort", abort); resolve(value); } };
    const req = httpRequest({ host, port, method, path: route, timeout, family: host.includes(":") ? 6 : 4,
      headers: body ? { "content-type": "application/json", "content-length": body.length } : {} }, res => {
      const chunks = [];
      let size = 0;
      res.on("data", chunk => {
        size += chunk.length;
        if (size > maxBytes) { req.destroy(); done(null); return; }
        chunks.push(chunk);
      });
      res.on("end", () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      res.on("error", () => done(null));
    });
    const abort = () => { req.destroy(); done(null); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    req.on("timeout", () => { req.destroy(); done(null); });
    req.on("error", () => done(null));
    req.end(body);
  });
}

/** `file.pdf` -> `file_signed.pdf`, then `file_signed (1).pdf`, ... (Autogram's own convention). */
export function signedCopyName(name, attempt) {
  const base = name.replace(/\.pdf$/i, "");
  return attempt === 0 ? `${base}_signed.pdf` : `${base}_signed (${attempt}).pdf`;
}

async function writeSignedCopy(source, bytes) {
  const directory = path.dirname(source);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const target = path.join(directory, signedCopyName(path.basename(source), attempt));
    let handle;
    try { handle = await open(target, "wx"); } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }
    try { await handle.writeFile(bytes); } finally { await handle.close(); }
    return target;
  }
  throw new Error("No free name for the signed copy.");
}

/**
 * A PAdES signature is an incremental update: the signed file must start with
 * the exact bytes LAWOSS sent. Anything else is not stored.
 */
export function isSignedRevisionOf(original, signed) {
  return signed.length > original.length && signed.subarray(0, 5).equals(pdfHeader) &&
    signed.subarray(0, original.length).equals(original);
}

export function createAutogramSigning(options, dependencies = {}) {
  const platform = options.platform;
  const port = options.port ?? AUTOGRAM_PORT;
  const hosts = options.hosts ?? AUTOGRAM_HOSTS;
  const call = dependencies.request ?? autogramRequest;
  const protocolApp = dependencies.protocolApp ?? (() => "");
  const launch = dependencies.launch ?? (async () => {});
  const sleep = dependencies.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const startTimeout = dependencies.startTimeout ?? START_TIMEOUT_MS;
  let busy = false;
  let controller;
  let disposed = false;

  /** First loopback address whose /info answers like Autogram. */
  async function findServer(signal) {
    for (const host of hosts) {
      const response = await call({ host, port, method: "GET", path: "/info", timeout: 1500, maxBytes: 64 * 1024, signal });
      if (response?.status !== 200) continue;
      try {
        const info = JSON.parse(response.body.toString("utf8"));
        if (typeof info?.version === "string" && (info.status === undefined || info.status === "READY")) {
          return { host, version: info.version };
        }
      } catch { /* Not Autogram. */ }
    }
    return null;
  }

  async function startServer(signal) {
    if (!protocolApp()) return null;
    await launch(AUTOGRAM_PROTOCOL_URL);
    const deadline = Date.now() + startTimeout;
    while (Date.now() < deadline && !signal.aborted && !disposed) {
      await sleep(500);
      const server = await findServer(signal);
      if (server) return server;
    }
    return null;
  }

  return {
    async status() {
      if (platform !== "win32") return { installed: false, running: false };
      const server = await findServer();
      return { installed: Boolean(server) || Boolean(protocolApp()), running: Boolean(server), version: server?.version };
    },
    /**
     * @param {{ relativePath: unknown, resolveWorkspace: () => Promise<string | null>, confirmFile: (file: string) => Promise<boolean> }} request
     * @returns {Promise<{ status: "signed" | "cancelled" | "busy" | "unavailable" | "invalid-file" | "too-large" | "failed" | "interrupted", relativePath?: string }>}
     */
    async sign({ relativePath, resolveWorkspace, confirmFile }) {
      if (disposed || platform !== "win32") return { status: "unavailable" };
      if (busy) return { status: "busy" };
      busy = true;
      controller = new AbortController();
      const { signal } = controller;
      try {
        const root = await resolveWorkspace();
        if (!root) return { status: "invalid-file" };
        const selected = await selectedPdf(root, relativePath);
        if (!selected) return { status: "invalid-file" };
        if ((await stat(selected.file)).size > AUTOGRAM_MAX_PDF_BYTES) return { status: "too-large" };
        if (disposed || !await confirmFile(selected.file)) return { status: "cancelled" };
        const server = await findServer(signal) ?? await startServer(signal);
        if (!server) return { status: signal.aborted ? "interrupted" : "unavailable" };
        const current = await selectedPdf(await resolveWorkspace(), relativePath);
        if (!current || current.file !== selected.file || current.identity !== selected.identity) return { status: "invalid-file" };
        const original = await readFile(current.file);
        const after = await selectedPdf(root, relativePath);
        if (!after || after.identity !== current.identity || original.length > AUTOGRAM_MAX_PDF_BYTES) return { status: "invalid-file" };
        const body = Buffer.from(JSON.stringify({
          document: { filename: path.basename(current.file), content: original.toString("base64") },
          payloadMimeType: "application/pdf;base64",
          parameters: { level: "PAdES_BASELINE_B" },
        }));
        const response = await call({ host: server.host, port, method: "POST", path: "/sign", body,
          timeout: SIGN_TIMEOUT_MS, maxBytes: original.length * 2 + 16 * 1024 * 1024, signal });
        if (!response) return { status: signal.aborted ? "interrupted" : "failed" };
        if (response.status === 204) return { status: "cancelled" };
        if (response.status !== 200) return { status: "failed" };
        let content;
        try { content = JSON.parse(response.body.toString("utf8"))?.content; } catch { return { status: "failed" }; }
        if (typeof content !== "string") return { status: "failed" };
        const signed = Buffer.from(content, "base64");
        if (!isSignedRevisionOf(original, signed)) return { status: "failed" };
        if (disposed) return { status: "interrupted" };
        const target = await writeSignedCopy(current.file, signed);
        const directory = await realpath(root);
        return { status: "signed", relativePath: path.relative(directory, target).split(path.sep).join("/") };
      } catch { return { status: "failed" }; }
      finally { busy = false; controller = undefined; }
    },
    dispose() { disposed = true; controller?.abort(); },
  };
}
