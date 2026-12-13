import { join } from "node:path";
import { acquireRuntimeDbLifetime } from "../runtime-db-lifecycle.js";
import type { ServerConfig } from "../types.js";

export function backOfficeTestConfig(root: string, overrides: Partial<ServerConfig> = {}): ServerConfig {
  const config: ServerConfig = {
    configPath: join(root, "server.json"),
    host: "127.0.0.1",
    port: 0,
    token: "fixture",
    hostToken: "host",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: [],
    workspaces: [],
    authorizedRoots: [],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
    ...overrides,
  };
  // LAWOSS: cached runtime stores need a live database lifetime (runtime-db-lifecycle.ts). These upstream fixtures
  // model the running server, which holds one for its whole life; the fixture's temporary root is removed by the test.
  acquireRuntimeDbLifetime(config);
  return config;
}
