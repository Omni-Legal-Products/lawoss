import { z } from "zod";
import { findQuote, MIN_QUOTE_CHARS, quoteLength, type QuoteRange } from "./lawoss-quote.js";
import { isIsoDay, parseSourceCitation, type OfficialTextResult, type SourceCitationTarget } from "./lawoss-source-citation.js";

/**
 * LAWOSS (návrh č. 100): kontrola jednej zmluvy na jednej karte.
 *
 * Nálezy píše asistent, appka overí dve veci: že citovaný text v zmluve naozaj je a že citované ustanovenie znie tak,
 * ako tvrdí nález. Na karte je vždy text zo súboru, nie odpis od asistenta. Právny záver appka neoveruje.
 */
export const CONTRACT_REVIEW_TOOL = "lawoss_contract_review";

/** Od najvážnejšieho. `conflict` = možný rozpor so zákonom, len s overeným ustanovením. */
export const CONTRACT_FINDING_KINDS = ["conflict", "risk", "missing"] as const;
export type ContractFindingKind = (typeof CONTRACT_FINDING_KINDS)[number];

const LawInputSchema = z.object({
  source: z.string().max(200).describe("The provision as lawoss-zdroj://sk/predpis/<number>/<year>/<section>, e.g. lawoss-zdroj://sk/predpis/513/1991/369. Use cz for a Czech act."),
  quote: z.string().min(1).max(1_500).describe("Verbatim passage of that provision which supports the finding."),
});
const FindingInputSchema = z.object({
  kind: z.enum(CONTRACT_FINDING_KINDS).describe("conflict: may contradict a statute, needs law. risk: unfavourable or unclear for the client. missing: the contract does not regulate something important."),
  title: z.string().trim().min(1).max(120).describe("The finding in a few words, e.g. Splatnosť faktúr 90 dní."),
  clause: z.string().trim().max(60).optional().describe("Clause number as written in the contract, e.g. čl. 4.2."),
  quote: z.string().max(4_000).optional().describe("Verbatim, continuous passage from one paragraph of the contract, without an ellipsis. Required for conflict and risk. For missing: optional, the paragraph after which the new clause belongs."),
  reason: z.string().trim().min(1).max(1_500).describe("Why it matters to the client."),
  counterargument: z.string().trim().max(1_000).optional().describe("The strongest argument the other party would make. Internal, never sent out."),
  law: z.array(LawInputSchema).max(3).optional(),
  proposal: z.string().trim().max(6_000).optional().describe("Replacement wording. For conflict and risk it replaces exactly the quoted passage, so repeat the parts that stay. For missing it is the complete new paragraph. Plain final text as it should stand in the contract: simply leave out what should be deleted, no strikethrough, Markdown or HTML."),
  comment: z.string().trim().max(600).optional().describe("One neutral sentence for the other party that justifies the change, without the client's strategy or weak points."),
});
export type ContractFindingInput = z.infer<typeof FindingInputSchema>;

export const ContractReviewInputSchema = z.object({
  path: z.string().trim().min(1).max(4_096).describe("The contract file as a path in the client's folder."),
  client: z.string().trim().min(1).max(160).describe("Whom we represent, e.g. zhotoviteľ. If you do not know, ask the lawyer first."),
  law: z.enum(["sk", "cz"]).describe("The law under which the contract is assessed."),
  date: z.string().refine(isIsoDay, "Use YYYY-MM-DD.").optional().describe("Day as of which the law is read, as the lawyer gave it: for a signed contract usually the day of signing. Omit for today."),
  missingAttachments: z.array(z.string().trim().min(1).max(120)).max(20).optional().describe("Attachments the contract refers to that are not in this file, e.g. Príloha č. 1."),
  findings: z.array(FindingInputSchema).max(30).describe("Findings; an empty list when you found none."),
});
export type ContractReviewInput = z.infer<typeof ContractReviewInputSchema>;

/** Text súboru zo servera. `part: "body"` je hlavný text, `other` hlavičky, poznámky a komentáre Wordu. */
export const ContractTextSchema = z.object({
  path: z.string(),
  hash: z.string(),
  format: z.enum(["docx", "pdf", "other"]),
  complete: z.boolean(),
  sections: z.array(z.object({ part: z.enum(["body", "other"]), page: z.number().int().positive().nullable(), text: z.string(), complete: z.boolean() })),
});
export type ContractText = z.infer<typeof ContractTextSchema>;

