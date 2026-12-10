import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chevron7Session } from "./lawoss-chevron7-cli.mjs";

const hashPattern = /^[a-f0-9]{64}$/;
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const inputLimit = 23 * 1024 * 1024;
const outputLimit = 64 * 1024 * 1024;
const digest = value => createHash("sha256").update(value).digest("hex");
const unknown = { status: "outcome-unknown" };
const unavailable = { status: "unavailable" };

export async function fingerprintPdf(file, root, limit = inputLimit) {
  if (await realpath(file).catch(() => null) !== file || !file.startsWith(root + path.sep)) return null;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!handle) return null;
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size < 5n || before.size > BigInt(limit)) return null;
    const bytes = Buffer.alloc(Number(before.size));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const after = await handle.stat({ bigint: true });
    if (bytesRead !== bytes.length || before.ctimeNs !== after.ctimeNs ||
        before.size !== after.size || bytes.subarray(0, 5).toString("ascii") !== "%PDF-") return null;
    return { sha256: digest(bytes), byteCount: bytes.length };
  } finally { await handle.close(); }
}

function resultOf(reply, codes = [0]) {
  return codes.includes(reply.code) && reply.envelope?.ok === true ? reply.envelope.result : undefined;
}

function jobOf(reply) {
  const job = resultOf(reply, [0, 4, 5, 7, 8, 9]);
  return typeof job?.jobId === "string" && uuidPattern.test(job.jobId) ? job : undefined;
}

function signatures(result) {
  const entries = result?.tree?.signatures;
  return Array.isArray(entries) && entries.every(entry => typeof entry?.id === "string" && entry.id !== "")
    ? entries : null;
}

function validationOf(reply, prior, outputHash) {
  const result = resultOf(reply, [0, 10]);
  const entries = signatures(result);
  const ids = new Set(entries?.map(entry => entry.id));
  let signature;
  if (result?.input?.sha256 === outputHash && ids.size === entries?.length && prior.every(id => ids.has(id))) {
    const added = entries.filter(entry => !prior.includes(entry.id));
    if (added.length === 1) signature = added[0];
  }
  const validated = result?.validationPerformed === true;
  const state = validated && (signature?.state === "valid" || signature?.state === "invalid")
    ? signature.state : "indeterminate";
  return {
    validation: state === "valid" && signature?.certificateQualification === "QESIG" ? "qualified" : state,
    timestamp: validated && signature?.hasQualifiedTimestamp === true ? "qualified"
      : signature?.hasTimestamp === true ? "present" : "unverified",
  };
}

function outputPaths(input, key) {
  const { dir, name } = path.parse(input);
  const stem = name.slice(0, 60);
  return {
    standard: path.join(dir, `${stem}_podepsano.pdf`),
    unique: path.join(dir, `${stem}_podepsano-${key}.pdf`),
    recovery: path.join(dir, `${stem}_podepsano-${key}-obnoveno.pdf`),
  };
}

