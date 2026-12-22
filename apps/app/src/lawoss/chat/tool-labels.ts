/**
 * LAWOSS: kroky agenta po slovensky pre advokáta, nie názvy nástrojov (N-A5-7, test 25. 10. 2026). Bez tohto
 * súboru appka ukazovala „Spúšťanie lawoss documents prepare“, „Lawoss files“, „Project remote folders“,
 * „Spúšťanie legalwork shell“, „Čítanie ses_….md“ a „Čítanie cloudového súboru“ aj pri lokálnom priečinku.
 * Volá ho `lib/tool-activity.ts` (počas behu) a `components/tools/tool-presentation.ts` (po skončení), PATCHES.md.
 */
import { t } from "@/i18n";
import { toolInputPath, truncateText } from "@/components/tools/path";
import { marketplaceToolConnector } from "@/lawoss/domains/marketplace/mcp-servers";
import { commentaryStepLabel } from "@/lawoss/domains/commentary/tool-steps";

type Labels = { active: string; done: string };

/** Statická mapa kľúčov (i18n audit odmieta skladané kľúče). */
const TOOL_LABELS: Record<string, Labels> = {
  lawoss_documents_prepare: { active: "lawoss.tool.documents_prepare", done: "lawoss.tool.documents_prepare_done" },
  lawoss_documents_list: { active: "lawoss.tool.documents_list", done: "lawoss.tool.documents_list_done" },
  lawoss_documents_read: { active: "lawoss.tool.documents_read", done: "lawoss.tool.documents_read_done" },
  lawoss_documents_export: { active: "lawoss.tool.documents_export", done: "lawoss.tool.documents_export_done" },
  lawoss_documents_validate: { active: "lawoss.tool.documents_validate", done: "lawoss.tool.documents_validate_done" },
  lawoss_files: { active: "lawoss.tool.files", done: "lawoss.tool.files_done" },
  // Čítanie pamäte prípadu: tie isté texty ako doteraz (N-A3-3).
  lawoss_memory: { active: "tool_activity.reading_project_content", done: "tool_run.summary.read" },
  lawoss_memory_write: { active: "lawoss.tool.memory_write", done: "lawoss.tool.memory_write_done" },
  lawoss_memory_write_many: { active: "lawoss.tool.memory_write", done: "lawoss.tool.memory_write_done" },
  lawoss_memory_deadline: { active: "lawoss.tool.memory_deadline", done: "lawoss.tool.memory_deadline_done" },
  lawoss_office_memory_write: { active: "lawoss.tool.office_memory_write", done: "lawoss.tool.office_memory_write_done" },
  lawoss_client_card_update: { active: "lawoss.tool.client_card", done: "lawoss.tool.client_card_done" },
  legalwork_project_remote_folders: { active: "lawoss.tool.linked_folders", done: "lawoss.tool.linked_folders_done" },
  // Pripojené priečinky klienta sú často lokálne: nie „cloudový súbor“.
  storage_read_file: { active: "lawoss.tool.file_read", done: "lawoss.tool.file_read_done" },
  storage_list_folder: { active: "lawoss.tool.folder_browse", done: "lawoss.tool.folder_browse_done" },
  storage_search: { active: "lawoss.tool.files_search", done: "lawoss.tool.files_search_done" },
  storage_search_filenames: { active: "lawoss.tool.files_search", done: "lawoss.tool.files_search_done" },
  storage_write_file: { active: "lawoss.tool.file_save", done: "lawoss.tool.file_save_done" },
  legalwork_shell: { active: "tool_activity.running_command", done: "tool_run.ran_command" },
  // Režim kódu: `execute` bez známych vnorených volaní (napr. čaká na kartu) nie je „Spúšťanie execute“ (test 12. 11. 2026).
  execute: { active: "tool.working", done: "tool_run.summary.tool" },
};

/**
 * Nástroje dokumentu otvoreného v appke (`inapp_*`, N-A8-2: „Spúšťanie inapp markdown create“): krok podľa toho, čo
 * s dokumentom robia. Poradie rozhoduje: prvá zhoda vyhrá; zvyšok `inapp_*` je úprava dokumentu.
 */