const FindingSchema = z.object({
  n: z.number().int().positive(),
  kind: z.enum(CONTRACT_FINDING_KINDS),
  /** Asistent tvrdil rozpor so zákonom, ale ustanovenie sa nedalo overiť. */
  lawUnverified: z.boolean(),
  title: z.string(),
  clause: z.string().nullable(),
  quote: z.string().nullable(),
  page: z.number().int().positive().nullable(),
  reason: z.string(),
  counterargument: z.string().nullable(),
  law: z.array(z.object({
    href: z.string(), label: z.string(), quote: z.string(), verified: z.boolean(),
    /** Odkedy platí znenie, s ktorým sa citát porovnal, a kedy; karty spred tejto zmeny ich nemajú. */
    effectiveFrom: z.string().nullable().default(null), checkedAt: z.string().nullable().default(null),
  })),
  proposal: z.string().nullable(),
  comment: z.string().nullable(),
});
export type ContractFinding = z.infer<typeof FindingSchema>;

export const ContractReviewSchema = z.object({
  path: z.string(),
  hash: z.string(),
  format: z.enum(["docx", "pdf", "other"]),
  client: z.string(),
  law: z.enum(["sk", "cz"]),
  date: z.string(),
  read: z.object({ complete: z.boolean(), paragraphs: z.number().int().nonnegative(), pages: z.number().int().positive().nullable(), unreadPages: z.array(z.number().int().positive()) }),
  missingAttachments: z.array(z.string()),
  findings: z.array(FindingSchema),
});
export type ContractReview = z.infer<typeof ContractReviewSchema>;

/** Prečo nález nejde na kartu. `index` je poradie v zozname asistenta od 1. */
export type ContractRejection = { index: number; field: "quote" | "law" | "proposal"; message: string; officialText?: string };
export type ContractReviewResult = { ok: true; review: ContractReview } | { ok: false; rejected: ContractRejection[] };

export type CitedLaw = { target: SourceCitationTarget & { date: string }; result: OfficialTextResult | null };
const MAX_OFFICIAL_TEXT = 3_000;

/** Ustanovenia, ktorých úradný text treba načítať; deň posudzovania platí pre všetky. */
export function citedLaws(input: ContractReviewInput, date: string): Map<string, SourceCitationTarget & { date: string }> {
  return new Map(input.findings.flatMap((finding) => (finding.law ?? []).flatMap((law): [string, SourceCitationTarget & { date: string }][] => {
    const target = parseSourceCitation(law.source);
    return target ? [[law.source, { ...target, date }]] : [];
  })));
}

const label = (target: SourceCitationTarget): string => `§ ${target.provision} zákona č. ${target.number}/${target.year} ${target.jurisdiction === "cz" ? "Sb." : Number(target.year) < 1993 ? "Zb." : "Z. z."}`;
const href = (target: SourceCitationTarget & { date: string }): string =>
  `lawoss-zdroj://${target.jurisdiction}/predpis/${target.number}/${target.year}/${target.provision}?k=${target.date}`;

const END_MARK = /[.,;:]$/;
/** Značky Markdownu a HTML by sa do Wordu zapísali ako text; prečiarknutá veta by v zmluve ostala. Podčiarkovníky sú miesta na doplnenie. */
const MARKUP = /~~|\*\*|<\/?(?:s|del|ins|b|i|u|strong|em|strike|mark|br|p)\b[^>]*>/i;
const LEAD_MARK = /^\s*(\(?\d{1,3}[a-z]?\)|[a-z]{1,2}\)|\d{1,3}(?:\.\d{1,3})*\.?)\s/;

/** Citát slovo od slova aj s číslom odseku a bodkou na konci; medzery, úvodzovky a pomlčky sa môžu líšiť. */
function literal(text: string, quote: string): QuoteRange | null {
  const pattern = quote.trim().split(/\s+/).map((word) => word
    .replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/["„“”«»]/g, '["„“”«»]').replace(/['‚‘’]/g, "['‚‘’]").replace(/[-‐-―−]/g, "[-‐-―−]")).join("\\s+");
  const hit = new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, "u").exec(text);
  return hit && { start: hit.index, end: hit.index + hit[0].length };
}

/**
 * Citát bez čísla bodu, ktoré dopĺňa Word. „30 dní od doručenia“ nie je číslo bodu a číslo, ktoré v zmluve stojí
 * priamo pred nájdeným miestom, je jej skutočný text: citát s iným číslom nesedí.
 */
