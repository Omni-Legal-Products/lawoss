import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatToolPaths, clientRootPath } from "./lawoss-case-paths.js";
import { extensionToolDefinitions } from "./legalwork-extensions-preview.js";
import type { OpenCodeContext } from "./office-plugin-shared.js";
import { adoptWikiAgentSecret } from "./wiki-agent-secret.js";

let root = "", client = "", matter = "";
const CASE = "Spisy/M022-lehota";

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-case-paths-")));
  client = join(root, "Klient"); matter = join(client, "Spisy", "M022-lehota");
  // Klient aj prípad majú priečinky s rovnakými menami, ako po založení v appke.
  for (const folder of ["01_Podklady", "03_Drafty"]) for (const base of [client, matter]) await mkdir(join(base, folder), { recursive: true });
  await writeFile(join(matter, "03_Drafty", "Zmluva-lehota-test.docx"), "prípad");
  await writeFile(join(client, "01_Podklady", "plna-moc.pdf"), "klient");
  for (const base of [client, matter]) await writeFile(join(base, "01_Podklady", "zmluva.pdf"), base);
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

test("chat prípadu: relatívna cesta platí od prípadu a zapíše sa od koreňa klienta", async () => {
  // Presné volanie z testu alfy 47, ktoré skončilo „File not found in this task's workspace.“
  expect(await clientRootPath("03_Drafty/Zmluva-lehota-test.docx", matter, client)).toBe(`${CASE}/03_Drafty/Zmluva-lehota-test.docx`);
  expect(await clientRootPath("./03_Drafty/Zmluva-lehota-test.docx", matter, client)).toBe(`${CASE}/03_Drafty/Zmluva-lehota-test.docx`);
  // Cesta už zapísaná od koreňa klienta sa nezdvojí.
  expect(await clientRootPath(`${CASE}/03_Drafty/Zmluva-lehota-test.docx`, matter, client)).toBe(`${CASE}/03_Drafty/Zmluva-lehota-test.docx`);
  // Rovnaké meno v prípade aj v koreni klienta: platí prípad, v ktorom chat beží.
  expect(await clientRootPath("01_Podklady/zmluva.pdf", matter, client)).toBe(`${CASE}/01_Podklady/zmluva.pdf`);
});

test("čo v prípade nie je, ostáva od koreňa klienta; chat klienta, absolútna cesta a cesta mimo klienta sa nemenia", async () => {
  expect(await clientRootPath("01_Podklady/plna-moc.pdf", matter, client)).toBe("01_Podklady/plna-moc.pdf");
  expect(await clientRootPath("03_Drafty/chyba.docx", matter, client)).toBe("03_Drafty/chyba.docx");
  expect(await clientRootPath("03_Drafty", matter, client)).toBe("03_Drafty");
  expect(await clientRootPath("01_Podklady/zmluva.pdf", client, client)).toBe("01_Podklady/zmluva.pdf");
  const absolute = join(matter, "03_Drafty", "Zmluva-lehota-test.docx");
  expect(await clientRootPath(absolute, matter, client)).toBe(absolute);
  expect(await clientRootPath("../../../Iny/x.docx", matter, client)).toBe("../../../Iny/x.docx");
});

test("nový súbor patrí do prípadu, keď tam je jeho priečinok", async () => {
  expect(await clientRootPath("03_Drafty/nova.docx", matter, client, "new")).toBe(`${CASE}/03_Drafty/nova.docx`);
  expect(await clientRootPath("nova.docx", matter, client, "new")).toBe(`${CASE}/nova.docx`);
  expect(await clientRootPath("Notes/nova.md", matter, client, "new")).toBe("Notes/nova.md");
});

test("priečinok klienta zapísaný cez odkaz vedie na ten istý prípad", async () => {
  if (process.platform === "win32") return;
  const alias = join(root, "Odkaz");
  await symlink(client, alias);
  expect(await clientRootPath("03_Drafty/Zmluva-lehota-test.docx", matter, alias)).toBe(`${CASE}/03_Drafty/Zmluva-lehota-test.docx`);
});

