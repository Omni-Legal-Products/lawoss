import { z } from "zod";

/**
 * LAWOSS nápad 88 (spec 2026-12-18 v koordinačnom repe): interaktívne karty v chate.
 * Karta smie len vložiť text do poľa správy; posiela advokát. Model nepíše kód ani nespúšťa akcie.
 */
export const NEXT_STEPS_TOOL = "lawoss_next_steps";
export const ASK_DETAILS_TOOL = "lawoss_ask_details";

const line = (max: number) => z.string().trim().min(1).max(max);

export const NextStepSchema = z.object({
  label: line(60).describe("Short button label in the user's language, for example: Pripraviť predžalobnú výzvu"),
  prompt: line(600).describe("The full message the lawyer would send to continue, in the user's language"),
}).strict();

export const NextStepsInputSchema = z.object({
  steps: z.array(NextStepSchema).min(1).max(4),
}).strict();
export type NextStepsInput = z.infer<typeof NextStepsInputSchema>;

export const DetailFieldSchema = z.object({
  label: line(80).describe("Field label in the user's language, for example: IČO protistrany"),
  type: z.enum(["text", "date", "number", "choice"]).default("text"),
  options: z.array(line(80)).min(2).max(8).optional().describe("Required for type choice; ignored otherwise"),
  required: z.boolean().optional(),
  hint: z.string().trim().max(160).optional().describe("Short placeholder or format hint"),
}).strict().refine(field => field.type !== "choice" || Boolean(field.options?.length), { message: "A choice field needs options.", path: ["options"] });
export type DetailField = z.infer<typeof DetailFieldSchema>;

export const AskDetailsInputSchema = z.object({
  title: line(80).describe("What the details are for, for example: Údaje pre predžalobnú výzvu"),
  description: z.string().trim().max(300).optional(),
  fields: z.array(DetailFieldSchema).min(1).max(8),
}).strict();
export type AskDetailsInput = z.infer<typeof AskDetailsInputSchema>;

/** Text, ktorý karta vloží do poľa správy: jeden riadok na pole, prázdne polia vynechá. */
export function detailsMessage(input: AskDetailsInput, values: readonly string[], unanswered: string): string {
  const lines = input.fields.map((field, index) => `- ${field.label}: ${values[index]?.trim() || unanswered}`);
  return `${input.title}\n${lines.join("\n")}`;
}