function withoutWordNumber(text: string, quote: string): QuoteRange | "ellipsis" | null {
  const mark = LEAD_MARK.exec(quote)?.[1];
  if (!mark) return null;
  const rest = quote.replace(LEAD_MARK, "");
  if (/^\d{1,3}$/.test(mark) && !/^["„“”«»\s]*\p{Lu}/u.test(rest)) return null;
  const passage = contractPassage(text, rest);
  if (passage === null || passage === "ellipsis") return passage;
  return /\d[.)]?[^\S\n]*$/.test(text.slice(0, passage.start)) ? null : passage;
}

/**
 * Miesto citátu v zmluve. Návrh znenia nahrádza presne tento úsek, preto k nemu patrí aj číslo odseku a bodka, ktoré
 * bežné hľadanie citátu prehliada; inak by v kópii ostali dvakrát.
 */
export function contractPassage(text: string, quote: string): QuoteRange | "ellipsis" | null {
  const exact = literal(text, quote);
  if (exact) return exact;
  const ranges = findQuote(text, quote);
  // Word čísluje body sám: asistent číslo vidí, ale v texte odseku nie je.
  if (!ranges) return withoutWordNumber(text, quote);
  if (ranges.length > 1) return "ellipsis";
  let [{ start, end }] = ranges;
  if (END_MARK.test(quote.trim()) && text[end] === quote.trim().at(-1)) end++;
  const lead = LEAD_MARK.exec(quote)?.[1];
  const before = lead ? text.slice(0, start).trimEnd() : "";
  if (lead && before.endsWith(lead)) start = before.length - lead.length;
  return { start, end };
}

/**
 * Číslo bodu, ktoré dopĺňa Word, sa do textu nevkladá. Číslo na začiatku návrhu však môže byť aj suma, počet dní alebo
 * dátum („30 EUR za každý deň“, „15. januára“), preto sa odreže len to, o čom je isté, že označuje bod.
 */
function withoutClauseNumber(proposal: string, quote: string | null, clause: string | undefined): string {
  const mark = LEAD_MARK.exec(proposal)?.[1];
  if (!mark) return proposal;
  const rest = proposal.replace(LEAD_MARK, "");
  if (mark.endsWith(")") || mark === LEAD_MARK.exec(quote ?? "")?.[1]) return rest;
  const number = mark.replace(/\.$/, "");
  const numbersClause = number.includes(".") || (mark.endsWith(".") && /^\p{Lu}/u.test(rest));
  const named = clause?.match(/\d+(?:\.\d+)*/g)?.some((item) => item === number) === true;
  return numbersClause && named ? rest : proposal;
}

type Place = { text: string; next: string; page: number | null; part: "body" | "other"; repeated: boolean };

/** Doslovný text zo súboru na mieste citátu. Bod, ktorý v PDF prechádza na ďalšiu stranu, sa hľadá v oboch naraz. */
function locate(contract: ContractText, quote: string): Place | "ellipsis" | null {
  const pairs = contract.sections.flatMap((section, index, all) => section.page === null || !all[index + 1] ? [] : [{ ...section, text: `${section.text}\n${all[index + 1].text}` }]);
  return locateIn(contract.sections, quote) ?? locateIn(pairs, quote);
}

function locateIn(sections: ContractText["sections"], quote: string): Place | "ellipsis" | null {
  const places: Place[] = [];
  for (const section of sections) {
    const text = section.text.normalize("NFC");
    for (let from = 0; places.length < 2;) {
      const range = contractPassage(text.slice(from), quote);
      if (!range) break;
      if (range === "ellipsis") return "ellipsis";
      const end = from + range.end;
      places.push({ text: text.slice(from + range.start, end), next: text[end] ?? "", page: section.page, part: section.part, repeated: false });
      from = end;
    }
  }
  const [first] = places;
  return first ? { ...first, repeated: places.length > 1 } : null;
}

export function reviewContract(input: ContractReviewInput, contract: ContractText, laws: ReadonlyMap<string, CitedLaw>, date: string): ContractReviewResult {
  const rejected: ContractRejection[] = [];
  const findings = input.findings.map((finding, position): Omit<ContractFinding, "n"> => {
    const reject = (field: ContractRejection["field"], message: string, officialText?: string) => {
      rejected.push({ index: position + 1, field, message, ...(officialText ? { officialText } : {}) });
    };

    const quote = finding.quote?.trim() || null;
    let place: Place | null = null;
    if (!quote) {
      if (finding.kind !== "missing") reject("quote", "Quote the passage of the contract this finding is about.");
    } else if (quoteLength(quote) < MIN_QUOTE_CHARS) reject("quote", "The quote is too short to identify the passage. Quote the whole sentence.");
    else {
      const found = locate(contract, quote);
      if (found === "ellipsis") reject("quote", "Quote one continuous passage without an ellipsis.");
      else if (!found) reject("quote", "This text is not in the contract. Copy the passage exactly as it stands in the file, or leave the finding out.");
      else place = found;
    }
    let proposal = finding.proposal || null;
    if (place && proposal && finding.kind !== "missing") {
      if (!LEAD_MARK.test(place.text)) proposal = withoutClauseNumber(proposal, quote, finding.clause);
      const mark = proposal.at(-1) ?? "";
      if (END_MARK.test(mark) && place.next === mark) place = { ...place, text: place.text + mark };
      else if (END_MARK.test(place.text) && !/[.,;:!?]$/.test(mark)) proposal += place.text.at(-1);
    }
    if (place && proposal && finding.kind !== "missing" && proposal === place.text) reject("proposal", "The proposal repeats the contract without a change. Reword it, or leave the proposal out.");
    // Aj pri PDF: na karte by značky čítal advokát.
    if (proposal && MARKUP.test(proposal) && !MARKUP.test(place?.text ?? "")) reject("proposal", "The proposal contains Markdown or HTML marks such as ~~, which would be written into the contract as text. Give the plain final wording and simply leave out what should be deleted.");
    if (place && proposal && contract.format === "docx") {
      if (place.text.includes("\n\n")) reject("proposal", "The quoted passage spans several paragraphs. Quote and reword one paragraph, or split the finding.");
      else if (place.repeated && finding.kind !== "missing") reject("proposal", "The quoted passage occurs more than once in the contract. Quote more of the sentence so that it is unique.");
    }

    const law = (finding.law ?? []).flatMap((item): ContractFinding["law"] => {
      const cited = laws.get(item.source);
      if (!cited) { reject("law", "Invalid provision address. Use lawoss-zdroj://sk/predpis/<number>/<year>/<section>."); return []; }
      const { target, result } = cited;
      const base = { href: href(target), label: label(target) };
      if (!result || result.status === "unavailable") return [{ ...base, quote: item.quote, verified: false, effectiveFrom: null, checkedAt: null }];
      if (result.status !== "found" || !result.text) { reject("law", "This provision was not found in the official collection on that day. Check the act and section, or leave the citation out."); return []; }
      const text = result.text.normalize("NFC");
      const ranges = quoteLength(item.quote) < MIN_QUOTE_CHARS ? null : findQuote(text, item.quote);
      if (!ranges) { reject("law", "This wording is not in the provision. Quote from officialText, or leave the citation out if it does not support the finding.", text.slice(0, MAX_OFFICIAL_TEXT)); return []; }
      return [{ ...base, quote: ranges.map((range) => text.slice(range.start, range.end)).join(" … "), verified: true, effectiveFrom: result.effectiveFrom, checkedAt: result.checkedAt }];
    });

    const conflict = finding.kind === "conflict";
    const verified = law.some((item) => item.verified);
    return {
      kind: conflict && !verified ? "risk" : finding.kind,
      lawUnverified: law.some((item) => !item.verified) || (conflict && !verified),
      title: finding.title, clause: finding.clause || null, quote: place?.text ?? null, page: place?.page ?? null,
      reason: finding.reason, counterargument: finding.counterargument || null, law, proposal, comment: finding.comment || null,
    };
  });
  if (rejected.length) return { ok: false, rejected };

  const order = (finding: { kind: ContractFindingKind }) => CONTRACT_FINDING_KINDS.indexOf(finding.kind);
  const pages = contract.sections.flatMap((section) => section.page === null ? [] : [section]);
  return { ok: true, review: {
    path: contract.path, hash: contract.hash, format: contract.format, client: input.client, law: input.law, date,
    read: {
      complete: contract.complete,
      paragraphs: contract.sections.filter((section) => section.part === "body").flatMap((section) => section.text.split(/\n\s*\n/)).filter((text) => text.trim()).length,
      pages: pages.length || null,
      unreadPages: pages.filter((section) => !section.complete).map((section) => section.page ?? 0),
    },
    missingAttachments: input.missingAttachments ?? [],
    findings: findings.sort((a, b) => order(a) - order(b)).map((finding, index) => ({ n: index + 1, ...finding })),
  } };
}

export const contractCounts = (findings: readonly ContractFinding[]): Record<ContractFindingKind, number> => ({
  conflict: findings.filter((item) => item.kind === "conflict").length,
  risk: findings.filter((item) => item.kind === "risk").length,
  missing: findings.filter((item) => item.kind === "missing").length,
});

/** Zápis do kópie: Word a návrh znenia; nové ustanovenie potrebuje miesto, za ktoré patrí. */
export const contractWritable = (review: Pick<ContractReview, "format">, finding: ContractFinding): boolean =>
  review.format === "docx" && finding.proposal !== null && finding.quote !== null;

/** `zmluva.docx` → `zmluva.redlined.docx`, ďalšia `zmluva.redlined-2.docx`. */
export const redlinedPath = (path: string, attempt: number): string =>
  path.replace(/(?:\.redlined(?:-\d+)?)?\.docx$/i, `.redlined${attempt > 1 ? `-${attempt}` : ""}.docx`);

export type TextChange = { before: string; after: string };
// Bodka je samostatná, aby sa pre ňu neškrtalo celé slovo; „0,5“ a „1.2“ ostávajú spolu.
const words = (text: string): string[] => text.match(/\s+|[\p{L}\p{N}]+(?:[.,/-]\p{N}+)*|[^\s\p{L}\p{N}]/gu) ?? [];
const sameWord = (a: string, b: string): boolean => a === b || (!a.trim() && !b.trim());
const occurrences = (text: string, part: string): number => part ? text.split(part).length - 1 : 0;

/** Zmena na karte: spoločný začiatok a koniec ostávajú v znení zo zmluvy, medzi nimi je to, čo sa škrtá a vkladá. */
export type ChangeParts = TextChange & { head: string; tail: string };
export function changeParts(before: string, after: string): ChangeParts {
  const { from, to, head, tail } = shared(before, after);
  return {
    head: from.slice(0, head).join(""), before: from.slice(head, from.length - tail).join(""),
    after: to.slice(head, to.length - tail).join(""), tail: from.slice(from.length - tail).join(""),
  };
}

function shared(before: string, after: string) {
  const from = words(before), to = words(after), limit = Math.min(from.length, to.length);
  let head = 0, tail = 0;
  while (head < limit && sameWord(from[head], to[head])) head++;
  while (tail < limit - head && sameWord(from[from.length - 1 - tail], to[to.length - 1 - tail])) tail++;
  return { from, to, head, tail };
}

/** Tá istá zmena pre editor. Hľadaný text musí byť v odseku raz, preto sa podľa potreby rozšíri o susedné slová zmluvy. */
export function smallestChange(paragraph: string, before: string, after: string): TextChange {
  const { from, to, head, tail } = shared(before, after);
  let left = head, right = tail;
  const change = (): TextChange => ({
    before: from.slice(left, from.length - right).join(""),
    after: [...from.slice(left, head), ...to.slice(head, to.length - tail), ...from.slice(from.length - tail, from.length - right)].join(""),
  });
  while ((left > 0 || right > 0) && (!change().before.trim() || occurrences(paragraph, change().before) !== 1)) {
    if (left > 0) left--; else right--;
  }
  return change();
}

/** Odpovede editora Wordu pri zápise do kópie. */
export const WordParagraphsSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    documentId: z.string(), draftRevision: z.number(),
    matches: z.array(z.object({ paraId: z.string(), text: z.string(), editable: z.boolean().optional(), location: z.object({ area: z.string() }) })),
  }),
});
export const WordEditOutcomeSchema = z.object({ ok: z.boolean(), saved: z.boolean().optional(), error: z.string().optional(), data: z.unknown().optional() });
/** Značky odsekov, ktoré vložila prvá operácia nástroja `edit`. `find_text` navrhnutý text nevidí, inak sa k nim nedá dostať. */
export const WordInsertedSchema = z.object({ operations: z.tuple([z.object({ data: z.object({ result: z.object({ paragraphIds: z.array(z.string()).nonempty() }) }) })]).rest(z.unknown()) })
  .transform((data) => data.operations[0].data.result.paragraphIds);
export const WordEditAppliedSchema = z.object({ applied: z.literal(true) }).or(z.object({ appliedOperations: z.array(z.number()).nonempty() }));
