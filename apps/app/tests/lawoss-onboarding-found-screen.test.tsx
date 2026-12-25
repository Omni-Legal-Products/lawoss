import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BatchView, FoundView, ReorganizeView } from "../src/lawoss/domains/onboarding/found-screen";
import { t } from "../src/i18n";
import type { TriagePreview } from "../src/lawoss/domains/roztriedenie/api";
import { foundText } from "../src/lawoss/domains/onboarding/found-text";
import type { OnboardingApi, OnboardingSuggestion } from "../src/lawoss/domains/onboarding/api";
import { addOkfFiles } from "../src/lawoss/domains/onboarding/found-flow";
import { onboardingErrorMessage } from "../src/lawoss/domains/onboarding/lawoss-welcome-page";
import { LegalworkServerError } from "../src/app/lib/legalwork-server";

const base = (patch: Partial<OnboardingSuggestion>): OnboardingSuggestion => ({ root: "/p/Novák", level: "client", marked: false, score: 0.8, signals: [], clients: [], complete: true, ...patch });
const props = { text: foundText("sk"), busy: false, selected: [] as string[], scope: "client" as "client" | "practice", onPickRoot: () => undefined, onLevel: () => undefined, onScope: () => undefined, onToggle: () => undefined, onAll: () => undefined, onAnswer: () => undefined, onChangeFolder: () => undefined };

describe("Toto som našiel", () => {
  test("klient: návrh, oznámenie o pomocných súboroch a obe odpovede", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({})} level="client" />);
    expect(html).toContain("Vyzerá to ako klient Novák.");
    expect(html).toContain("AGENTS.md");
    expect(html).toContain("Nie, nechaj ho tak, ako je");
    expect(html).toContain("Áno, usporiadaj");
  });
  test("prax: počet, rozsah a zaškrtnutí klienti", () => {
    const clients = [{ path: "Alfa s. r. o.", name: "Alfa s. r. o." }, { path: "Beta a. s.", name: "Beta a. s." }];
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "practice", clients, clientPattern: "*" })} level="practice" selected={["Alfa s. r. o."]} />);
    expect(html).toContain("celá prax: 2 klienti");
    expect(html).toContain("Každý klient zvlášť");
    expect(html).toMatch(/type="checkbox"[^>]*checked=""[^>]*\/?>[^<]*<span>Alfa s\. r\. o\./);
    expect(html).toMatch(/type="checkbox"[^>]*\/?>[^<]*<span>Beta a\. s\./);
    expect(html).not.toMatch(/type="checkbox"[^>]*checked=""[^>]*\/?>[^<]*<span>Beta a\. s\./);
  });
  test("celá prax ako jeden priečinok: Áno je vypnuté s vysvetlením", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "practice" })} level="practice" scope="practice" />);
    expect(html).toContain("Celú prax ako jeden priečinok usporiadať nejde");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Áno, usporiadaj/);
  });
  test("vec: ponechá vybraný priečinok", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ root: "/p/Novák/2024-03 Zmluva", level: "matter" })} level="matter" />);
    expect(html).toContain("Pripojiť priečinok 2024-03 Zmluva");
    expect(html).not.toContain("Pripojiť klienta Novák");
    expect(html).toContain("AGENTS.md");
    expect(html).toContain("Beriem na vedomie a pokračujem");
  });
  test("vec v Spisy/ ponechá konkrétny priečinok", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ root: "/p/Novák/Spisy/2024-03 Zmluva", level: "matter" })} level="matter" />);
    expect(html).toContain("Pripojiť priečinok 2024-03 Zmluva");
    expect(html).not.toContain("Pripojiť klienta Novák");
    expect(html).not.toContain("Pripojiť klienta Spisy");
  });
  test("prax po klientoch bez označeného klienta: obe odpovede sú vypnuté", () => {
    const clients = [{ path: "Alfa s. r. o.", name: "Alfa s. r. o." }];
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "practice", clients, clientPattern: "*" })} level="practice" selected={[]} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Nie, nechaj ho tak, ako je/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Áno, usporiadaj/);
  });
  test("oprava návrhu prepne voľby aj vetu bez nového výberu priečinka (veta nasleduje voľbu)", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "practice" })} level="client" />);
    expect(html).toContain("Vyzerá to ako klient Novák.");
    expect(html).not.toContain("Vyzerá to ako celá prax");
    expect(html).not.toContain("Každý klient zvlášť");
    expect(html).toContain("Nie, nechaj ho tak, ako je");
  });
  test("súhrn hromadného spracovania so zlyhaním", () => {
    const html = renderToStaticMarkup(<BatchView text={foundText("sk")} busy={false} items={[{ root: "/a", name: "Alfa", status: "done" }, { root: "/z", name: "Zamknutý", status: "failed", error: "Súbor je otvorený v inej aplikácii." }]} onRetry={() => undefined} onContinue={() => undefined} />);
    expect(html).toContain("Hotovo: 1 z 2");
    expect(html).toContain("Nepodarilo sa: Zamknutý. Súbor je otvorený v inej aplikácii.");
    expect(html).toContain("Skúsiť znova neúspešných");
    expect(html).toContain("Otvoriť v LAWOSS");
  });
  test("keď zlyhali všetci, ponúkne iný priečinok namiesto otvorenia", () => {
    const html = renderToStaticMarkup(<BatchView text={foundText("sk")} busy={false} items={[{ root: "/z", name: "Zamknutý", status: "failed", error: "locked_file" }]} onRetry={() => undefined} onContinue={() => undefined} onChangeFolder={() => undefined} />);
    expect(html).toContain("Hotovo: 0 z 1");
    expect(html).toContain("Vybrať iný priečinok");
    expect(html).not.toContain("Otvoriť v LAWOSS");
  });
  test("súhrn po odpovedi Áno pokračuje na ďalšieho klienta", () => {
    const html = renderToStaticMarkup(<BatchView text={foundText("sk")} busy={false} answer="yes" items={[{ root: "/a", name: "Alfa", status: "done" }]} onRetry={() => undefined} onContinue={() => undefined} />);
    expect(html).toContain("Ďalší klient");
    expect(html).not.toContain("Otvoriť v LAWOSS");
  });
});

