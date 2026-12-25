// LAWOSS #530: klient pripojený po štarte enginu na skutočnom engine v2 (voliteľné, LEGALWORK_TEST_OPENCODE_BIN = engine
// 2.1.4 s patchom project-stop, zostavené pluginy `pnpm --filter legalwork-server build:plugins`). Prvé nastavenie appky:
// engine beží len s domovským priestorom, klient s `.opencode/skills` pribudne neskôr. Prípad v priečinku klienta musí
// jeho skill vidieť bez reštartu appky. Údaje sú syntetické.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { startEmbeddedServer } from "../embedded.js";

const binary = process.env.LEGALWORK_TEST_OPENCODE_BIN;
const ready = !!binary && existsSync(join(import.meta.dir, "..", "..", "dist", "opencode-plugins", "legalwork-commands", "index.js"));
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

test.skipIf(!ready)("prípad klienta pripojeného po štarte enginu vidí skilly klienta bez reštartu appky", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lawoss-project-stop-live-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "domov"), client = join(root, "Klienti", "Tatran"), matter = join(client, "Spisy", "Úhrada");
  await Promise.all([home, matter, join(client, ".opencode", "skills", "a-skill")].map((path) => mkdir(path, { recursive: true })));
  await writeFile(join(client, ".opencode", "skills", "a-skill", "SKILL.md"), "---\nname: a-skill\ndescription: Syntetický skill\n---\nSyntetický skill\n");
  const previous = { LEGALWORK_DATA_DIR: process.env.LEGALWORK_DATA_DIR, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, OPENCODE_DB: process.env.OPENCODE_DB };
  process.env.LEGALWORK_DATA_DIR = join(root, "data"); process.env.XDG_CONFIG_HOME = join(root, "xdg"); delete process.env.OPENCODE_DB;
  cleanups.push(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const server = await startEmbeddedServer({
    host: "127.0.0.1", port: 0, configPath: join(root, "private", "server.json"), workspaces: [home],
    token: "client-token", hostToken: "host-token", logRequests: false, wordAddin: false,
    manageOpencode: true, opencodeBin: binary, opencodeDirectory: home, defaultApprovalMode: "auto",
  });
  cleanups.push(() => server.stop());
  const before = server.config.opencodeBaseUrl;
  const response = await fetch(`${server.url}/workspaces/local`, { method: "POST", signal: AbortSignal.timeout(30_000),
    headers: { "x-legalwork-host-token": "host-token", "content-type": "application/json" },
    body: JSON.stringify({ folderPath: client, name: "Tatran", preset: "starter", registerExisting: true }) });
  expect(response.status, await response.clone().text()).toBe(201);
  const id = server.config.workspaces.find((entry) => entry.path === client)!.id;
  const skills = z.object({ data: z.array(z.object({ name: z.string() }).passthrough()) });
  let listed: string[] = [];
  for (let attempt = 0; attempt < 120 && !listed.includes("a-skill"); attempt++) {
    // Počas výmeny enginu server krátko odpovedá chybou.
    const answer = await fetch(`${server.url}/workspace/${id}/opencode/api/skill?${new URLSearchParams({ "location[directory]": matter })}`,
      { headers: { authorization: "Bearer client-token" }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (answer?.ok) listed = skills.parse(await answer.json()).data.map((item) => item.name);
    if (!listed.includes("a-skill")) await Bun.sleep(250);
  }
  expect(listed).toContain("a-skill");
  expect(server.config.managedEngineProjectStops).toContain(client);
  expect(server.config.opencodeBaseUrl).not.toBe(before);
}, 120_000);
