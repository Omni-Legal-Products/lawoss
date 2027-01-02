import { describe, expect, test } from "bun:test";
import { BUNDLED_OKF_SKILL_HASHES } from "../src/lawoss/okf/bundled-skill-hashes";
import {
  NOVY_SPIS_SKILL_NAME,
  OKF_CLI_RESOURCE_NAME,
  OKF_MEMORY_CLI_RESOURCE_NAME,
  OKF_PAMAT_SKILL_NAME,
  novySpisSkillBody,
  okfCliSource,
  okfMemoryCliSource,
  pamatSkillBody,
  usporiadajSpisSkillBody,
  roztriedSpisSkillBody,
  VYSTUP_SKILL_NAME,
  vystupSkillBody,
} from "../src/lawoss/okf/skill-bundle";
import { okfSkillBodyHash, refreshOkfSkills, type OkfSkillClient } from "../src/lawoss/okf/skill-refresh";

const stored = (content: string) => `---\nname: x\ndescription: y\n---\n${content}`;
type Installed = { content: string; scope?: "project" | "global"; resources: Map<string, string> };

function fixture(installed: Record<string, Installed>) {
  const writes: string[] = [];
  const client: OkfSkillClient = {
    listSkills: async () => ({ items: Object.entries(installed).map(([name, skill]) => ({ name, path: `/${name}`, description: "", scope: skill.scope ?? "project" })), skipped: [] }),
    getSkill: async (_id, name) => {
      const skill = installed[name];
      if (!skill) throw new Error("missing");
      return { item: { name, path: `/${name}`, description: "", scope: "project" }, content: skill.content };
    },
    upsertSkill: async (_id, payload) => {
      writes.push(`skill:${payload.name}`);
      installed[payload.name] = { content: stored(payload.content), resources: installed[payload.name]?.resources ?? new Map() };
      return { name: payload.name, path: "/", description: "", scope: "project" };
    },
    listSkillResources: async (_id, skill) => ({ items: [...(installed[skill]?.resources.keys() ?? [])].map((name) => ({ name, path: `/${name}`, size: 1, updatedAt: 0 })) }),
    // Ako server: netextový zdroj (okf.js) sa v utf8 nedá čítať (415), v base64 áno.
    getSkillResource: async (_id, skill, name, encoding = "utf8") => {
      const content = installed[skill]?.resources.get(name) ?? "";
      if (encoding !== "base64" && name.endsWith(".js")) throw new Error('415 {"code":"resource_not_text"}');
      return { item: { name, path: `/${name}`, size: 1, updatedAt: 0 }, content: encoding === "base64" ? Buffer.from(content).toString("base64") : content };
    },
    upsertSkillResource: async (_id, skill, payload) => {
      writes.push(`resource:${skill}/${payload.name}`);
      installed[skill]?.resources.set(payload.name, payload.content ?? "");
      return { ok: true, name: payload.name, path: "/", action: "updated" };
    },
  };
  return { client, writes, installed };
}
const novy = { name: NOVY_SPIS_SKILL_NAME, body: novySpisSkillBody("sk"), resource: OKF_CLI_RESOURCE_NAME, source: okfCliSource() };
const pamat = { name: OKF_PAMAT_SKILL_NAME, body: pamatSkillBody(), resource: OKF_MEMORY_CLI_RESOURCE_NAME, source: okfMemoryCliSource() };
const current = (skill: typeof novy, resource = skill.source): Installed => ({ content: stored(skill.body.content), resources: new Map([[skill.resource, resource]]) });