test("usporiadanie v onboardingu má štýly roztriedenia a hovorí o priečinku, nie o klone", () => {
  const preview: TriagePreview = {
    id: "00000000-0000-4000-8000-000000000000", fingerprint: "a".repeat(64), runId: "triage-20261008-100000-abcdef", root: "/p/Novák", language: "sk",
    documents: 1, keepInInbox: [], classification: { used: false, documents: 0 }, matters: [],
    moves: [{ id: "d0000000000000001", from: "odpoved.eml", to: "05_Komunikacia/odpoved.eml", size: 1, role: "correspondence", source: "rules", confidence: "high", rule: "email_file", matched: ".eml" }],
    stays: [], newFolders: 1,
  };
  const html = renderToStaticMarkup(<ReorganizeView text={foundText("sk")} triageText={(key, params) => t(`lawoss.triage.${key}`, "sk", params)} busy={false} name="Novák" preview={preview} more={false} onKeep={() => undefined} onConfirm={() => undefined} onSkip={() => undefined} />);
  expect(html).toMatch(/<div class="lw-triage[ "]/);
  expect(html).toContain("Usporiadanie: Novák");
  expect(html).toContain("Dokumenty sa presunú priamo vo vašom priečinku.");
  expect(html).toContain("Dokončiť");
});

describe("slabý návrh praxe (review VŘ k #135, bod 5)", () => {
  const clients = [{ path: "Kúpna zmluva", name: "Kúpna zmluva" }, { path: "Nájom", name: "Nájom" }];
  test("jediný signál vecí: appka sa pýta a predvolí klienta", async () => {
    const { initialFoundLevel } = await import("../src/lawoss/domains/onboarding/found-screen");
    const weak = base({ level: "practice", score: 0.5, signals: ["matter_named_children"], clients, clientPattern: "*" });
    expect(initialFoundLevel(weak)).toBe("client");
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={weak} level={initialFoundLevel(weak)} />);
    expect(html).toContain("Môže to byť jeden klient Novák s prípadmi, alebo celá prax s 2 klientmi");
    expect(html).not.toContain("Vyzerá to ako celá prax");
    expect(html).toContain("Nie, nechaj ho tak, ako je");
  });
  test("istá prax a označená prax ostávajú praxou", async () => {
    const { initialFoundLevel } = await import("../src/lawoss/domains/onboarding/found-screen");
    expect(initialFoundLevel(base({ level: "practice", score: 0.83, signals: ["legal_form_children", "matter_named_children"], clients }))).toBe("practice");
    expect(initialFoundLevel(base({ level: "practice", score: 0.5, signals: ["letter_buckets"], clients }))).toBe("practice");
    expect(initialFoundLevel(base({ level: "practice", score: 1, marked: true, clients }))).toBe("practice");
    expect(initialFoundLevel(base({ level: "matter" }))).toBe("matter");
    expect(initialFoundLevel(base({ level: "unknown" }))).toBe("client");
  });
});

