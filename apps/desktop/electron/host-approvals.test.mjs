import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createHostApprovalHandler } from "./host-approvals.mjs";

const request = {
  workspaceId: "workspace",
  action: "skills.delete",
  summary: "Delete skill demo",
  paths: ["/workspace/.opencode/skills/demo"],
  actor: { type: "remote", clientId: "client-1", scope: "collaborator" },
};

function hostWindow() {
  return Object.assign(new EventEmitter(), { isDestroyed: () => false });
}

test("shows the requester and affected paths with deny as default and cancel", async () => {
  const window = hostWindow();
  const handler = createHostApprovalHandler({
    getWindow: () => window,
    showMessageBox: async (parent, options) => {
      assert.equal(parent, window);
      assert.equal(options.defaultId, 0);
      assert.equal(options.cancelId, 0);
      assert.deepEqual(options.buttons, ["Deny", "Allow"]);
      assert.match(options.detail, /client-1/);
      assert.match(options.detail, /skills\.delete/);
      assert.match(options.detail, /\/workspace\/\.opencode\/skills\/demo/);
      return { response: 1 };
    },
  });
  assert.equal(await handler(request, new AbortController().signal), "allow");
  assert.equal(window.listenerCount("closed"), 0);
});

test("a missing or destroyed host window never opens a dialog", async () => {
  for (const window of [null, { isDestroyed: () => true }]) {
    const handler = createHostApprovalHandler({
      getWindow: () => window,
      showMessageBox: async () => assert.fail("dialog must not open"),
    });
    assert.equal(await handler(request, new AbortController().signal), "deny");
  }
});

test("closing the host window or cancelling the request aborts the dialog", async () => {
  for (const closeWindow of [true, false]) {
    const window = hostWindow();
    const controller = new AbortController();
    const handler = createHostApprovalHandler({
      getWindow: () => window,
      showMessageBox: async (_parent, options) => {
        if (closeWindow) window.emit("closed");
        else controller.abort();
        assert.equal(options.signal.aborted, true);
        return { response: 1 };
      },
    });
    assert.equal(await handler(request, controller.signal), "deny");
  }
});

test("a dismissed or failed dialog denies the request", async () => {
  for (const showMessageBox of [async () => ({ response: 0 }), async () => { throw new Error("unavailable"); }]) {
    const handler = createHostApprovalHandler({ getWindow: hostWindow, showMessageBox });
    assert.equal(await handler(request, new AbortController().signal), "deny");
  }
});

test("serializes dialogs and skips a cancelled request waiting in the queue", async () => {
  /** @type {(result: { response: number }) => void} */
  let finish = () => assert.fail("dialog must open first");
  let opened = 0;
  const handler = createHostApprovalHandler({
    getWindow: hostWindow,
    showMessageBox: () => {
      opened += 1;
      return new Promise((resolve) => { finish = resolve; });
    },
  });
  const first = handler(request, new AbortController().signal);
  const controller = new AbortController();
  const second = handler(request, controller.signal);
  await Promise.resolve();
  assert.equal(opened, 1);
  controller.abort();
  finish({ response: 1 });
  assert.equal(await first, "allow");
  assert.equal(await second, "deny");
  assert.equal(opened, 1);
});

test("public model confirmation uses bounded exact-context review, never the native message box", async () => {
  const window = hostWindow();
  const description = 'Target: http://127.0.0.1/v1/chat/completions\n' + '<img src="https://invalid.test/">'.repeat(400) + "EXACT-END";
  const handler = createHostApprovalHandler({getWindow: () => window,
    showMessageBox: async () => assert.fail("Long exact context cannot use the unbounded native sheet"),
    showContextReview: async (parent, options) => {
      assert.equal(parent, window);
      assert.equal(options.title, "Public AI request");
      assert.equal(options.message, "Send this public synthetic model request?");
      assert.ok(options.detail.includes(description));
      assert.ok(options.detail.endsWith(request.paths[0]));
      assert.equal(options.defaultId, 0);
      return {response: 1};
    }});
  assert.equal(await handler({...request, action: "ai.public.synthetic", description}, new AbortController().signal), "allow");
});