const INAPP_LABELS: readonly [RegExp, Labels][] = [
  [/^inapp_markdown_create$/, { active: "lawoss.tool.inapp_create", done: "lawoss.tool.inapp_create_done" }],
  [/^inapp_documents_(?:open|navigate|select)$/, { active: "lawoss.tool.inapp_open", done: "lawoss.tool.inapp_open_done" }],
  [/^inapp_(?:office|md)_save$/, { active: "lawoss.tool.inapp_save", done: "lawoss.tool.inapp_save_done" }],
  [/_compare_documents$/, { active: "lawoss.tool.inapp_compare", done: "lawoss.tool.inapp_compare_done" }],
  [/^inapp_(?:documents_list|.*_(?:read|inspect|find|preview)(?:_[a-z]+)?)$/, { active: "lawoss.tool.inapp_read", done: "lawoss.tool.inapp_read_done" }],
  [/^inapp_/, { active: "lawoss.tool.inapp_edit", done: "lawoss.tool.inapp_edit_done" }],
];
const inappLabels = (name: string): Labels | undefined => INAPP_LABELS.find(([pattern]) => pattern.test(name))?.[1];

const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined;
const field = (input: unknown, key: string): string | undefined => input && typeof input === "object" ? text(Reflect.get(input, key)) : undefined;

/** Prepis chatu (`ses_….md`) je predchádzajúci rozhovor, nie súbor s menom identifikátora. */
const SESSION_FILE = /(?:^|[\\/])ses_[A-Za-z0-9]+\.md$/;

/** Prehliadka alfy 10. 11. 2026: žiadosť, ktorá len vytvára dokument (`create_file`, prípadne s priečinkom), nie je „zmena súborov“. */
const CREATE_LABELS: Labels = { active: "lawoss.tool.files_create", done: "lawoss.tool.files_create_done" };
function createsDocument(input: unknown): boolean {
  const operations: unknown = input && typeof input === "object" ? Reflect.get(input, "operations") : undefined;
  if (!Array.isArray(operations) || operations.length === 0) return false;
  const kinds = operations.map((item: unknown) => item && typeof item === "object" ? Reflect.get(item, "operation") : undefined);
  return kinds.includes("create_file") && kinds.every((kind) => kind === "create_file" || kind === "create_folder");
}

function label(name: string, input: unknown, phase: keyof Labels): string | null {
  if (name === "read" && SESSION_FILE.test(toolInputPath(input) ?? "")) return t(phase === "active" ? "lawoss.tool.session_read" : "lawoss.tool.session_read_done");
  // Čítanie bez cesty: upstream by doplnil zástupné slovo „file“ („Prečítaný súbor file“, overenie alfy 12, 14. 11. 2026).
  if (name === "read" && !toolInputPath(input)) return t(phase === "active" ? "lawoss.tool.file_read" : "lawoss.tool.file_read_done");
  // Príkaz s popisom od agenta (popis je v nástroji povinný) ukáže popis ako bežný príkaz `bash`.
  const description = name === "legalwork_shell" ? field(input, "description") : undefined;
  if (description) return truncateText(description, phase === "active" ? 64 : 80);
  // Komentáre: krok podľa akcie a paragrafu („Čítam komentár k § 420 OZ 40/1964“), test MČ 15. 12. 2026.
  if (name === "lawoss_open_commentary") return commentaryStepLabel(input, phase);
  const labels = (name === "lawoss_files" && createsDocument(input) ? CREATE_LABELS : undefined) ?? TOOL_LABELS[name] ?? inappLabels(name);
  if (labels) return t(labels[phase]);
  // Dopyt do verejného zdroja z LAWOSS Marketplace, nie „Čítanie súborov“ podľa `get` v mene nástroja.
  const source = marketplaceToolConnector(name)?.title;
  if (source) return t(phase === "active" ? "lawoss.tool.source" : "lawoss.tool.source_done", { source });
  // Iný nástroj LAWOSS bez vlastného textu: všeobecný krok, nikdy názov nástroja.
  return name.startsWith("lawoss_") ? t(phase === "active" ? "tool.working" : "tool_run.summary.tool") : null;
}

/** Kategória kroku (ikona a súhrn behu) pre nástroje LAWOSS, ktoré vzor podľa mena zaradí zle. */
export type LawossToolCategory = "command" | "read" | "edit" | "write" | "browse" | "search";
const TOOL_CATEGORIES: Record<string, LawossToolCategory> = {
  legalwork_shell: "command",
  // Presun, kópia a Kôš nie je „prehľadávanie súborov“ (vzor `files`).
  lawoss_files: "edit",
  lawoss_memory_write: "write",
  lawoss_memory_write_many: "write",
  lawoss_memory_deadline: "write",
  lawoss_office_memory_write: "write",
  lawoss_client_card_update: "write",
  lawoss_documents_prepare: "read",
  lawoss_documents_list: "read",
  lawoss_documents_read: "read",
  lawoss_documents_validate: "read",
  lawoss_documents_export: "write",
  legalwork_project_remote_folders: "browse",
  lawoss_open_commentary: "read",
};
export const lawossToolCategory = (name: string): LawossToolCategory | null =>
  TOOL_CATEGORIES[name] ?? (marketplaceToolConnector(name) ? "search" : null);

