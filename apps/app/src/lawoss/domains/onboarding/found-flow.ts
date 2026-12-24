/**
 * Logika obrazovky „Toto som našiel“ (spec 2026-10-08): predvolené hodnoty, hromadné pridanie
 * OKF súborov, pripojenie praxe a začiatok usporiadania na mieste. Bez Reactu, aby sa dala testovať.
 */
import type { Language } from "@/i18n";
import { hasLegalForm, nestedClientCode } from "../../../../../../lawoss/okf/src/onboarding/suggest-patterns";
import { triageGrant, triagePlan, type TriageClient, type TriagePreview } from "../roztriedenie/api";
import { LITE_CLIENTS_PATH } from "../../lite/links";
import type { OnboardingCompletion } from "./lawoss-welcome-page";
import { movedClientChoice, type MovedClientChoice } from "../../okf/moved-folder";
import type { ClientChatOutcome, ClientChatPrompt, ClientChatRequest, ClientChatUnavailable } from "./client-chat";
import type { DocumentLanguage, ExistingPlanRequest, Jurisdiction, OfficePlanRequest, OnboardingApi, OnboardingApplyResult, OnboardingSuggestion, PracticePlanRequest } from "./api";

export type FoundIdentity = { lawyerName: string; jurisdiction: Jurisdiction; language: Language };
/** `error` je už veta pre advokáta (DescribeError), nie surová správa servera. */
/** `moved`: priečinok môže byť zaregistrovaný klient s chýbajúcim priečinkom; advokát zvolí Prepojiť alebo Pridať ako nového (N-A7-1). */
export type BatchItem = { root: string; name: string; status: "pending" | "done" | "failed"; error?: string; result?: OnboardingApplyResult; moved?: MovedClientChoice };
type FlowApi = Pick<OnboardingApi, "planOnboarding" | "applyOnboarding" | "updateOnboardingProfile">;

const separatorOf = (root: string) => (root.includes("\\") && !root.includes("/") ? "\\" : "/");
const trimEnd = (root: string) => root.replace(/[\\/]+$/, "");

export function folderName(root: string): string {
  return trimEnd(root).split(/[\\/]/).pop() ?? root;
}

export function parentPath(root: string): string {
  const trimmed = trimEnd(root);
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index > 0 ? trimmed.slice(0, index) : trimmed;
}

/**
 * Klient veci (R9): priamy rodič, pri veci v `<klient>/Spisy/<vec>` (štruktúra OKF) rodič priečinka Spisy.
 */
export function matterClientPath(root: string): string {
  const parent = parentPath(root);
  return folderName(parent).toLowerCase() === "spisy" ? parentPath(parent) : parent;
}

/**
 * N-A7-3 (test 28. 10. 2026): vybraný priečinok má kód iného klienta než priečinok nad ním („C099 …“ v „C030 …“),
 * je teda vnoreným klientom, nie prípadom. Podľa rozhodnutia MČ z 23. 10. 2026 sa ako klient neregistruje; ponúkne
 * sa vonkajší klient (`matterClientPath`). Priečinok s kartou (klienta či veci) rozhoduje sám kartou.
 */
export function nestedInClient(suggestion: { root: string; marked: boolean }): boolean {
  return !suggestion.marked && nestedClientCode(folderName(parentPath(suggestion.root)), folderName(suggestion.root));
}

/** Upozornenie na priečinky ďalších klientov v pripájanom klientovi; `key` je cesta (mená klientov sa môžu opakovať). */
export type NestedClientWarning = { key: string; client: string; names: string[] };

/**
 * N-A7-3: pripájaní klienti, v ktorých priečinku je priečinok ďalšieho klienta (kód iného klienta alebo karta klienta).
 * Pri klientovi koreň, pri praxi každý jej klient. Agent klienta by súbory toho priečinka videl, preto upozornenie.
 * Návrh praxe ručne prepnutý na „Klient“: klienti praxe sú tiež priečinkami iných klientov v koreni (review #294).
 */