describe("zrozumiteľná chyba v hromadnom kroku (MČ 19. 10.: domovský priečinok)", () => {
  // Presne to, čo videl advokát: server zabalí chybu OKF do `onboarding_failed` so surovou správou.
  const ownerError = new LegalworkServerError(400, "onboarding_failed", "The directory could not be inspected completely and unambiguously: .: office_search_incomplete");
  const failingApi: Pick<OnboardingApi, "planOnboarding" | "applyOnboarding" | "updateOnboardingProfile"> = {
    planOnboarding: async () => { throw ownerError; },
    applyOnboarding: async () => { throw new Error("nevolá sa"); },
    updateOnboardingProfile: async () => { throw new Error("nevolá sa"); },
  };
  const identity = { lawyerName: "L", jurisdiction: "sk" as const, language: "sk" as const };
  test("príliš veľký priečinok: veta pre advokáta s menom priečinka, surový text len v konzole", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const items = await addOkfFiles(failingApi, [{ root: "/Users/magneto", name: "magneto" }], identity, new Date(), () => undefined, (reason) => onboardingErrorMessage(reason, "sk"));
    const html = renderToStaticMarkup(<BatchView text={foundText("sk")} busy={false} items={items} onRetry={() => undefined} onContinue={() => undefined} onChangeFolder={() => undefined} />);
    expect(html).toContain("Nepodarilo sa: magneto. Priečinok je príliš veľký alebo má priveľa podpriečinkov. Vyberte priečinok konkrétneho klienta alebo kancelárie, nie celý domovský priečinok.");
    expect(html).not.toContain("office_search_incomplete");
    expect(html).not.toContain("inspected");
    expect(String(warn.mock.calls[0]?.[1])).toContain("office_search_incomplete");
    warn.mockRestore();
  });
  test("vrchný pruh chyby hovorí to isté, nie všeobecnú vetu", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    expect(onboardingErrorMessage(ownerError, "sk")).toBe("Priečinok je príliš veľký alebo má priveľa podpriečinkov. Vyberte priečinok konkrétneho klienta alebo kancelárie, nie celý domovský priečinok.");
    warn.mockRestore();
  });
  test("text neúspechu vo všetkých jazykoch nesie meno aj vetu", () => {
    for (const locale of ["sk", "cs", "en", "de"] as const) {
      const line = foundText(locale)("batchFailed", { name: "magneto", error: "VETA" });
      expect(line).toContain("magneto");
      expect(line).toEndWith("VETA");
      expect(line).not.toContain("(");
    }
  });
});

