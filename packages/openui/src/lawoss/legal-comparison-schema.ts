import { z } from "zod";

const text = z.string().min(1).max(12_000);
const source = z.object({ label: text, href: z.string().max(2048).optional() });
const provision = z.object({
  title: text,
  text,
  citation: source,
  version: text,
  excerpt: text.optional(),
});
const side = z.object({
  title: text,
  status: z.enum(["applicable", "conditional", "comparison", "unknown"]).optional(),
  condition: text.optional(),
  provisions: z.array(provision).max(30),
  missing: text.optional(),
});

/** Versioned, bounded data contract. The host supplies all layout and branding. */
export const LegalComparisonReportSchema = z.object({
  version: z.literal(1),
  mode: z.enum(["A", "B"]),
  title: text,
  introduction: text,
  verifiedAt: text,
  summary: z.object({ title: text, text, citation: source.optional() }),
  questions: z.array(z.object({
    title: text,
    earlier: side,
    later: side,
    difference: text,
    impact: text,
    correspondence: text,
  })).min(1).max(20),
  timeline: z.array(z.object({ date: text, text, source: source.optional() })).max(30).optional(),
  review: z.array(text).max(30).optional(),
  sources: z.array(z.object({ label: text, detail: text, href: z.string().max(2048).optional() })).max(100),
  limitations: text.optional(),
});

export type LegalComparisonReport = z.infer<typeof LegalComparisonReportSchema>;

export const LEGAL_COMPARISON_CATALOG = {
  version: 1,
  program: 'report = Query("data", {name:"report"}, {rows:[],total:0})\nroot = Stack([LegalComparisonReport(report.rows)])',
  data: "datasets.report.rows contains exactly one object matching the schema below. Keep queries: {}. Supply the normal dataset total, revision, asOf and truncated fields. No generated HTML, CSS, logo or layout. The component owns the LAWOSS design, responsive pairs, source links and expandable quotations.",
  schema: z.toJSONSchema(LegalComparisonReportSchema),
  rules: [
    "A compares laws without asserting applicability to a case; B first establishes the applicable law separately for every question. Respect the user's explicit mode.",
    "Use actual statute names. Each provision needs its exact citation, verified version and decisive conditions in visible text. Excerpts are optional verbatim quotations, never the only place for a decisive condition.",
    "Use status applicable only for an established conclusion, conditional for a conditional conclusion, comparison for comparison only, unknown if not determined. In A omit status and factual timeline. Missing sources must leave provisions empty and explain missing. Never fabricate a link or equivalence.",
    "Record verifiedAt as the actual fixed verification date, not the date when a saved report is opened. Distinguish the requested date from the effective start of the returned version; only a future effective start justifies a future-version label.",
    "The component does not decide the law or verify claims. Supply accurate sources, connector identity and verification limitations. It is read-only and never saves itself; normal host preview/save/reopen applies. fallbackMarkdown must preserve all conditions and citations.",
  ],
};