export function nestedClientWarnings(suggestion: OnboardingSuggestion, level: "practice" | "client" | "matter"): NestedClientWarning[] {
  const nestedOf = (path: string) => suggestion.units?.find(unit => unit.path === path)?.nestedClients ?? [];
  if (level === "client") {
    const found = new Map<string, string>(nestedOf("").map(nested => [nested.path, nested.name]));
    if (suggestion.level === "practice") for (const client of suggestion.clients) found.set(client.path, clientName(client));
    return found.size ? [{ key: suggestion.root, client: rootClientName(suggestion), names: [...found.values()] }] : [];
  }
  if (level !== "practice") return [];
  return suggestion.clients.flatMap(client => {
    const names = nestedOf(client.path).map(nested => nested.name);
    return names.length ? [{ key: client.path, client: clientName(client), names }] : [];
  });
}

/** Veta upozornenia: jeden priečinok, alebo viac priečinkov (tvar množného čísla). */
export function nestedClientWarningText(text: (key: "nestedClientsWarn" | "nestedClientsWarnMany", params: Record<string, string>) => string, warning: NestedClientWarning): string {
  return text(warning.names.length === 1 ? "nestedClientsWarn" : "nestedClientsWarnMany", { client: warning.client, names: warning.names.join(", ") });
}

/** Meno klienta pre advokáta (N-A4-2): názov z karty ako v bočnom paneli, inak meno priečinka. */
export const clientName = (client: { name: string; title?: string }): string => client.title?.trim() || client.name;

/** Meno vybraného priečinka ako klienta: názov z jeho karty, inak meno priečinka. */
export const rootClientName = (suggestion: { root: string; rootTitle?: string }): string => suggestion.rootTitle?.trim() || folderName(suggestion.root);

/**
 * Priečinok s kartou prípadu (`matter_card`) sa nedá pridať ako klient ani prax: server ho odmietne
 * (`planClientConversion` z prípadu klienta neodvodí). Appka preto ponúkne len prípad alebo nadradený priečinok (test MČ 15. 12. 2026).
 */
export const matterOnly = (suggestion: { level: string; marked: boolean }): boolean => suggestion.level === "matter" && suggestion.marked;

/** Meno klienta, pod ktorý patrí vybraný prípad (`matterClientPath`): názov z jeho karty, inak meno priečinka. */
export const matterClientName = (suggestion: { root: string; matterClientTitle?: string }): string => suggestion.matterClientTitle?.trim() || folderName(matterClientPath(suggestion.root));

/** Rovnaké meno bez ohľadu na Unicode tvar a veľkosť písmen (ako `sameName` bočného panela). */
const sameName = (a: string, b: string): boolean => a.trim().normalize("NFC").toLocaleLowerCase() === b.trim().normalize("NFC").toLocaleLowerCase();

/**
 * Meno po zápise (N-A4-2) podľa pravidla bočného panela (`clientLabel`): natívne meno registrácie, ak nie je len menom
 * priečinka (meno zadané skôr alebo názov z karty pri registrácii), inak meno z návrhu.
 */
export function registeredName(item: { root: string; name: string }, workspace: { name?: string; displayName?: string } | undefined): string {
  const native = (workspace?.displayName || workspace?.name)?.trim();
  return native && !sameName(native, folderName(item.root)) ? native : item.name;
}

/**
 * Podpriečinky-praxe, z ktorých si advokát vyberie jednu (N-A9-12). Prázdne pole: koreň nie je priečinok s viacerými
 * praxami. Taký koreň sa nepripája ani ako klient, ani ako prax: agent by v jednom chate videl všetkých klientov.
 */
export function severalPractices(suggestion: OnboardingSuggestion): readonly string[] {
  return suggestion.signals.includes("several_practices") ? suggestion.childPractices ?? [] : [];
}