describe("veta návrhu a predvolená úroveň sa zhodujú (MČ 19. 10.)", () => {
  const clients = [{ path: "A", name: "A" }, { path: "B", name: "B" }];
  const shapes: [string, OnboardingSuggestion, string, string][] = [
    // N-9 (22. 10. 2026): najslabší signál netvrdí „Vyzerá to ako klient“; predvolený ostáva klient.
    ["obyčajné podpriečinky", base({ root: "/p/LAWOSS-synteticke-data", level: "client", score: 0.5, signals: ["plain_directories"] }), "Neviem s istotou, čo tento priečinok je.", "client"],
    // Živý test 30. 11. 2026: klient so `Spisy/` a tromi prípadmi v strome nemá vetu „Neviem s istotou“.
    ["obyčajné podpriečinky s prípadmi v strome", base({ level: "client", score: 0.5, signals: ["plain_directories"], units: [{ path: "", matters: [{ path: "Spisy/A", name: "A" }, { path: "Spisy/B", name: "B" }, { path: "Spisy/C", name: "C" }], matterCount: 3, files: 4, exact: true }] }), "Vyzerá to ako klient Novák.", "client"],
    ["karta klienta", base({ level: "client", marked: true, score: 1, signals: ["client_card"] }), "Vyzerá to ako klient Novák.", "client"],
    ["istá prax", base({ level: "practice", score: 0.83, signals: ["legal_form_children"], clients }), "Vyzerá to ako celá prax: 2 klienti.", "practice"],
    ["označená prax", base({ level: "practice", marked: true, score: 1, signals: ["office_config"], clients }), "Vyzerá to ako celá prax: 2 klienti.", "practice"],
    ["slabá prax", base({ level: "practice", score: 0.5, signals: ["matter_named_children"], clients }), "Predvolený je klient.", "client"],
    ["vec", base({ root: "/p/Novák/2024-03 Zmluva", level: "matter", score: 0.8, signals: ["matter_named_root"] }), "Vyzerá to ako jeden prípad: 2024-03 Zmluva.", "matter"],
    ["neznámy", base({ level: "unknown", score: 0, signals: ["empty"] }), "Neviem s istotou, čo tento priečinok je.", "client"],
  ];
  for (const [name, suggestion, sentence, selected] of shapes) {
    test(name, async () => {
      const { foundProposal, initialFoundLevel } = await import("../src/lawoss/domains/onboarding/found-screen");
      const proposal = foundProposal(suggestion);
      expect(proposal.level).toBe(initialFoundLevel(suggestion));
      const html = renderToStaticMarkup(<FoundView {...props} suggestion={suggestion} level={initialFoundLevel(suggestion)} />);
      expect(html).toContain(sentence);
      expect(html).toContain(`<option value="${selected}" selected="">`);
    });
  }
});

describe("navigácia bez rolovania (MČ 19. 10.)", () => {
  test("Vybrať iný priečinok je v hlavičke pri nadpise, pred voľbou úrovne a odpoveďami, a len raz", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "practice", clients: [{ path: "A", name: "A" }], clientPattern: "*" })} level="practice" selected={["A"]} />);
    const change = html.indexOf("Vybrať iný priečinok");
    expect(change).toBeGreaterThan(html.indexOf("Toto sme našli"));
    expect(change).toBeLessThan(html.indexOf("<select"));
    expect(html.split("Vybrať iný priečinok")).toHaveLength(2);
  });
  test("počas zápisu je Vybrať iný priečinok vypnuté", () => {
    const html = renderToStaticMarkup(<FoundView {...props} busy suggestion={base({})} level="client" />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Vybrať iný priečinok/);
  });
});

describe("zlyhané usporiadanie po pripojení (MČ 19. 10.)", () => {
  test("veta, uistenie, že priečinok je pripojený, Skúsiť znova a pokračovanie", async () => {
    const { ReorganizeFailedView } = await import("../src/lawoss/domains/onboarding/found-screen");
    const html = renderToStaticMarkup(<ReorganizeFailedView text={foundText("sk")} busy={false} name="Novák" message="Roztriedenie sa nepodarilo. Skúste to znova." more={false} onRetry={() => undefined} onSkip={() => undefined} />);
    expect(html).toContain("Usporiadanie: Novák");
    expect(html).toContain("Roztriedenie sa nepodarilo. Skúste to znova.");
    expect(html).toContain("Priečinok je pripojený a pomocné súbory sú pridané. Usporiadanie môžete skúsiť znova teraz alebo neskôr.");
    expect(html).toMatch(/class="lw-btn gold"[^>]*>Skúsiť znova</);
    expect(html).toContain("Dokončiť");
    const more = renderToStaticMarkup(<ReorganizeFailedView text={foundText("sk")} busy={false} name="Novák" message="x" more onRetry={() => undefined} onSkip={() => undefined} />);
    expect(more).toContain("Tohto klienta preskočiť");
  });
});

