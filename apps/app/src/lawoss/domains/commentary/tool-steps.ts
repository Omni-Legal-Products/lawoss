/**
 * Kroky nástroja `lawoss_open_commentary` v chate („Čítam komentár k § 420 OZ 40/1964“), nie „Použité nástroje“
 * (test MČ 15. 12. 2026). Volá ho `lawoss/chat/tool-labels.ts`.
 */
import { t } from "@/i18n";

type Phase = "active" | "done";
type Labels = { active: string; done: string };
const STEPS = new Map<string, Labels>([
  ["resolve_citation", { active: "lawoss.commentary.step.resolve", done: "lawoss.commentary.step.resolve_done" }],
  ["search_laws", { active: "lawoss.commentary.step.search_laws", done: "lawoss.commentary.step.search_laws_done" }],
  ["search_text", { active: "lawoss.commentary.step.search_text", done: "lawoss.commentary.step.search_text_done" }],
  ["toc", { active: "lawoss.commentary.step.toc", done: "lawoss.commentary.step.toc_done" }],
  ["provision", { active: "lawoss.commentary.step.provision", done: "lawoss.commentary.step.provision_done" }],
  ["case_card", { active: "lawoss.commentary.step.case_card", done: "lawoss.commentary.step.case_card_done" }],
  ["supplement", { active: "lawoss.commentary.step.supplement", done: "lawoss.commentary.step.supplement_done" }],
  ["verify_primary", { active: "lawoss.commentary.step.verify", done: "lawoss.commentary.step.verify_done" }],
]);
const GENERIC: Labels = { active: "lawoss.commentary.step.generic", done: "lawoss.commentary.step.generic_done" };

const field = (input: unknown, key: string): string | undefined => {
  const value: unknown = input && typeof input === "object" ? Reflect.get(input, key) : undefined;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

/** `Komentar-SK-OZ-40-1964` → `OZ 40/1964`; neznámy tvar ostane bez predpony. */
export function commentaryLawShort(repo: string): string {
  const name = repo.replace(/^Komentar-/, "").replace(/^(?:SK|CZ|EU)-/, "");
  const match = /^(.+?)-(\d+)-(\d{4})$/.exec(name);
  return match ? `${match[1].replace(/-/g, " ")} ${match[2]}/${match[3]}` : name.replace(/-/g, " ");
}

/** `420` → `§ 420`, `cl-5` → `čl. 5`. */
export function commentaryProvisionLabel(key: string): string {
  const clean = key.replace(/^§\s*/, "");
  const article = /^(?:cl|čl|art)[.\s-]*(.+)$/i.exec(clean);
  return article ? `čl. ${article[1]}` : `§ ${clean}`;
}

function target(action: string, input: unknown): string | undefined {
  const repo = field(input, "repo");
  const law = repo ? commentaryLawShort(repo) : undefined;
  const provision = field(input, "provision");
  if (action === "resolve_citation" || action === "search_laws" || action === "search_text") return field(input, "query");
  if (action === "provision" || action === "verify_primary") {
    return provision ? [commentaryProvisionLabel(provision), law].filter(Boolean).join(" ") : law;
  }
  return law;
}

export function commentaryStepLabel(input: unknown, phase: Phase): string {
  const action = field(input, "action");
  const step = action ? STEPS.get(action) : undefined;
  const text = action ? target(action, input) : undefined;
  if (!step || !text) return t(GENERIC[phase]);
  return t(step[phase], { target: text.length > 60 ? `${text.slice(0, 59)}…` : text });
}
