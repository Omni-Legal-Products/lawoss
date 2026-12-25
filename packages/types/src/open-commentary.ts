import { z } from "zod";

export const CommentaryJurisdictionSchema = z.enum([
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
  "other",
]);
export type CommentaryJurisdiction = z.infer<typeof CommentaryJurisdictionSchema>;

export const CommentarySyncStateSchema = z.enum(["remote", "syncing", "indexed", "stale"]);
export type CommentarySyncState = z.infer<typeof CommentarySyncStateSchema>;

export const CommentaryCatalogItemSchema = z.object({
  repo: z.string(),
  jurisdiction: CommentaryJurisdictionSchema,
  lawNumber: z.string().nullable(),
  shortCode: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  url: z.string(),
  defaultBranch: z.string(),
  updatedAt: z.string(),
  pinned: z.boolean(),
  defaultPinned: z.boolean(),
  syncState: CommentarySyncStateSchema,
  consolidationDate: z.string().nullable(),
  provisionCount: z.number().int().nonnegative(),
  chapterCount: z.number().int().nonnegative(),
  caseCardCount: z.number().int().nonnegative(),
  sizeBytes: z.number().int().nonnegative(),
});
export type CommentaryCatalogItem = z.infer<typeof CommentaryCatalogItemSchema>;

export const CommentaryCrossRefSchema = z.object({
  label: z.string(),
  targetProvisionKey: z.string().nullable(),
  targetRepo: z.string().nullable().optional(),
  externalLaw: z.string().nullable().optional(),
});
export type CommentaryCrossRef = z.infer<typeof CommentaryCrossRefSchema>;

export const CommentaryChapterSummarySchema = z.object({
  filename: z.string(),
  title: z.string(),
  partLabel: z.string().nullable(),
  rangeLabel: z.string().nullable(),
  sortOrder: z.number().int().nonnegative(),
  provisionCount: z.number().int().nonnegative(),
});
export type CommentaryChapterSummary = z.infer<typeof CommentaryChapterSummarySchema>;

export const CommentaryProvisionSummarySchema = z.object({
  provisionKey: z.string(),
  provisionLabel: z.string(),
  heading: z.string(),
  chapterFile: z.string(),
  sortOrder: z.number().int().nonnegative(),
});
export type CommentaryProvisionSummary = z.infer<typeof CommentaryProvisionSummarySchema>;

export const CommentarySupplementKindSchema = z.enum([
  "uvod",
  "duvodova",
  "zasady",
  "otazky",
  "modality",
  "hloubkovy",
  "other",
]);
export type CommentarySupplementKind = z.infer<typeof CommentarySupplementKindSchema>;

export const CommentarySupplementSummarySchema = z.object({
  kind: CommentarySupplementKindSchema,
  filename: z.string(),
  title: z.string(),
});
export type CommentarySupplementSummary = z.infer<typeof CommentarySupplementSummarySchema>;

export const CommentarySupplementDetailSchema = CommentarySupplementSummarySchema.extend({
  repo: z.string(),
  markdown: z.string(),
  sourceUrl: z.string(),
  secondarySourceNotice: z.string(),
});
export type CommentarySupplementDetail = z.infer<typeof CommentarySupplementDetailSchema>;

export const CommentaryCaseCardSummarySchema = z.object({
  cardId: z.string(),
  filename: z.string(),
  court: z.string().nullable(),
  caseNumber: z.string().nullable(),
  date: z.string().nullable(),
  title: z.string(),
  sourceUrl: z.string(),
});
export type CommentaryCaseCardSummary = z.infer<typeof CommentaryCaseCardSummarySchema>;

export const CommentaryCaseCardDetailSchema = CommentaryCaseCardSummarySchema.extend({
  repo: z.string(),
  markdown: z.string(),
  secondarySourceNotice: z.string(),
});
export type CommentaryCaseCardDetail = z.infer<typeof CommentaryCaseCardDetailSchema>;

export const CommentaryLawDetailSchema = z.object({
  item: CommentaryCatalogItemSchema,
  chapters: z.array(CommentaryChapterSummarySchema),
  provisions: z.array(CommentaryProvisionSummarySchema),
  supplements: z.array(CommentarySupplementSummarySchema),
  caseCards: z.array(CommentaryCaseCardSummarySchema),
  secondarySourceNotice: z.string(),
});
export type CommentaryLawDetail = z.infer<typeof CommentaryLawDetailSchema>;

export const CommentaryProvisionSectionsSchema = z.object({
  wording: z.string(),
  commentary: z.string(),
  crossReferences: z.string(),
  practicalImpact: z.string(),
  caseLaw: z.string(),
  counterarguments: z.string(),
  conclusion: z.string(),
});
export type CommentaryProvisionSections = z.infer<typeof CommentaryProvisionSectionsSchema>;