/** Cesta klienta z relatívnej cesty návrhu (vždy s „/“) v oddeľovači koreňa. */
export function childPath(root: string, relative: string): string {
  const separator = separatorOf(root);
  return [trimEnd(root), ...relative.split("/").filter(Boolean)].join(separator);
}

/** Jazyk dokumentov OKF: slovenčina, čeština alebo angličtina (nemecké rozhranie píše anglicky). */
export function documentLanguage(language: Language): DocumentLanguage {
  return language === "cs" ? "cs" : language === "sk" ? "sk" : "en";
}

/** Miestny deň (nie UTC): karta vytvorená o 0.30 alebo 23.30 nesie dnešný dátum advokáta. */
const isoDay = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part, index) => String(part).padStart(index ? 2 : 4, "0")).join("-");

/** „Začať nanovo“: kancelária v novom priečinku; jazyk dokumentov ako pri ostatných zápisoch OKF. */
export function freshOfficeRequest(parent: string, identity: FoundIdentity): OfficePlanRequest {
  return { action: "office", parent, title: "LAWOSS", jurisdiction: identity.jurisdiction, language: documentLanguage(identity.language), lawyerName: identity.lawyerName };
}

/** „Začať nanovo“ zapisuje len do prázdneho priečinka (návrh bez položiek má signál `empty`). */
export function isEmptyFolderSuggestion(suggestion: OnboardingSuggestion): boolean {
  return suggestion.level === "unknown" && suggestion.signals.includes("empty");
}

/** „Nie, len pridaj OKF súbory“ bez formulára (R5): názov a typ z mena priečinka, zvyšok z kroku Ty. */
export function convertRequest(root: string, identity: FoundIdentity, today: Date): ExistingPlanRequest {
  const title = folderName(root);
  return {
    action: "existing", root, mode: "convert", title,
    clientType: hasLegalForm(title) ? "po" : "fo",
    jurisdiction: identity.jurisdiction, date: isoDay(today), language: documentLanguage(identity.language),
    confirmUnknownClient: true,
  };
}

/**
 * Návrh tak, ako ho vidí voľba „Celá prax“ (N-9, 22. 10. 2026): pri návrhu klienta či veci sú klienti a vzor
 * z kandidátov praxe, takže ručná oprava má zoznam klientov, výber aj plán. Návrh praxe ostáva nezmenený;
 * úroveň a signály sa nemenia, veta návrhu preto ostáva rovnaká.
 */
export function practiceView(suggestion: OnboardingSuggestion): OnboardingSuggestion {
  if (suggestion.level === "practice") return suggestion;
  return { ...suggestion, clients: suggestion.practiceCandidates ?? suggestion.clients, clientPattern: suggestion.practicePattern ?? suggestion.clientPattern ?? "*" };
}

export function practiceRequest(root: string, identity: FoundIdentity, suggestion: OnboardingSuggestion, scope: "client" | "practice"): PracticePlanRequest {
  return {
    action: "practice", root, title: folderName(root),
    jurisdiction: identity.jurisdiction, language: documentLanguage(identity.language), lawyerName: identity.lawyerName,
    clientPattern: suggestion.clientPattern ?? "*", scope,
  };
}

/** Chyba klienta ako veta pre advokáta v jazyku rozhrania (volajúci zapíše surovú správu do konzoly). */
export type DescribeError = (reason: unknown) => string;

async function convertOne(api: FlowApi, item: { root: string; name: string }, identity: FoundIdentity, today: Date, describe: DescribeError, { confirmNewClient = false, moreFollow = false } = {}): Promise<BatchItem> {
  try {
    const request = convertRequest(item.root, identity, today);
    const preview = await api.planOnboarding(confirmNewClient ? { ...request, confirmNewClient } : request);
    const result = await api.applyOnboarding({ id: preview.id, fingerprint: preview.fingerprint, confirm: true, ...(moreFollow ? { moreFollow } : {}) });
    if (result.workspace && result.workspace.path !== item.root) throw new Error("The server returned a different client folder.");
    // N-A4-2: ďalej (krok Pripravené, chat a jeho prvá správa) platí meno, pod ktorým server klienta zaregistroval
    // (názov z karty alebo meno zadané skôr), teda to isté, ktoré ukáže bočný panel.
    return { ...item, name: registeredName(item, result.workspace), status: "done", result };
  } catch (reason) {
    const moved = movedClientChoice(reason);
    return { ...item, status: "failed", error: describe(reason), ...(moved ? { moved } : {}) };
  }
}

