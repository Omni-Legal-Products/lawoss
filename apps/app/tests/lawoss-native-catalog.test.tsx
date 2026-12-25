import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NativeCatalog } from "../src/lawoss/domains/marketplace/native-catalog";
import { MARKETPLACE_CATALOG } from "../src/lawoss/domains/marketplace/catalog";
import { writeLegalworkServerSettings } from "../src/app/lib/legalwork-server";
import { loadMarketplaceApi } from "../src/lawoss/domains/marketplace/use-lawoss-marketplace";

const props = {
  workspaceId: "selected", workspaceName: "Selected matter", busy: false, loading: false,
  error: null, plugins: [], skills: [], canInstallPlugin: false, canInstallSkills: false,
  installPlugin: async () => ({ ok: true, message: "installed" }),
  installOkf: async () => ({ ok: true, message: "installed" }), refresh: async () => {}, marketplaceApi: null,
  previewPlugin: async () => ({ pluginId: "p", name: "P", description: null, version: null,
    source: { owner: "owner", repo: "repo", ref: "commit", dir: null }, components: [], warnings: [] }),
};

async function withConnection(settings: Parameters<typeof writeLegalworkServerSettings>[0], check: () => Promise<void>) {
  const windowBefore = Object.getOwnPropertyDescriptor(globalThis, "window");
  const storageBefore = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
    clear: () => { values.clear(); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage, dispatchEvent: () => true } });
  try {
    writeLegalworkServerSettings(settings);
    await check();
  } finally {
    if (windowBefore) Object.defineProperty(globalThis, "window", windowBefore); else Reflect.deleteProperty(globalThis, "window");
    if (storageBefore) Object.defineProperty(globalThis, "localStorage", storageBefore); else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

/** Jediné tlačidlo riadku doplnku: otvárací tag a viditeľný text (bez ikony). */
function rowButton(html: string, id: string) {
  const row = html.split(`data-lawoss-entry="${id}"`)[1]?.split("</article>")[0] ?? "";
  const button = row.slice(row.indexOf("<button"));
  const open = button.slice(0, button.indexOf(">") + 1);
  const text = button.slice(0, button.indexOf("</button>")).replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "");
  return { disabled: open.includes('disabled=""'), text };
}

