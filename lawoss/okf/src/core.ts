/**
 * OKF core — čistá logika bez súborového systému, aby ju vedela použiť aj
 * appka v prehliadači (náhľad „čo vznikne“) aj CLI (skutočný zápis).
 *
 * Pravidlá OKF v0.1 (Open Knowledge Format), na ktorých stojí skill
 * `novy-spis` MČ: znalosť = adresár Markdown súborov s YAML frontmatterom;
 * každý „concept document“ má povinné neprázdne `type:`; `index.md` je
 * rezervovaný zoznam bez frontmatteru (v koreni smie niesť iba `okf_version`);
 * `log.md` je voliteľná chronológia.
 */


import { parseFrontmatter } from "./frontmatter.ts";
import { BRAIN_FILE, brainText } from "../../okf-pamat/src/brain.ts";
export { parseFrontmatter } from "./frontmatter.ts";

import { resolveDocumentLanguage, type DocumentLanguage } from "./language.ts";
export { DOCUMENT_LANGUAGES, resolveDocumentLanguage, type DocumentLanguage } from "./language.ts";

export const OKF_VERSION = "0.1";
export { WORKING_FOLDERS } from "./profile.ts";
import { PROFILE_FILE, workingProfile, renderWorkingProfile, type WorkingProfile } from "./profile.ts";

export type EntityType = "klient" | "spis" | "projekt";

/** Jurisdikcia veci. Strojová hodnota je malými písmenami — tak ju číta `okf-pamat`. */
export type Jurisdiction = "sk" | "cz";
export const ENTITY_TYPES: readonly EntityType[] = ["klient", "spis", "projekt"];

export type ClientType = "fo" | "fo-podnikatel" | "po" | "iny";
export type MatterKind = "dispute" | "advisory" | "transaction" | "other";
export type MatterMode = "bounded" | "ongoing";

export type PlanInput = {
  /** Language of newly generated prose; never changes jurisdiction or existing files. */
  language?: DocumentLanguage;
  clientType?: ClientType;
  country?: string;
  citizenship?: string;
  residenceCountry?: string;
  workingProfile?: WorkingProfile;
  identifierType?: string;
  identifier?: string;
  matterKind?: MatterKind;
  mode?: MatterMode;
  type: EntityType;
  /** Cieľový priečinok entity (existujúci pri retrofite, nový pri založení). */
  dir: string;
  title: string;
  description?: string;
  /** IČO klienta (klient) alebo klient_ico (spis). */
  ico?: string;
  klient?: string;
  /** Relatívna cesta k existujúcej karte klienta; dopĺňa súborová vrstva. */
  clientCardPath?: string;
  protistrana?: string;
  protistranaIco?: string;
  oblast?: string;
  spzn?: string;
  sud?: string;
  /** Kto za spis zodpovedá. Bez hodnoty ostáva v karte `[DOPLNIT]` — nikdy meno natvrdo. */
  advokat?: string;
  /** ISO dátum; predvolene dnes. Test seam. */
  date?: string;
  /**
   * Jurisdikcia veci. Pri `spis` povinná: `okf-pamat` ju číta z karty a bez nej
   * pamäť spisu nezaloží. Karta je jediné miesto pravdy — prepínač pri `init`
   * je len núdzová cesta pre spisy založené inak.
   */
  jurisdiction?: Jurisdiction;
};

export type PlanEntry = {
  /** Relatívne k `dir`. */
  path: string;
  action: "create" | "skip";
  reason?: "exists";
  content?: string;
};

export type Plan = {
  language: DocumentLanguage;
  okfVersion: string;
  type: EntityType;
  dir: string;
  entries: PlanEntry[];
};

/**
 * Šablóny per typ: názov súboru → obsah so `{{PLACEHOLDER}}`. Core ich dostáva
 * zvonku — CLI cez textové importy (templates.ts), appka cez Vite `?raw` —
 * takže tento súbor nemá žiadny import a beží aj v prehliadači.
 */
export type TemplateSet = Record<EntityType, Record<string, string>>;
export type LocalizedTemplateSet = Record<DocumentLanguage, TemplateSet>;

function selectTemplates(templates: TemplateSet | LocalizedTemplateSet, language: DocumentLanguage): TemplateSet {
  return "cs" in templates ? templates[language] : templates;
}

/** Karta entity — jediný súbor, podľa ktorého sa dá typ priečinka spoznať. */
export const CARD_FILE: Record<EntityType, string> = { klient: "client.md", spis: "matter.md", projekt: "project.md" };
export const CARD_ALIASES: Record<EntityType, readonly string[]> = {
  klient: ["client.md", "klient.md"], spis: ["matter.md", "spis.md"], projekt: ["project.md", "projekt.md"],
};

