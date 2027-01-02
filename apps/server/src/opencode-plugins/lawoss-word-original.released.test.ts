// Alfa 56: model v 2 z 8 úprav sám poslal `edit_original` a zapísal do originálu. Skutočný engine musí ukázať kartu
// aj v YOLO, po zamietnutí originál neotvoriť na zápis a po povolení áno.
import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { wordOriginalRules } from "../lawoss/tool-permission-defaults.js";
import { nativeChatResponse, nativeDomainEngine } from "./native-domain-engine.test-support.js";

const ORIGINAL = "03_Drafty/Zmluva.docx", COPY = "03_Drafty/Zmluva.redlined.docx";
/** The app sends such a message with "Deny" (apps/app/src/lawoss/lite/word-original-card.ts); without it the turn would end. */
const REFUSAL = "The user does not want the original file changed. Use copy_to.";

for (const decision of ["reject", "once"] as const) {
  test.skipIf(!process.env.LEGALWORK_TEST_OPENCODE_BIN)(`edit_original ukáže kartu aj v YOLO: ${decision}`, async () => {
    const prompts: string[] = [], opened: unknown[] = [];
    const model = Bun.serve({ port: 0, async fetch(request) {
      const body = z.object({ messages: z.array(z.unknown()), tools: z.array(z.unknown()).default([]) }).parse(await request.json());
      if (!body.tools.length) return nativeChatResponse(undefined, 0);
      prompts.push(JSON.stringify(body.messages.slice(-1)));
      const input = prompts.length === 1 ? { path: ORIGINAL, edit_original: true } : decision === "reject" && prompts.length === 2 ? { path: ORIGINAL, copy_to: COPY } : undefined;
      return nativeChatResponse(input && { name: "inapp_documents_open", input }, prompts.length);
    } });
    const bridge = Bun.serve({ port: 0, async fetch(request) {
      const body = z.object({ actionId: z.string(), args: z.unknown() }).safeParse(await request.json().catch(() => null));
      if (body.success && body.data.actionId === "documents.open") opened.push(body.data.args);
      return Response.json({ ok: true, result: { ok: true, openFiles: [], surfaces: [], activeSurface: null } });
    } });
    const previous = process.env.LEGALWORK_UI_CONTROL_DISCOVERY;
    let host: Awaited<ReturnType<typeof nativeDomainEngine>> | undefined;
    try {
      host = await nativeDomainEngine({ binary: process.env.LEGALWORK_TEST_OPENCODE_BIN!, modelURL: model.url.origin + "/v1",
        plugins: [resolve(import.meta.dir, "legalwork-extensions-preview.ts")],
        setup: async (_config, root) => {
          process.env.LEGALWORK_UI_CONTROL_DISCOVERY = join(root, "ui-control.json");
          await writeFile(process.env.LEGALWORK_UI_CONTROL_DISCOVERY, JSON.stringify({ baseUrl: bridge.url.origin, token: "synthetic" }));
        },
        configuration: { agents: { legalwork: { mode: "primary" } }, permissions: [{ action: "*", resource: "*", effect: "allow" }, ...wordOriginalRules([])] },
      });
      const session = await host.appClient.session.create({ location: host.location, agent: "legalwork", model: { providerID: "fixture", id: "fixture" } });
      await host.appClient.session.prompt({ sessionID: session.id, text: "V dokumente 03_Drafty/Zmluva.docx zmeň lehotu z 30 na 45 dní." });
      let card: Awaited<ReturnType<typeof host.client.permission.list>>[number] | undefined;
      for (const deadline = Date.now() + 20_000; !card && Date.now() < deadline; await Bun.sleep(50)) card = (await host.client.permission.list({ sessionID: session.id }))[0];
      expect(card).toMatchObject({ action: "lawoss_word_original", resources: [ORIGINAL], metadata: { lawossWordOriginal: { path: ORIGINAL } } });
      expect(opened).toEqual([]);
      await host.client.permission.reply({ sessionID: session.id, requestID: card!.id, decision, ...(decision === "reject" ? { message: REFUSAL } : {}) });
      await host.appClient.session.wait({ sessionID: session.id }, { signal: AbortSignal.timeout(20_000) });
      if (decision === "reject") expect(prompts[1]).toContain(REFUSAL);
      expect(opened).toEqual([decision === "once" ? { sessionId: session.id, path: ORIGINAL } : { sessionId: session.id, path: ORIGINAL, copyTo: COPY }]);
    } finally {
      await host?.close(); model.stop(true); bridge.stop(true);
      if (previous === undefined) delete process.env.LEGALWORK_UI_CONTROL_DISCOVERY; else process.env.LEGALWORK_UI_CONTROL_DISCOVERY = previous;
    }
  }, 60000);
}