test("public context fails closed without review surface; long ordinary approvals use it too", async () => {
  const handler = createHostApprovalHandler({getWindow: hostWindow, showMessageBox: async () => assert.fail("No context fallback")});
  assert.equal(await handler({...request, action: "ai.public.synthetic", description: "full context"}, new AbortController().signal), "deny");
  let shown = false;
  const bounded = createHostApprovalHandler({getWindow: hostWindow, showMessageBox: async () => assert.fail("No native overflow"), showContextReview: async () => {shown = true; return {response: 0};}});
  assert.equal(await bounded({...request, description: "x".repeat(9000)}, new AbortController().signal), "deny");
  assert.equal(shown, true);
});

for (const action of ["ai.documents.synthetic", "ai.protected.synthetic", "ai.documents.protected", "ai.protected.document"]) {
  test(`short ${action} requests always use isolated full-context review and fail closed without it`, async () => {
    let shown = 0;
    const handler = createHostApprovalHandler({getWindow: hostWindow,
      showMessageBox: async () => assert.fail("Protected context cannot use the ordinary message box"),
      showContextReview: async (_parent, options) => {shown++; assert.match(options.detail, new RegExp(action.replaceAll(".", "\\."))); assert.ok(options.detail.includes("SHORT-EXACT-CONTEXT")); return {response: 1};}});
    assert.equal(await handler({...request, action, description: "SHORT-EXACT-CONTEXT"}, new AbortController().signal), "allow");
    assert.equal(shown, 1);
    const unavailable = createHostApprovalHandler({getWindow: hostWindow, showMessageBox: async () => assert.fail("No fallback to unreviewed native sheet")});
    assert.equal(await unavailable({...request, action, description: "SHORT-EXACT-CONTEXT"}, new AbortController().signal), "deny");
  });
}

test("Czech native approval localizes only host copy and keeps denial defaults and exact request details", async () => {
  /** @type {{buttons: string[], title: string, defaultId: number, cancelId: number, detail: string} | undefined} */
  let shown;
  const handler = createHostApprovalHandler({ getWindow: hostWindow, getLocale: () => "cs",
    showMessageBox: async (_parent, options) => { shown = options; return { response: 0 }; },
  });
  assert.equal(await handler(request, new AbortController().signal), "deny");
  assert.ok(shown);
  assert.deepEqual(shown.buttons, ["Odmítnout", "Povolit"]);
  assert.equal(shown.title, "Schválení LAWOSS");
  assert.equal(shown.defaultId, 0); assert.equal(shown.cancelId, 0);
  assert.ok(shown.detail.includes(request.summary));
  assert.ok(shown.detail.includes(request.paths[0]));
});

test("#552: verejná požiadavka AI je v okne hostiteľa v jazyku rozhrania, bez interného ID a s nezmeneným kontextom", async () => {
  const context = JSON.stringify({model: "qwen", messages: [{role: "user", content: "PUBLIC-CANARY"}]}, null, 2);
  const publicRequest = {...request, workspaceId: "__host_public_ai__", action: "ai.public.synthetic", actor: {type: "host"}, paths: [],
    summary: "Public text only → http://localhost:11434 — ollama/qwen. No client files, tools, shell or legal approval.", description: context,
    publicAi: {origin: "http://localhost:11434", endpoint: "http://localhost:11434/v1/chat/completions", providerId: "ollama", modelId: "qwen"}};
  const expected = {
    sk: ["Iba verejný text → http://localhost:11434 — ollama/qwen. Žiadne súbory klienta, nástroje, shell ani právne schválenie.", "Cieľ: http://localhost:11434/v1/chat/completions", "Úplný serializovaný systémový a správový kontext, ktorý sa odošle:"],
    cs: ["Pouze veřejný text → http://localhost:11434 — ollama/qwen. Žádné soubory klienta, nástroje, shell ani právní schválení.", "Cíl: http://localhost:11434/v1/chat/completions", "Úplný serializovaný systémový a zprávový kontext, který bude odeslán:"],
    en: ["Public text only → http://localhost:11434 — ollama/qwen. No client files, tools, shell or legal approval.", "Target: http://localhost:11434/v1/chat/completions", "Complete serialized system and message context to be sent:"],
    de: ["Nur öffentlicher Text → http://localhost:11434 — ollama/qwen. Keine Mandantendateien, Tools, Shell oder rechtliche Freigabe.", "Ziel: http://localhost:11434/v1/chat/completions", "Vollständiger serialisierter System- und Nachrichtenkontext, der gesendet wird:"],
  };
  for (const [locale, lines] of Object.entries(expected)) {
    let detail = "";
    const handler = createHostApprovalHandler({getWindow: hostWindow, getLocale: () => locale,
      showMessageBox: async () => assert.fail("Public context needs the review window"),
      showContextReview: async (_parent, options) => {detail = options.detail; return {response: 0};}});
    assert.equal(await handler(publicRequest, new AbortController().signal), "deny");
    assert.ok(detail.endsWith(`${lines.join("\n")}\n${context}`), `${locale}: ${detail}`);
    assert.ok(!detail.includes("__host_public_ai__"), locale);
    if (locale !== "en") assert.ok(!detail.includes(publicRequest.summary), locale);
  }
});