/** Retrofit zachová pôvodnú kartu. Dve karty nie sú bezpečný vstup pre zápis. */
export function existingCard(type: EntityType, exists: (path: string) => boolean): string | undefined {
  const cards = CARD_ALIASES[type].filter(exists);
  if (cards.length > 1) throw new Error(`Viac kariet entity: ${cards.join(", ")}. Najprv zosúlaď ich obsah.`);
  return cards[0];
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** JSON string escaping is a YAML-compatible subset, including Unicode line separators. */
function yamlString(value: string): string {
  return JSON.stringify(value).replace(/[\u0085\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Escape complete dynamic frontmatter values; Markdown bodies keep the original readable text. */
export function renderTemplate(template: string, vars: Record<string, string | undefined>): string {
  const substitute = (text: string): string => text.replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => vars[key] ?? "");
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(template);
  if (!header) return substitute(template);
  const rendered = header[1].split(/\r?\n/).map((line) => {
    const field = /^([A-Za-z_][A-Za-z0-9_]*:[ \t]*)(.*\{\{[A-Z_]+\}\}.*)$/.exec(line);
    if (!field) return line;
    const raw = field[2];
    const list = /^\[\{\{([A-Z_]+)\}\}\]$/.exec(raw);
    if (list) {
      const item = vars[list[1]];
      return `${field[1]}${item ? `[${yamlString(item)}]` : "[]"}`;
    }
    const value = substitute(raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw);
    // Keep dates and machine enums compatible with existing card readers (notably jurisdictionFromCard).
    const plain = (raw === "{{DATE}}" && /^\d{4}-\d{2}-\d{2}$/.test(value)) ||
      (/^\{\{(?:JURISDICTION|CLIENT_TYPE|MATTER_KIND|MODE|LANGUAGE)\}\}$/.test(raw) && /^[a-z][a-z-]*$/.test(value));
    return `${field[1]}${plain ? value : yamlString(value)}`;
  }).join("\n");
  return `---\n${rendered}\n---${substitute(template.slice(header[0].length))}`;
}

function templateVars(input: PlanInput): Record<string, string> {
  const date = input.date ?? today();
  return {
    LANGUAGE: resolveDocumentLanguage(input.language, input.jurisdiction),
    CLIENT_TYPE: input.clientType ?? "iny",
    COUNTRY: input.country?.toUpperCase() ?? "",
    CITIZENSHIP: input.citizenship?.toUpperCase() ?? "",
    RESIDENCE_COUNTRY: input.residenceCountry?.toUpperCase() ?? "",
    IDENTIFIER_TYPE: input.identifierType ?? (input.ico ? "ICO" : ""),
    IDENTIFIER: input.identifier ?? input.ico ?? "",
    MATTER_KIND: input.matterKind ?? "dispute",
    MODE: input.mode ?? "bounded",
    TITLE: input.title,
    KLIENT: input.type === "klient" ? input.title : (input.klient ?? ""),
    KLIENT_ICO: input.ico ?? "",
    DESCRIPTION: input.description ?? "",
    RESOURCE: "",
    PROTISTRANA: input.protistrana ?? "",
    PROTISTRANA_ICO: input.protistranaIco ?? "",
    OBLAST: input.oblast ?? "",
    SPZN: input.spzn ?? "",
    SUD: input.sud ?? "",
    JURISDICTION: input.jurisdiction ?? "",
    ADVOKAT: input.advokat?.trim() || "[DOPLNIT]",
    DATE: date,
  };
}

/**
 * Zostaví plán: čo by v `dir` vzniklo. `exists` hovorí, čo tam už je — plán
 * nikdy neprepisuje, existujúce súbory sa preskočia. CLAUDE.md je byte-identický
 * mirror AGENTS.md (vstup pre harness-y, ktoré čítajú CLAUDE.md a nie AGENTS.md).
 */
export function planEntity(input: PlanInput, templates: TemplateSet | LocalizedTemplateSet, exists: (relativePath: string) => boolean): Plan {
  const language = resolveDocumentLanguage(input.language, input.jurisdiction);
  const selectedTemplates = selectTemplates(templates, language);
  const clientLabel = { cs: "Karta klienta", sk: "Karta klienta", en: "Client card" }[language];
  const missingClient = { cs: "Kartu klienta otevři v jeho složce.", sk: "Kartu klienta otvor v jeho priečinku.", en: "Open the client card in the client’s folder." }[language];
  const card = existingCard(input.type, exists) ?? CARD_FILE[input.type];
  const vars = { ...templateVars(input), CARD: card,
    CLIENT_LINK: input.clientCardPath ? `[${clientLabel}](<${input.clientCardPath}>)` : missingClient,
  };
  const files = selectedTemplates[input.type];
  const entries: PlanEntry[] = [];
  const push = (path: string, content: string) => {
    entries.push(exists(path) ? { path, action: "skip", reason: "exists" } : { path, action: "create", content });
  };
  for (const [name, template] of Object.entries(files)) push(CARD_ALIASES[input.type].includes(name) ? card : name, renderTemplate(template, vars));
  const agents = entries.find((entry) => entry.path === "AGENTS.md");
  push("CLAUDE.md", agents?.content ?? renderTemplate(files["AGENTS.md"], vars));
  if (input.type === "klient") {
    push("index.md", `---\nokf_version: "${OKF_VERSION}"\n---\n\n# ${input.title}\n\n## ${language === "en" ? "Matters" : "Spisy"}\n`);
    push("Spisy/.keep", "");
  }
  // Pokyny spisu prikazujú čítať BRAIN.md: nový prípad ho dostane hneď, nie až po `okf-memory init`.
  if (input.type === "spis") {
    push(BRAIN_FILE, brainText(language === "cs" ? "cz" : language));
    push("memory/.keep", "");
  }
  if (input.type === "spis" || input.type === "klient") {
    const selected = input.workingProfile;
    const profile = workingProfile(selected?.folders, selected?.roles, selected?.naming, language);
    push(PROFILE_FILE, renderWorkingProfile(profile, language));
    for (const folder of profile.folders) push(`${folder}/.keep`, "");
  }
  return { okfVersion: OKF_VERSION, type: input.type, dir: input.dir, language, entries };
}

export type ValidationError = { path: string; message: string };

/**
 * Pravidlá konformity v0.1 pre jeden Markdown súbor. `isRoot` = súbor leží v koreni entity.
 */
export function validateMarkdown(relativePath: string, text: string, isRoot: boolean): ValidationError | null {
  const base = relativePath.split("/").pop() ?? relativePath;
  // BRAIN.md je protokol okf-memory bez frontmatteru; validácia priečinka ho preskakuje (fs.ts).
  if (base === "log.md" || (isRoot && base === BRAIN_FILE)) return null;
  const fm = parseFrontmatter(text);
  if (base === "index.md") {
    if (!fm) return null;
    if (!isRoot) return { path: relativePath, message: "index.md nesmie mať frontmatter (rezervovaný zoznam)" };
    const extra = Object.keys(fm).filter((key) => key !== "okf_version");
    return extra.length ? { path: relativePath, message: "koreňový index.md smie niesť iba okf_version" } : null;
  }
  if (!fm || !fm.type?.trim()) {
    return { path: relativePath, message: "concept document bez neprázdneho `type:` vo frontmatteri" };
  }
  return null;
}

export type DetectResult = {
  dir: string;
  isDir: boolean;
  /** Typ podľa nájdenej karty; null = priečinok bez OKF. */
  type: EntityType | null;
  hasAgents: boolean;
  hasClaude: boolean;
  claudeIsMirror: boolean | null;
  okfVersion: string | null;
  markdownCount: number;
  /** Súbory, ktoré by `plan` pre zistený (alebo zadaný) typ ešte vytvoril. */
  missing: string[];
};

/** Jeden bezpečný segment cesty z ľudského názvu veci. Lomítko je v spisovej
 *  značke vždy (`43 INS 8294/2021`) — bez tohto by sa ročník stal priečinkom.
 *  Názov platí na Windows na každej platforme (Q18) podľa pravidiel `safeSegment`
 *  onboardingu, len sa namiesto odmietnutia opraví: znaky `< > : " | ? *` nahradí pomlčka,
 *  koncové bodky a medzery zmiznú (Windows ich ticho odreže, „ACME s. r. o.“ → „ACME s. r. o“),
 *  meno zariadenia (CON, NUL, COM1, … aj s príponou) dostane `_` a dĺžka je najviac 120 znakov. */
export function sanitizeSegment(raw: string, fallback = "bez-nazvu"): string {
  let cleaned = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/[\\/<>:"|?*]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\s-]+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  // Neodrezať polovicu znaku mimo BMP (emoji) na hranici dĺžky.
  if (/[\ud800-\udbff]$/.test(cleaned)) cleaned = cleaned.slice(0, -1);
  cleaned = cleaned.replace(/[. ]+$/, "").replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i, "$1_$2");
  return cleaned || fallback;
}
