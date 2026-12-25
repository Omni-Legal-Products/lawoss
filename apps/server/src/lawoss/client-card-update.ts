/**
 * LAWOSS (test 19. 12. 2026): po overení klienta v registri agent žiadal napísať „áno“ a kartu klienta potom prepísal
 * natívnou úpravou (v YOLO bez karty). Nástroj `lawoss_client_card_update` (opencode-plugins/lawoss-client-card.ts) mení
 * len polia hlavičky `client.md` a pred zápisom ukáže kartu „pôvodná → nová“ hodnota. Tu je čistá časť: ktoré polia smie
 * meniť, ako vyzerá zmena a nový obsah. Ostatné polia, telo, BOM aj konce riadkov ostanú bajt po bajte; tú istú konvenciu
 * má ručná úprava v appke (`apps/app/src/lawoss/lite/client-identity.ts`).
 */
import { z } from "zod";

/** Polia karty, ktoré nástroj smie meniť, v poradí na karte. */
export const CLIENT_CARD_FIELDS = ["legal_name", "ico", "client_type", "country", "address", "acts_by", "contact",
  "registry_status", "registry_source", "registry_retrieved_at", "registry_note"] as const;
export type ClientCardField = (typeof CLIENT_CARD_FIELDS)[number];

const IDENTIFYING: ReadonlySet<string> = new Set(["legal_name", "ico", "client_type", "country", "address", "acts_by"]);

/** Jeden riadok bez riadiacich znakov, najviac 300 znakov; prázdna hodnota pole vyprázdni. */
const value = z.string().max(300).refine(text => !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(text), "Use one line without control characters.");

export const clientCardChangesSchema = z.object({
  legal_name: value.optional().describe("Registered business name or full name, e.g. Kallisto s.r.o."),
  ico: value.optional().describe("Company ID (IČO) for a legal person, otherwise another identifier; never a birth number"),
  client_type: z.enum(["po", "fo", "fo-podnikatel", "iny"]).optional().describe("po: legal person, fo: private person, fo-podnikatel: sole trader, iny: other"),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional().describe("Two-letter country code of the register, e.g. SK or CZ"),
  address: value.optional().describe("Registered seat or address"),
  acts_by: value.optional().describe("Who acts for the client and how, e.g. Ing. Martin Schwarz, konateľ, koná samostatne"),
  contact: value.optional(),
  registry_status: z.enum(["verified", "unverified"]).optional().describe("verified only together with registry_source after a register lookup in this chat"),
  registry_source: value.optional().describe("Registers and links, e.g. ORSR: https://…; RPO: https://…"),
  registry_retrieved_at: value.optional().describe("When the register was read, ISO 8601 with time zone"),
  registry_note: value.optional(),
}).strict();
export type ClientCardChanges = z.infer<typeof clientCardChangesSchema>;

export type ClientCardRow = { field: ClientCardField | "identifier"; before: string; after: string };
export type ClientCardPlan = { next: string; rows: ClientCardRow[] };

export class ClientCardError extends Error {
  constructor(readonly code: "invalid_card" | "verified_without_source") { super(code); }
}

/** Hodnota poľa hlavičky ako text (bez úvodzoviek YAML), alebo prázdny reťazec. */
function stored(line: string | undefined): string {
  if (line === undefined) return "";
  const raw = line.slice(line.indexOf(":") + 1).trim();
  if (raw.startsWith("\"")) { try { const parsed: unknown = JSON.parse(raw); return typeof parsed === "string" ? parsed.trim() : raw; } catch { return raw; } }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length > 1) return raw.slice(1, -1).replace(/''/g, "'").trim();
  return raw.replace(/\s+#.*$/u, "").trim();
}

/**
 * Nový obsah karty a riadky „pôvodná → nová“. Nezmenené polia vynechá. Zmena identifikačného údaja bez nového
 * `registry_status` zruší príznak overenia (register potvrdil pôvodnú hodnotu). `verified` bez zdroja odmietne.
 */
export function planClientCardUpdate(content: string, changes: ClientCardChanges): ClientCardPlan {
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (!lines[0] || lines[0].replace(/^\uFEFF/u, "").trimEnd() !== "---") throw new ClientCardError("invalid_card");
  const eol = lines[0].endsWith("\r\n") ? "\r\n" : "\n";
  let end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end < 1) throw new ClientCardError("invalid_card");
  const indexOf = (key: string): number | undefined => {
    const found = lines.slice(1, end).flatMap((line, index) => new RegExp(`^${key}[ \\t]*:`).test(line) ? [index + 1] : []);
    if (found.length > 1) throw new ClientCardError("invalid_card");
    const index = found[0];
    // Viacriadková hodnota YAML (odsadený riadok pod poľom) sa neprepisuje naslepo.
    if (index !== undefined && index + 1 < end && /^\s+\S/.test(lines[index + 1] ?? "")) throw new ClientCardError("invalid_card");
    return index;
  };
  const current = (key: string) => { const index = indexOf(key); return index === undefined ? "" : stored(lines[index]); };
  const rows: ClientCardRow[] = [];
  const set = (key: ClientCardRow["field"], text: string) => {
    const before = current(key), after = text.trim();
    if (before === after) return;
    const index = indexOf(key), line = `${key}: ${JSON.stringify(after)}${eol}`;
    if (index === undefined) { lines.splice(end, 0, line); end += 1; } else lines[index] = line;
    rows.push({ field: key, before, after });
  };
  const wanted = CLIENT_CARD_FIELDS.flatMap(field => {
    const given = changes[field];
    return given === undefined ? [] : [[field, field === "country" ? given.toUpperCase() : given] as const];
  });
  for (const [field, text] of wanted) {
    // Identifikátor fyzickej osoby alebo zahraničného klienta žije v `identifier`; `ico` ostáva prázdne.
    const key = field === "ico" && !current("ico") && current("identifier") ? "identifier" : field;
    set(key, text);
  }
  if (changes.registry_status === undefined && rows.some(row => IDENTIFYING.has(row.field === "identifier" ? "ico" : row.field)) && current("registry_status") === "verified") {
    set("registry_status", "unverified");
  }
  if (current("registry_status") === "verified" && !current("registry_source")) throw new ClientCardError("verified_without_source");
  return { next: lines.join(""), rows };
}
