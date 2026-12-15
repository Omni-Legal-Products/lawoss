// LAWOSS #727: natívny hostiteľ Chrome pre rozšírenie „LAWOSS pre slovensko.sk“.
// Appka ho pri zapnutí skopíruje do svojho priečinka a spúšťa ho Chrome cez spúšťač s pribaleným Node.
// Nič sám nezapisuje: každú správu prepošle bežiacej appke cez lokálny socket s tokenom a vráti jej odpoveď.
// Bez závislostí, len vstavané moduly Node.
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_MESSAGE_BYTES = 64 * 1024;
const COMMANDS = new Set(["status", "saveToMatter", "prepareForFiling"]);

/** Chrome rámuje správy 32-bitovou dĺžkou v poradí bajtov stroja (macOS: little-endian) a JSON v UTF-8. */
export function frame(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

/** Vyberie celé správy z bufferu; príliš veľká správa je chyba, nie čakanie. */
export function takeFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (buffer.length - offset >= 4) {
    const length = buffer.readUInt32LE(offset);
    if (length > MAX_MESSAGE_BYTES) throw new Error("message too large");
    if (buffer.length - offset - 4 < length) break;
    messages.push(JSON.parse(buffer.subarray(offset + 4, offset + 4 + length).toString("utf8")));
    offset += 4 + length;
  }
  return { messages, rest: buffer.subarray(offset) };
}

/** Len pevné príkazy so známymi poľami prejdú do appky. */
export function acceptedRequest(message) {
  if (!message || typeof message !== "object" || !COMMANDS.has(message.command)) return null;
  if (message.command !== "saveToMatter") return { command: message.command };
  const download = message.download;
  if (!download || typeof download !== "object" || typeof download.path !== "string" || typeof download.host !== "string") return null;
  return { command: "saveToMatter", download: { id: Number(download.id), path: download.path, host: download.host, size: Number(download.size) } };
}

export function forward(config, request) {
  return new Promise(resolve => {
    const socket = connect(config.socket);
    let received = Buffer.alloc(0);
    const done = value => { socket.destroy(); resolve(value); };
    socket.on("connect", () => socket.write(`${JSON.stringify({ token: config.token, request })}\n`));
    socket.on("data", chunk => {
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_MESSAGE_BYTES) return done({ status: "failed" });
      const end = received.indexOf(0x0a);
      if (end < 0) return;
      try { done(JSON.parse(received.subarray(0, end).toString("utf8"))); } catch { done({ status: "failed" }); }
    });
    socket.on("error", () => done({ status: "disconnected" }));
    socket.on("end", () => done({ status: "disconnected" }));
  });
}

/**
 * @param {{ configPath: string, input?: import("node:stream").Readable, output?: import("node:stream").Writable, argv?: string[], exit?: () => void }} options
 */
export async function runHost({ configPath, input = process.stdin, output = process.stdout, argv = process.argv, exit = () => process.exit(0) }) {
  let config;
  try { config = JSON.parse(readFileSync(configPath, "utf8")); } catch { config = null; }
  // Chrome odovzdá pôvod volajúceho rozšírenia ako prvý argument; iný pôvod nedostane ani odpoveď.
  if (!config || argv[2] !== config.origin) { output.write(frame({ status: "disconnected" })); return; }
  let buffer = Buffer.alloc(0);
  let queue = Promise.resolve();
  input.on("data", chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    let parsed;
    try { parsed = takeFrames(buffer); } catch { output.write(frame({ status: "failed" })); input.destroy(); return; }
    buffer = parsed.rest;
    for (const message of parsed.messages) {
      const request = acceptedRequest(message);
      queue = queue.then(async () => { output.write(frame(request ? await forward(config, request) : { status: "invalid" })); });
    }
  });
  input.on("end", () => { void queue.then(exit); });
}

const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && samePath(path.resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  void runHost({ configPath: path.join(path.dirname(fileURLToPath(import.meta.url)), "bridge.json") });
}