/** „Pridať ako nového“ pri otázke „Je to ten istý klient?“: pridá len tento priečinok, ostatné položky ostanú. */
export async function addMovedAsNew(api: FlowApi, items: readonly BatchItem[], root: string, identity: FoundIdentity, today: Date, describe: DescribeError): Promise<BatchItem[]> {
  return Promise.all(items.map(item => item.root === root && item.moved ? convertOne(api, { root: item.root, name: item.name }, identity, today, describe, { confirmNewClient: true }) : item));
}

/**
 * „Prepojiť“: zaregistrovaný klient dostane tento priečinok (rovnaké id, chaty a nastavenia). Položka je potom hotová
 * s výsledkom ako po pridaní, aby sa ďalej (výber v paneli, chat) správala ako ostatní klienti dávky.
 */
export async function linkMovedItem(items: readonly BatchItem[], root: string, link: (choice: MovedClientChoice) => Promise<{ id: string; path: string; name: string }>, describe: DescribeError): Promise<BatchItem[]> {
  return Promise.all(items.map(async (item): Promise<BatchItem> => {
    if (item.root !== root || !item.moved) return item;
    try {
      const workspace = await link(item.moved);
      return { root: item.root, name: item.moved.name, status: "done", result: { result: "applied", root: workspace.path, clientRoot: workspace.path, workspace } };
    } catch (reason) { return { ...item, error: describe(reason) }; }
  }));
}

/**
 * Pridá OKF súbory klientom po jednom (R4: zoznam potvrdil advokát raz). Chyba u jedného klienta
 * nezastaví ostatných; priebeh hlási po každom klientovi.
 */
export async function addOkfFiles(api: FlowApi, items: readonly { root: string; name: string }[], identity: FoundIdentity, today: Date, onProgress: (items: BatchItem[]) => void, describe: DescribeError): Promise<BatchItem[]> {
  const state: BatchItem[] = items.map(item => ({ ...item, status: "pending" }));
  onProgress([...state]);
  for (const [index, item] of items.entries()) {
    state[index] = await convertOne(api, item, identity, today, describe, { moreFollow: index < items.length - 1 });
    onProgress([...state]);
  }
  return state;
}

/** Zopakuje len neúspešných; hotových nechá tak. */
export async function retryFailed(api: FlowApi, items: readonly BatchItem[], identity: FoundIdentity, today: Date, onProgress: (items: BatchItem[]) => void, describe: DescribeError): Promise<BatchItem[]> {
  const state = [...items];
  for (const [index, item] of items.entries()) {
    if (item.status !== "failed") continue;
    state[index] = await convertOne(api, { root: item.root, name: item.name }, identity, today, describe);
    onProgress([...state]);
  }
  return state;
}

/**
 * Kancelária pre existujúcu prax (nič sa nepresúva) a jej zápis do profilu ako kancelárie.
 * Prax, ktorá už má `Office/okf.config`, sa nepláne znova (server by odmietol „už má kanceláriu“).
 */