describe("Toto som našiel: veta podľa voľby, kancelária v podpriečinku, prax bez klientov (MČ 19. 10.)", () => {
  test("klient zmenený na celú prax nikdy neukáže „Vyzerá to ako klient“", () => {
    const clients = [{ path: "A", name: "A" }, { path: "B", name: "B" }];
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "client", signals: ["plain_directories"], clients })} level="practice" selected={["A"]} />);
    expect(html).not.toContain("Vyzerá to ako klient");
    expect(html).toContain("Vyzerá to ako celá prax: 2 klienti.");
    expect(html).toContain('<option value="practice" selected="">');
  });
  test("klient s kandidátmi praxe ručne prepnutý na celú prax: zoznam troch klientov a aktívne odpovede (N-9)", () => {
    const practiceCandidates = [{ path: "C002 Hron, a. s.", name: "C002 Hron, a. s." }, { path: "C017 Šimková", name: "C017 Šimková" }, { path: "C022 Ľupták", name: "C022 Ľupták" }];
    const suggestion = base({ root: "/p/3-neusporiadana-prax", level: "client", score: 0.5, signals: ["plain_directories"], practiceCandidates, practicePattern: "*" });
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={suggestion} level="practice" scope="client" selected={practiceCandidates.map(client => client.path)} />);
    expect(html).toContain("Vyzerá to ako celá prax: 3 klienti.");
    expect(html).not.toContain("V priečinku som nenašiel priečinky klientov.");
    for (const client of practiceCandidates) expect(html).toMatch(new RegExp(`type="checkbox"[^>]*checked=""[^>]*/?>[^<]*<span>${client.name.replace(/\./g, "\\.")}`));
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Nie, nechaj ho tak, ako je/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Áno, usporiadaj/);
    // Odznačenie jedného klienta: ostatní ostávajú, odpovede aktívne; odznačenie všetkých obe vypne.
    const two = renderToStaticMarkup(<FoundView {...props} suggestion={suggestion} level="practice" scope="client" selected={["C002 Hron, a. s.", "C022 Ľupták"]} />);
    expect(two).not.toMatch(/type="checkbox"[^>]*checked=""[^>]*\/?>[^<]*<span>C017/);
    expect(two).not.toMatch(/<button[^>]*disabled=""[^>]*>Nie, nechaj ho tak, ako je/);
    const none = renderToStaticMarkup(<FoundView {...props} suggestion={suggestion} level="practice" scope="client" selected={[]} />);
    expect(none).toMatch(/<button[^>]*disabled=""[^>]*>Nie, nechaj ho tak, ako je/);
  });
  test("vec zvolená ručne hovorí o veci", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "client" })} level="matter" />);
    expect(html).toContain("Vyzerá to ako jeden prípad: Novák.");
  });
  test("celá prax bez nájdených klientov: vysvetlenie namiesto dvoch vypnutých odpovedí bez slova", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "client", signals: ["plain_directories"] })} level="practice" selected={[]} />);
    expect(html).toContain("V priečinku som nenašiel priečinky klientov.");
    expect(html).not.toContain("0 klientov");
    expect(html).toContain("Bez priečinkov klientov nie je komu pridať pomocné súbory. Zvoľte „Jeden priečinok pre všetko“, alebo vyberte iný priečinok.");
    // Názov voľby v úvodzovkách vo všetkých jazykoch; nemčina gramaticky (review 6d).
    expect(foundText("cs")("noClientsHint")).toContain("„Jedna složka pro všechno“");
    expect(foundText("en")("noClientsHint")).toContain("“One folder for everything”");
    expect(foundText("de")("noClientsHint")).toBe("Ohne Mandantenordner kann ich keine Hilfsdateien hinzufügen. Wählen Sie „Ein Ordner für alles“ oder einen anderen Ordner.");
    const one = renderToStaticMarkup(<FoundView {...props} suggestion={base({ level: "client" })} level="practice" scope="practice" selected={[]} />);
    expect(one).not.toContain("Bez priečinkov klientov");
    expect(one).not.toMatch(/<button[^>]*disabled=""[^>]*>Nie, nechaj ho tak, ako je/);
  });
  test("kancelária OKF v podpriečinku: povie to a ponúkne vybrať priamo ten podpriečinok", () => {
    const picked: string[] = [];
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={base({ root: "/p/LAWOSS-synteticke-data", childOffices: ["Usporiadana-kancelaria"] })} level="client" onPickRoot={(path) => picked.push(path)} />);
    expect(html).toContain("V podpriečinku Usporiadana-kancelaria už je kancelária LAWOSS. Ak chcete pripojiť ju, vyberte priamo tento podpriečinok.");
    expect(html).toMatch(/<button[^>]*>Vybrať Usporiadana-kancelaria<\/button>/);
  });
});

