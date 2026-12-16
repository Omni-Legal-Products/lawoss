import type {
  CommentaryCaseCardSummary,
  CommentaryChapterSummary,
  CommentaryCrossRef,
  CommentaryJurisdiction,
  CommentaryProvisionSections,
  CommentarySupplementKind,
} from "@legalwork/types/open-commentary";
import { DEFAULT_PINNED_MAP } from "./bootstrap-catalog.js";

export const SECONDARY_SOURCE_NOTICE =
  "Sekundární zdroj · nerecenzováno (Open Commentary, Apache-2.0). Znění ustanovení ani spisovou značku nikdy necitujte bez ověření v primárním zdroji (e-Sbírka, Slov-Lex, databáze soudů).";

const KNOWN_JURISDICTIONS: ReadonlySet<string> = new Set([
  "cz",
  "sk",
  "eu",
  "pl",
  "al",
  "ch",
  "de",
  "es",
  "fi",
  "fr",
  "hu",
  "it",
  "lt",
  "nl",
  "rs",
  "se",
]);

export function parseJurisdiction(repoName: string, description?: string | null): CommentaryJurisdiction {
  const parts = repoName.split("-");
  const tag = (parts[1] ?? "").toLowerCase();
  if (tag && tag !== "cz" && KNOWN_JURISDICTIONS.has(tag)) {
    return tag as CommentaryJurisdiction;
  }
  if (/^Komentar-(?:AIA|GDPR|EnSt|EU)-/i.test(repoName) || /\bnař\.\s*\(EU\)/i.test(description ?? "")) {
    return "eu";
  }
  return "cz";
}

export function extractShortCode(repoName: string): string | null {
  const override = DEFAULT_PINNED_MAP.get(repoName);
  if (override) return override.shortCode;
  const parts = repoName.split("-");
  if (parts.length < 3) return null;
  const second = parts[1] ?? "";
  const candidate = second.length === 2 && second === second.toUpperCase() ? parts[2] : second;
  if (!candidate || /^\d+$/.test(candidate)) return null;
  return candidate;
}

export function extractLawNumber(repoName: string, description?: string | null, rawLaw?: string | null): string | null {
  const override = DEFAULT_PINNED_MAP.get(repoName);
  if (override) return override.lawNumber;
  if (rawLaw && rawLaw.trim()) return rawLaw.trim();

  const desc = description ?? "";
  const sk = desc.match(/č\.\s*(\d{1,4}\/\d{4})\s*(Z\.\s?z\.|Zb\.)/);
  if (sk) return `${sk[1]} ${sk[2].startsWith("Zb") ? "Zb." : "Z. z."}`;

  const eu = desc.match(/\(EU\)\s*(\d{4}\/\d{1,4})/);
  if (eu) return `nař. (EU) ${eu[1]}`;

  const czDesc = desc.match(/č\.\s*(\d{1,4}\/\d{4})\s*Sb\./);
  if (czDesc) return `${czDesc[1]} Sb.`;

  if (/-navrh$/i.test(repoName)) return "návrh";

  const fromName = repoName.match(/-(\d{1,4})-(\d{4})$/);
  if (fromName) {
    const jur = parseJurisdiction(repoName, description);
    if (jur === "sk") return `${fromName[1]}/${fromName[2]} Z. z.`;
    if (jur === "cz") return `${fromName[1]}/${fromName[2]} Sb.`;
  }
  return null;
}

