// Detaily klienta z karty `client.md` (skúška 30. 11. 2026): čo sa ukáže, ako sa ručná zmena zapíše a kedy padne overenie.
import { describe, expect, test } from "bun:test";
import { addressParts, clientIdentity, personParts, registryHint, registrySummary, validIdentityValue, writeClientIdentity } from "../src/lawoss/lite/client-identity";
import { cardDetails } from "../src/lawoss/lite/client-cards";
import type { MatterViews, ViewItem, ViewSection } from "../../../lawoss/okf/views";

const CARD = `---\r\ntype: klient\r\ntitle: "SYN Hron Technológie, a. s."\r\nico: "36000000"\r\nclient_type: po\r\ncountry: "sk"\r\nregistry_status: verified\r\nregistry_source: "ORSR"\r\nregistry_retrieved_at: "2026-11-30T15:00:00+01:00"\r\ntags: []\r\n---\r\n\r\n# SYN Hron Technológie, a. s.\r\n`;

function memoryClient(initial: string) {
  let content = initial;
  const writes: { expectedContent?: string | null }[] = [];
  return {
    get content() { return content; }, writes,
    readWorkspaceFile: async (_workspace: string, path: string) => ({ path, content, bytes: content.length, updatedAt: 0 }),
    writeWorkspaceFile: async (_workspace: string, payload: { path: string; content: string; expectedContent?: string | null }) => {
      if (payload.expectedContent !== content) throw new Error("conflict");
      writes.push({ expectedContent: payload.expectedContent }); content = payload.content;
      return { path: payload.path, bytes: content.length, updatedAt: 1 };
    },
  };
}

describe("detaily klienta z karty", () => {
  test("číta typ, krajinu, identifikátor a overenie len so zdrojom", () => {
    const identity = clientIdentity({ client_type: "po", country: "sk", ico: " 36000000 ", registry_status: "verified", registry_source: "ORSR", registry_retrieved_at: "2026-11-30T15:00:00+01:00" });
    expect(identity).toMatchObject({ type: "po", country: "SK", values: { ico: "36000000" }, registry: { verified: true, source: "ORSR" } });
    expect(registryHint(identity)).toBe("sk");
    // Stav „verified“ bez zdroja nie je overenie; neznámy typ sa neháda.
    expect(clientIdentity({ client_type: "firma", registry_status: "verified" })).toMatchObject({ values: {}, registry: { verified: false } });
    expect(clientIdentity({ identifier: "DE123", country: "de" })).toMatchObject({ values: { ico: "DE123" }, country: "DE" });
    expect(registryHint(clientIdentity({ country: "de" }))).toBe("other");
    expect(registryHint(clientIdentity({}))).toBe("unknown");
  });

  test("ručná zmena prepíše len dané polia, zachová CRLF a telo a zruší overenie", async () => {
    const client = memoryClient(CARD);
    await writeClientIdentity(client, "ws", "client.md", { ico: "36000000", address: "Námestie 1, Banská Bystrica", contact: "" });
    // Adresa je nové pole: pribudne pred koncom hlavičky; IČO sa nezmenilo, prázdny kontakt sa nezapisuje nanovo.
    expect(client.content).toContain('address: "Námestie 1, Banská Bystrica"\r\n---\r\n');
    expect(client.content).toContain('registry_status: "unverified"\r\n');
    expect(client.content).toContain('ico: "36000000"\r\n');
    expect(client.content.endsWith("# SYN Hron Technológie, a. s.\r\n")).toBe(true);
    expect(client.content).not.toContain("contact:");
    expect(client.writes).toHaveLength(1);
    // Rovnaké hodnoty nič nezapíšu.
    await writeClientIdentity(client, "ws", "client.md", { address: "Námestie 1, Banská Bystrica" });
    expect(client.writes).toHaveLength(1);
  });

  test("obchodné meno je údaj karty; jeho ručná zmena zruší overenie", async () => {
    expect(clientIdentity({ legal_name: " SYN Hron Technológie, a. s. " }).values.legal_name).toBe("SYN Hron Technológie, a. s.");
    const client = memoryClient(CARD);
    await writeClientIdentity(client, "ws", "client.md", { legal_name: "SYN Hron Technológie, a. s." });
    expect(client.content).toContain('legal_name: "SYN Hron Technológie, a. s."\r\n');
    expect(client.content).toContain('registry_status: "unverified"\r\n');
    // Meno priečinka (`title`) ostáva.
    expect(client.content).toContain('title: "SYN Hron Technológie, a. s."\r\nico:');
  });

  test("identifikátor fyzickej alebo zahraničnej osoby ostáva v `identifier` a zmena kontaktu ho nekopíruje do IČO", async () => {
    const foreign = "---\ntype: klient\nico: \"\"\nidentifier_type: \"HRB\"\nidentifier: \"HRB 12345\"\ncountry: \"DE\"\nregistry_status: verified\nregistry_source: \"Handelsregister\"\n---\n";
    const client = memoryClient(foreign);
    await writeClientIdentity(client, "ws", "client.md", { contact: "kanzlei@example.invalid" });
    expect(client.content).toContain('ico: ""\n');
    expect(client.content).toContain('identifier: "HRB 12345"\n');
    expect(client.content).toContain("registry_status: verified");
    await writeClientIdentity(client, "ws", "client.md", { ico: "HRB 99999" });
    expect(client.content).toContain('identifier: "HRB 99999"\n');
    expect(client.content).toContain('ico: ""\n');
    expect(client.content).toContain('registry_status: "unverified"');
  });

  test("kontakt overenie neruší; riadiace znaky a karta bez hlavičky sa odmietnu", async () => {
    const client = memoryClient(CARD);
    await writeClientIdentity(client, "ws", "client.md", { contact: "klient@example.invalid" });
    expect(client.content).toContain("registry_status: verified");
    expect(validIdentityValue("a\nb")).toBe(false);
    await expect(writeClientIdentity(client, "ws", "client.md", { address: "a\nb" })).rejects.toThrow("invalid_value");
    await expect(writeClientIdentity(memoryClient("# bez hlavičky\n"), "ws", "client.md", { address: "x" })).rejects.toThrow("invalid_card");
  });
});