describe("OKF bundle refresh in an existing workspace", () => {
  test("every currently bundled SKILL.md body is a known bundled version", async () => {
    for (const body of [novySpisSkillBody("sk"), novySpisSkillBody("cs"), pamatSkillBody(), usporiadajSpisSkillBody(), roztriedSpisSkillBody("sk"), roztriedSpisSkillBody("cs"), vystupSkillBody()]) {
      const hash = await okfSkillBodyHash(stored(body.content));
      expect({ hash, known: BUNDLED_OKF_SKILL_HASHES.has(hash) }).toEqual({ hash, known: true });
    }
  });

  test("skill zdedený z kancelárie (zápis 404 skill_not_found) otvorenie klienta nezhodí (skúška 16. 12. 2026)", async () => {
    const f = fixture({ "novy-spis": current(novy, "old cli"), "okf-pamat": current(pamat, "old memory cli") });
    f.client.upsertSkillResource = async () => { throw Object.assign(new Error("Skill not found: novy-spis"), { code: "skill_not_found" }); };
    expect(await refreshOkfSkills(f.client, "w", [novy, pamat])).toEqual({ modified: [], written: [] });
    // Starší zdedený SKILL.md: server odmietne zápis mimo priečinka klienta.
    const g = fixture({ "novy-spis": { content: stored("# old body"), resources: new Map() } });
    g.client.upsertSkill = async () => { throw Object.assign(new Error("Path must remain inside the workspace"), { code: "invalid_path" }); };
    await expect(refreshOkfSkills(g.client, "w", [novy], new Set([await okfSkillBodyHash(stored("# old body"))]))).resolves.toEqual({ modified: [], written: [] });
    // Iná chyba sa ďalej hlási.
    f.client.upsertSkillResource = async () => { throw Object.assign(new Error("disk"), { code: "write_failed" }); };
    await expect(refreshOkfSkills(f.client, "w", [novy])).rejects.toThrow("disk");
  });

  test("hash ignores frontmatter and line endings of the stored file", async () => {
    expect(await okfSkillBodyHash("---\r\nname: a\r\n---\r\n# Body\r\n")).toBe(await okfSkillBodyHash("# Body\n"));
  });

  test("installs a missing skill with its resource", async () => {
    const f = fixture({});
    expect(await refreshOkfSkills(f.client, "w", [novy])).toEqual({ modified: [], written: ["novy-spis"] });
    expect(f.writes).toEqual(["skill:novy-spis", "resource:novy-spis/okf.js"]);
  });

  test("leaves an up-to-date skill untouched", async () => {
    const f = fixture({ "novy-spis": current(novy), "okf-pamat": current(pamat) });
    expect(await refreshOkfSkills(f.client, "w", [novy, pamat])).toEqual({ modified: [], written: [] });
    expect(f.writes).toEqual([]);
  });

  test("refreshes okf.js and okf-memory.js when they differ from the bundle", async () => {
    const f = fixture({ "novy-spis": current(novy, "old cli"), "okf-pamat": current(pamat, "old memory cli") });
    await refreshOkfSkills(f.client, "w", [novy, pamat]);
    expect(f.writes).toEqual(["resource:novy-spis/okf.js", "resource:okf-pamat/okf-memory.js"]);
    expect(f.installed["okf-pamat"]?.resources.get("okf-memory.js")).toBe(okfMemoryCliSource());
  });

  test("replaces SKILL.md that equals a previously bundled version", async () => {
    const previous = "# okf-pamat\nOlder bundled text.\n";
    const known = new Set([await okfSkillBodyHash(previous)]);
    const f = fixture({ "okf-pamat": { ...current(pamat), content: stored(previous) } });
    expect(await refreshOkfSkills(f.client, "w", [pamat], known)).toEqual({ modified: [], written: ["okf-pamat"] });
    expect(f.writes).toEqual(["skill:okf-pamat"]);
    expect(await okfSkillBodyHash(f.installed["okf-pamat"]?.content ?? "")).toBe(await okfSkillBodyHash(pamat.body.content));
  });

  test("keeps a customized SKILL.md, reports it, and still refreshes its resource", async () => {
    const custom = stored("# okf-pamat\nMy own instructions.\n");
    const f = fixture({ "okf-pamat": { content: custom, resources: new Map([["okf-memory.js", "old"]]) } });
    expect(await refreshOkfSkills(f.client, "w", [pamat])).toEqual({ modified: ["okf-pamat"], written: [] });
    expect(f.installed["okf-pamat"]?.content).toBe(custom);
    expect(f.writes).toEqual(["resource:okf-pamat/okf-memory.js"]);
  });

  test("never touches a global skill", async () => {
    const f = fixture({ "okf-pamat": { ...current(pamat, "old"), scope: "global" } });
    expect(await refreshOkfSkills(f.client, "w", [pamat])).toEqual({ modified: [], written: [] });
    expect(f.writes).toEqual([]);
  });

  test("a resource the server will not read as text (okf.js, 415) is rewritten instead of failing (D1 2026-10-05)", async () => {
    const f = fixture({ [novy.name]: current(novy, "old cli") });
    f.client.getSkillResource = async () => { throw new Error('415 {"code":"resource_not_text"}'); };
    await expect(refreshOkfSkills(f.client, "ws", [novy])).resolves.toEqual({ modified: [], written: [] });
    expect(f.writes).toEqual([`resource:${novy.name}/${novy.resource}`]);
    expect(f.installed[novy.name]?.resources.get(novy.resource)).toBe(novy.source);
  });

  test("an unchanged okf.js is read as base64 and not rewritten on every refresh (#255 E4)", async () => {
    const f = fixture({ [novy.name]: current(novy) });
    await expect(refreshOkfSkills(f.client, "ws", [novy])).resolves.toEqual({ modified: [], written: [] });
    expect(f.writes).toEqual([]);
  });

  test("the server's managed resources block is not a customization (D1 2026-10-05)", async () => {
    const block = "\n\n<!-- legalwork:resources:start -->\n## Attached resources\n\n- `resources/okf.js`\n<!-- legalwork:resources:end -->\n";
    expect(BUNDLED_OKF_SKILL_HASHES.has(await okfSkillBodyHash(stored(novy.body.content) + block))).toBe(true);
    const f = fixture({ [novy.name]: { content: stored(novy.body.content) + block, resources: new Map([[novy.resource, novy.source]]) } });
    await expect(refreshOkfSkills(f.client, "ws", [novy])).resolves.toEqual({ modified: [], written: [] });
    expect(f.writes).toEqual([]);
  });
});