// 🟡 LAWOSS: datové schránky. Odoslanie má vlastný nadpis, otázku a tlačidlo; predvolená a zrušená voľba je zamietnutie.
test("sending a data message is asked in the interface language with its own title, question and Send button", async () => {
  const send = {
    workspaceId: "workspace", action: "isds.send", actor: { type: "host" },
    summary: "Odeslat datovou zprávu ze schránky „Kancelář“ (adv0001) do schránky soud001 – Okresní soud Syntetický",
    description: "Věc: Žaloba o zaplacení\nPřílohy (1, celkem 12 kB): zaloba.pdf\nOdeslání nelze vzít zpět.",
    paths: ["/klient/Spisy/2026-001/04_Vystupy/zaloba.pdf"],
  };
  const seen = [];
  for (const { locale, response } of [
    { locale: "cs", response: 1 }, { locale: "sk", response: 0 }, { locale: "en", response: 1 },
  ]) {
    const window = hostWindow();
    const handler = createHostApprovalHandler({
      getWindow: () => window, getLocale: () => locale,
      showMessageBox: async (_parent, options) => { seen.push(options); return { response }; },
    });
    assert.equal(await handler(send, new AbortController().signal), response === 1 ? "allow" : "deny");
  }
  assert.deepEqual(seen.map(options => [options.title, options.message, options.buttons, options.defaultId, options.cancelId, options.presentationKind]), [
    ["Odeslání datové zprávy", "Odeslat tuto datovou zprávu? Odeslání nelze vzít zpět.", ["Odmítnout", "Odeslat"], 0, 0, "dataBox"],
    ["Odoslanie dátovej správy", "Odoslať túto dátovú správu? Odoslanie sa nedá vziať späť.", ["Odmietnuť", "Odoslať"], 0, 0, "dataBox"],
    ["Send a data message", "Send this data message? It cannot be taken back.", ["Deny", "Send"], 0, 0, "dataBox"],
  ]);
  for (const text of ["soud001 – Okresní soud Syntetický", "Věc: Žaloba o zaplacení", "zaloba.pdf", "/klient/Spisy/2026-001/04_Vystupy/zaloba.pdf"]) assert.ok(seen[0].detail.includes(text), text);
});

test("data box sign-in warns before access in each host language and defaults to denial", async () => {
  for (const [locale, button, deadline] of [
    ["cs", "Přihlásit se", "lhůty"], ["sk", "Prihlásiť sa", "lehoty"], ["en", "Sign in", "deadlines"], ["de", "Anmelden", "Fristen"],
  ]) {
    let shown = false;
    const handler = createHostApprovalHandler({
      getWindow: hostWindow, getLocale: () => locale,
      showMessageBox: async (_window, options) => {
        assert.equal(options.presentationKind, "dataBoxSignIn");
        assert.ok(options.message.includes(deadline));
        assert.ok(options.detail.includes("adv0001"));
        assert.ok(options.detail.includes("9001"));
        assert.equal(options.buttons[1], button);
        assert.equal(options.defaultId, 0);
        assert.equal(options.cancelId, 0);
        shown = true;
        return { response: 0 };
      },
    });
    assert.equal(await handler({ workspaceId: "workspace", action: "isds.signIn", actor: { type: "host" },
      summary: "Schránka: Kancelář (adv0001)", description: "Importovat přijatou zprávu 9001.", paths: [],
    }, new AbortController().signal), "deny");
    assert.ok(shown);
  }
});
