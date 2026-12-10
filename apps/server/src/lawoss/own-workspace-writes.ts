import type { ServerConfig } from "../types.js";

/**
 * LAWOSS: the server writes the client's `.opencode/opencode.json` projection itself (upstream v0.3.26
 * writes no project file there). The running reload watcher registers here and takes the written settings as its new
 * config baseline, so the write is not reported to the app as a change to reload for.
 */
type Scope = <T>(workspaceId: string, work: () => Promise<T>) => Promise<T>;
const scopes = new WeakMap<ServerConfig, Scope>();

export function registerOwnWorkspaceWrites(config: ServerConfig, scope: Scope): () => void {
  scopes.set(config, scope);
  return () => { if (scopes.get(config) === scope) scopes.delete(config); };
}

export function withOwnWorkspaceWrite<T>(config: ServerConfig, workspaceId: string, work: () => Promise<T>): Promise<T> {
  const scope = scopes.get(config);
  return scope ? scope(workspaceId, work) : work();
}
