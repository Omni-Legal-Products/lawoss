import type { Plugin } from "@opencode/plugin";
import type { Info } from "@opencode/plugin/promise/tool";
import { ASK_DETAILS_TOOL, AskDetailsInputSchema, NEXT_STEPS_TOOL, NextStepsInputSchema } from "@legalwork/types/lawoss-chat-cards";
import { directTool } from "./lawoss-direct-tool.js";
import { nativeTool } from "./native-tool.js";

/**
 * LAWOSS nápad 88: interaktívne karty v chate. Oba nástroje nič nečítajú, nezapisujú ani neposielajú;
 * len vrátia overený vstup, ktorý appka ukáže ako kartu. Klik na karte iba vloží text do poľa správy.
 */
export const CHAT_CARDS_RULES = `## Next steps and missing details in LAWOSS chat
When your answer leaves the lawyer one to four concrete ways to continue (for example draft the pre-action letter, verify the company in the register, compare with the contract), call ${NEXT_STEPS_TOOL} once as the very last step of the answer. Each step has a short button label and the full message the lawyer would send, both in the user's language. Clicking only puts that message into the lawyer's message box; the lawyer edits and sends it. Do not repeat the steps as a list in your text, do not call it for routine closing phrases, and never offer a step that writes, signs, files or sends anything without its own approval card.
When you cannot continue without facts the lawyer has to type (party names, identification number, delivery date, amount), call ${ASK_DETAILS_TOOL} with a title and up to eight fields instead of asking several questions in prose, then stop and wait for the answer. Use the native question tool for a single choice between options. The form writes nothing anywhere; the filled values arrive as the lawyer's next message.`;

const ok = (input: unknown) => JSON.stringify({ ok: true, shown: true, ...(input && typeof input === "object" ? input : {}) });

export function chatCardTools(ctx: Plugin.Context): Info[] {
  return [
    directTool(nativeTool(ctx, {
      name: NEXT_STEPS_TOOL,
      description: "Show one to four clickable next steps under your answer. A click only fills the lawyer's message box with the step's prompt; nothing runs until the lawyer sends it. Call at most once, at the end of an answer.",
      schema: NextStepsInputSchema,
      permission: "domain",
      execute: async (input) => ok(input),
    })),
    directTool(nativeTool(ctx, {
      name: ASK_DETAILS_TOOL,
      description: "Ask the lawyer for missing facts with a short form (text, date, number or choice fields) instead of questions in prose. The filled values arrive as the lawyer's next message; the form writes nothing. After calling it, end your turn and wait.",
      schema: AskDetailsInputSchema,
      permission: "domain",
      execute: async (input) => ok(input),
    })),
  ];
}