/** Krok počas behu, alebo `null`, keď má nástroj upstream text. */
export const lawossToolActivityLabel = (name: string, input: unknown): string | null => label(name, input, "active");
/** Krok po skončení, alebo `null`, keď má nástroj upstream text. */
export const lawossToolHistoryLabel = (name: string, input: unknown): string | null => label(name, input, "done");

/**
 * Vnorené volania v režime kódu (`execute`) nesú mená `server.nástroj` (`slovlex.get_paragraph`, `orsr.orsr_get_…`)
 * alebo `search` (engine hľadá nástroj). Test 12. 11. 2026 ukázal „Search“ a „Orsr orsr get company data by query“
 * namiesto „Zdroj: ORSR“. Hľadanie nástroja nie je krok advokáta; ostatné idú cez tú istú mapu ako samostatné nástroje.
 */
const CODE_MODE_INTERNAL = new Set(["search"]);
const engineToolName = (name: string): string => name.replace(".", "_");
/**
 * Vnorené nástroje bez vstupu (preto bez dopytu v texte), ktoré by inak ostali surovým menom
 * („Websearch“, „Extension list actions“; overenie alfy 12, 14. 11. 2026).
 */
const WEB_SEARCH: Labels = { active: "lawoss.tool.web_search", done: "lawoss.tool.web_search_done" };
const EXTENSION_ACTIONS: Labels = { active: "lawoss.tool.extension_actions", done: "lawoss.tool.extension_actions_done" };
/**
 * #562: vnorené nástroje vstavaného prehliadača (`browser.click`, …) v jazyku rozhrania. Rozbalená história ich
 * ukazuje jednotlivo (zámer upstreamu, `tool-runs.test.tsx`); neznáma akcia prehliadača je všeobecný krok, nie „Browser …“.
 */
const BROWSER_ACTIONS: Record<string, string> = {
  browser_tabs_open: "lawoss.tool.browser_tabs_open",
  browser_select_tab: "lawoss.tool.browser_select_tab",
  browser_navigate: "lawoss.tool.browser_navigate",
  browser_open_url: "lawoss.tool.browser_open_url",
  browser_wait: "lawoss.tool.browser_wait",
  browser_snapshot: "lawoss.tool.browser_snapshot",
  browser_screenshot: "lawoss.tool.browser_screenshot",
  browser_find: "lawoss.tool.browser_find",
  browser_click: "lawoss.tool.browser_click",
  browser_type: "lawoss.tool.browser_type",
  browser_fill: "lawoss.tool.browser_fill",
  browser_scroll: "lawoss.tool.browser_scroll",
  browser_evaluate: "lawoss.tool.browser_evaluate",
};
const BROWSER: Labels = { active: "lawoss.tool.browser", done: "lawoss.tool.browser_done" };
const CODE_MODE_LABELS: Record<string, Labels> = {
  websearch: WEB_SEARCH,
  legalwork_websearch: WEB_SEARCH,
  extension_list_actions: EXTENSION_ACTIONS,
  legalwork_extension_list_actions: EXTENSION_ACTIONS,
};
const codeModeStep = (name: string, phase: keyof Labels): string | null => {
  const tool = engineToolName(name);
  // Akcie prehliadača prichádzajú ako `browser.wait` aj ako `legalwork_browser_open_url` (overenie kola 13).
  const browserTool = tool.replace(/^legalwork_(?=browser_)/, "");
  const browserAction = BROWSER_ACTIONS[browserTool];
  if (browserAction) return t(browserAction);
  const fixed = CODE_MODE_LABELS[tool] ?? (browserTool.startsWith("browser_") ? BROWSER : undefined);
  return fixed ? t(fixed[phase]) : label(tool, undefined, phase);
};
const humanize = (name: string): string => {
  const text = name.replace(/^(?:inapp_|legalwork_)/, "").replace(/[_.-]+/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Text kroku `execute` podľa jeho vnorených nástrojov; neznámy nástroj ostane čitateľným menom ako doteraz. */
export function lawossCodeModeLabel(names: readonly string[], phase: keyof Labels): string {
  const visible = names.filter((name) => !CODE_MODE_INTERNAL.has(name));
  if (!visible.length) return t(phase === "active" ? "tool.working" : "tool_run.summary.tool");
  const known = visible.map((name) => codeModeStep(name, phase)).filter((text): text is string => text !== null);
  const unknown = visible.filter((name) => codeModeStep(name, phase) === null).map(humanize);
  const rest = unknown.length ? [unknown.join(" · ")] : [];
  const restLabel = phase === "active" && rest.length ? [t("tool_activity.running_tool", { tool: rest[0] })] : rest;
  return [...new Set([...known, ...restLabel])].join(" · ");
}