test("volanie nástroja zistí klienta chatu na serveri; bez servera ostanú cesty, ako prišli", async () => {
  const previous = process.env.LEGALWORK_SERVER_URL;
  let listed = 0;
  const api = Bun.serve({ port: 0, fetch() { listed += 1; return Response.json({ items: [{ id: "klient", path: client }] }); } });
  adoptWikiAgentSecret("case-paths-test");
  try {
    process.env.LEGALWORK_SERVER_URL = api.url.origin;
    const context = { sessionID: "ses_case", directory: matter };
    expect(await chatToolPaths(context, ["03_Drafty/Zmluva-lehota-test.docx", "01_Podklady/plna-moc.pdf"]))
      .toEqual([`${CASE}/03_Drafty/Zmluva-lehota-test.docx`, "01_Podklady/plna-moc.pdf"]);
    expect(listed).toBe(1);
    expect(await chatToolPaths({ sessionID: "ses_case" }, ["a.docx"])).toEqual(["a.docx"]);
    expect(listed).toBe(1);
    api.stop(true);
    expect(await chatToolPaths(context, ["03_Drafty/Zmluva-lehota-test.docx"])).toEqual(["03_Drafty/Zmluva-lehota-test.docx"]);
  } finally {
    api.stop(true);
    if (previous === undefined) delete process.env.LEGALWORK_SERVER_URL; else process.env.LEGALWORK_SERVER_URL = previous;
    adoptWikiAgentSecret("");
  }
});

test("inapp_documents_open a inapp_markdown_create v chate prípadu pracujú so súbormi prípadu", async () => {
  const sent: unknown[] = [], approved: string[] = [];
  const previous = { server: process.env.LEGALWORK_SERVER_URL, discovery: process.env.LEGALWORK_UI_CONTROL_DISCOVERY };
  const api = Bun.serve({ port: 0, async fetch(request) {
    if (new URL(request.url).pathname === "/workspaces") return Response.json({ items: [{ id: "klient", path: client }] });
    const body: unknown = await request.json();
    sent.push(body);
    return Response.json({ ok: true });
  } });
  const discovery = join(root, "ui-control.json");
  await writeFile(discovery, JSON.stringify({ baseUrl: api.url.origin, token: "t" }));
  adoptWikiAgentSecret("case-paths-test");
  try {
    process.env.LEGALWORK_SERVER_URL = api.url.origin;
    process.env.LEGALWORK_UI_CONTROL_DISCOVERY = discovery;
    const tools = extensionToolDefinitions();
    const context: OpenCodeContext = { sessionID: "ses_case", directory: matter, ask: async ({ patterns }) => { approved.push(...patterns); } };
    await tools.inapp_documents_open.execute({ path: "03_Drafty/Zmluva-lehota-test.docx" }, context);
    await tools.inapp_documents_open.execute({ path: "01_Podklady/plna-moc.pdf", copy_to: "03_Drafty/plna-moc.pdf" }, context);
    await tools.inapp_documents_open.execute({ path: "03_Drafty/Zmluva-lehota-test.docx", connection_id: "team:s3" }, context);
    await tools.inapp_markdown_create.execute({ path: "03_Drafty/poznamka.md", content: "# P", complete: true }, context);
    expect(sent).toMatchObject([
      { actionId: "documents.open", args: { path: `${CASE}/03_Drafty/Zmluva-lehota-test.docx` } },
      { actionId: "documents.open", args: { path: "01_Podklady/plna-moc.pdf", copyTo: `${CASE}/03_Drafty/plna-moc.pdf` } },
      { actionId: "documents.open", args: { path: "03_Drafty/Zmluva-lehota-test.docx", connectionId: "team:s3" } },
      { actionId: "markdown.create", args: { path: `${CASE}/03_Drafty/poznamka.md` } },
    ]);
    // Karta schválenia ukáže ten istý súbor, ktorý sa zapíše.
    expect(approved).toEqual([`${CASE}/03_Drafty/plna-moc.pdf`, `${CASE}/03_Drafty/poznamka.md`]);
  } finally {
    api.stop(true);
    if (previous.server === undefined) delete process.env.LEGALWORK_SERVER_URL; else process.env.LEGALWORK_SERVER_URL = previous.server;
    if (previous.discovery === undefined) delete process.env.LEGALWORK_UI_CONTROL_DISCOVERY; else process.env.LEGALWORK_UI_CONTROL_DISCOVERY = previous.discovery;
    adoptWikiAgentSecret("");
  }
});