export async function connectPractice(api: FlowApi, root: string, identity: FoundIdentity, suggestion: OnboardingSuggestion, scope: "client" | "practice"): Promise<OnboardingApplyResult> {
  if (suggestion.marked) {
    await api.updateOnboardingProfile({ officeRoot: root });
    return { result: "applied", root };
  }
  const preview = await api.planOnboarding(practiceRequest(root, identity, suggestion, scope));
  const result = await api.applyOnboarding({ id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  await api.updateOnboardingProfile({ officeRoot: root });
  return result;
}

/**
 * „Začať nanovo“ (R7): len do prázdneho priečinka; oznámenie OKF sa berie na vedomie pred prvým zápisom.
 * Náhľad zmien netreba potvrdzovať zvlášť: do prázdneho priečinka sa len pridáva.
 */
export async function startFreshFolder(api: FlowApi & Pick<OnboardingApi, "suggestOnboarding">, parent: string, identity: FoundIdentity, acknowledge: () => Promise<void>): Promise<OnboardingApplyResult | "not_empty"> {
  if (!api.suggestOnboarding) throw new Error("suggest_unavailable");
  if (!isEmptyFolderSuggestion(await api.suggestOnboarding({ root: parent }))) return "not_empty";
  await acknowledge();
  const preview = await api.planOnboarding(freshOfficeRequest(parent, identity));
  const result = await api.applyOnboarding({ id: preview.id, fingerprint: preview.fingerprint, confirm: true });
  await api.updateOnboardingProfile({ officeRoot: parent });
  return result;
}

/**
 * Dokončenie „Začať nanovo“ (rozhodnutie 19. 10. 2026): koreň kancelárie sa ako pracovný priečinok neregistruje
 * (každý klient je samostatný priečinok, kancelária nie je klient v bočnom paneli); profil drží `officeRoot`.
 * Advokát pristane na Klienti a prípady pri „Pridať klienta“; každý pridaný klient sa zaregistruje sám.
 */
export const FRESH_OFFICE_COMPLETION: OnboardingCompletion = { landing: LITE_CLIENTS_PATH };

/** „Áno, usporiadaj“: výslovný súhlas, potom náhľad presunov; zápis až po potvrdení náhľadu. */
export async function startReorganize(client: TriageClient, root: string): Promise<TriagePreview> {
  await triageGrant(client, root);
  return triagePlan(client, root);
}

/** Náhľad usporiadania jedného klienta, alebo dôvod zlyhania (advokát dostane Skúsiť znova, nie tichý preskok). */
export type ReorganizeOutcome = { preview: TriagePreview } | { failure: unknown };

export async function reorganizePreview(client: TriageClient, item: BatchItem): Promise<ReorganizeOutcome> {
  try { return { preview: await startReorganize(client, reorganizeTarget(item)) }; }
  catch (failure) { return { failure }; }
}

/** Čo má obrazovka ukázať: náhľad presunov klienta, alebo zlyhanie so Skúsiť znova. */
export type ReorganizeView =
  | { name: "reorganize"; queue: BatchItem[]; preview: TriagePreview; result?: OnboardingApplyResult }
  | { name: "reorganizeFailed"; queue: BatchItem[]; failure: unknown; result?: OnboardingApplyResult };

/**
 * Usporiadanie po pripojení (MČ 19. 10. 2026). `begin` najprv zaregistruje a vyberie pripojený priečinok,
 * až potom začne usporiadanie: prerušený alebo zlyhaný /triage/plan (napr. obnovenie stránky) ho už nestratí.
 * Registrácia môže vrátiť nového klienta servera (server po aktivácii s iným tokenom či portom); `client`
 * ho drží pre ďalších klientov, potvrdenie aj zmenu náhľadu (review 6d).
 */
export function createReorganizeFlow(deps: {
  client: { current: TriageClient };
  register: (result?: OnboardingApplyResult) => Promise<TriageClient | undefined>;
  done: (result?: OnboardingApplyResult) => Promise<void> | void;
  show: (view: ReorganizeView) => void;
}) {
  const show = async (queue: BatchItem[], result?: OnboardingApplyResult): Promise<void> => {
    const [current] = queue;
    if (!current) { await deps.done(result); return; }
    const outcome = await reorganizePreview(deps.client.current, current);
    deps.show("preview" in outcome ? { name: "reorganize", queue, preview: outcome.preview, result } : { name: "reorganizeFailed", queue, failure: outcome.failure, result });
  };
  const begin = async (queue: BatchItem[], result?: OnboardingApplyResult): Promise<void> => {
    if (!queue.length) { await deps.done(result); return; }
    const fresh = await deps.register(result);
    if (fresh) deps.client.current = fresh;
    await show(queue, result);
  };
  return { begin, show };
}

/** Odpoveď na „Toto som našiel“: `chat` = súbory OKF a chat s klientom (MČ 19. 10. 2026), `yes` = tabuľka. */
export type Answer = "no" | "yes" | "chat";

/**
 * Klient, s ktorým sa chat otvorí: prvý úspešne pridaný s pracovným priečinkom, inak prvý úspešný.
 * Jediné pravidlo pre tlačidlo, cieľ chatu aj nadpis náhradnej obrazovky.
 */
export function chatTarget(queue: readonly BatchItem[]): BatchItem | undefined {
  return queue.find(item => item.status === "done" && item.result?.workspace) ?? queue.find(item => item.status === "done");
}

/** Súhrn po pridaní súborov ponúkne chat len po odpovedi „chat“ a ako posledný krok praxe po odpovedi „Nie“. */
export function batchOffersChat(answer: Answer, practice: boolean): boolean {
  return answer === "chat" || (answer === "no" && practice);
}

/**
 * Odpoveď pri jednom klientovi (aj nadradenom klientovi prípadu): najprv pomocné súbory, potom podľa odpovede
 * dokončenie, usporiadanie podľa tabuľky alebo chat (registrácia je až v ňom). Ak súbory nepribudli, súhrn.
 */
export async function answerClient(deps: {
  addFiles: (items: readonly { root: string; name: string }[]) => Promise<BatchItem[]>;
  done: (result?: OnboardingApplyResult) => Promise<void> | void;
  reorganize: (queue: BatchItem[], result?: OnboardingApplyResult) => Promise<void>;
  chat?: (queue: BatchItem[], result?: OnboardingApplyResult) => Promise<void>;
  showBatch: (items: BatchItem[]) => void;
}, choice: Answer, target: { root: string; name: string }): Promise<void> {
  const batch = await deps.addFiles([target]);
  const first = batch[0];
  if (first?.status === "done" && choice === "no") { await deps.done(first.result); return; }
  if (first?.status === "done" && choice === "yes") { await deps.reorganize(batch, first.result); return; }
  if (first?.status === "done" && choice === "chat" && deps.chat) { await deps.chat(batch, first.result); return; }
  deps.showBatch(batch);
}

/** Chat sa neotvoril: dôvod, klienti pre náhradné usporiadanie podľa tabuľky a výsledok pre dokončenie. */
export type ClientChatView = { name: "chatUnavailable"; reason: ClientChatUnavailable; queue: BatchItem[]; result?: OnboardingApplyResult };

/**
 * Chat s klientom po pridaní priečinka (MČ 19. 10. 2026). `begin` najprv zaregistruje a vyberie priečinok
 * (ako usporiadanie), potom otvorí chat s pripravenou správou v priečinku prvého pridaného klienta (pri praxi
 * prvý úspešný; ostatní sa zaregistrujú s ním cez dokončenie volajúceho). Chat, ktorý sa neotvoril, ukáže
 * náhradnú obrazovku; dokončenie onboardingu pristane v otvorenom chate (`landing`).
 */
export function createClientChatFlow(deps: {
  register: (result?: OnboardingApplyResult) => Promise<unknown>;
  openChat: (request: ClientChatRequest) => Promise<ClientChatOutcome>;
  /** Prvá správa pre klienta: viditeľná veta a skryté pokyny so skillom /novy-spis aj bez neho. */
  prompt: (name: string) => ClientChatPrompt;
  done: (result: OnboardingApplyResult | undefined, landing: string) => Promise<void> | void;
  show: (view: ClientChatView) => void;
}) {
  const begin = async (queue: BatchItem[], result?: OnboardingApplyResult): Promise<void> => {
    const target = chatTarget(queue);
    if (!target) { deps.show({ name: "chatUnavailable", reason: "failed", queue, result }); return; }
    const registered = target.result ?? result;
    await deps.register(registered);
    const request: ClientChatRequest = { workspaceId: target.result?.workspace?.id, directory: reorganizeTarget(target), prompt: deps.prompt(target.name) };
    const outcome = await deps.openChat(request).catch((reason: unknown): ClientChatOutcome => { console.warn("[lawoss] client chat after adding a folder", reason); return { unavailable: "failed" }; });
    if ("route" in outcome) await deps.done(registered, outcome.route);
    else deps.show({ name: "chatUnavailable", reason: outcome.unavailable, queue, result: registered });
  };
  return { begin };
}

/**
 * „Začať nanovo“: výber priečinka, pri zdieľanom alebo cloudovom disku najprv upozornenie
 * (Pokračovať / Zrušiť), až potom zápis (review 6d). `null` = advokát nič nevybral alebo zrušil.
 */
export async function freshFolderFlow<R>(deps: { pick: () => Promise<string | null>; confirm: (kind: "shared" | "cloud") => Promise<boolean>; start: (parent: string) => Promise<R> }): Promise<R | null> {
  const parent = await deps.pick();
  if (!parent) return null;
  const kind = cloudFolderKind(parent);
  if (kind && !(await deps.confirm(kind))) return null;
  return deps.start(parent);
}

/** Zdieľané disky Google Drive v jazykoch rozhrania Disku (SK, CS, EN, DE) a knižnice SharePointu z OneDrive na macOS. */
const SHARED_DRIVE = /(?:^|[\\/])(?:Shared drives|Zdieľané disky|Sdílené disky|Geteilte Ablagen|OneDrive-SharedLibraries-[^\\/]+)(?:[\\/]|$)/i;
/** Synchronizované priečinky: macOS File Provider (`~/Library/CloudStorage`), OneDrive, Dropbox, Disk Google, iCloud. */
const CLOUD_FOLDER = /[\\/]Library[\\/]CloudStorage[\\/]|[\\/]Mobile Documents[\\/]com~apple~CloudDocs(?:[\\/]|$)|(?:^|[\\/])(?:OneDrive(?: - [^\\/]+|-[^\\/]+)?|Dropbox(?: \([^\\/]+\))?|Google Drive|My Drive|Môj disk|Můj disk|Meine Ablage|iCloud Drive)(?:[\\/]|$)/i;

/**
 * Priečinok, do ktorého sa zapisuje, je na zdieľanom disku (vidia ho kolegovia) alebo v cloude
 * (zapísané súbory sa synchronizujú). MČ 19. 10. 2026: upozorniť pred zápisom, neblokovať.
 */
export function cloudFolderKind(path: string): "shared" | "cloud" | null {
  if (SHARED_DRIVE.test(path)) return "shared";
  return CLOUD_FOLDER.test(path) ? "cloud" : null;
}

export function firstWorkspaceResult(items: readonly BatchItem[]): OnboardingApplyResult | undefined {
  return items.find(item => item.status === "done" && item.result?.workspace)?.result;
}

/** Všetci úspešní klienti dávky s pracovným priečinkom, v poradí dávky (spec: každý je samostatný pracovný priečinok). */
export function workspaceResults(items: readonly BatchItem[]): OnboardingApplyResult[] {
  return items.flatMap(item => item.status === "done" && item.result?.workspace ? [item.result] : []);
}

/** Cieľ usporiadania: zaregistrovaný pracovný priečinok, inak koreň klienta, inak pôvodná cesta. */
export function reorganizeTarget(item: BatchItem): string {
  return item.result?.workspace?.path ?? item.result?.clientRoot ?? item.root;
}

