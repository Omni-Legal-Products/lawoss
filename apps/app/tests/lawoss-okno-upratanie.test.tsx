/** @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { LegalworkServerError } from "../src/app/lib/legalwork-server";
import type { McpStatusMap } from "../src/app/types";
import { setLocale } from "../src/i18n";
import { MissingFileNotice, isMissingFileError } from "../src/lawoss/domains/artifacts/document-actions";
import { McpStatusList, McpStatusPopover, mcpProblemCount, mcpRows } from "../src/lawoss/lite/mcp-status-popover";
import { mcpRefreshInterval } from "../src/lawoss/lite/mcp-status-store";
import { ArtifactFrame } from "../src/react-app/domains/session/artifacts/artifact-frame";

const statuses: McpStatusMap = {
  slovlex: { status: "connected" }, cz_ares: { status: "pending" }, orsr: { status: "failed", error: "npm" },
  ruz: { status: "disabled" }, vlastny: { status: "needs_auth" },
};
const source = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

afterEach(() => setLocale("en"));

describe("Upratané okno (27. 12. 2026)", () => {
  test("zoznam nástrojov: čitateľné mená, problémy prvé, vypnuté nie; každý server raz", () => {
    const rows = mcpRows(statuses, "sk");
    expect(rows.map((row) => row.id).sort()).toEqual(["cz_ares", "orsr", "slovlex", "vlastny"]);
    expect(rows.at(-1)).toMatchObject({ id: "slovlex", state: "ready" });
    expect(rows.find((row) => row.id === "cz_ares")).toMatchObject({ name: "ARES", state: "starting" });
    expect(mcpProblemCount(rows)).toBe(2);
    expect(mcpRows(null, "sk")).toEqual([]);
    // Chevron7 „Len overovanie“ má vlastné meno servera, advokát aj tak vidí Chevron7.
    expect(mcpRows({ chevron7: { status: "connected" }, chevron7_overenie: { status: "connected" } }, "sk").map((row) => row.name)).toEqual(["Chevron7", "Chevron7"]);
    const html = renderToStaticMarkup(<McpStatusList rows={rows} locale="sk" />);
    expect(html).toContain("nejde");
    expect(html).toContain("treba sa prihlásiť");
    expect(html).toContain("spúšťa sa");
  });
  test("kým sa nástroje spúšťajú, stav sa číta po 2 s; zaseknutý nástroj neostane v rýchlom čítaní", () => {
    const interval = mcpRefreshInterval(60_000);
    expect(interval.next()).toBe(60_000);
    interval.seen({ slovlex: { status: "connected" }, orsr: { status: "pending" } });
    expect(interval.next()).toBe(2_000);
    interval.seen({ slovlex: { status: "connected" }, orsr: { status: "connected" } });
    expect(interval.next()).toBe(60_000);
    interval.seen({ orsr: { status: "pending" } });
    expect(Array.from({ length: 17 }, () => interval.next()).filter(ms => ms === 2_000)).toHaveLength(15);
    expect(interval.next()).toBe(60_000);
  });

  test("bez známych nástrojov ostáva v stavovom riadku len text", () => {
    const html = renderToStaticMarkup(<MemoryRouter><McpStatusPopover workspaceId="ws1" label="Pripravené" /></MemoryRouter>);
    expect(html).toContain("Pripravené");
    expect(html).not.toContain("<button");
  });
  test("Nastavenia v stavovom riadku len bez bočného panela; horná lišta má Pokročilé, nie jazyk", () => {
    const page = source("react-app/domains/session/chat/session-page.tsx");
    expect(page.match(/showSettingsButton \?\? !shellConfig\.sidebar/g)).toHaveLength(2);
    expect(page).toContain("<UiModeSwitch />");
    expect(page).not.toContain("LanguageSwitcher");
    expect(source("react-app/domains/session/panel/workspace-view-menu.tsx")).toContain("legalwork:native-menu:open-session-window");
  });
  test("chýbajúci súbor: jedna správa po slovensky; iné chyby ostávajú", () => {
    setLocale("sk");
    expect(isMissingFileError(new LegalworkServerError(404, "file_not_found", "File not found"))).toBe(true);
    expect(isMissingFileError(new LegalworkServerError(404, "workspace_not_found", "x"))).toBe(false);
    expect(isMissingFileError(new Error("File not found"))).toBe(false);
    const html = renderToStaticMarkup(<MissingFileNotice onRetry={() => {}} />);
    expect(html).toContain("Súbor sa nenašiel");
    expect(html).toContain("Možno bol presunutý alebo premenovaný.");
    expect(html).toContain("Skúsiť znova");
  });
  test("bez miesta v riadku kariet má dokument vlastnú hlavičku so všetkými akciami", () => {
    const html = renderToStaticMarkup(<ArtifactFrame title="Zmluva.docx" actions={<i>akcie</i>} close={<i>zavrieť</i>} expandable
      more={[{ id: "download", label: "Stiahnuť", icon: null, onClick: () => {} }]}>telo</ArtifactFrame>);
    for (const text of ["Zmluva.docx", "akcie", "zavrieť", "Stiahnuť", "telo"]) expect(html).toContain(text);
  });
});