describe("native catalog rendering", () => {
  test("the Slovak section features the Civil Code comparison once, at the top", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} />);
    const slovak = html.split('data-lawoss-category="sk"')[1]?.split('data-lawoss-category="cz"')[0];
    expect(slovak?.match(/data-lawoss-entry="([^"]+)"/)?.[1]).toBe("oz-2027-prechod");
    const firstCard = slovak?.split("</article>")[0];
    expect(firstCard?.includes(">Featured<")).toBe(true);
    expect(html.match(/>Featured</g)).toHaveLength(1);
  });

  test("collaborator connection keeps the catalog and workspace workflows without global host actions", async () => {
    await withConnection({ urlOverride: "http://127.0.0.1:18797", token: "synthetic-collaborator" }, async () => {
      const marketplaceApi = await loadMarketplaceApi();
      expect(marketplaceApi).toBeNull();
      const html = renderToStaticMarkup(<NativeCatalog {...props} marketplaceApi={marketplaceApi} canInstallPlugin canInstallSkills jurisdiction="sk" />);
      expect(html).toContain("LAWOSS Marketplace");
      // Bez hostiteľa sa inštaluje len do priečinka; riadok má jedno tlačidlo a to je povolené.
      expect(html).toContain('data-lawoss-row-target="workspace"');
      expect(html).not.toContain('data-lawoss-row-target="global"');
      for (const entry of MARKETPLACE_CATALOG) expect(rowButton(html, entry.id)).toEqual({ disabled: false, text: "Install" });
      // Základ pre všetkých klientov potrebuje hostiteľa.
      expect(html).toMatch(/data-lawoss-base-pack="sk-zaklad"[\s\S]*?<button[^>]*disabled=""[^>]*>[\s\S]*?Install all \(6\)<\/button>/);
    });
  });
  test("loopback host connection retains global installation", async () => {
    await withConnection({ urlOverride: "http://127.0.0.1:18797", token: "synthetic-owner", hostToken: "synthetic-host" }, async () => {
      const marketplaceApi = await loadMarketplaceApi();
      expect(marketplaceApi).not.toBeNull();
      const html = renderToStaticMarkup(<NativeCatalog {...props} marketplaceApi={marketplaceApi} jurisdiction="sk" />);
      expect(html).toContain('data-lawoss-row-target="global"');
      expect(html).toContain('data-lawoss-entry="slovlex" data-lawoss-row-target="global"');
      expect(rowButton(html, "slovlex")).toEqual({ disabled: false, text: "Install" });
      expect(html).not.toMatch(/data-lawoss-base-pack="sk-zaklad"[\s\S]*?<button[^>]*disabled=""[^>]*>[\s\S]*?Install all/);
    });
  });
  test("a host token stored for a non-loopback connection cannot enable global installation", async () => {
    await withConnection({ urlOverride: "https://synthetic.invalid", token: "synthetic-collaborator", hostToken: "synthetic-host" }, async () => {
      expect(await loadMarketplaceApi()).toBeNull();
    });
  });
  test("existing OKF skills show the installed state, not verified resources or connected MCP", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} skills={[{ name: "novy-spis", path: "a" }, { name: "okf-pamat", path: "b" }, { name: "usporiadaj-spis", path: "c" }, { name: "roztried-spis", path: "d" }, { name: "vystup-dokumentu", path: "e" }]} />);
    expect(rowButton(html, "okf").text).toBe("Installed");
    expect(html).not.toContain("MCP connected");
    expect(html).not.toContain("Resources verified");
    expect(html).toContain("one tap to install");
    expect(html).toContain("LAWOSS Marketplace by Omni Legal Products");
  });
  test("partial OKF pack does not report all five installed and readonly actions stay disabled", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} skills={[{ name: "novy-spis", path: "a" }, { name: "okf-pamat", path: "b" }, { name: "usporiadaj-spis", path: "c" }]} />);
    // Bez lokálneho servera LAWOSS Marketplace a bez práva zápisu: tlačidlo v každom riadku je vypnuté.
    for (const entry of MARKETPLACE_CATALOG) expect(rowButton(html, entry.id)).toEqual({ disabled: true, text: "Install" });
    expect(html).toContain('data-lawoss-row-target="workspace"');
  });
  test("the dedicated Google view distinguishes package state from the local gog account", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} googleOnly />);
    expect(html).toContain("Google Workspace via gog");
    expect(html).toContain("ext-google.svg");
    expect(html).toContain("Available to install");
    expect(html).toContain("gog auth list --check");
    expect(html).toContain("ext-googlecalendar.svg");
    expect(html).toContain("ext-googledrive.svg");
    expect(html).toContain("Install skill");
    expect(html.indexOf("Google Workspace via gog")).toBeLessThan(html.indexOf("All clients"));
    expect(html).not.toContain('data-lawoss-entry="orsr"');
    expect(html).not.toContain(">Connected<");
    const pending = renderToStaticMarkup(<NativeCatalog {...props} googleOnly loading />);
    expect(pending).toContain("Installation status unavailable");
    expect(pending).not.toContain("Available to install");
  });

  test("an unavailable workspace skill inventory does not claim installed skills", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} skills={undefined} />);
    expect(rowButton(html, "okf").text).toBe("Install");
    expect(html).not.toContain("0 of 5");
  });

  test("every catalog row has an icon and a single action button", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} />);
    for (const entry of MARKETPLACE_CATALOG) {
      const row = html.split(`data-lawoss-entry="${entry.id}"`)[1]?.split("</article>")[0] ?? "";
      expect(row.match(/<button/g)?.length).toBe(1);
      expect(row).not.toContain("<details");
      expect(entry.id === "google-workspace-gog" ? row.includes("ext-google.svg") : row.includes(`data-lawoss-plugin-icon="${entry.id}"`)).toBe(true);
    }
  });

  test("a globally imported package in the combined registry has no workspace copy badge", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} googleOnly plugins={[{
      pluginId: "github:Omni-Legal-Products/lawoss-marketplace#plugins/google-workspace-gog",
      name: "Google Workspace", scope: "global", marketplaceId: null, description: null, updatedAt: null, files: [], importedAt: null,
    }]} />);
    expect(html).toContain('data-lawoss-installed="global"');
    expect(html).not.toContain('data-lawoss-installed="workspace"');
    expect(html).toContain("Manage installation");
  });

  test("failed registry refresh does not present a cached import as a current installed badge", () => {
    const html = renderToStaticMarkup(<NativeCatalog {...props} error={new Error("registry offline")} plugins={[{
      pluginId: "github:Omni-Legal-Products/lawoss-marketplace#plugins/orsr", name: "ORSR", marketplaceId: null,
      description: null, updatedAt: null, files: [], importedAt: null,
    }]} />);
    expect(html).toContain("registry offline");
    expect(html).not.toContain('data-lawoss-installed="workspace"');
  });
});

// LAWOSS (MČ 19. 12. 2026): názvy doplnkov v Marketplace sa neskracujú, zalomia sa celé.
import { readFileSync as readCatalogSource } from "node:fs";
test("karta doplnku ukáže celý názov", () => {
  const source = readCatalogSource(new URL("../src/lawoss/domains/marketplace/native-catalog.tsx", import.meta.url), "utf8");
  expect(source).not.toContain('<span className="truncate">{entry.name}</span>');
  expect(source).toContain("[overflow-wrap:anywhere]\">{entry.name}</span>");
});
