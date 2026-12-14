import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isHiddenSystemWorkspace, withoutHiddenSystemWorkspaces } from "../src/lawoss/hidden-workspaces";
import { preferRealWorkspace } from "../src/lawoss/home-workspace";

const home = { id: "ws_home", path: "/Users/a/Library/Application Support/LAWOSS/lawoss-domov", workspaceType: "local", preset: "starter" };
const wiki = { id: "ws_wiki", path: "/Users/a/Library/Application Support/LAWOSS/wikis/legal-research", workspaceType: "local", preset: "wiki" };
const assistant = { id: "ws_assistant", path: "/Users/a/LegalWork/Assistant", workspaceType: "local", preset: "main-assistant" };
const client = { id: "ws_client", path: "/Users/a/Klienti/Novák s.r.o", workspaceType: "local", preset: "starter" };

describe("skryté systémové priestory (alfa 9d3b008, workspace_not_found v Poskytovateľoch AI)", () => {
  test("wiki a priestor Asistenta sa v alfe nevyberajú", () => {
    expect(isHiddenSystemWorkspace(wiki)).toBe(true);
    expect(isHiddenSystemWorkspace(assistant)).toBe(true);
    expect(isHiddenSystemWorkspace(client)).toBe(false);
    expect(isHiddenSystemWorkspace({ preset: null })).toBe(false);
  });
  test("po čistej inštalácii nastavenia vyberú domov, nie wiki Legal Research", () => {
    expect(preferRealWorkspace(withoutHiddenSystemWorkspaces([home, wiki]))).toEqual(home);
    expect(preferRealWorkspace(withoutHiddenSystemWorkspaces([wiki, home, client]))).toEqual(client);
  });
  test("nastavenia filtrujú zoznam a appka wiki nezakladá, kým je skrytá", () => {
    const settings = readFileSync(new URL("../src/react-app/shell/settings-route.tsx", import.meta.url), "utf8");
    expect(settings).toContain("withoutHiddenSystemWorkspaces(mergeRouteWorkspaces(list.items, desktopWorkspaces))");
    const session = readFileSync(new URL("../src/react-app/shell/session-route.tsx", import.meta.url), "utf8");
    expect(session).toContain("useResearchWiki(client, Boolean(hostToken) && !isWikiHidden(),");
  });
});
