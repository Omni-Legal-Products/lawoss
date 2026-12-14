// LAWOSS: trezor schránok slovensko.sk a import správy do spisu. Syntetická brána v pamäti.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError } from "../../errors.js";
import { environmentsFor, type AddAccountInput } from "./account.js";
import { importedInputId, importMessage, line, uniqueNames } from "./import.js";
import { asApiError } from "./routes.js";
import { createMailboxStore } from "./store.js";
import { SlovenskoSkFailure } from "./errors.js";
import { addMessage, fakeGateway, PRIVATE_KEY_PEM, rawMessage } from "./test-fixtures.js";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), "lawoss-upvs-")); dirs.push(dir); return dir; };

const input: AddAccountInput = {
  label: "Kancelária", environment: "fix", gatewayUrl: "https://brana.example.com/", sub: "ico://sk/83130022",
  obo: "63c9fee6-33a7-43f9-8432-1e0fa6bffb55", privateKeyPem: PRIVATE_KEY_PEM,
};

async function setup() {
  const root = await temp();
  const gateway = fakeGateway();
  const store = createMailboxStore({ configPath: join(root, "config", "server.json") }, { clientFor: () => gateway.client, environments: ["fix"] });
  return { root, gateway, store };
}

test("alpha builds reach only UPVS FIX", () => {
  expect(environmentsFor("0.2.1-alpha.40.gdae6938")).toEqual(["fix"]);
  expect(environmentsFor("0.3.0")).toEqual(["fix", "prod"]);
});

test("a mailbox is saved only after the gateway accepts the key, and the key never leaves the store", async () => {
  const { root, gateway, store } = await setup();
  gateway.refuse = true;
  expect(await store.add(input).catch((error: unknown) => error instanceof SlovenskoSkFailure && error.code)).toBe("unauthorized");
  expect(await store.list()).toEqual([]);
  gateway.refuse = false;
  const account = await store.add(input);
  expect(account).toMatchObject({ label: "Kancelária", environment: "fix", credentialState: "ok" });
  expect(JSON.stringify(await store.list())).not.toContain("PRIVATE KEY");
  const vaultFiles = await readdir(join(root, "config"), { recursive: true });
  for (const file of vaultFiles.map(String).filter(name => name.endsWith(".vault"))) {
    expect((await readFile(join(root, "config", file))).includes(Buffer.from("PRIVATE KEY"))).toBe(false);
  }
  expect(await store.add(input).catch((error: unknown) => error instanceof ApiError && error.code)).toBe("slovensko_sk_account_exists");
});

test("a refused key is remembered, a later success clears it, and production is refused in alpha", async () => {
  const { gateway, store } = await setup();
  const account = await store.add(input);
  gateway.refuse = true;
  await store.use(account.id, client => client.listFolders()).catch(() => undefined);
  expect((await store.get(account.id)).credentialState).toBe("rejected");
  gateway.refuse = false;
  await store.use(account.id, client => client.listFolders());
  expect((await store.get(account.id)).credentialState).toBe("ok");
  expect(await store.add({ ...input, environment: "prod", sub: "ico://sk/1" }).catch((error: unknown) => error instanceof ApiError && error.code)).toBe("slovensko_sk_environment_unavailable");
  await store.remove(account.id);
  expect(await store.list()).toEqual([]);
});

test("a message lands in the intake folder with its original, decoded objects and a Slovak note, and gets a pending row", async () => {
  const { root, gateway, store } = await setup();
  const account = await store.add(input);
  addMessage(gateway, rawMessage(4898662475, "Uznesenie o nariadení pojednávania", [{ name: "uznesenie", content: "PDF-A" }, { name: "uznesenie.pdf", content: "PDF-B" }]));
  await mkdir(join(root, "Klient", "2026-001", "00_na_zatriedenie"), { recursive: true });
  const result = await store.use(account.id, (client, current) =>
    importMessage({ client, account: current, root: join(root, "Klient"), matter: "2026-001", messageId: 4898662475 }));
  expect(result).toMatchObject({ status: "imported", inputId: "IN-001", register: "2026-001/VSTUPY.md", folder: "2026-001/00_na_zatriedenie/IN-001" });
  const folder = join(root, "Klient", "2026-001", "00_na_zatriedenie", "IN-001");
  expect((await readdir(folder)).sort()).toEqual(["UPVS-FIX-4898662475.xml", "sprava.md", "uznesenie (2).pdf", "uznesenie.pdf", "Všeobecná agenda.xml"].sort());
  expect(await readFile(join(folder, "uznesenie.pdf"), "utf8")).toBe("PDF-A");
  const note = await readFile(join(folder, "sprava.md"), "utf8");
  expect(note).toContain("**Predmet:** Uznesenie o nariadení pojednávania");
  expect(note).toContain(`SHA-256 \`${createHash("sha256").update("PDF-B").digest("hex")}\``);
  expect(note).toContain("testovacie prostredie UPVS FIX");
  const register = await readFile(join(root, "Klient", "2026-001", "VSTUPY.md"), "utf8");
  expect(register).toMatch(/\| IN-001 \| \S+ \| schránka slovensko\.sk \| 00_na_zatriedenie\/IN-001\/UPVS-FIX-4898662475\.xml \| pending \| \|/);

  const again = await store.use(account.id, (client, current) =>
    importMessage({ client, account: current, root: join(root, "Klient"), matter: "2026-001", messageId: 4898662475 }));
  expect(again).toEqual({ status: "already_imported", inputId: "IN-001", register: "2026-001/VSTUPY.md" });
  expect(gateway.calls.filter(call => call.startsWith("getMessage"))).toHaveLength(1);
  expect(await readFile(join(root, "Klient", "2026-001", "VSTUPY.md"), "utf8")).toBe(register);
});

test("a case outside the client folder is refused before anything is downloaded", async () => {
  const { root, gateway, store } = await setup();
  const account = await store.add(input);
  await mkdir(join(root, "Klient"), { recursive: true });
  await writeFile(join(root, "mimo.txt"), "x");
  const outcome = await store.use(account.id, (client, current) =>
    importMessage({ client, account: current, root: join(root, "Klient"), matter: "../", messageId: 1 })).catch((error: unknown) => error);
  expect(outcome).toBeInstanceOf(Error);
  expect(gateway.calls.filter(call => call.startsWith("getMessage"))).toEqual([]);
});

test("register parsing, name collisions, note text and error mapping", () => {
  const register = "| ID | Přijato | Zdroj | Originál | Stav | Výsledné záznamy |\n|---|---|---|---|---|---|\n| IN-004 | t | schránka slovensko.sk | Iné/UPVS-7.xml | pending | |";
  expect(importedInputId(register, "UPVS-7.xml")).toBe("IN-004");
  expect(importedInputId(register, "UPVS-77.xml")).toBeNull();
  expect(uniqueNames(["sprava.md", "a.pdf", "A.pdf"], ["sprava.md"])).toEqual(["sprava (2).md", "a.pdf", "A (2).pdf"]);
  expect(line("riadok\n| `kód` ‮")).toBe("riadok kód");
  const mapped = asApiError(new SlovenskoSkFailure("gateway_unavailable", 503));
  expect(mapped instanceof ApiError && [mapped.status, mapped.code]).toEqual([503, "slovensko_sk_gateway_unavailable"]);
});