export const CommentaryProvisionDetailSchema = z.object({
  repo: z.string(),
  lawTitle: z.string(),
  lawNumber: z.string().nullable(),
  jurisdiction: CommentaryJurisdictionSchema,
  chapterFile: z.string(),
  chapterTitle: z.string(),
  provisionKey: z.string(),
  provisionLabel: z.string(),
  heading: z.string(),
  consolidationDate: z.string().nullable(),
  sections: CommentaryProvisionSectionsSchema,
  crossRefs: z.array(CommentaryCrossRefSchema),
  linkedCaseCards: z.array(CommentaryCaseCardSummarySchema),
  rawMarkdown: z.string(),
  sourceUrl: z.string(),
  prevProvisionKey: z.string().nullable(),
  nextProvisionKey: z.string().nullable(),
  secondarySourceNotice: z.string(),
});
export type CommentaryProvisionDetail = z.infer<typeof CommentaryProvisionDetailSchema>;

export const CommentarySearchHitSchema = z.object({
  repo: z.string(),
  lawTitle: z.string(),
  lawNumber: z.string().nullable(),
  jurisdiction: CommentaryJurisdictionSchema,
  provisionKey: z.string(),
  provisionLabel: z.string(),
  heading: z.string(),
  snippet: z.string(),
  rank: z.number(),
});
export type CommentarySearchHit = z.infer<typeof CommentarySearchHitSchema>;

export const PrimaryVerificationResultSchema = z.object({
  status: z.enum(["verified", "unavailable", "unsupported"]),
  source: z.enum(["esbirka", "slovlex", "none"]),
  jurisdiction: CommentaryJurisdictionSchema,
  lawTitle: z.string().nullable(),
  citation: z.string().nullable(),
  provisionLabel: z.string(),
  officialText: z.string().nullable(),
  effectiveFrom: z.string().nullable(),
  effectiveTo: z.string().nullable(),
  verifiedAt: z.string(),
  sourceUrl: z.string().nullable(),
  amendedAfterConsolidation: z.boolean().nullable(),
  message: z.string().nullable(),
});
export type PrimaryVerificationResult = z.infer<typeof PrimaryVerificationResultSchema>;

export const CommentaryCatalogResponseSchema = z.object({
  items: z.array(CommentaryCatalogItemSchema),
  totalCount: z.number().int().nonnegative(),
  indexedCount: z.number().int().nonnegative(),
  cacheBytes: z.number().int().nonnegative(),
  lastSyncedAt: z.string().nullable(),
});
export type CommentaryCatalogResponse = z.infer<typeof CommentaryCatalogResponseSchema>;

/** Nový alebo zmenený komentár od poslednej kontroly (MČ 16. 12. 2026: appka má dať vedieť o novinkách). */
export const CommentaryNewsItemSchema = z.object({
  repo: z.string(),
  kind: z.enum(["new", "updated"]),
  at: z.string(),
  /** Pripnutý komentár sa po zmene stiahol sám na pozadí. */
  autoUpdated: z.boolean(),
  item: CommentaryCatalogItemSchema,
});
export type CommentaryNewsItem = z.infer<typeof CommentaryNewsItemSchema>;

export const CommentaryNewsResponseSchema = z.object({
  items: z.array(CommentaryNewsItemSchema),
  newCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  checkedAt: z.string().nullable(),
});
export type CommentaryNewsResponse = z.infer<typeof CommentaryNewsResponseSchema>;

export const CommentaryCitationCoverageSchema = z.enum(["individual", "shared", "context"]);
export type CommentaryCitationCoverage = z.infer<typeof CommentaryCitationCoverageSchema>;

export const CommentaryCitationMatchSchema = z.object({
  jurisdiction: CommentaryJurisdictionSchema,
  law: z.string(),
  abbreviation: z.string(),
  lawTitle: z.string(),
  repo: z.string(),
  provisionKey: z.string(),
  provisionLabel: z.string(),
  heading: z.string(),
  chapterFile: z.string(),
  coverage: CommentaryCitationCoverageSchema,
  indexUrl: z.string(),
  githubUrl: z.string(),
  sourceUrl: z.string(),
  alternatives: z
    .array(
      z.object({
        repo: z.string(),
        heading: z.string(),
        githubUrl: z.string(),
      }),
    )
    .default([]),
});
export type CommentaryCitationMatch = z.infer<typeof CommentaryCitationMatchSchema>;

export const CommentaryResolveResponseSchema = z.object({
  query: z.string(),
  items: z.array(CommentaryCitationMatchSchema),
  catalogCount: z.number().int().nonnegative(),
  stale: z.boolean(),
});
export type CommentaryResolveResponse = z.infer<typeof CommentaryResolveResponseSchema>;
