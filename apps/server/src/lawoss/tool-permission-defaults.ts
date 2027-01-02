/**
 * LAWOSS: zmeny súborov a príkazy mimo YOLO len so súhlasom (MČ 22. 10. 2026, alfa 2, N-13).
 *
 * Engine 1.18.29 má pre nenastavené `edit` a `bash` predvolené „allow“, takže čistý profil
 * premenoval súbor bez karty. Kľúč, ktorý advokát nenastavil, sa preto pýta. Vlastné pravidlo
 * advokáta (aj vedomé „allow“ z vypnutého prepínača) a pravidlá firmy majú prednosť; YOLO
 * (`yolo-mode.ts`) z „ask“ robí „allow“ len pre chatového agenta.
 *
 * Jeden bod pravdy: `readGlobalToolPermissions` ho používa pre súbor enginu, managed shell,
 * prepínače v Nastaveniach aj kontrolu firmy, takže sa nerozídu.
 */
export const LAWOSS_TOOL_DEFAULTS = { edit: "ask", bash: "ask" } as const;

/**
 * Predvolené kľúče idú prvé: neskoršie pravidlo vyhráva, takže vlastný kľúč aj vlastný `*` ich prepíšu.
 * Nástroj, pre ktorý má pravidlo firma (`tools.permissions`), predvolenie nedostane: rozhoduje firma
 * presne ako doteraz (upstream `org-policy-engine.ts`), predvolenie nie je voľba člena.
 */
export function withLawossToolDefaults(own: Record<string, unknown>, firmTools: readonly string[] = []): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const [tool, action] of Object.entries(LAWOSS_TOOL_DEFAULTS)) if (!Object.hasOwn(own, tool) && !firmTools.includes(tool)) defaults[tool] = action;
  return { ...defaults, ...own };
}

/**
 * Read-only case memory (opencode-plugins/lawoss-memory-tools.ts, MČ 23. 10. 2026: reading needs no card).
 * The engine file allows it before the lawyer's and firm's rules, which follow and keep precedence.
 */
export const LAWOSS_MEMORY_TOOL = "lawoss_memory";

/** The permission `lawoss_files` asks with (opencode-plugins/lawoss-file-operations.ts). */
export const FILE_CHANGE_PERMISSION = "lawoss_file_change";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The rule for `lawoss_files`, derived from the edit rule in effect: a forbidden edit (also through
 * a later `*` denial) stays forbidden and the lawyer's denied patterns follow; otherwise every change
 * asks, or (YOLO, chat agent only) is allowed. Its own key, so an engine "always" granted on a native
 * edit card (`edit` + `*`, kept for every chat of the client) never covers moves and Trash.
 * An explicit `edit: allow` does not silence these cards: moving and deleting stay human-gated outside YOLO.
 */
export function fileChangeRule(permission: Record<string, unknown>, yolo: boolean): unknown {
  let edit: unknown = "allow";
  for (const [name, rule] of Object.entries(permission)) if (name === "*" || name === "edit") edit = rule;
  if (edit === "deny" || (isRecord(edit) && edit["*"] === "deny")) return "deny";
  const denied = isRecord(edit) ? Object.entries(edit).filter(([pattern, action]) => pattern !== "*" && action === "deny") : [];
  const base = yolo ? "allow" : "ask";
  return denied.length ? { "*": base, ...Object.fromEntries(denied) } : base;
}

/** An agent's own map with the file-change rule last, so a copied `*` cannot silence `lawoss_files`. */
export function withFileChangeRule(agent: string | Record<string, unknown>, permission: Record<string, unknown>): Record<string, unknown> {
  return { ...(typeof agent === "string" ? { "*": agent } : agent), [FILE_CHANGE_PERMISSION]: fileChangeRule(permission, false) };
}

/** A native V2 permission rule: the engine evaluates the last matching rule; nothing matching asks. */
export type LawossPermissionRule = { action: string; resource: string; effect: "allow" | "deny" | "ask" };

/** V2 renamed the shell tool's action; firm policy (`tools.permissions`) still names the v1 tool. */
const NATIVE_TOOL_ACTION: Record<string, string> = { bash: "shell" };
const nativeAction = (tool: string) => NATIVE_TOOL_ACTION[tool] ?? tool;

/**
 * Engine v2: the same defaults as `withLawossToolDefaults`, as native rules placed first, so the
 * lawyer's later rules (also `*`) win. An action the firm decides gets no default.
 */
export function withLawossToolDefaultRules(own: readonly LawossPermissionRule[], firmTools: readonly string[] = []): LawossPermissionRule[] {
  const firm = new Set(firmTools.map(nativeAction));
  const defaults = Object.entries(LAWOSS_TOOL_DEFAULTS).map(([tool, effect]) => ({ action: nativeAction(tool), resource: "*", effect }))
    .filter(rule => !firm.has(rule.action) && !own.some(item => item.action === rule.action));
  return [...defaults, ...own];
}

/**
 * Engine v2 form of `fileChangeRule`: the `lawoss_file_change` rules derived from the edit rules in
 * effect (`edit` or `*`, last wins). A forbidden edit stays forbidden, later denied resources follow;
 * otherwise every change asks, or (YOLO, chat agent only) is allowed.
 */
