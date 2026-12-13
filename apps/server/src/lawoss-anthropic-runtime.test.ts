import { describe, expect, test } from "bun:test";

import { buildLegalworkRuntimeConfigObject } from "./legalwork-runtime-config.js";

/**
 * Vstupná podmienka alfy (call 11. 9. 2026): engine ponúka Anthropic a LAWOSS ho nesmie zakázať.
 * Od 8. 12. 2026 (rozhodnutie MČ) sa Anthropic pripája len API kľúčom: podmienky Anthropic tretím stranám
 * nedovoľujú ponúkať prihlásenie predplatným Claude, preto žiadny plugin prihlásenia nie je zaregistrovaný.
 */
describe("LAWOSS: Anthropic v runtime konfigurácii enginu", () => {
  test("Anthropic nie je zakázaný a nijaký plugin neponúka prihlásenie predplatným Claude", async () => {
    const config = await buildLegalworkRuntimeConfigObject();
    const plugins = (Array.isArray(config.plugins) ? config.plugins : []).map(plugin => JSON.stringify(plugin));
    expect(plugins.filter(plugin => plugin.includes("anthropic-auth"))).toEqual([]);
    // Engine v2: a disabled provider is a native `provider.use` denial.
    const policies = Array.isArray(config.policies) ? config.policies : [];
    expect(policies).toContainEqual({ action: "provider.use", resource: "opencode", effect: "deny" });
    expect(policies).not.toContainEqual({ action: "provider.use", resource: "anthropic", effect: "deny" });
  });
});
