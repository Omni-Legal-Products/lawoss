// Vizitka klienta v Prehľade (test 15. 12. 2026): krátky štítok overenia, adresy registrov len v odkazoch, po overení
// nenápadné „Overiť znova“ namiesto zlatej akcie.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { t } from "@/i18n";
import { clientIdentity } from "../src/lawoss/lite/client-identity";
import { ClientIdentityView } from "../src/lawoss/lite/client-identity-view";

const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.lite.${key}`, "sk", params);
const render = (fields: Record<string, string>) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
  <ClientIdentityView name="1olej copy" identity={clientIdentity(fields)} card={{ workspaceId: "w", path: "client.md" }} client={null} workspaceId="w" text={text} locale="sk" />
</MemoryRouter></QueryClientProvider>);

describe("vizitka klienta", () => {
  const verified = { client_type: "po", country: "SK", ico: "46946373", address: "Hlavná 88/71, 040 01 Košice – mestská časť Staré Mesto", acts_by: "Ing. Martin Schwarz – konateľ, koná samostatne",
    registry_status: "verified", registry_source: "ORSR; RPO (ORSR: https://www.orsr.sk/hladaj_subjekt.asp?ICO=46946373; RPO: https://rpo.statistics.sk/rpo)", registry_retrieved_at: "2026-12-15T18:00:00+01:00" };

  test("overenie je jeden krátky štítok, adresy registrov sú len v odkazoch", () => {
    const out = render(verified);
    // Intl dáva za spojkou „a“ nezalomiteľnú medzeru; iný rok než letošný sa dopíše.
    expect(out).toMatch(/Overené v ORSR a\sRPO · 15\.\s12\.(?:\s2026)?</u);
    expect(out).toContain('href="https://www.orsr.sk/hladaj_subjekt.asp?ICO=46946373"');
    expect(out).toContain('rel="noopener noreferrer"');
    // Adresa nie je viditeľný text štítku (len v atribútoch).
    expect(out.replace(/<[^>]+>/g, " ")).not.toContain("https://");
  });

  test("IČO, obec sídla a kto koná sú hlavné údaje; po overení „Overiť znova“", () => {
    const out = render(verified);
    expect(out).toContain(">46946373</button>");
    expect(out).toContain(">Košice</b>");
    expect(out).toContain(">MS</span>");
    expect(out).toContain("Ing. Martin Schwarz");
    expect(out).toContain("Overiť znova");
    expect(out).not.toContain('class="lw-klient-id-verify"');
  });

  test("obchodné meno podľa registra je nad údajmi na celú šírku (test 16. 12. 2026)", () => {
    const out = render({ ...verified, legal_name: "SYN Príklad Technológie, s. r. o." });
    expect(out).toContain("Obchodné meno");
    expect(out).toMatch(/<h2 title="SYN Príklad Technológie, s\. r\. o\.">SYN Príklad Technológie, s\. r\. o\.<\/h2>/u);
    // Meno ide pred IČO.
    expect(out.indexOf("SYN Príklad")).toBeLessThan(out.indexOf(">46946373</button>"));
    // Overená karta bez mena povie, že sa doplní pri novom overení; meno priečinka sa za obchodné meno nevydáva.
    const without = render(verified);
    expect(without).toContain('data-lawoss-client-legal-name="missing"');
    expect(without).toContain("Doplní sa pri novom overení");
    expect(without).not.toContain(">1olej copy</h2>");
  });

  test("neoverený klient má zlatú akciu a chýbajúce údaje sú tiché", () => {
    const out = render({ client_type: "po", country: "SK" });
    expect(out).toContain('class="lw-klient-id-verify"');
    expect(out).toContain("Neoverené v registri");
    expect(out).toContain("Nedoplnené");
  });
});