export function fileChangeRules(rules: readonly LawossPermissionRule[], yolo: boolean): LawossPermissionRule[] {
  const edit = rules.filter(rule => rule.action === "*" || rule.action === "edit");
  const last = edit.reduce((found, rule, index) => rule.resource === "*" ? index : found, -1);
  if (last >= 0 && edit[last]?.effect === "deny") return [{ action: FILE_CHANGE_PERMISSION, resource: "*", effect: "deny" }];
  const denied = edit.slice(last + 1).filter(rule => rule.resource !== "*" && rule.effect === "deny");
  return [{ action: FILE_CHANGE_PERMISSION, resource: "*", effect: yolo ? "allow" : "ask" },
    ...denied.map(rule => ({ action: FILE_CHANGE_PERMISSION, resource: rule.resource, effect: "deny" as const }))];
}

/**
 * The permission `legalwork_browser_add_website` asks with before a saved login changes
 * (opencode-plugins/lawoss-browser-login-card.ts, MČ 9. 11. 2026).
 */
export const BROWSER_LOGIN_PERMISSION = "lawoss_browser_login";

/**
 * The saved-login card always asks: placed after the lawyer's and firm's rules, so a `*` allow cannot
 * silence it, and YOLO Mode keeps it too, because the password is filled on the added sign-in domain.
 * A denial of the tool itself (`legalwork_browser_add_website` or `*`) still applies first.
 */
export function browserLoginRules(): LawossPermissionRule[] {
  return [{ action: BROWSER_LOGIN_PERMISSION, resource: "*", effect: "ask" }];
}

/**
 * The permission `lawoss_new_client` asks with before it creates a client of the office
 * (opencode-plugins/lawoss-new-client.ts). Its own key, not `lawoss_file_change`, so YOLO and the app's
 * "allow for this chat" never cover it.
 */
export const NEW_CLIENT_PERMISSION = "lawoss_client_create";

/**
 * A new client writes outside the chat's client: a folder in the office's clients folder, a registered client and
 * its office access. Like a write into another client's folder (MČ 31. 10. 2026), it always gets a card, also after
 * a `*` allow and in YOLO Mode; placed after every other rule, like `browserLoginRules`. A forbidden file change
 * (`edit` or `*` denied, as `fileChangeRules`) forbids it too.
 */
export function newClientRules(rules: readonly LawossPermissionRule[]): LawossPermissionRule[] {
  const forbidden = fileChangeRules(rules, false).some(rule => rule.resource === "*" && rule.effect === "deny");
  return [{ action: NEW_CLIENT_PERMISSION, resource: "*", effect: forbidden ? "deny" : "ask" }];
}

/**
 * The permission `lawoss_client_card_update` asks with before it changes fields of the client card
 * (opencode-plugins/lawoss-client-card.ts). Its own key, so YOLO and the app's "allow for this chat" never cover it.
 */
export const CLIENT_CARD_PERMISSION = "lawoss_client_card";

/**
 * A changed client card (business name, IČO, who acts, register verification) is the lawyer's statement about the
 * client, which the lawyer asked to approve (MČ 19. 12. 2026): its card always asks, also after a `*` allow and in
 * YOLO Mode; placed after every other rule, like `newClientRules`. A forbidden file change forbids it too.
 */
export function clientCardRules(rules: readonly LawossPermissionRule[]): LawossPermissionRule[] {
  const forbidden = fileChangeRules(rules, false).some(rule => rule.resource === "*" && rule.effect === "deny");
  return [{ action: CLIENT_CARD_PERMISSION, resource: "*", effect: forbidden ? "deny" : "ask" }];
}

/**
 * The permission `inapp_documents_open` asks with when the model wants to change a Word original the lawyer does not
 * have open (`edit_original`, opencode-plugins/lawoss-editor-approval.ts). Its own key, so YOLO never covers it.
 */
export const WORD_ORIGINAL_PERMISSION = "lawoss_word_original";

/**
 * Whether the original or a copy changes is the lawyer's choice, not the model's (test of alpha 56: 2 of 8 edits went
 * into the original unasked). Its card always asks, also after a `*` allow and in YOLO Mode; placed after every other
 * rule, like `newClientRules`. A forbidden file change forbids it too.
 */
export function wordOriginalRules(rules: readonly LawossPermissionRule[]): LawossPermissionRule[] {
  const forbidden = fileChangeRules(rules, false).some(rule => rule.resource === "*" && rule.effect === "deny");
  return [{ action: WORD_ORIGINAL_PERMISSION, resource: "*", effect: forbidden ? "deny" : "ask" }];
}

/**
 * The permission `lawoss_office_memory_write` asks with before it writes an L1 or L3 record into the practice's
 * office memory (koord. #115, B; opencode-plugins/lawoss-memory-tools.ts). Its own key, so YOLO and the app's
 * "allow for this chat" never cover it.
 */
export const OFFICE_MEMORY_PERMISSION = "lawoss_office_memory_approve";

/**
 * The lawyer's approval of an office memory record (rules, lessons, legal sources read by every client) is the act the
 * record's history attributes to them, so its card always asks, also after a `*` allow and in YOLO Mode; placed after
 * every other rule, like `newClientRules`. A forbidden file change (`edit` or `*` denied) forbids it too.
 */
export function officeMemoryRules(rules: readonly LawossPermissionRule[]): LawossPermissionRule[] {
  const forbidden = fileChangeRules(rules, false).some(rule => rule.resource === "*" && rule.effect === "deny");
  return [{ action: OFFICE_MEMORY_PERMISSION, resource: "*", effect: forbidden ? "deny" : "ask" }];
}
