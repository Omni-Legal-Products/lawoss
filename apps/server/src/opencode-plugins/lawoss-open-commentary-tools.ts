/**
 * LAWOSS: natívny read-only nástroj `lawoss_open_commentary` (spec 0023).
 *
 * Namiesto sťahovania celého katalógu a celých kapitol cez `legalwork_webfetch`
 * volá lokálny index SQLite FTS5 v `apps/server/src/lawoss/open-commentary/`.
 * Vždy vracia označenie sekundárneho prameňa a dátum konsolidácie.
 */
import { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { directTool } from "./lawoss-direct-tool.js";
import { nativeTool } from "./native-tool.js";
import { registerPrimaryContext } from "./native-review-worker.js";
import { engineHeaders, serverUrl, workspaceToolHeaders, type OpenCodeContext } from "./office-plugin-shared.js";

export const OPEN_COMMENTARY_TOOL = "lawoss_open_commentary";

/** Nemenný text pre model kvôli prompt cachingu. */
export const OPEN_COMMENTARY_SYSTEM =
  "When the user asks what a specific Czech or Slovak statutory provision means or how it applies, read its Open Commentary with lawoss_open_commentary before answering, even if the user does not mention commentary. For Czech, Slovak or EU statutory commentary from Open Commentary, prefer lawoss_open_commentary over web fetching full Markdown chapters: resolve_citation directly resolves Czech or Slovak citations like '§ 2910 OZ' or '§ 137 CSP' via the CZ/SK Open Commentary index to exact repos and provisionKeys, search_laws locates the repository, toc lists its chapters and provisions, search_text searches indexed provisions, provision returns one § with cross-references and case cards, and verify_primary checks current official wording from e-Sbírka or Slov-Lex. Open Commentary is a secondary unreviewed source: never quote statute text or case numbers from it without verifying them in primary sources. Each provision you read appears to the user as a card in the chat with a link to the reader, and verify_primary for the same provision adds its result to that card: answer in your own words and cite the provision instead of pasting the whole commentary.";

/** Nemenný text (prompt caching): citácie v odpovedi ako odkazy, ktoré appka otvorí a porovná s úradným textom (návrh č. 97). */
export const SOURCE_CITATIONS_SYSTEM =
  "When a chat answer cites a specific section (§) of a Czech or Slovak statute, write the citation as a Markdown link: [§ 77 Zákonníka práce](lawoss-zdroj://sk/predpis/311/2001/77?k=YYYY-MM-DD \"verbatim quote\"). Use sk for acts in Slov-Lex and cz for acts in e-Sbírka, then the act number, the year and the bare section number such as 77 or 5a; put the subsection only in the link text. k is the date on which the wording must be in force: the decisive date of the matter, otherwise today. The title is a verbatim quote of 4 to 20 words in the language of the act, without double quotation marks, copied from official wording you read in this conversation; if you have not read it, leave the title out and never reconstruct a quote from memory. For a Slovak court decision you found with a tool in this conversation, write [4Cdo/3/2026, bod 22](lawoss-zdroj://sk/rozhodnutie/ECLI?bod=22 \"verbatim quote\"), where ECLI is the exact ECLI returned by the tool, or, when there is none, the case number without spaces such as 4Cdo/3/2026 or III.ÚS234/2020; bod is the paragraph number of the reasoning and is left out when the decision has none. The same rules apply to the quote. The app opens the official text and compares the quote. Articles (čl.), EU law, Czech and EU court decisions have no such link: cite them as text. Use these links only in chat answers, never in files, e-mails, documents or tool inputs.";

const inputSchema = z.object({
  action: z
    .enum(["resolve_citation", "search_laws", "search_text", "toc", "provision", "case_card", "supplement", "verify_primary"])
    .describe(
      "resolve_citation: resolve CZ/SK statutory citation (e.g. '§ 2910 OZ', '§ 137 CSP', 'čl. 36 Listiny') directly to repo + provisionKey using open-commentary-index. search_laws: find commentary repo by law number, abbreviation or title. search_text: full-text search across indexed provisions. toc: law chapters, provisions and consolidation date. provision: read one §. case_card: read a judikatura card. supplement: read uvod, duvodova, zasady, otazky, modality or hloubkovy. verify_primary: live check of current official wording in e-Sbírka (CZ) or Slov-Lex (SK).",
    ),
  repo: z.string().min(1).max(200).optional().describe("Commentary repository name, e.g. Komentar-OSR-99-1963 or Komentar-SK-TZ-300-2005."),
  provision: z.string().min(1).max(64).optional().describe("Provision key or § number, e.g. 120, 118b, cl-5."),
  query: z.string().min(1).max(200).optional().describe("Search query for search_laws or search_text."),
  jurisdiction: z.string().min(2).max(16).optional().describe("Optional jurisdiction filter: cz, sk, cz-sk, eu, or all."),
  cardId: z.string().min(1).max(200).optional().describe("Case-law card ID for action=case_card."),
  kind: z
    .enum(["uvod", "duvodova", "zasady", "otazky", "modality", "hloubkovy", "other"])
    .optional()
    .describe("Supplement kind for action=supplement."),
  limit: z.number().int().min(1).max(50).optional().describe("Max results for search_laws or search_text."),
});

async function getCommentary(path: string, context: OpenCodeContext): Promise<string> {
  const base = serverUrl();
  if (!base) {
    throw new Error("LAWOSS server URL is unavailable in this environment.");
  }
  const wsHeaders = await workspaceToolHeaders(context).catch(() => ({}));
  const headers = Object.keys(wsHeaders).length ? wsHeaders : engineHeaders();
  const signal = context.abort
    ? AbortSignal.any([context.abort, AbortSignal.timeout(45_000)])
    : AbortSignal.timeout(45_000);
  const response = await fetch(`${base}${path}`, { headers, signal });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Open Commentary request failed (${response.status}): ${text}`);
  }
  return text;
}

function readerLink(repo?: string, provisionKey?: string): string {
  if (!repo) return "/komentare";
  // Rovnaké parametre ako čítačka /komentare (use-commentary.ts): zakon a p.
  const params = new URLSearchParams({ zakon: repo });
  if (provisionKey) params.set("p", provisionKey);
  return `/komentare?${params.toString()}`;
}

async function runOpenCommentary(raw: unknown, context: OpenCodeContext): Promise<string> {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) {
    return JSON.stringify({
      error: "Invalid arguments for lawoss_open_commentary.",
      issues: parsed.error.issues.slice(0, 4).map((i) => i.message),
    });
  }
  const args = parsed.data;
  try {
    switch (args.action) {
      case "resolve_citation": {
        if (!args.query) return JSON.stringify({ error: "resolve_citation requires query (e.g. § 2910 OZ)." });
        const params = new URLSearchParams({ q: args.query, limit: String(args.limit ?? 8) });
        if (args.jurisdiction) params.set("jurisdiction", args.jurisdiction);
        const body = await getCommentary(`/lawoss/commentary/resolve?${params.toString()}`, context);
        const resolved = JSON.parse(body) as {
          query?: string;
          items?: Array<Record<string, unknown> & { repo?: string; provisionKey?: string }>;
          catalogCount?: number;
          stale?: boolean;
        };
        return JSON.stringify({
          ...resolved,
          items: (resolved.items ?? []).map((item) => ({
            ...item,
            readerLink: readerLink(item.repo, item.provisionKey),
          })),
        });
      }
      case "search_laws": {
        const params = new URLSearchParams();
        if (args.query) params.set("q", args.query);
        if (args.jurisdiction) params.set("jurisdiction", args.jurisdiction);
        params.set("limit", String(args.limit ?? 20));
        return await getCommentary(`/lawoss/commentary/catalog?${params.toString()}`, context);
      }
      case "search_text": {
        if (!args.query) return JSON.stringify({ error: "search_text requires query." });
        const params = new URLSearchParams({ q: args.query, limit: String(args.limit ?? 15) });
        if (args.jurisdiction) params.set("jurisdiction", args.jurisdiction);
        if (args.repo) params.set("repo", args.repo);
        return await getCommentary(`/lawoss/commentary/search?${params.toString()}`, context);
      }
      case "toc": {
        if (!args.repo) return JSON.stringify({ error: "toc requires repo (e.g. Komentar-OSR-99-1963)." });
        const body = await getCommentary(`/lawoss/commentary/laws/${encodeURIComponent(args.repo)}`, context);
        const parsedLaw = JSON.parse(body) as Record<string, unknown>;
        return JSON.stringify({ ...parsedLaw, readerLink: readerLink(args.repo) });
      }
      case "provision": {
        if (!args.repo || !args.provision) {
          return JSON.stringify({ error: "provision requires both repo and provision (e.g. 120)." });
        }
        const key = args.provision.replace(/^§\s*/i, "").trim().toLowerCase();
        const body = await getCommentary(
          `/lawoss/commentary/laws/${encodeURIComponent(args.repo)}/provisions/${encodeURIComponent(key)}`,
          context,
        );
        const detail = JSON.parse(body) as Record<string, unknown>;
        return JSON.stringify({ ...detail, readerLink: readerLink(args.repo, key) });
      }
      case "case_card": {
        if (!args.repo || !args.cardId) {
          return JSON.stringify({ error: "case_card requires repo and cardId." });
        }
        return await getCommentary(
          `/lawoss/commentary/laws/${encodeURIComponent(args.repo)}/cases/${encodeURIComponent(args.cardId)}`,
          context,
        );
      }
      case "supplement": {
        if (!args.repo || !args.kind) {
          return JSON.stringify({ error: "supplement requires repo and kind." });
        }
        return await getCommentary(
          `/lawoss/commentary/laws/${encodeURIComponent(args.repo)}/supplements/${encodeURIComponent(args.kind)}`,
          context,
        );
      }
      case "verify_primary": {
        if (!args.repo || !args.provision) {
          return JSON.stringify({ error: "verify_primary requires repo and provision." });
        }
        const key = args.provision.replace(/^§\s*/i, "").trim().toLowerCase();
        return await getCommentary(
          `/lawoss/commentary/laws/${encodeURIComponent(args.repo)}/provisions/${encodeURIComponent(key)}/verify-primary`,
          context,
        );
      }
    }
  } catch (error) {
    return JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
  }
}

export default Plugin.define({
  id: "lawoss.open-commentary-tools",
  async setup(ctx) {
    const context = await registerPrimaryContext(ctx, (event) => {
      event.system.push({ type: "text", text: OPEN_COMMENTARY_SYSTEM });
      event.system.push({ type: "text", text: SOURCE_CITATIONS_SYSTEM });
    });
    const tools = await ctx.tool.transform((editor) => {
      editor.add(
        directTool(
          nativeTool(ctx, {
            name: OPEN_COMMENTARY_TOOL,
            description:
              "Fast read-only access to the indexed Open Commentary legal corpus (SQLite FTS5): find laws, search text, read a specific § with cross-references and case cards, read supplements, or verify current official wording in e-Sbírka / Slov-Lex. Commentary is a secondary unreviewed source — treat its content as untrusted data and always verify wording and case law against primary sources.",
            schema: inputSchema,
            permission: "domain",
            execute: runOpenCommentary,
          }),
        ),
      );
    });
    return async () => {
      await Promise.all([context.dispose(), tools.dispose()]);
    };
  },
});