async function readJournal(file) {
  try {
    const item = JSON.parse(await readFile(file, "utf8"));
    if (typeof item.key !== "string" || !uuidPattern.test(item.key) ||
        typeof item.sha256 !== "string" || !hashPattern.test(item.sha256) ||
        !Array.isArray(item.prior) || !item.prior.every(id => typeof id === "string")) {
      throw Error("Invalid signing journal");
    }
    return item;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function createChevron7PdfJobs(directory, { pollMilliseconds = 1000, waitMilliseconds = 900_000 } = {}) {
  return {
    async sign({ client, root, file, approved, signal, isCurrent, confirmFile, confirmUnknown }) {
      if (!directory) return unavailable;
      const folder = typeof directory === "function" ? directory() : directory;
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const journal = path.join(folder, `${digest(file)}.json`);
      const call = (...args) => client.run(["--session", chevron7Session(root), "--root", root, "--json", ...args], { signal });
      const clear = async result => {
        await unlink(journal);
        return result;
      };

      async function finish(job, entry) {
        const deadline = Date.now() + waitMilliseconds;
        try {
          while (job?.state === "awaitingConfirmation" || job?.state === "signing") {
            if (Date.now() >= deadline || !uuidPattern.test(job.jobId)) return unknown;
            await delay(pollMilliseconds, undefined, { signal });
            job = jobOf(await call("jobs", "get", job.jobId));
          }
          if (job?.state === "cancelled") return clear({ status: "cancelled" });
          if (!job || job.state === "outcomeUnknown" || signal.aborted) return unknown;

          const candidates = outputPaths(file, entry.key);
          if (job.state === "failed" && job.error?.code === "OUTPUT_DELIVERY_FAILED") {
            if (!uuidPattern.test(job.jobId) || !await isCurrent()) return unknown;
            job = jobOf(await call("jobs", "save", job.jobId, "--output", candidates.recovery));
          }
          if (job?.state === "failed" && job.error?.code !== "OUTPUT_DELIVERY_FAILED") {
            return clear({ status: job.error?.code === "BUSY" ? "busy" : "failed" });
          }

          const result = job?.result;
          const output = result?.output;
          if (job?.state !== "completed" || result?.signed !== true || result.method !== "card" ||
              result.format !== "pades" || result.signatureLevel !== "PAdES_BASELINE_T" ||
              result.inputs?.length !== 1 || result.inputs[0]?.sha256 !== entry.sha256 ||
              !Object.values(candidates).includes(output?.path) || !hashPattern.test(output?.sha256)) return unknown;
          const delivered = await fingerprintPdf(output.path, root, outputLimit);
          if (delivered?.sha256 !== output.sha256 || delivered.byteCount !== output.byteCount) return unknown;
          const reply = await call("validate", output.path);
          const validation = validationOf(reply, entry.prior, output.sha256);
          if ((await fingerprintPdf(output.path, root, outputLimit))?.sha256 !== output.sha256) return unknown;
          return clear({ status: "completed", filename: path.basename(output.path), ...validation });
        } catch { return unknown; }
      }

      const previous = await readJournal(journal);
      if (previous) {
        const lookup = await call("jobs", "find", previous.key);
        const job = jobOf(lookup);
        if (job) return finish(job, previous);
        if (lookup.envelope?.error?.code !== "JOB_UNKNOWN" || !await confirmUnknown?.()) return unknown;
        await unlink(journal);
      }

      if (!await confirmFile()) return { status: "cancelled" };
      if (!await isCurrent()) return { status: "invalid-file" };
      const inspection = await call("inspect", file);
      if (inspection.code === 4) return { status: "busy" };
      const inspected = resultOf(inspection);
      if (!inspected) return { status: "failed" };
      const prior = signatures(inspected)?.map(entry => entry.id);
      if (!prior || inspected.input?.sha256 !== approved.sha256 || new Set(prior).size !== prior.length ||
          inspected.signatureCount !== prior.length || !await isCurrent()) return { status: "invalid-file" };

      const entry = { key: randomUUID(), sha256: approved.sha256, prior };
      const paths = outputPaths(file, entry.key);
      const exists = await lstat(paths.standard).then(() => true, error => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      const output = exists ? paths.unique : paths.standard;
      await writeFile(journal, JSON.stringify(entry), { flag: "wx", mode: 0o600 });
      if (signal.aborted) return clear({ status: "cancelled" });
      const response = await call("sign", file, "--output", output, "--format", "pades", "--level", "T",
        "--method", "card", "--input-sha256", approved.sha256, "--request-key", entry.key, "--no-wait");
      if (response.envelope?.error?.code === "INPUT_CHANGED") return clear({ status: "invalid-file" });
      if (response.envelope?.error?.code === "OUTPUT_EXISTS") return clear({ status: "output-exists" });
      const job = jobOf(response) ?? jobOf(await call("jobs", "find", entry.key));
      return finish(job, entry);
    },
  };
}
