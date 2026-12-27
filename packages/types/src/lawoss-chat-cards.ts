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

/**
 * LAWOSS návrh 89: výsledok nástroja Chevron7 (MCP API v1) pre kartu v chate, aj keď ho asistent
 * volal vnútri Code Mode (`chevron7.chevron7_sign`). Prijme len obálku `{ apiVersion: 1, ok }`
 * z textového obsahu MCP, z reťazca JSON alebo zo `structuredContent`; inak `undefined`.
 */
export const CHEVRON7_TOOL = /(?:^|[._])chevron7_(?:inspect|validate|sign|job_get|job_cancel|job_save|pdfa_check|pdfa_convert)$/;

export function chevron7ToolResult(tool: string, output: unknown): Record<string, unknown> | undefined {
  if (!CHEVRON7_TOOL.test(tool)) return undefined;
  const envelope = (value: unknown, depth = 0): Record<string, unknown> | undefined => {
    if (depth > 3) return undefined;
    if (typeof value === "string") {
      if (value.length > 2_000_000) return undefined;
      try { return envelope(JSON.parse(value), depth + 1); } catch { return undefined; }
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const text = item && typeof item === "object" && "type" in item && item.type === "text" && "text" in item ? item.text : undefined;
        const found = envelope(text, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    if (!value || typeof value !== "object") return undefined;
    if ("apiVersion" in value && value.apiVersion === 1 && "ok" in value && typeof value.ok === "boolean") return { ...value };
    if ("structuredContent" in value) return envelope(value.structuredContent, depth + 1);
    if ("content" in value) return envelope(value.content, depth + 1);
    return undefined;
  };
  return envelope(output);
}

/**
 * LAWOSS #89: Chevron7 failure (for example `TIMEOUT`) reported as a tool error. The engine keeps
 * only the error message, which carries the MCP text: the API v1 envelope, possibly after a prefix.
 * Accepts only an envelope with `ok: false`, so an error can never become a successful card.
 */
export function chevron7FailureOf(tool: string, message: unknown): Record<string, unknown> | undefined {
  if (typeof message !== "string") return undefined;
  const start = message.indexOf("{"), end = message.lastIndexOf("}");
  const candidates = [message, ...(start >= 0 && end > start ? [message.slice(start, end + 1)] : [])];
  for (const candidate of candidates) {
    const envelope = chevron7ToolResult(tool, candidate);
    if (envelope) return envelope.ok === false ? envelope : undefined;
  }
  return undefined;
}