describe("koreň s viacerými praxami (N-A9-12)", () => {
  const several = base({ root: "/p/pieskovisko", level: "unknown", score: 0, signals: ["several_practices"], childPractices: ["3-prax", "4-kancelaria"], childOffices: ["3-prax"] });
  test("panel: len výber praxe, žiadna voľba Toto je ani odpovede", () => {
    const picked: string[] = [];
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={several} level="client" onPickRoot={(path) => picked.push(path)} />);
    expect(html).toContain("Tento priečinok obsahuje viac praxí naraz (2).");
    expect(html).toMatch(/<button[^>]*>Vybrať 3-prax<\/button>/);
    expect(html).toMatch(/<button[^>]*>Vybrať 4-kancelaria<\/button>/);
    expect(html).not.toContain("<select");
    expect(html).not.toContain("Áno, usporiadaj");
    expect(html).not.toContain("Nie, nechaj ho tak, ako je");
  });
  test("sprievodca: len výber praxe, bez hlavnej akcie Pridať", async () => {
    const { WizardFoundView } = await import("../src/lawoss/domains/onboarding/wizard/found-step");
    const { wizardText } = await import("../src/lawoss/domains/onboarding/wizard/wizard-text");
    const text = wizardText("sk");
    const html = renderToStaticMarkup(<WizardFoundView text={text} found={foundText("sk")} busy={false} suggestion={several} headline="viac praxí" level="client" scope="client" selected={[]} onLevel={() => undefined} onScope={() => undefined} onToggle={() => undefined} onAll={() => undefined} onAdd={() => undefined} onTable={() => undefined} onPickRoot={() => undefined} childPath={(name) => `/p/pieskovisko/${name}`} />);
    expect(html).toMatch(/<button[^>]*>Vybrať 4-kancelaria<\/button>/);
    expect(html).not.toContain(text("foundAdd"));
    expect(html).not.toContain('type="radio"');
  });
});

describe("priečinok na zdieľanom alebo cloudovom disku (MČ 19. 10.)", () => {
  test("rozpozná zdieľané disky a cloudové úložiská na macOS aj Windows", async () => {
    const { cloudFolderKind } = await import("../src/lawoss/domains/onboarding/found-flow");
    for (const path of [
      "/Users/a/Library/CloudStorage/GoogleDrive-a@b.sk/Shared drives/Kancelária/Klienti",
      "/Users/a/Library/CloudStorage/GoogleDrive-a@b.sk/Zdieľané disky/Kancelária",
      "/Users/a/Library/CloudStorage/GoogleDrive-a@b.cz/Sdílené disky/Kancelář",
      "/Users/a/Library/CloudStorage/GoogleDrive-a@b.de/Geteilte Ablagen/Kanzlei",
      "G:\\Shared drives\\Kancelária",
      "/Users/a/Library/CloudStorage/OneDrive-SharedLibraries-Firma/Klienti - Dokumenty",
    ]) expect(cloudFolderKind(path)).toBe("shared");
    for (const path of [
      "/Users/a/Library/CloudStorage/OneDrive-Firma/Klienti",
      "/Users/a/Library/CloudStorage/Dropbox/Klienti",
      "C:\\Users\\a\\OneDrive\\Klienti",
      "C:\\Users\\a\\OneDrive - Firma s.r.o\\Klienti",
      "G:\\My Drive\\Klienti",
      "/Users/a/Dropbox/Klienti",
      "/Users/a/Dropbox (Firma)/Klienti",
      "C:\\Users\\a\\Dropbox (Firma s.r.o.)\\Klienti",
    ]) expect(cloudFolderKind(path)).toBe("cloud");
    for (const path of ["/Users/a/Klienti", "C:\\Klienti\\Novák", "/Users/a/Documents/OneDrive návod"]) expect(cloudFolderKind(path)).toBeNull();
  });
  test("jedno upozornenie pred odpoveďami, ktoré zapisujú", () => {
    const shared = renderToStaticMarkup(<FoundView {...props} suggestion={base({ root: "/Users/a/Library/CloudStorage/GoogleDrive-a/Shared drives/Kancelária" })} level="client" />);
    const notice = "Priečinok je na zdieľanom disku. LAWOSS doň zapíše nové súbory (karty klienta, priečinky), ktoré uvidia aj kolegovia s prístupom.";
    expect(shared.split(notice)).toHaveLength(2);
    expect(shared.indexOf(notice)).toBeLessThan(shared.indexOf("Nie, nechaj ho tak, ako je"));
    const cloud = renderToStaticMarkup(<FoundView {...props} suggestion={base({ root: "/Users/a/Library/CloudStorage/OneDrive-Firma/Novák" })} level="client" />);
    expect(cloud).toContain("Priečinok je v cloudovom úložisku. LAWOSS doň zapíše nové súbory (karty klienta, priečinky), ktoré sa zosynchronizujú do cloudovej služby, v ktorej je priečinok uložený.");
    expect(renderToStaticMarkup(<FoundView {...props} suggestion={base({})} level="client" />)).not.toContain("LAWOSS doň zapíše nové súbory");
  });
});

