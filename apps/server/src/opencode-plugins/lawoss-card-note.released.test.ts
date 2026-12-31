// Alfa 55: model po otázke na úrok načítal skill kalkulačky a kartu obišiel. Skutočný engine musí poznámku doručiť modelu.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { nativeChatResponse, nativeDomainEngine } from "./native-domain-engine.test-support.js";

test.skipIf(!process.env.LEGALWORK_TEST_OPENCODE_BIN)("po načítaní skillu kalkulačky dostane model pokyn na kartu, pri inom skille nie", async () => {
  const prompts: string[] = [];
  const skills = ["kalkulacky-pravne-vypocty", "ina-vec"];
  const model = Bun.serve({ port: 0, async fetch(request) {
    const body = z.object({ messages: z.array(z.unknown()), tools: z.array(z.unknown()).default([]) }).parse(await request.json());
    if (!body.tools.length) return nativeChatResponse(undefined, 0);
    prompts.push(JSON.stringify(body.messages.slice(-1)));
    const id = skills[prompts.length - 1];
    return nativeChatResponse(id ? { name: "skill", input: { id } } : undefined, prompts.length);
  } });
  let host: Awaited<ReturnType<typeof nativeDomainEngine>> | undefined;
  const library = await realpath(await mkdtemp(join(tmpdir(), "lawoss-card-note-")));
  try {
    for (const id of skills) {
      await mkdir(join(library, id));
      await writeFile(join(library, id, "SKILL.md"), `---\nname: ${id}\ndescription: Test.\n---\n\nTELO-${id}\n`);
    }
    host = await nativeDomainEngine({ binary: process.env.LEGALWORK_TEST_OPENCODE_BIN!, modelURL: model.url.origin + "/v1",
      plugins: [resolve(import.meta.dir, "lawoss-view-tools.ts")],
      configuration: { agents: { legalwork: { mode: "primary" } }, permissions: [{ action: "*", resource: "*", effect: "allow" }], skills: [library] },
    });
    const session = await host.appClient.session.create({ location: host.location, agent: "legalwork", model: { providerID: "fixture", id: "fixture" } });
    await host.appClient.session.prompt({ sessionID: session.id, text: "Vypočítaj úrok z omeškania." });
    await host.appClient.session.wait({ sessionID: session.id }, { signal: AbortSignal.timeout(20000) });
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toContain("TELO-kalkulacky-pravne-vypocty");
    expect(prompts[1]).toContain("call lawoss_late_interest directly");
    expect(prompts[2]).toContain("TELO-ina-vec");
    expect(prompts[2]).not.toContain("lawoss_late_interest");
  } finally { await host?.close(); model.stop(true); await rm(library, { recursive: true, force: true }); }
}, 60000);