describe("alfa 2 B1: skilly pred zmenou sa pri otvorení klienta aktualizujú", () => {
  // Telá z integračnej vetvy pred B1 (78df57e5), uložené ako fixtúra, aby test nezávisel od histórie gitu.
  const before = (file: string) => Bun.file(new URL(`./fixtures/okf-skills-pred-b1/${file}`, import.meta.url)).text();
  const cases = [
    { name: "roztried-spis", file: "roztried-spis.sk.md", body: () => roztriedSpisSkillBody("sk") },
    { name: "roztried-spis", file: "roztried-spis.cs.md", body: () => roztriedSpisSkillBody("cs") },
    { name: "usporiadaj-spis", file: "usporiadaj-spis.md", body: () => usporiadajSpisSkillBody() },
  ];
  for (const item of cases) test(`${item.file}: nezmenená stará verzia → updated, nie customized`, async () => {
    const skill = { name: item.name, body: item.body(), resource: OKF_CLI_RESOURCE_NAME, source: okfCliSource() };
    const f = fixture({ [item.name]: { content: await before(item.file), resources: new Map([[OKF_CLI_RESOURCE_NAME, okfCliSource()]]) } });
    expect(await refreshOkfSkills(f.client, "w", [skill])).toEqual({ modified: [], written: [item.name] });
    expect(f.installed[item.name]?.content).toContain("lawoss_files");
  });
});

test("rýchla akcia dokumentu neprepíše upravený /vystup-dokumentu, chýbajúci doplní", async () => {
  const { installVystupSkill } = await import("../src/lawoss/lite/pages/matter-page");
  const custom = stored("Vlastný postup kancelárie.");
  const edited = fixture({ [VYSTUP_SKILL_NAME]: { content: custom, resources: new Map() } });
  await installVystupSkill(edited.client, "ws");
  expect(edited.installed[VYSTUP_SKILL_NAME]!.content).toBe(custom);
  expect(edited.writes).not.toContain(`skill:${VYSTUP_SKILL_NAME}`);
  const missing = fixture({});
  await installVystupSkill(missing.client, "ws");
  expect(missing.installed[VYSTUP_SKILL_NAME]!.content).toBe(stored(vystupSkillBody().content));
  expect([...missing.installed[VYSTUP_SKILL_NAME]!.resources.keys()]).toHaveLength(1);
});