describe("drobnosti z review 6c", () => {
  test("meno končiace bodkou nedostane druhú bodku", () => {
    const html = renderToStaticMarkup(<BatchView text={foundText("sk")} busy={false} items={[{ root: "/z", name: "Alfa s. r. o.", status: "failed", error: "Veta." }]} onRetry={() => undefined} onContinue={() => undefined} />);
    expect(html).toContain("Nepodarilo sa: Alfa s. r. o. Veta.");
    expect(html).not.toContain("o..");
  });
  test("nový krok najprv zmaže starý pruh chyby, zlyhanie ho ohlási a busy sa vždy vráti", async () => {
    const { runStep } = await import("../src/lawoss/domains/onboarding/found-screen");
    const log: string[] = [];
    const hooks = { start: () => log.push("start"), fail: (reason: unknown) => log.push(`fail:${String(reason)}`), end: () => log.push("end") };
    await runStep(async () => { log.push("work"); }, hooks);
    await runStep(async () => { throw "x"; }, hooks);
    expect(log).toEqual(["start", "work", "end", "start", "fail:x", "end"]);
  });
});

describe("priečinok s jedným klientom, ručne „Celá prax“ (N-A7-2, test 28. 10. 2026)", () => {
  // Strom ako v teste A3: koreň obsahuje len „C001 …/“ s prípadmi M001–M003; návrh je klient s neistotou.
  const C001 = "C001 SYN Tatran Automatika, s. r. o.";
  const proposed = base({ root: "/Users/advokat/Prax/2-jeden-klient", level: "client", score: 0.5, signals: ["plain_directories"], clients: [], practiceCandidates: [{ path: C001, name: C001 }], practicePattern: "*" });
  test("veta sprievodcu (pôvodný návrh) aj bočného panela sedí so stromom: jeden klient, nie „nenašiel som“", async () => {
    const { headline, FoundView: View } = await import("../src/lawoss/domains/onboarding/found-screen");
    const { practiceView } = await import("../src/lawoss/domains/onboarding/found-flow");
    const expected = "Vyzerá to ako celá prax s jedným klientom: C001 SYN Tatran Automatika, s. r. o.";
    // Sprievodca volá vetu s pôvodným návrhom (klienti []), strom dostane `practiceView`.
    expect(headline(foundText("sk"), proposed, "practice")).toBe(expected);
    expect(headline(foundText("sk"), practiceView(proposed), "practice")).toBe(expected);
    const html = renderToStaticMarkup(<View {...props} suggestion={proposed} level="practice" selected={[C001]} />);
    expect(html).toContain(expected);
    expect(html).not.toContain("nenašiel priečinky klientov");
    expect(html).not.toContain("1 klientov");
    expect(html).not.toContain("Bez priečinkov klientov");
  });
  test("veta pre jedného klienta vo všetkých jazykoch, bez dvojitej bodky", async () => {
    const { headline } = await import("../src/lawoss/domains/onboarding/found-screen");
    expect(headline(foundText("cs"), proposed, "practice")).toBe("Vypadá to jako celá praxe s jedním klientem: C001 SYN Tatran Automatika, s. r. o.");
    expect(headline(foundText("en"), proposed, "practice")).toBe("This looks like a whole practice with one client: C001 SYN Tatran Automatika, s. r. o.");
    expect(headline(foundText("de"), proposed, "practice")).toBe("Das sieht aus wie eine ganze Kanzlei mit einem Mandanten: C001 SYN Tatran Automatika, s. r. o.");
    // Názov z karty má prednosť pred menom priečinka (ako strom).
    const titled = base({ ...proposed, practiceCandidates: [{ path: C001, name: C001, title: "Tatran Automatika" }] });
    expect(headline(foundText("sk"), titled, "practice")).toBe("Vyzerá to ako celá prax s jedným klientom: Tatran Automatika.");
  });
  test("bez kandidátov ostáva „nenašiel som“; dvaja a viac klientov ostávajú pri počte", async () => {
    const { headline } = await import("../src/lawoss/domains/onboarding/found-screen");
    expect(headline(foundText("sk"), base({ ...proposed, practiceCandidates: [] }), "practice")).toBe("V priečinku som nenašiel priečinky klientov.");
    const two = base({ ...proposed, practiceCandidates: [{ path: "A", name: "A" }, { path: "B", name: "B" }] });
    expect(headline(foundText("sk"), two, "practice")).toBe("Vyzerá to ako celá prax: 2 klienti.");
    // Pôvodná voľba „Klient“ ostáva pri vete návrhu.
    expect(headline(foundText("sk"), proposed, "client")).toBe("Neviem s istotou, čo tento priečinok je.");
  });
});