describe("riadky karty prípadu podľa druhu veci", () => {
  const item = (label: string, tags?: string[]): ViewItem => ({ key: label, label, ...(tags ? { tags } : {}), source: { file: "x" } });
  const recorded = (id: ViewSection["id"], items: ViewItem[]): ViewSection => ({ id, status: "recorded", items });
  const views = (base: ViewSection[], blocks: MatterViews["blocks"]): Pick<MatterViews, "base" | "blocks"> => ({ base: { family: "base", sections: base }, blocks });

  test("konanie ukáže protistranu, pojednávanie a podanie; súd a značku necháva päte karty", () => {
    expect(cardDetails(views([recorded("parties", [item("Klient, a. s.", ["role:client"]), item("Partner, s. r. o.", ["role:counterparty"])])],
      [{ family: "procedural", sections: [recorded("court", [item("Okresný súd Žilina")]), recorded("case_number", [item("12C/3/2026")]), recorded("hearings", [item("Pojednávanie 12. 1. 2027")]), recorded("filings", [item("Žaloba")]), recorded("decisions", [item("Uznesenie")])] }])))
      .toEqual({ against: "Partner, s. r. o.", dispute: true, facts: [{ section: "hearings", value: "Pojednávanie 12. 1. 2027" }, { section: "filings", value: "Žaloba" }] });
  });

  test("korporátna vec nie je spor: druhá strana nie je „proti“, ukáže subjekty a zmenu", () => {
    expect(cardDetails(views([recorded("parties", [item("Klient, a. s.", ["role:client"]), item("Kupujúci, a. s.", ["role:counterparty"])])], [{ family: "corporate", sections: [] }])))
      .toEqual({ against: "Kupujúci, a. s." });
    expect(cardDetails(views([recorded("parties", [item("Klient, a. s.", ["role:client"])])],
      [{ family: "corporate", sections: [recorded("entities", [item("A"), item("B"), item("C")]), { id: "ownership", status: "not_recorded" }, recorded("change", [item("Zvýšenie základného imania")])] }])))
      .toEqual({ facts: [{ section: "entities", value: "A, B +1" }, { section: "change", value: "Zvýšenie základného imania" }] });
  });

  test("vec bez rozpoznanej rodiny (poradenstvo, trestná, rodinná) nič nevymýšľa", () => {
    expect(cardDetails(views([{ id: "parties", status: "not_recorded" }], []))).toEqual({});
  });
});

// Test 15. 12. 2026: overenie ako krátky štítok („Overené v ORSR a RPO · 15. 12.“), odkazy zvlášť; dôležité údaje veľkým písmom.
describe("vizitka klienta v prehľade", () => {
  test("zdroj overenia rozdelí na mená registrov a odkazy", () => {
    expect(registrySummary("ORSR; RPO (ORSR: https://www.orsr.sk/hladaj_subjekt.asp?ICO=46946373; RPO: https://rpo.statistics.sk/rpo)")).toEqual({
      names: ["ORSR", "RPO"],
      links: [{ name: "ORSR", url: "https://www.orsr.sk/hladaj_subjekt.asp?ICO=46946373" }, { name: "RPO", url: "https://rpo.statistics.sk/rpo" }],
    });
    expect(registrySummary("ORSR")).toEqual({ names: ["ORSR"], links: [] });
    expect(registrySummary("ARES a veřejný rejstřík").names).toEqual(["ARES", "veřejný rejstřík"]);
    expect(registrySummary("https://ares.gov.cz/ekonomicke-subjekty")).toEqual({ names: ["ares.gov.cz"], links: [{ name: "ares.gov.cz", url: "https://ares.gov.cz/ekonomicke-subjekty" }] });
    expect(registrySummary(undefined)).toEqual({ names: [], links: [] });
  });

  test("sídlo ukáže obec, kto koná meno s funkciou a iniciálami bez titulov", () => {
    expect(addressParts("Hlavná 88/71, 040 01 Košice – mestská časť Staré Mesto")).toEqual({ primary: "Košice", secondary: "Hlavná 88/71, 040 01 Košice – mestská časť Staré Mesto" });
    expect(addressParts("Vinohradská 12, 120 00 Praha 2").primary).toBe("Praha 2");
    expect(addressParts("Hlavná 1")).toEqual({ primary: "Hlavná 1" });
    expect(personParts("Ing. Martin Schwarz – konateľ, koná samostatne")).toEqual({ name: "Ing. Martin Schwarz", role: "konateľ, koná samostatne", initials: "MS", more: 0 });
    expect(personParts("Jana Nová, jednatelka; Petr Malý, jednatel")).toEqual({ name: "Jana Nová", role: "jednatelka", initials: "JN", more: 1 });
  });
});