export function extractHumanTitle(repoName: string, description?: string | null, rawTitle?: string | null): string {
  const override = DEFAULT_PINNED_MAP.get(repoName);
  if (override) return override.title;
  if (rawTitle && rawTitle.trim()) {
    const t = rawTitle.trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  const d = description ?? "";
  const czSk = d.match(/(?:Sb\.|Z\.\s?z\.|Zb\.),\s*([^—.,(]+)/);
  if (czSk) {
    const t = czSk[1].trim().replace(/\s+/g, " ");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  const dash = d.match(/^[^—]+?\s+k\s+(?:zákonu|vyhlášce|nařízení)\s+[^—]+?,\s*([^—]+)/i);
  if (dash) {
    const t = dash[1].trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  // „Komentár k NÁVRHU nového Občianskeho zákonníka SR (…) — NÁVRH, nie platné právo“ (MČ 16. 12. 2026:
  // bez tohto sa v hlavičke ukazoval surový názov repozitára).
  const about = d.match(/^\s*(Komentá[rř]\s+ke?\s+[^(—–]+)/i);
  if (about) {
    const t = about[1]
      .trim()
      .replace(/\s+/g, " ")
      .replace(/\b(\p{Lu}{3,})\b/gu, (word) => word.toLowerCase());
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  return repoName;
}

const CZECH_MONTHS: Record<string, string> = {
  ledna: "01",
  januára: "01",
  února: "02",
  februára: "02",
  března: "03",
  marca: "03",
  dubna: "04",
  apríla: "04",
  května: "05",
  mája: "05",
  června: "06",
  júna: "06",
  července: "07",
  júla: "07",
  srpna: "08",
  augusta: "08",
  září: "09",
  septembra: "09",
  října: "10",
  októbra: "10",
  listopadu: "11",
  novembra: "11",
  prosince: "12",
  decembra: "12",
};

/** Extrahuje datum konsolidace (YYYY-MM-DD) z INDEX.md / README.md / 00-uvod.md nebo popisu. */
export function extractConsolidationDate(texts: readonly (string | null | undefined)[]): string | null {
  for (const text of texts) {
    if (!text) continue;
    // Např. „znění k 1. 1. 2026“, „Aktuální znění k **1. 1. 2026**“, „stav k 15. 12. 2026“
    const numeric = text.match(/(?:znění|znenie|stav|účinné|účinnosť)\s*(?:k|ku|od)?\s*\*?\*?\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/i);
    if (numeric) {
      const dd = numeric[1].padStart(2, "0");
      const mm = numeric[2].padStart(2, "0");
      return `${numeric[3]}-${mm}-${dd}`;
    }
    const verbal = text.match(/(\d{1,2})\.\s*([a-zá-ž]+)\s*(\d{4})/i);
    if (verbal) {
      const month = CZECH_MONTHS[verbal[2].toLowerCase()];
      if (month) {
        return `${verbal[3]}-${month}-${verbal[1].padStart(2, "0")}`;
      }
    }
    const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
    if (iso && /znění|znenie|účinn|konsolid|stav/i.test(text)) {
      return iso[1];
    }
  }
  return null;
}

export function classifySupplement(filename: string): CommentarySupplementKind | null {
  const base = filename.toLowerCase();
  if (base === "00-uvod.md" || base === "00-uvod.sk.md" || /^00-/.test(base)) return "uvod";
  if (base === "duvodova-zprava.md" || base === "dovodova-sprava.md") return "duvodova";
  if (base === "zasady.md") return "zasady";
  if (base === "vykladove-otazky.md") return "otazky";
  if (base === "pravni-modalita.md" || base === "pravni-modality.md") return "modality";
  if (base === "hloubkovy-vyklad.md") return "hloubkovy";
  return null;
}

export function supplementTitle(kind: CommentarySupplementKind, markdown: string, filename: string): string {
  const h1 = markdown.match(/^#\s+(.+)$/m)?.[1]?.replace(/\*\*?|`/g, "").trim();
  if (h1) return h1;
  switch (kind) {
    case "uvod":
      return "Úvod";
    case "duvodova":
      return "Důvodová zpráva";
    case "zasady":
      return "Zásady zákona";
    case "otazky":
      return "Výkladové otázky";
    case "modality":
      return "Právní modality";
    case "hloubkovy":
      return "Hloubkový výklad";
    default:
      return filename.replace(/\.md$/i, "");
  }
}

export function normalizeProvisionKey(rawLabel: string): string {
  const trimmed = rawLabel.trim();
  const par = trimmed.match(/^§\s*(\d+[a-zA-Z]*)/);
  if (par) return par[1].toLowerCase();
  const art = trimmed.match(/^(?:Čl\.|čl\.|Art\.|art\.|Článok|Článek)\s*([0-9IVXLCDM]+[a-zA-Z]*)/i);
  if (art) return `cl-${art[1].toLowerCase()}`;
  return trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export interface IndexChapterMeta {
  filename: string;
  partLabel: string | null;
  title: string;
  rangeLabel: string | null;
}

// Zoznam v INDEX.md: „- [01-chapter.md](01-chapter.md) — **Kapitola 01** (§ 1 – § 110, 110 §) · Prvá časť (…): témy“.
const INDEX_LIST_LINE = /^[-*]\s+\[[^\]]+\]\(([^)#]+\.md)\)\s*[—–-]\s*\*\*([^*]+)\*\*\s*(?:\(([^)]*)\))?\s*(?:·\s*([^:]+))?/;

const INDEX_PLAIN_LINE = /^[-*]\s+\[[^\]]+\]\(([^)#]+\.md)\)\s*[—–-]\s*((?:Kapitola|Kapitol|Chapter|Část|Časť)\s+[\w.]+)\s*:\s*(.*)$/i;

export function parseIndexChapters(indexMd: string): Map<string, IndexChapterMeta> {
  const result = new Map<string, IndexChapterMeta>();
  for (const line of indexMd.split("\n")) {
    const trimmed = line.trim();
    const listItem = trimmed.match(INDEX_LIST_LINE);
    const plainItem = listItem ? null : trimmed.match(INDEX_PLAIN_LINE);
    if (plainItem) {
      // „- [01-chapter.md](01-chapter.md) — Kapitola 01: témy (§ 1 – § 52a)“ (komentár OZ 40/1964)
      const filename = plainItem[1].replace(/^\.\//, "");
      const range = plainItem[3].match(/\((§[^()]*)\)\s*$/)?.[1]?.trim() ?? null;
      result.set(filename, {
        filename,
        partLabel: null,
        title: range ? `${plainItem[2].trim()} · ${range}` : plainItem[2].trim(),
        rangeLabel: range,
      });
      continue;
    }
    if (listItem) {
      const filename = listItem[1].replace(/^\.\//, "");
      const name = listItem[2].trim();
      const range = listItem[3]?.split(",")[0]?.trim() || null;
      result.set(filename, {
        filename,
        partLabel: listItem[4]?.trim() || null,
        title: range ? `${name} · ${range}` : name,
        rangeLabel: range,
      });
      continue;
    }
    if (!trimmed.startsWith("|")) continue;
    const linkMatch = trimmed.match(/\[[^\]]+\]\(([^)#]+\.md)\)/);
    if (!linkMatch) continue;
    const filename = linkMatch[1].replace(/^\.\//, "");
    const cells = trimmed
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length >= 4) {
      result.set(filename, {
        filename,
        partLabel: cells[1] && cells[1] !== "—" ? cells[1] : null,
        title: cells[2]?.replace(/\*\*?|`/g, "") || filename,
        rangeLabel: cells[3] && cells[3] !== "—" ? cells[3] : null,
      });
    } else if (cells.length >= 2) {
      result.set(filename, {
        filename,
        partLabel: null,
        title: cells[0].replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*?|`/g, ""),
        rangeLabel: cells[1] ?? null,
      });
    }
  }
  return result;
}

/** Pri zmene spôsobu spracovania sa zvýši; staršie zaindexované komentáre sa pri otvorení spracujú znova. */
export const COMMENTARY_PARSER_VERSION = 2;

export interface ParsedProvision {
  provisionKey: string;
  provisionLabel: string;
  heading: string;
  chapterFile: string;
  sortOrder: number;
  sections: CommentaryProvisionSections;
  crossRefs: CommentaryCrossRef[];
  caseNumberRefs: string[];
  rawMarkdown: string;
  sourceUrl: string;
}

// CZ komentáre majú ustanovenia pod `##`, SK pod `###` (časť a diel sú `##`) a niekde `####`.
const PROVISION_HEADING = /^(#{2,4})\s+((?:§\s*\d+[a-zA-Z]*|Čl\.\s*[0-9IVXLCDM]+[a-zA-Z]*|Art\.\s*\d+[a-zA-Z]*))(?:\s*[—–\-:]\s*(.+))?$/;

const WORDING_LABEL = /^\*\*(?:Doslovné|Úplné)?\s*(?:znenie|znění)[^*]*\*\*$/i;

function splitSections(body: string, level = 2): CommentaryProvisionSections {
  // Podnadpis ustanovenia je o úroveň hlbšie než jeho nadpis (CZ `###`, SK `####`).
  const subHeading = new RegExp(`^#{${level + 1},}\\s+(.+)$`);
  const lines = body.split("\n");
  const wordingLines: string[] = [];
  let cursor = 0;

  // Úvodní blok citace znění (blockquote) před prvním ### nadpisem
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (subHeading.test(line)) break;
    if (line.trim().startsWith(">")) {
      wordingLines.push(line.replace(/^>\s?/, ""));
      cursor++;
      continue;
    }
    if (line.trim() === "" && wordingLines.length > 0 && (lines[cursor + 1]?.trim().startsWith(">") ?? false)) {
      wordingLines.push("");
      cursor++;
      continue;
    }
    if (line.trim() === "") {
      cursor++;
      continue;
    }
    // SK repozitáre uvádzajú citáciu štítkom, napr. „**Doslovné znenie:**“.
    if (wordingLines.length === 0 && WORDING_LABEL.test(line.trim())) {
      cursor++;
      continue;
    }
    break;
  }

  const buckets: CommentaryProvisionSections = {
    wording: wordingLines.join("\n").trim(),
    commentary: "",
    crossReferences: "",
    practicalImpact: "",
    caseLaw: "",
    counterarguments: "",
    conclusion: "",
  };

  let activeBucket: keyof CommentaryProvisionSections = "commentary";
  const buffer: Record<keyof CommentaryProvisionSections, string[]> = {
    wording: [],
    commentary: [],
    crossReferences: [],
    practicalImpact: [],
    caseLaw: [],
    counterarguments: [],
    conclusion: [],
  };

  for (let i = cursor; i < lines.length; i++) {
    const line = lines[i];
    const sub = line.match(subHeading);
    if (sub) {
      const heading = sub[1].toLowerCase();
      if (/vazby|väzby|souvis|súvis/.test(heading)) activeBucket = "crossReferences";
      else if (/dopad|praxi|prax/.test(heading)) activeBucket = "practicalImpact";
      else if (/kazuist|judik|rozhodnut/.test(heading)) activeBucket = "caseLaw";
      else if (/protiargument|rizik/.test(heading)) activeBucket = "counterarguments";
      else if (/závěr|záver|zhrnut|shrnut/.test(heading)) activeBucket = "conclusion";
      else activeBucket = "commentary";
      buffer[activeBucket].push(line);
      continue;
    }
    if (/^\*\*Judikatura/i.test(line.trim()) || /^\*\*Judikatúra/i.test(line.trim())) {
      activeBucket = "caseLaw";
    }
    buffer[activeBucket].push(line);
  }

  buckets.commentary = buffer.commentary.join("\n").trim();
  buckets.crossReferences = buffer.crossReferences.join("\n").trim();
  buckets.practicalImpact = buffer.practicalImpact.join("\n").trim();
  buckets.caseLaw = buffer.caseLaw.join("\n").trim();
  buckets.counterarguments = buffer.counterarguments.join("\n").trim();
  buckets.conclusion = buffer.conclusion.join("\n").trim();
  return buckets;
}

function extractCrossRefs(text: string, currentKey: string): CommentaryCrossRef[] {
  const seen = new Set<string>();
  const refs: CommentaryCrossRef[] = [];
  const regex = /§\s*(\d+[a-zA-Z]*)/g;
  for (const match of text.matchAll(regex)) {
    const key = match[1].toLowerCase();
    if (key === currentKey || seen.has(key)) continue;
    seen.add(key);
    refs.push({
      label: `§ ${match[1]}`,
      targetProvisionKey: key,
    });
    if (refs.length >= 24) break;
  }
  return refs;
}

function extractCaseNumberRefs(text: string): string[] {
  const refs = new Set<string>();
  const pattern = /\b(\d+\s+(?:Cdo|Odo|Tdo|Ns|Nsc|Nd|Icdo|As|Afs|Ads|Azs|Sž|Obdo|Co)\s+\d+\/\d{4}|(?:I|II|III|IV|Pl)\.\s*ÚS\s+\d+\/\d{2,4})\b/gi;
  for (const match of text.matchAll(pattern)) {
    refs.add(match[1].replace(/\s+/g, " ").trim());
  }
  return [...refs];
}

export function parseChapterProvisions(options: {
  repo: string;
  defaultBranch: string;
  chapterFile: string;
  markdown: string;
  startOrder: number;
}): { chapterTitle: string; provisions: ParsedProvision[] } {
  const { repo, defaultBranch, chapterFile, markdown, startOrder } = options;
  const lines = markdown.split("\n");
  const h1s = lines.filter((line) => /^#\s+/.test(line)).map((line) => line.replace(/^#\s+/, "").trim());
  // Bez H1 (napr. „## Kapitola 01“ v komentári k návrhu NOZ) použijeme prvý nadpis, ktorý nie je ustanovenie.
  const firstHeading = lines
    .map((line) => line.match(/^#{1,3}\s+(.+)$/)?.[1]?.trim())
    .find((text): text is string => Boolean(text) && !PROVISION_HEADING.test(`## ${text}`));
  const chapterTitle = h1s.join(" · ") || firstHeading || chapterFile.replace(/\.md$/i, "");

  const hits: Array<{ lineIndex: number; level: number; label: string; title: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(PROVISION_HEADING);
    if (m) {
      hits.push({
        lineIndex: i,
        level: m[1].length,
        label: m[2].replace(/\s+/g, " ").trim(),
        title: (m[3] ?? "").trim(),
      });
    }
  }
  // Ustanovenie končí ďalším ustanovením alebo nadpisom rovnakej či vyššej úrovne (napr. „## Druhý diel“).
  const sectionEnd = (from: number, level: number, limit: number): number => {
    for (let j = from; j < limit; j++) {
      const heading = lines[j].match(/^(#{1,6})\s+/);
      if (heading && heading[1].length <= level) return j;
    }
    return limit;
  };

  // Marginálna rubrika ako samostatný riadok tesne nad „### § 43a“ (komentár OZ 40/1964:
  // „Návrh na uzavretie zmluvy“). Použije sa len pre ustanovenie bez vlastného nadpisu.
  const rubricLine = hits.map((hit, i) => {
    if (hit.title || i === 0) return -1;
    let j = hit.lineIndex - 1;
    while (j > hits[i - 1].lineIndex && !lines[j].trim()) j--;
    if (j <= hits[i - 1].lineIndex || (j > 0 && lines[j - 1].trim())) return -1;
    return isRubric(lines[j]) ? j : -1;
  });

  const provisions: ParsedProvision[] = [];
  const baseUrl = `https://github.com/LexaurinTheDog/${encodeURIComponent(repo)}/blob/${encodeURIComponent(defaultBranch)}/${chapterFile}`;

  for (let i = 0; i < hits.length; i++) {
    const start = hits[i].lineIndex;
    const nextHit = i + 1 < hits.length ? (rubricLine[i + 1] >= 0 ? rubricLine[i + 1] : hits[i + 1].lineIndex) : lines.length;
    const end = sectionEnd(start + 1, hits[i].level, nextHit);
    const rawMarkdown = lines.slice(start, end).join("\n").trim();
    const body = lines.slice(start + 1, end).join("\n").trim();
    const provisionKey = normalizeProvisionKey(hits[i].label);
    const title = hits[i].title || wordingTitle(lines.slice(start + 1, end)) || (rubricLine[i] >= 0 ? sentenceCase(lines[rubricLine[i]].trim()) : "");
    const heading = title ? `${hits[i].label} — ${title}` : hits[i].label;
    const sections = splitSections(body, hits[i].level);

    provisions.push({
      provisionKey,
      provisionLabel: hits[i].label,
      heading,
      chapterFile,
      sortOrder: startOrder + i,
      sections,
      crossRefs: extractCrossRefs(`${sections.crossReferences}\n${sections.commentary}`, provisionKey),
      caseNumberRefs: extractCaseNumberRefs(rawMarkdown),
      rawMarkdown,
      sourceUrl: baseUrl,
    });
  }

  return { chapterTitle, provisions };
}

/** „PRÁVNE ÚKONY“ → „Právne úkony“; text s malými písmenami ostáva. */
function sentenceCase(text: string): string {
  if (text !== text.toUpperCase()) return text;
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function isRubric(raw: string): boolean {
  const line = raw.trim();
  if (line.length < 3 || line.length > 90) return false;
  if (/^[>*#|\-\d(\[`]/.test(line)) return false;
  if (/[.;:,)]$/.test(line)) return false;
  if (/§|\bčl\./i.test(line)) return false;
  // Štruktúrne označenia („Šiesta hlava“, „Druhý oddiel“) nie sú nadpis ustanovenia.
  if (/^(?:\S+\s+)?(?:hlava|časť|část|diel|díl|oddiel|oddíl|kapitola|titul)$/i.test(line)) return false;
  return /^\p{Lu}/u.test(line) && line.split(/\s+/).length <= 12;
}

/**
 * Nadpis ustanovenia z doslovného znenia, ak ho nemá riadok „### § 108“
 * (MČ 16. 12. 2026: návrh NOZ má „> **Rozsah zastúpenia**“ až v citácii znenia).
 */
function wordingTitle(body: readonly string[]): string {
  let inWording = false;
  for (const raw of body) {
    const line = raw.trim();
    if (!inWording) {
      if (WORDING_LABEL.test(line)) inWording = true;
      else if (/^#{1,6}\s+/.test(line)) return "";
      continue;
    }
    if (!line || line === ">") continue;
    if (!line.startsWith(">")) return "";
    const bold = line.match(/^>\s*\*\*([^*]+)\*\*\s*$/);
    if (!bold) return "";
    const title = bold[1].trim();
    return /^(?:§|Čl\.|Art\.|\(\d)/.test(title) ? "" : title;
  }
  return "";
}

export function parseCaseCard(
  repo: string,
  defaultBranch: string,
  filename: string,
  markdown: string,
): CommentaryCaseCardSummary {
  const cardId = filename.replace(/^judikatura\//i, "").replace(/\.md$/i, "");
  const h1 = markdown.match(/^#\s+(.+)$/m)?.[1]?.replace(/\*\*?|`/g, "").trim() ?? cardId;
  const courtMatch = cardId.match(/^(NS|NSS|US|ÚS|SDEU|ESLP)-/i);
  const spzn =
    markdown.match(/\*\*Spisová značka:\*\*\s*([^\n]+)/i)?.[1]?.trim() ??
    markdown.match(/\b(\d+\s+(?:Cdo|Odo|Tdo|Ns|Nsc|As|Afs|Ads|Azs)\s+\d+\/\d{4}|(?:I|II|III|IV|Pl)\.\s*ÚS\s+\d+\/\d{2,4})\b/i)?.[1] ??
    null;
  const dateMatch = markdown.match(/\b(\d{1,2}\.\s*\d{1,2}\.\s*\d{4}|\d{4}-\d{2}-\d{2})\b/);
  return {
    cardId,
    filename,
    court: courtMatch ? courtMatch[1].toUpperCase() : null,
    caseNumber: spzn,
    date: dateMatch ? dateMatch[1] : null,
    title: h1,
    sourceUrl: `https://github.com/LexaurinTheDog/${encodeURIComponent(repo)}/blob/${encodeURIComponent(defaultBranch)}/${filename}`,
  };
}

export interface ParsedLawRepository {
  consolidationDate: string | null;
  chapters: Array<CommentaryChapterSummary & { summaryMd: string }>;
  provisions: ParsedProvision[];
  supplements: Array<{
    kind: CommentarySupplementKind;
    filename: string;
    title: string;
    markdown: string;
    sourceUrl: string;
  }>;
  caseCards: Array<CommentaryCaseCardSummary & { markdown: string }>;
}

export function parseLawRepository(
  repo: string,
  defaultBranch: string,
  files: ReadonlyArray<{ path: string; content: string }>,
  description?: string | null,
): ParsedLawRepository {
  const byPath = new Map(files.map((f) => [f.path, f.content]));
  const indexMd = byPath.get("INDEX.md") ?? "";
  const readmeMd = byPath.get("README.md") ?? "";
  const uvodMd = byPath.get("00-uvod.md") ?? "";

  const consolidationDate = extractConsolidationDate([indexMd, readmeMd, uvodMd, description]);
  const indexMeta = parseIndexChapters(indexMd);

  const supplements: ParsedLawRepository["supplements"] = [];
  const caseCards: ParsedLawRepository["caseCards"] = [];
  const chapterFiles: string[] = [];

  for (const file of files) {
    if (file.path.startsWith("judikatura/") && file.path.toLowerCase() !== "judikatura/readme.md") {
      const card = parseCaseCard(repo, defaultBranch, file.path, file.content);
      caseCards.push({ ...card, markdown: file.content });
      continue;
    }
    if (file.path === "INDEX.md" || file.path === "README.md" || file.path.includes("/")) {
      continue;
    }
    const suppKind = classifySupplement(file.path);
    if (suppKind) {
      supplements.push({
        kind: suppKind,
        filename: file.path,
        title: supplementTitle(suppKind, file.content, file.path),
        markdown: file.content,
        sourceUrl: `https://github.com/LexaurinTheDog/${encodeURIComponent(repo)}/blob/${encodeURIComponent(defaultBranch)}/${file.path}`,
      });
      continue;
    }
    chapterFiles.push(file.path);
  }

  // Seřadíme kapitoly podle pořadí v INDEX.md (pokud existuje), jinak přirozeně dle názvu
  const indexOrder = [...indexMeta.keys()];
  chapterFiles.sort((a, b) => {
    const ia = indexOrder.indexOf(a);
    const ib = indexOrder.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, "en", { numeric: true });
  });

  const chapters: ParsedLawRepository["chapters"] = [];
  const provisions: ParsedProvision[] = [];
  const availableKeys = new Set<string>();

  for (let idx = 0; idx < chapterFiles.length; idx++) {
    const filename = chapterFiles[idx];
    const markdown = byPath.get(filename) ?? "";
    const parsed = parseChapterProvisions({
      repo,
      defaultBranch,
      chapterFile: filename,
      markdown,
      startOrder: provisions.length,
    });
    const meta = indexMeta.get(filename);
    chapters.push({
      filename,
      title: meta?.title || parsed.chapterTitle,
      partLabel: meta?.partLabel ?? null,
      rangeLabel: meta?.rangeLabel ?? null,
      sortOrder: idx,
      provisionCount: parsed.provisions.length,
      summaryMd: markdown.slice(0, 1200),
    });
    for (const p of parsed.provisions) {
      availableKeys.add(p.provisionKey);
      provisions.push(p);
    }
  }

  // Odfiltrujeme křížové odkazy, které nevedou na žádný existující § v tomtéž zákoně,
  // resp. ponecháme targetProvisionKey = null pro neexistující cíle
  for (const p of provisions) {
    p.crossRefs = p.crossRefs.map((ref) => ({
      ...ref,
      targetProvisionKey: ref.targetProvisionKey && availableKeys.has(ref.targetProvisionKey) ? ref.targetProvisionKey : null,
    }));
  }

  return {
    consolidationDate,
    chapters,
    provisions,
    supplements,
    caseCards,
  };
}
