import { setTimeout } from "node:timers/promises";

export async function until(read, description, timeout = 30_000, check) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    // A terminal approval failure cannot be resolved by polling the page.
    check?.();
    try { last = await read(); if (last) return last; } catch (e) { last = e; }
    await setTimeout(100);
  }
  check?.();
  throw Object.assign(new Error(`Timed out: ${description}; last=${String(last)}`), { code: "ISIR_NATIVE_WAIT_EXPIRED" });
}

/** Match the submitted transaction, even if its CORS preflight finishes first. */
export function nativePostResponse(events, start, url) {
  const recent = events.slice(start);
  const request = recent.find(event => event.method === "Network.requestWillBeSent"
    && event.params.request.method === "POST" && event.params.request.url === url);
  if (!request) return undefined;
  return recent.find(event => event.method === "Network.responseReceived"
    && event.params.requestId === request.params.requestId);
}

/** The composer streams a File before it queues the prompt. Bind both sides
 * of that POST to the exact saved path and reject redirected request IDs. */
export function nativeAttachmentUploadResponse(events, start, chatRequest, workspaceId, attachmentPath) {
  const end = events.indexOf(chatRequest, start);
  if (end < 0) return undefined;
  const url = new URL(`/workspace/${encodeURIComponent(workspaceId)}/files/raw`, chatRequest.params.request.url);
  url.searchParams.set("path", attachmentPath);
  const recent = events.slice(start, end);
  const upload = recent.find(event => event.method === "Network.requestWillBeSent"
    && event.params.request.method === "POST" && event.params.request.url === url.href);
  if (!upload?.params.requestId || upload.params.redirectResponse) return undefined;
  const binary = Object.entries(upload.params.request.headers ?? {}).some(([name, value]) =>
    name.toLowerCase() === "content-type" && value === "application/octet-stream");
  if (!binary) return undefined;
  const transaction = recent.filter(event => event.params?.requestId === upload.params.requestId
    && ["Network.requestWillBeSent", "Network.responseReceived", "Network.loadingFailed"].includes(event.method));
  const [request, response] = transaction;
  if (transaction.length !== 2 || request !== upload || response.method !== "Network.responseReceived") return undefined;
  return response.params.response.url === url.href && response.params.response.status === 200 ? response : undefined;
}

// A previous Chromium listener or pooled connection may outlive its leader.
// Only repeat OS port selection on a collision, never the application launch.
export async function nextNativeCdpPort(allocate, uiPort, previousPort) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const port = await allocate();
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid CDP port");
    if (port !== uiPort && port !== previousPort) return port;
  }
  throw new Error("Could not allocate a distinct CDP port");
}

export async function connectRenderer(url, request = fetch, observeEvent, previewOrigin) {
  const parsed = new URL(url);
  if (parsed.hostname !== "127.0.0.1" || parsed.protocol !== "http:" || !parsed.port) throw new Error("Explicit loopback CDP URL required");
  if (previewOrigin !== undefined && !/^http:\/\/127\.0\.0\.1:\d+$/.test(previewOrigin)) throw new Error("Explicit loopback preview origin required");
  const target = await until(async () => {
    const targets = await (await request(`${url}/json/list`, { signal: AbortSignal.timeout(5000), redirect: "error" })).json();
    return targets.find(t => {
      if (t?.type !== "page" || !/^http:\/\/127\.0\.0\.1:/.test(t.url)) return false;
      if (previewOrigin === undefined) return true;
      const page = URL.parse(t.url);
      if (!page || page.username || page.password || page.origin !== previewOrigin) return false;
      return typeof t.id === "string" && /^[A-Za-z0-9_-]+$/.test(t.id)
        && t.webSocketDebuggerUrl === `ws://${parsed.host}/devtools/page/${t.id}`;
    });
  }, "owned renderer CDP target");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
  let next = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener("message", event => {
    const value = JSON.parse(String(event.data));
    if (!value.id) { events.push(value); observeEvent?.(value); return; }
    const item = pending.get(value.id);
    if (!item) return;
    pending.delete(value.id); clearTimeout(item.timer);
    if (value.error) {
      const error = new Error(JSON.stringify(value.error));
      // One exact protocol error on the awaited evaluation, not a raw-message
      // heuristic. Keep the Error object/message and ordinary errors unchanged.
      if (item.method === 'Runtime.evaluate' && value.error.code === -32000 && value.error.message === 'Inspected target navigated or closed') {
        Object.assign(error,{code:'ISIR_NATIVE_CDP_SHUTDOWN_NAVIGATION',cdpMethod:item.method,cdpCode:value.error.code});
      }
      item.reject(error);
    } else item.resolve(value.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = globalThis.setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 30_000);
    pending.set(id, { resolve, reject, timer, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send("Runtime.enable");
  await send("Network.enable");
  // Only this fixture-owned page: background CI windows must still exercise
  // the production foreground-only query polling, including after reload.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return {
    send, events,
    async evaluate(expression) {
      const value = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (value.exceptionDetails) throw new Error(value.exceptionDetails.text + ": " + value.exceptionDetails.exception?.description);
      return value.result?.value;
    },
    close() { ws.close(); for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("CDP closed")); } pending.clear(); },
  };
}

export const isNativeShutdownNavigation = error => error?.code === 'ISIR_NATIVE_CDP_SHUTDOWN_NAVIGATION' &&
  error.cdpMethod === 'Runtime.evaluate' && error.cdpCode === -32000;
