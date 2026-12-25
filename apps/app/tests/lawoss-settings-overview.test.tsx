import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsTab } from "@/app/types";
import { t } from "@/i18n";
import { countAt, CountUp, dayPart } from "../src/lawoss/delight/delight";
import { SettingsOverviewView, readinessTiles, registersState, type SettingsLive } from "../src/lawoss/domains/settings/overview";
import { SETTINGS_GROUPS, groupSettingsTabs, searchSettings } from "../src/lawoss/domains/settings/settings-map";
import { HIDDEN_SETTINGS_TABS } from "../src/lawoss/feature-flags";
import { currentUiMode, setUiMode } from "../src/lawoss/lite/ui-mode";
import { getGlobalSettingsTabs, getSettingsTabDescription, getSettingsTabLabel, getWorkspaceSettingsTabs } from "../src/react-app/domains/settings/shell/settings-page";

const before = currentUiMode();
beforeEach(() => setUiMode("pro"));
afterEach(() => setUiMode(before));

const live = (over: Partial<SettingsLive> = {}): SettingsLive => ({
  providers: ["Mistral"], registers: { state: "ready", ready: 3, total: 3 }, lawyer: "Mgr. Jana Vzorová",
  yolo: { enabled: false, locked: false, source: "default" }, version: "0.2.1", update: null, workspace: "Kancelária Vzorová", ...over,
});
const html = (over: Partial<SettingsLive> = {}, query = "") =>
  renderToStaticMarkup(<SettingsOverviewView live={live(over)} developerMode={false} onNavigate={() => {}} initialQuery={query} />);
const sk = (key: string) => t(key, "sk");
const search = (query: string, tabs: SettingsTab[] = SETTINGS_GROUPS.flatMap((group) => [...group.tabs])) =>
  searchSettings(query, tabs, (tab) => tab === "permissions" ? sk("settings.tab_permissions") : tab === "ai" ? sk("settings.tab_ai") : tab, () => "", sk);

describe("mapa nastavení", () => {
  test("každá karta bočného panela je v mape práve raz a žiadna sa nestratí", () => {
    const mapped = SETTINGS_GROUPS.flatMap((group) => group.tabs);
    expect(new Set(mapped).size).toBe(mapped.length);
    const shown = [...getWorkspaceSettingsTabs(), ...getGlobalSettingsTabs(true)];
    expect(shown.filter((tab) => !mapped.includes(tab))).toEqual([]);
    expect(groupSettingsTabs(shown).flatMap((group) => group.tabs).sort()).toEqual([...shown].sort());
  });

  test("neznáma karta z upstreamu skončí v Aplikácii, prázdna skupina sa neukáže", () => {
    expect(groupSettingsTabs(["ai", "recovery"]).map((group) => [group.id, group.tabs])).toEqual([["tools", ["ai"]], ["app", ["recovery"]]]);
  });
});

describe("hľadanie", () => {
  test("bez diakritiky, so skloňovaním a podľa voľby vnútri karty", () => {
    expect(search("priecinky")[0]?.tab).toBe("permissions");
    expect(search("PRIEČINKOV")[0]?.tab).toBe("permissions");
    expect(search("yolo").map((hit) => hit.title)).toContain("YOLO Mode");
    expect(search("ollama")[0]?.tab).toBe("ai");
    expect(search("   ")).toEqual([]);
    expect(search("xylofón")).toEqual([]);
  });

  test("ukáže len karty, ktoré appka má: skryté plochy upstreamu nikdy", () => {
    for (const query of ["", "a", "nahrávanie", "účet", "Eigenwelt"]) {
      const out = html({}, query);
      for (const tab of HIDDEN_SETTINGS_TABS) expect(out).not.toContain(`data-lw-delight="${tab}"`);
    }
  });

  test("každá voľba v hľadaní má skutočný text", () => {
    for (const query of ["o", "s", "m", "z", "n"]) for (const hit of search(query)) expect(hit.title).not.toMatch(/^(lawoss|settings|cost|workspace|personalisation)\./);
  });
});

describe("stav navrchu", () => {
  const tones = (over: Partial<SettingsLive>) => Object.fromEntries(readinessTiles(live(over), (key) => key).map((tile) => [tile.id, tile.tone]));

  test("pripravené len keď je nastavený model, registre aj meno", () => {
    expect(html()).toContain('data-state="ready"');
    expect(html({ providers: [] })).toContain('data-state="todo"');
    expect(html({ registers: { state: "failing", failing: 1, total: 3 } })).toContain('data-state="todo"');
  });

  test("neznámy stav nie je ani hotový, ani chyba", () => {
    expect(tones({ providers: null, registers: null, lawyer: undefined, yolo: null })).toEqual({ model: "unknown", registers: "unknown", office: "unknown", approvals: "unknown" });
    expect(html({ providers: null })).toContain('data-state="pending"');
    expect(registersState(null)).toBeNull();
    expect(registersState({})).toBe("none");
  });

  test("zapnuté YOLO sa ukáže, ale nepočíta sa ako nedokončené nastavenie", () => {
    expect(tones({ yolo: { enabled: true, locked: false, source: "user" } }).approvals).toBe("warn");
    expect(html({ yolo: { enabled: true, locked: false, source: "user" } })).toContain('data-state="ready"');
  });
});

describe("názvy", () => {
  test("popis karty nekončí dvojitou bodkou a priečinky sa nepletú s nástrojmi", () => {
    expect(html()).not.toContain("..<");
    expect(sk("settings.tab_permissions")).not.toBe(sk("settings.tab_safety"));
    for (const tab of getGlobalSettingsTabs(false)) {
      expect(getSettingsTabLabel(tab)).not.toBe("");
      expect(getSettingsTabDescription(tab)).not.toContain("OpenCode");
    }
  });
});

describe("animované detaily", () => {
  test("počítadlo má v prvom HTML konečnú hodnotu a skončí presne na nej", () => {
    expect(renderToStaticMarkup(<CountUp id="test" value={12} />)).toBe('<span class="lw-count-up">12</span>');
    expect([countAt(0, 7, 0), countAt(0, 7, 1), countAt(9, 2, 3)]).toEqual([0, 7, 2]);
  });
  test("slnko cez deň, mesiac v noci", () => {
    expect([3, 7, 12, 19, 23].map(dayPart)).toEqual(["night", "morning", "day", "evening", "night"]);
  });
});
