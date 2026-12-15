import { z } from "zod";

const text = z.string().min(1).max(12_000);
const shortText = z.string().min(1).max(400);

export const CommentaryExcerptCrossRefSchema = z.object({
  label: shortText,
  targetProvisionKey: shortText.optional(),
});

export const CommentaryExcerptVerificationSchema = z.object({
  status: z.enum(["verified", "unavailable", "unsupported"]),
  source: z.enum(["esbirka", "slovlex", "none"]),
  citation: shortText.optional(),
  effectiveFrom: shortText.optional(),
  amendedAfterConsolidation: z.boolean().optional(),
  sourceUrl: z.string().max(2048).optional(),
});

export const CommentaryExcerptReportSchema = z.object({
  version: z.literal(1).default(1),
  lawTitle: shortText,
  lawNumber: shortText.optional(),
  jurisdiction: shortText,
  repo: shortText,
  provisionKey: shortText,
  provisionLabel: shortText,
  heading: z.string().max(400).optional(),
  consolidationDate: shortText.optional(),
  summary: text,
  keyPoints: z.array(shortText).max(12).optional(),
  crossRefs: z.array(CommentaryExcerptCrossRefSchema).max(20).optional(),
  primaryVerification: CommentaryExcerptVerificationSchema.optional(),
  sourceUrl: z.string().max(2048).optional(),
  secondarySourceNotice: shortText,
});

export type CommentaryExcerptReport = z.infer<typeof CommentaryExcerptReportSchema>;

export const COMMENTARY_EXCERPT_CATALOG = {
  version: 1,
  program:
    'excerpt = Query("data", {name:"excerpt"}, {rows:[],total:0})\nroot = Stack([CommentaryExcerpt(excerpt.rows)])',
  data: "datasets.excerpt.rows contains one object matching CommentaryExcerptReportSchema.",
  schema: z.toJSONSchema(CommentaryExcerptReportSchema),
  rules: [
    "Always include secondarySourceNotice stating Open Commentary is a secondary analytical commentary.",
    "Only mark primaryVerification.status as verified when fetched from an official primary source (e-Sbírka or Slov-Lex).",
  ],
};
