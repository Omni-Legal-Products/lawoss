/** @jsxImportSource react */
// Onboarding nečaká (22. 12. 2026): skilly ostatných klientov bežia na pozadí a overovanie AI neblokuje ďalší krok.
import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { OkfSkillClient } from "../src/lawoss/okf/skill-refresh";
import { installSkillsInBackground } from "../src/lawoss/domains/onboarding/background-skills";
import { AssistantStepView } from "../src/lawoss/domains/onboarding/wizard/assistant-step";
import { wizardText } from "../src/lawoss/domains/onboarding/wizard/wizard-text";

function recordingClient(fail?: string) {
  const listed: string[] = [], written: string[] = [];
  const client: OkfSkillClient = {
    listSkills: async (id) => { listed.push(id); if (id === fail) throw new Error("disk"); return { items: [], skipped: [] }; },
    getSkill: async (_id, name) => ({ item: { name, path: "/", description: "", scope: "project" }, content: "" }),
    listSkillResources: async () => ({ items: [] }),
    getSkillResource: async (_id, _skill, name) => ({ item: { name, path: "/", size: 0, updatedAt: 0 }, content: "" }),
    upsertSkill: async (id, input) => { written.push(id); return { name: input.name, path: "/", description: "", scope: "project" }; },
    upsertSkillResource: async (_id, _skill, input) => ({ ok: true, name: input.name, path: "/", action: "added" }),
  };
  return { client, listed, written };
}

describe("skilly ostatných klientov na pozadí", () => {
  test("zlyhanie jedného klienta nezastaví ďalších a nič nevyhodí", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const f = recordingClient("b");
    await installSkillsInBackground(f.client, ["a", "b", "c"], "sk", () => false);
    expect(f.listed).toEqual(["a", "b", "c"]);
    expect(new Set(f.written)).toEqual(new Set(["a", "c"]));
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test("medzitým otvoreného klienta nechá na OkfWorkspaceSkillSync, ktorý obnoví aj engine", async () => {
    const f = recordingClient();
    await installSkillsInBackground(f.client, ["a", "b", "c"], "sk", (id) => id === "b" && f.listed.includes("a"));
    expect(f.listed).toEqual(["a", "c"]);
  });
});

describe("krok AI počas overovania", () => {
  const html = (slow = false) => renderToStaticMarkup(
    <AssistantStepView text={wizardText("sk")} locale="sk" model={{ state: "checking", slow }} boundariesOn={null} busy={false} onOpenAiSettings={() => {}} onContinue={() => {}} />,
  );

  test("tlačidlá nie sú vypnuté a krok povie, že overenie dobehne", () => {
    for (const view of [html(), html(true)]) {
      expect(view).toContain('<button type="button" class="lw-btn gold">Pripojiť poskytovateľa</button>');
      expect(view).toContain('<button type="button" class="lw-btn">Pokračovať</button>');
      expect(view).toContain("Môžete pokračovať, overenie dobehne na pozadí.");
    }
  });

  test("počas overovania netvrdí, že poskytovateľ nie je", () => {
    expect(html()).toContain("Zisťujem pripojených poskytovateľov");
    expect(html()).not.toContain("Zatiaľ žiadny poskytovateľ");
  });
});
