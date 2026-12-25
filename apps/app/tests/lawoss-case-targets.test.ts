import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { clickedChatTarget, resolveChatTargets } from "../src/lawoss/chat/case-targets";
import { canOpenArtifact, getArtifactsFromMessages } from "../src/lib/artifacts";
import { deriveOpenTargets, resolveHrefOpenTarget, type OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";
import { resolveWorkspaceArtifactTargets } from "../../server/src/routes/files";

const matter = "Spisy/M001-uhrada";
let clientRoot = "", calls = 0;
const chat = (folder: string) => ({
  workspaceId: "ws", clientRoot, workspaceRoot: folder ? join(clientRoot, folder) : clientRoot,
  client: { resolveArtifacts: async (_id: string, targets: unknown) => { calls += 1; return { items: await resolveWorkspaceArtifactTargets(clientRoot, targets) as never }; } },
});
const file = (value: string): OpenTarget => ({ id: `file:${value.toLowerCase()}`, kind: "file", value, name: value.split("/").at(-1)!, preview: "pdf", confidence: 95, reason: "message" });

beforeAll(async () => {
  clientRoot = await mkdtemp(join(tmpdir(), "lawoss-chat-pripadu-"));
  for (const path of ["_STATUS.md", "01_Podklady/zmluva.pdf", `${matter}/_STATUS.md`, `${matter}/01_Podklady/zmluva.pdf`, `${matter}/03_Drafty/2026-12-25 návrh.md`]) {
    await mkdir(dirname(join(clientRoot, path)), { recursive: true });
    await writeFile(join(clientRoot, path), "x");
  }
});
afterAll(() => rm(clientRoot, { recursive: true, force: true }));

test("chat prípadu nájde súbor od priečinka prípadu a dá mu prednosť pred rovnakým menom u klienta", async () => {
  const found = await resolveChatTargets(chat(matter), [file("01_Podklady/zmluva.pdf"), file("_STATUS.md"), file(`${matter}/03_Drafty/2026-12-25 návrh.md`), file("chyba.pdf")]);
  expect(found.filter((item) => item.exists).map((item) => item.value).sort()).toEqual([`${matter}/01_Podklady/zmluva.pdf`, `${matter}/03_Drafty/2026-12-25 návrh.md`, `${matter}/_STATUS.md`]);
  expect(found.find((item) => item.value === "chyba.pdf")?.exists).toBe(false);
});

test("chat klienta sa správa ako predtým: jeden dopyt a cesty od priečinka klienta", async () => {
  calls = 0;
  const found = await resolveChatTargets(chat(""), [file("01_Podklady/zmluva.pdf"), file("chyba.pdf")]);
  expect(calls).toBe(1);
  expect(found.map((item) => [item.value, item.exists])).toEqual([["01_Podklady/zmluva.pdf", true], ["chyba.pdf", false]]);
});

test("dokument, ktorý asistent zapísal v chate prípadu, má pod odpoveďou jednu kartu", async () => {
  const path = "03_Drafty/2026-12-25 návrh.md";
  const messages = [{ id: "m1", role: "assistant" as const, parts: [
    { type: "dynamic-tool" as const, toolName: "write", toolCallId: "c1", state: "output-available" as const, input: { path, content: "x" }, output: `Created file successfully: ${path}` },
    { type: "text" as const, text: `Hotovo, návrh je v súbore ${path}.` },
  ] }];
  const cards = (targets: OpenTarget[]) => getArtifactsFromMessages(messages, targets, { includeTargetFallbacks: false }).filter(canOpenArtifact);
  expect(cards(await resolveChatTargets(chat(matter), deriveOpenTargets(messages))).map((card) => card.legacy_target.value)).toEqual([`${matter}/${path}`]);
});

test("odkaz s medzerou v mene sa po kliknutí nájde v prípade a ponechá stranu", async () => {
  const link = resolveHrefOpenTarget("01_Podklady/zmluva.pdf#page=4", [])!;
  expect(await clickedChatTarget(chat(matter), [], link)).toMatchObject({ value: `${matter}/01_Podklady/zmluva.pdf`, exists: true, page: 4 });
  expect(await clickedChatTarget(chat(matter), [], resolveHrefOpenTarget("03_Drafty/2026-12-25%20n%C3%A1vrh.md", [])!)).toMatchObject({ value: `${matter}/03_Drafty/2026-12-25 návrh.md`, exists: true });
  calls = 0;
  expect(await clickedChatTarget(chat(""), [], link)).toBe(link);
  expect(calls).toBe(0);
});
