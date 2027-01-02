/**
 * LAWOSS (test 19. 12. 2026, MČ): pri overení klienta v registri sa agent na konci nespýtal kartou, ale žiadal napísať
 * „áno, súhlasím“, a kartu klienta potom zmenil natívnou úpravou súboru (v YOLO bez karty).
 *
 * `lawoss_client_card_update` mení len polia hlavičky karty klienta (`client.md`, staršie `klient.md`) v klientovi chatu.
 * Pred zápisom ukáže jednu kartu s vlastným povolením `lawoss_client_card` a riadkami „pole: pôvodná → nová“, ktorá sa pýta
 * vždy, aj v YOLO (overenie v registri je tvrdenie advokáta o klientovi; `clientCardRules`). Advokát schváli, zamietne,
 * alebo zamietne s pripomienkou (engine ju vráti modelu, ten návrh upraví a zavolá nástroj znova). Po schválení sa zmena
 * prepočíta nad čerstvým obsahom; ak sa karta medzitým zmenila inak, nič sa nezapíše (`expectedContent`).
 */
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { chatWorkspace } from "./lawoss-file-paths.js";
import { listWorkspaces, serverUrl, workspaceToolHeaders, type OpenCodeContext } from "./office-plugin-shared.js";
import { nativeTool } from "./native-tool.js";
import { askOrDeclined } from "./lawoss-declined-card.js";
import { CLIENT_CARD_PERMISSION } from "../lawoss/tool-permission-defaults.js";
import { ClientCardError, clientCardChangesSchema, planClientCardUpdate, type ClientCardRow } from "../lawoss/client-card-update.js";

export const CLIENT_CARD_TOOL = "lawoss_client_card_update";
const CARD_FILES = ["client.md", "klient.md"] as const;

/** Fixed text for the model (unchanged between turns, prompt caching). */
export const CLIENT_CARD_SYSTEM = `To change the client card (client.md: legal_name, ico, client_type, country, address, acts_by, contact, registry_status, registry_source, registry_retrieved_at, registry_note), for example after verifying the client in a business register, call ${CLIENT_CARD_TOOL} with only the fields to change. Never edit client.md with a file edit tool, the shell or lawoss_files. The lawyer approves the change on a card that lists every field as old → new value and always appears, also in YOLO Mode. So when you propose a change of the client card, show the result briefly with its source and time and then call the tool in the same answer: never ask the lawyer to type a confirmation such as „áno“ or „súhlasím“, and do not ask separately whether the company you found is the client; say in your text what is uncertain and let the card decide. Set registry_status verified only with registry_source after you read the register in this chat; details taken from documents stay unverified. If the lawyer declines with a comment, change the proposal accordingly and call the tool again; if they decline without one, say in one sentence that the card was not changed and do not retry.`;

async function request(context: OpenCodeContext, workspace: string, init: { path: string } | { body: Record<string, unknown> }): Promise<Response> {
  const base = `${serverUrl()}/workspace/${encodeURIComponent(workspace)}/files/content`;
  const signal = context.abort ? AbortSignal.any([context.abort, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
  const headers = await workspaceToolHeaders(context);
  return "path" in init
    ? fetch(`${base}?path=${encodeURIComponent(init.path)}`, { headers, signal })
    : fetch(base, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(init.body), signal });
}

const fileBody = z.object({ content: z.string() });

/** The client card of this workspace, or `null` when it has none. */
async function readCard(context: OpenCodeContext, workspace: string): Promise<{ path: string; content: string } | null> {
  for (const path of CARD_FILES) {
    const response = await request(context, workspace, { path });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`Reading the client card failed: HTTP ${response.status}`);
    return { path, content: fileBody.parse(await response.json()).content };
  }
  return null;
}

const same = (a: readonly ClientCardRow[], b: readonly ClientCardRow[]) => JSON.stringify(a) === JSON.stringify(b);
const answer = (body: Record<string, unknown>) => JSON.stringify(body);

const NOTES = {
  no_card: "This client has no client card (client.md), so nothing was changed. Tell the lawyer in one sentence; the card is created when the folder is brought into the office standard with the /novy-spis skill.",
  invalid_card: "The client card's header cannot be changed safely (it is not a plain YAML header or a field spans several lines), so nothing was changed. Tell the lawyer to fill the values in the client overview (Edit) instead.",
  verified_without_source: "registry_status verified needs registry_source with the register you read. Nothing was changed; call the tool again with the source, or leave the status unverified.",
  unchanged: "The client card already has these values; nothing was changed. Tell the lawyer in one sentence.",
  changed_meanwhile: "The client card was changed by someone else while the card was open, so nothing was written. Tell the lawyer, read the card again and propose the change once more.",
};

export async function updateClientCard(input: z.output<typeof clientCardChangesSchema>, context: OpenCodeContext): Promise<string> {
  if (!context.sessionID || !context.directory) throw new Error("Changing the client card requires a chat in a client's folder.");
  const ask = context.ask;
  if (!ask) throw new Error("Changing the client card needs the user's approval, but approval requests are unavailable.");
  const own = await chatWorkspace(await listWorkspaces(context), context.directory);
  if (!own) throw new Error("This chat is not in a registered client's folder.");
  const card = await readCard(context, own.id);
  if (!card) return answer({ changed: false, code: "no_card", note: NOTES.no_card });
  const plan = (content: string) => { try { return planClientCardUpdate(content, input); } catch (error) { if (error instanceof ClientCardError) return error.code; throw error; } };
  const proposed = plan(card.content);
  if (typeof proposed === "string") return answer({ changed: false, code: proposed, note: NOTES[proposed] });
  if (!proposed.rows.length) return answer({ changed: false, code: "unchanged", note: NOTES.unchanged });
  // Exactly what will be written, field by field (client-card-update-card.ts in the app).
  const declined = await askOrDeclined(() => ask({ permission: CLIENT_CARD_PERMISSION, patterns: [card.path], always: [],
    metadata: { lawossClientCard: { path: card.path, client: own.path, changes: proposed.rows } } }), card.path);
  if (declined) return declined;
  // Approved: recompute over the current card; a different change is not what the lawyer approved.
  const fresh = await readCard(context, own.id);
  const current = fresh && fresh.path === card.path ? plan(fresh.content) : null;
  if (!fresh || typeof current === "string" || current === null || !same(current.rows, proposed.rows)) {
    return answer({ changed: false, code: "changed_meanwhile", note: NOTES.changed_meanwhile });
  }
  const saved = await request(context, own.id, { body: { path: card.path, content: current.next, expectedContent: fresh.content } });
  if (saved.status === 409) return answer({ changed: false, code: "changed_meanwhile", note: NOTES.changed_meanwhile });
  if (!saved.ok) throw new Error(`Saving the client card failed: HTTP ${saved.status}`);
  return answer({ changed: true, path: card.path, fields: current.rows.map(row => row.field),
    note: "Tell the lawyer in one or two sentences that the client card was updated; the client overview shows it." });
}

export function clientCardTool(ctx: Plugin.Context) {
  return nativeTool(ctx, {
    name: CLIENT_CARD_TOOL,
    description: "Change fields of this client's card (client.md header): business name, identification number, client type, country, address, who acts, contact and the register verification (status, source, time, note). Pass only the fields to change. Shows the lawyer one approval card with every field as old → new value, always, also in YOLO Mode; nothing is written when the lawyer declines. Other fields and the card's text stay unchanged.",
    schema: clientCardChangesSchema,
    // The tool asks its own `lawoss_client_card` card with the fields; no second card for its name.
    permission: "domain",
    execute: updateClientCard,
  });
}
