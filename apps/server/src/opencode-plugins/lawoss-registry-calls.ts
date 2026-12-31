import type { Plugin } from "@opencode/plugin";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import type { RegistryReply, UnverifiedReason } from "@legalwork/types/lawoss-company-check";

/**
 * LAWOSS (návrh č. 99): nástroj appky zavolá nástroj registra (MCP) sám, bez toho, aby dlhá odpoveď prešla konverzáciou.
 * Povolenia sa neobchádzajú: engine pri každom volaní vyhodnotí pravidlo pre `<server>_<nástroj>` rovnako, ako keby
 * ho volal model (overené na engine 2.1.4). Každá prekážka sa vráti ako dôvod, nikdy ako prázdna odpoveď registra.
 *
 * Z `@legalwork/types` sem patria len typy; hodnoty smie použiť iba súbor, ktorý build zabalí.
 */
export type RegistryTool = { server: string; tool: string };
export type RegistryResult = RegistryReply | { ok: false; reason: "not_found" };

type EngineTool = Awaited<ReturnType<Plugin.Context["tool"]["list"]>>[number];
const CONNECT_WAIT_MS = 20_000;
const POLL_MS = 250;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function reasonOf(code: string): UnverifiedReason | "not_found" {
  if (/NOT_FOUND/.test(code)) return "not_found";
  if (/AUTH/.test(code)) return "no_key";
  if (/TIMEOUT/.test(code)) return "timeout";
  if (/LIMIT|RATE|BUSY|CONCURREN/.test(code)) return "limit";
  return "no_answer";
}

/** Chybová obálka doplnku: `{ ok:false, code }` alebo `{ ok:false, error_code }`. */
function failureOf(value: unknown): RegistryResult | null {
  if (!isRecord(value) || value.ok !== false) return null;
  const code = value.error_code ?? value.code;
  return { ok: false, reason: typeof code === "string" ? reasonOf(code.toUpperCase()) : "no_answer" };
}

const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return text; } };

export function registryValue(result: { content?: unknown; output?: unknown }): unknown {
  const content = typeof result.content === "string" ? result.content
    : Array.isArray(result.content) ? result.content.flatMap((part) => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n") : "";
  if (content) return parse(content);
  return typeof result.output === "string" ? parse(result.output) : result.output;
}

export async function registryCaller(ctx: Plugin.Context, call: ToolContext, directory: string, wanted: readonly RegistryTool[]) {
  const location = { directory };
  const states = async () => new Map((await ctx.mcp.list({ location }, { signal: call.signal })).data.map((server) => [server.name, server.status.status] as const));
  // Doplnok z Marketplace má pevné meno servera. Rovnaký nástroj môže prísť aj z vlastného konektora advokáta;
  // nájde sa podľa mena nástroja, ale len ak meno registra už nesie (`ru_get_by_ico`, nie `lookup_by_ico`).
  const find = (tools: readonly EngineTool[], { server, tool }: RegistryTool) =>
    tools.find((item) => item.id === `${server}_${tool}`) ?? (tool.startsWith(`${server.split("_")[0]}_`) ? tools.find((item) => item.id.endsWith(`_${tool}`)) : undefined);

  let servers = await states();
  let tools = await ctx.tool.list();
  const deadline = Date.now() + CONNECT_WAIT_MS;
  const starting = () => wanted.some((item) => !find(tools, item) && ["pending", "connected"].includes(servers.get(item.server) ?? ""));
  while (starting() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    call.signal.throwIfAborted();
    [servers, tools] = await Promise.all([states(), ctx.tool.list()]);
  }

  const missing = (server: string): UnverifiedReason => {
    const status = servers.get(server);
    if (status === undefined) return "not_installed";
    if (status === "disabled") return "turned_off";
    if (status === "needs_auth") return "needs_sign_in";
    return status === "failed" ? "no_answer" : "timeout";
  };

  return async (target: RegistryTool, input: Record<string, unknown>, timeoutMs: number): Promise<RegistryResult> => {
    const tool = find(tools, target);
    if (!tool) return { ok: false, reason: missing(target.server) };
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([call.signal, timeout]);
    let stop = () => {};
    // Čas platí aj vtedy, keď doplnok zrušenie ignoruje.
    const expired = new Promise<never>((_, reject) => { stop = () => reject(signal.reason); signal.addEventListener("abort", stop, { once: true }); });
    try {
      const value = registryValue(await Promise.race([tool.execute(input, { ...call, signal, progress: async () => {} }), expired]));
      return failureOf(value) ?? { ok: true, value };
    } catch (error) {
      call.signal.throwIfAborted();
      if (timeout.aborted) return { ok: false, reason: "timeout" };
      const message = error instanceof Error ? error.message : isRecord(error) && typeof error.message === "string" ? error.message : "";
      if (/^Unable to execute /.test(message)) return { ok: false, reason: "not_permitted" };
      return failureOf(parse(message)) ?? { ok: false, reason: reasonOf(message.toUpperCase()) };
    } finally { signal.removeEventListener("abort", stop); }
  };
}
