import type {
  CommentaryCatalogItem,
  CommentaryChapterSummary,
  CommentaryJurisdiction,
  CommentaryProvisionDetail,
  CommentaryProvisionSummary,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import type { Language } from "@/i18n";

export type JurisdictionPreset = "cz,sk" | "cz" | "sk" | "eu" | "all" | Exclude<CommentaryJurisdiction, "cz" | "sk" | "eu" | "other">;

export const PRIMARY_JURISDICTION_PRESETS: readonly JurisdictionPreset[] = [
  "cz,sk",
  "cz",
  "sk",
  "eu",
  "all",
];

export const EXTRA_JURISDICTION_PRESETS: readonly Exclude<CommentaryJurisdiction, "cz" | "sk" | "eu" | "other">[] = [
  "pl",
  "de",
  "ch",
  "fr",
  "it",
  "es",
  "nl",
  "hu",
  "se",
  "fi",
  "lt",
  "al",
  "rs",
];

export const DEFAULT_JURISDICTION_FILTER = "cz,sk";

export interface ChapterGroup {
  chapter: CommentaryChapterSummary | null;
  provisions: CommentaryProvisionSummary[];
}

export function jurisdictionBadge(jurisdiction: CommentaryJurisdiction): string {
  return jurisdiction.toUpperCase();
}

export function partitionCatalog(items: readonly CommentaryCatalogItem[]): {
  pinned: CommentaryCatalogItem[];
  others: CommentaryCatalogItem[];
} {
  const pinned: CommentaryCatalogItem[] = [];
  const others: CommentaryCatalogItem[] = [];
  for (const item of items) {
    if (item.pinned) pinned.push(item);
    else others.push(item);
  }
  return { pinned, others };
}

export function groupProvisionsByChapter(
  chapters: readonly CommentaryChapterSummary[],
  provisions: readonly CommentaryProvisionSummary[],
  filterQuery = "",
): ChapterGroup[] {
  const q = filterQuery.trim().toLowerCase();
  const filtered = q
    ? provisions.filter(
        (p) =>
          p.provisionLabel.toLowerCase().includes(q) ||
          p.heading.toLowerCase().includes(q) ||
          p.provisionKey.toLowerCase().includes(q),
      )
    : [...provisions];

  if (chapters.length === 0) {
    return filtered.length > 0 ? [{ chapter: null, provisions: filtered }] : [];
  }

  const chapterMap = new Map<string, CommentaryChapterSummary>(
    chapters.map((chapter) => [chapter.filename, chapter]),
  );
  const grouped = new Map<string, CommentaryProvisionSummary[]>();
  const orphan: CommentaryProvisionSummary[] = [];

  for (const p of filtered) {
    if (chapterMap.has(p.chapterFile)) {
      const list = grouped.get(p.chapterFile) ?? [];
      list.push(p);
      grouped.set(p.chapterFile, list);
    } else {
      orphan.push(p);
    }
  }

  const groups: ChapterGroup[] = [];
  for (const chapter of chapters) {
    const list = grouped.get(chapter.filename);
    if (list && list.length > 0) groups.push({ chapter, provisions: list });
  }
  if (orphan.length > 0) groups.push({ chapter: null, provisions: orphan });
  return groups;
}

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function clipForPrompt(text: string | null | undefined, maxChars = 2400): string {
  if (!text) return "";
  const normalized = text.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()}\n…`;
}

export function buildVerifyDiffPrompt(
  provision: CommentaryProvisionDetail,
  verification: PrimaryVerificationResult,
  locale: Language,
): string {
  const lawRef = provision.lawNumber
    ? `${provision.provisionLabel} (${provision.lawTitle}, ${provision.lawNumber})`
    : `${provision.provisionLabel} (${provision.lawTitle})`;
  const commentaryText = clipForPrompt(provision.sections.wording || provision.sections.commentary, 1800);
  const officialText = clipForPrompt(verification.officialText, 1800);
  const consolidation = provision.consolidationDate ?? "—";
  const effective = verification.effectiveFrom ?? "—";
  const sourceName = verification.source === "esbirka" ? "e-Sbírka" : verification.source === "slovlex" ? "Slov-Lex" : verification.source;

  if (locale === "sk") {
    return [
      `Porovnaj a detailne analyzuj rozdiely pre ${lawRef}.`,
      `Stav komentára Open Commentary: dátum konsolidácie ${consolidation}.`,
      `Primárny prameň (${sourceName}): ${verification.citation ?? "—"}, účinnosť od ${effective}${verification.amendedAfterConsolidation ? " (POZOR: zistená novela po dátume konsolidácie komentára)" : ""}.`,
      commentaryText ? `\nText v komentári:\n"""\n${commentaryText}\n"""` : "",
      officialText ? `\nAktuálne znenie z ${sourceName}:\n"""\n${officialText}\n"""` : "",
      "\nÚloha:",
      "1. Zhrň prípadné vecné alebo terminologické zmeny medzi komentovaným a aktuálnym znením.",
      "2. Vyhodnoť, či dotknuté závery komentára a citovaná judikatúra ostávajú plne použiteľné.",
      "3. Naformuluj praktický odporúčaný záver pre aplikáciu na konkrétnu vec.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  if (locale === "en") {
    return [
      `Compare and analyze legislative differences for ${lawRef}.`,
      `Open Commentary consolidation date: ${consolidation}.`,
      `Primary source (${sourceName}): ${verification.citation ?? "—"}, effective from ${effective}${verification.amendedAfterConsolidation ? " (WARNING: amended after commentary consolidation date)" : ""}.`,
      commentaryText ? `\nCommentary text:\n"""\n${commentaryText}\n"""` : "",
      officialText ? `\nCurrent wording from ${sourceName}:\n"""\n${officialText}\n"""` : "",
      "\nTask:",
      "1. Summarize substantive or terminological differences between the two wordings.",
      "2. Assess whether the commentary conclusions and cited case law remain valid.",
      "3. Give a practical takeaway for legal application.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  if (locale === "de") {
    return [
      `Vergleichen und analysieren Sie die Abweichungen fuer ${lawRef}.`,
      `Konsolidierungsdatum im Open Commentary: ${consolidation}.`,
      `Primaerquelle (${sourceName}): ${verification.citation ?? "-"}, wirksam ab ${effective}${verification.amendedAfterConsolidation ? " (ACHTUNG: Aenderung nach Konsolidierung)" : ""}.`,
      commentaryText ? `\nText im Kommentar:\n"""\n${commentaryText}\n"""` : "",
      officialText ? `\nAktueller Wortlaut aus ${sourceName}:\n"""\n${officialText}\n"""` : "",
      "\nAufgabe:",
      "1. Fassen Sie inhaltliche oder terminologische Unterschiede zusammen.",
      "2. Pruefen Sie, ob die Schlussfolgerungen des Kommentars und die Rechtsprechung fortgelten.",
      "3. Formulieren Sie eine praxisnahe Empfehlung.",
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    `Porovnej a detailně analyzuj rozdíly pro ${lawRef}.`,
    `Stav komentáře Open Commentary: datum konsolidace ${consolidation}.`,
    `Primární pramen (${sourceName}): ${verification.citation ?? "—"}, účinnost od ${effective}${verification.amendedAfterConsolidation ? " (POZOR: zjištěna novela po datu konsolidace komentáře)" : ""}.`,
    commentaryText ? `\nText v komentáři:\n"""\n${commentaryText}\n"""` : "",
    officialText ? `\nAktuální znění z ${sourceName}:\n"""\n${officialText}\n"""` : "",
    "\nÚkol:",
    "1. Shrň případné věcné nebo terminologické rozdíly mezi komentovaným a aktuálním zněním.",
    "2. Vyhodnoť, zda závěry komentáře a citovaná judikatura zůstávají plně použitelné.",
    "3. Formuluj praktický doporučený postup pro aplikaci na konkrétní věc.",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildAskAgentPrompt(provision: CommentaryProvisionDetail, locale: Language): string {
  const lawRef = provision.lawNumber
    ? `${provision.provisionLabel} ${provision.lawTitle} (${provision.lawNumber})`
    : `${provision.provisionLabel} ${provision.lawTitle}`;

  if (locale === "sk") {
    return `Posúď použitie ${lawRef} (konsolidácia ${provision.consolidationDate ?? "neznáma"}) na náš prípad. Najprv načítaj aktuálne znenie v primárnom prameni a zohľadni aj protikladné argumenty.\nZdroj komentára: ${provision.sourceUrl}`;
  }
  if (locale === "en") {
    return `Assess how ${lawRef} (consolidation ${provision.consolidationDate ?? "unknown"}) applies to our matter. Verify the current primary-source wording first and address counterarguments.\nCommentary source: ${provision.sourceUrl}`;
  }
  if (locale === "de") {
    return `Pruefen Sie die Anwendung von ${lawRef} (Konsolidierung ${provision.consolidationDate ?? "unbekannt"}) auf unseren Fall. Verifizieren Sie zunaechst den aktuellen Gesetzestext in der Primaerquelle und beruecksichtigen Sie Gegenargumente.\nKommentarquelle: ${provision.sourceUrl}`;
  }
  return `Posuď použití ${lawRef} (konsolidace ${provision.consolidationDate ?? "neznámá"}) na náš případ. Nejprve ověř aktuální znění v primárním prameni a zohledni protiargumenty.\nZdroj komentáře: ${provision.sourceUrl}`;
}

export function buildCitationText(provision: CommentaryProvisionDetail): string {
  const law = provision.lawNumber ? `${provision.lawTitle} (${provision.lawNumber})` : provision.lawTitle;
  const consolidation = provision.consolidationDate ? `, konsolidace ${provision.consolidationDate}` : "";
  return `${provision.provisionLabel} — ${law}${consolidation} [sekundární komentář Open Commentary: ${provision.sourceUrl}]`;
}

/** Rýchly klientsky test, či dotaz vyzerá ako citácia zákona/ustanovenia pre rejstřík (napr. „§ 2910 OZ“, „čl. 36 Listiny“, „160/2015 137“). */
export function looksLikeCitationQuery(query: string): boolean {
  const trimmed = query.trim();
  if (trimmed.length < 3) return false;
  if (/(?:§|čl\.|cl\.|článek|článok|clanek|clanok)/i.test(trimmed)) return true;
  // Zkratka nebo číslo zákona + číslo paragrafu, např. „89/2012 2910“ nebo „OZ 2910“ / „CSP 137“
  if (/\b\d{1,5}\/\d{4}\s+\d+[a-z]?\b/i.test(trimmed)) return true;
  if (/\b[A-Za-zÀ-ž]{2,12}\s+\d{1,4}[a-z]?\b/.test(trimmed)) return true;
  return false;
}
