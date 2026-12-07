// Read-only check of the client against a real ISDS server. Prints no names, subjects or message contents.
// Usage: bun scripts/smoke.ts [path/to/.env.smoke]
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { IsdsFailure, createIsdsClient, parseZfo } from "../src/index.js";
import type { IsdsEnvironment } from "../src/index.js";

function readEnvFile(path: string): Record<string, string> {
  const mode = statSync(path).mode & 0o077;
  if (mode !== 0) console.warn(`warning: ${path} is readable by other users, run chmod 600`);
  const values: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match === null) continue;
    const raw = match[2];
    values[match[1]] = /^(["']).*\1$/.test(raw) ? raw.slice(1, -1) : raw;
  }
  return values;
}

const mask = (value: string | null) => (value === null ? "-" : `${value.slice(0, 2)}${"*".repeat(Math.max(0, value.length - 2))}`);
const failureText = (error: unknown) =>
  error instanceof IsdsFailure ? `${error.detail.kind}: ${error.message}` : error instanceof Error ? `${error.name}: ${error.message}` : String(error);

const envPath = resolve(process.argv[2] ?? resolve(import.meta.dir, "../.env.smoke"));
const env = readEnvFile(envPath);
const environment = env.ISDS_ENVIRONMENT as IsdsEnvironment;
if (environment !== "production" && environment !== "test") throw new Error("ISDS_ENVIRONMENT must be production or test");
if (!env.ISDS_USERNAME || !env.ISDS_PASSWORD) throw new Error(`ISDS_USERNAME and ISDS_PASSWORD must be filled in ${envPath}`);

const client = createIsdsClient({ environment, username: env.ISDS_USERNAME, password: env.ISDS_PASSWORD });
let failed = 0;

async function step<T>(name: string, run: () => Promise<T>, describe: (value: T) => string): Promise<T | undefined> {
  const started = performance.now();
  try {
    const value = await run();
    console.log(`OK   ${name} (${Math.round(performance.now() - started)} ms) ${describe(value)}`);
    return value;
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}: ${failureText(error)}`);
    return undefined;
  }
}

console.log(`ISDS smoke test, environment ${environment}`);
const owner = await step("GetOwnerInfoFromLogin", () => client.ownerInfo(), (o) => `type=${o.type ?? "-"} box=${mask(o.id)} name=${o.name === null ? "missing" : "present"}`);

if (owner !== undefined) {
  const statuses = (page: { messages: { status: number | null }[] }) =>
    page.messages.map((m) => m.status ?? "?").join(",") || "none";
  const received = await step("GetListOfReceivedMessages", () => client.listMessages({ direction: "received", limit: 5 }),
    (p) => `count=${p.messages.length} nextOffset=${p.nextOffset ?? "null"} statuses=${statuses(p)} ids=${p.messages.every((m) => m.id !== null) ? "parsed" : "MISSING"}`);
  await step("GetListOfSentMessages", () => client.listMessages({ direction: "sent", limit: 5 }),
    (p) => `count=${p.messages.length} nextOffset=${p.nextOffset ?? "null"} statuses=${statuses(p)}`);

  const newest = received?.messages[0]?.id ?? null;
  if (env.ISDS_SMOKE_DOWNLOAD === "1" && newest !== null) {
    const zfo = await step("SignedMessageDownload", () => client.downloadSignedMessage(newest, "received"), (b) => `bytes=${b.byteLength}`);
    if (zfo !== undefined) {
      await step("parseZfo(message)", async () => parseZfo(zfo),
        (z) => `kind=${z.kind} files=${z.files.length} unreadable=${z.unreadableFiles.length} idMatches=${z.envelope.id === newest} events=${z.events.length}`);
    }
    const receipt = await step("GetSignedDeliveryInfo", () => client.downloadSignedDeliveryInfo(newest), (b) => `bytes=${b.byteLength}`);
    if (receipt !== undefined) {
      await step("parseZfo(delivery_info)", async () => parseZfo(receipt), (z) => `kind=${z.kind} events=${z.events.length}`);
    }
  } else if (env.ISDS_SMOKE_DOWNLOAD === "1") {
    console.log("SKIP SignedMessageDownload: no received message");
  }

  // The sender of a received message (usually a court or an authority) is a box anyone may look up.
  const sender = received?.messages.find((m) => m.senderBoxId !== null)?.senderBoxId ?? null;
  if (sender !== null) {
    await step("FindDataBox(sender of a received message)", async () => {
      const found = await client.findDataBox({ dbId: sender });
      if (!found.some((box) => box.id === sender)) throw new Error(`the box was not among ${found.length} result(s)`);
      return found;
    }, (r) => `results=${r.length} type=${r.find((box) => box.id === sender)?.type ?? "-"} name=${r.find((box) => box.id === sender)?.name ? "present" : "missing"}`);
  } else {
    console.log("SKIP FindDataBox(sender): no received message names its sender");
  }
  // A natural person's own box that refuses postal data messages cannot be looked up (ISDS 0009); either answer is fine.
  if (owner.id !== null) {
    await step("FindDataBox(own id)", async () => {
      try {
        const found = await client.findDataBox({ dbId: owner.id! });
        return `found=${found.some((box) => box.id === owner.id)}`;
      } catch (error) {
        if (error instanceof IsdsFailure && error.detail.kind === "postal_messages_refused") return "not searchable (refuses postal data messages, 0009)";
        throw error;
      }
    }, (r) => r);
  }
  if (env.ISDS_SMOKE_FIND_IC) {
    await step("FindDataBox(ic)", () => client.findDataBox({ ic: env.ISDS_SMOKE_FIND_IC }), (r) => `results=${r.length} types=${r.map((b) => b.type).join(",") || "none"}`);
  }
}

console.log(failed === 0 ? "RESULT all steps passed" : `RESULT ${failed} step(s) failed`);
process.exit(failed === 0 ? 0 : 1);