describe("priečinok s kartou prípadu (test MČ 15. 12. 2026)", () => {
  const spis = base({ root: "/p/Novák/Spisy/2026 Predaj domu", level: "matter", marked: true, signals: ["matter_card"] });
  test("klient a prax sú vypnuté, ponúkne prípad aj nadradeného klienta", () => {
    let picked = "";
    const html = renderToStaticMarkup(<FoundView {...props} onPickRoot={(root) => { picked = root; }} suggestion={spis} level="matter" />);
    expect(html).toMatch(/<option value="client" disabled="">Klient<\/option>/);
    expect(html).toMatch(/<option value="practice" disabled="">Celá prax<\/option>/);
    expect(html).toContain("Priečinok má kartu prípadu");
    expect(html).toContain("Pripojiť priečinok 2026 Predaj domu");
    expect(html).toContain("Pripojiť nadradený priečinok Novák");
    expect(picked).toBe("");
  });
  test("bez karty (len názov alebo dokumenty) ostáva voľba klienta otvorená", () => {
    const html = renderToStaticMarkup(<FoundView {...props} suggestion={{ ...spis, marked: false, signals: ["matter_named_root"] }} level="matter" />);
    expect(html).toMatch(/<option value="client">Klient<\/option>/);
    expect(html).not.toContain("Priečinok má kartu prípadu");
  });
  test("sprievodca: rádiá klient a prax sú vypnuté, je tlačidlo nadradeného priečinka", async () => {
    const { WizardFoundView } = await import("../src/lawoss/domains/onboarding/wizard/found-step");
    const { wizardText } = await import("../src/lawoss/domains/onboarding/wizard/wizard-text");
    const html = renderToStaticMarkup(<WizardFoundView text={wizardText("sk")} found={foundText("sk")} busy={false} suggestion={spis} headline="prípad" level="matter" scope="client" selected={[]} onLevel={() => undefined} onScope={() => undefined} onToggle={() => undefined} onAll={() => undefined} onAdd={() => undefined} onTable={() => undefined} onPickRoot={() => undefined} childPath={(name) => name} />);
    const radio = (value: string) => html.match(new RegExp(`<input type="radio"[^>]*value="${value}"[^>]*/>`))?.[0] ?? "";
    expect(radio("client")).toContain('disabled=""');
    expect(radio("practice")).toContain('disabled=""');
    expect(radio("matter")).not.toContain('disabled=""');
    expect(html).toContain("Pripojiť nadradený priečinok Novák");
  });
  test("odmietnutie servera NOT_CLIENT má zrozumiteľnú vetu namiesto všeobecnej chyby", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const message = onboardingErrorMessage(new Error("Select a client directory or explicitly confirm an unrecognized directory as a client."), "sk");
    warn.mockRestore();
    expect(message).toContain("je jeden prípad alebo celá kancelária, nie klient");
  });
});
