/** @jsxImportSource react */
import { MatterDataBoxPanel } from "../../domains/integrations/matter-data-box-panel";
import { MatterTitleEditor } from "../matter-title-editor";
import { MatterSlovenskoSk } from "../../domains/integrations/matter-slovensko-sk"; // LAWOSS #722
import { writeMatterTitle } from "../matter-title";
import { saveCaseStage, type StageValues } from "../matter-status";
import { DiagnosticMessage } from "../../i18n/diagnostic-message";
import { revalidateScopeTarget } from "../../okf/scope-target";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { missingScopeLevels, scopeLevels, type MatterOverview } from "../../../../../../lawoss/okf/read";
import { buildCockpit, recordDocuments, type Cockpit, type CockpitDeadline, type CockpitFact } from "../../../../../../lawoss/okf/cockpit";
import { OkfPage, type OkfPageMeta } from "../../domains/okf-page";
import { deadlineAnchor, hotDeadlineCount, LiveStamp, useHotTitle, useMinuteTick } from "../live";
import { litePageProps } from "../state-text";
import { openMatterSession } from "../../okf/matter-session";
import { DISPLAY_CARD, canActOnSource, localMatter, formatDay, today, useOkfConnection, type OkfReadResult, type OkfScope } from "../../okf/read-model";
import { deadlineKey, deadlineText, inHorizon, taskDueView, urgencyOf } from "../../okf/view-rules";
import { freeTextPrompt, quickActionPrompt } from "../quick-actions";
import { POSTPROCESS_RESOURCE_NAME, postprocessSource, VYSTUP_SKILL_NAME, vystupSkillBody } from "../../okf/skill-bundle";
import { clientOf } from "../today-model";
import { LITE_CLIENTS_PATH } from "../links";
import { MissingMatterView, missingMatter } from "../missing-matter";
import { openMatterConversation, type MatterConversation } from "../matter-conversations";
import { isTreeFailure, useMatterConversations } from "../client-tree-data";
import { saveDocumentsToMatter } from "../matter-intake";
import { AI_SETTINGS_PATH, useMatterModelGap, type MatterModelGap } from "../matter-model";
import { buildMatterViews, type MatterViews, type ViewFamily } from "../../../../../../lawoss/okf/views";
import { MatterViewsPanel, tagText, type SourceAccess, type ViewsEdit } from "../matter-views";
import { openScopeFile } from "../source-open";
import { CaseContentsPanel } from "../case-contents";
import { loadCaseCard, locateCaseFile, saveCaseViewTags } from "../case-files";
import { usePageNavigation } from "../../shell/use-page-navigation";
import { workspaceViewRoute } from "@/react-app/shell/workspace-routes";
import { buildTimeline, counterparty, headerKind } from "../matter-dashboard-model";
import { MatterAxis, MatterChats, MatterColumns, MatterDock, MatterTiles, TimelineList, factSourceLabel, openableFactSource, type DashboardActionId, type SaveStage } from "../matter-dashboard";
import { liteText } from "./today-page";
import "./lite.css";
import "./okf-glass.css";
import "./matter.css";
import "./today.css";
import "./matter-dashboard.css";

export { buildTimeline } from "../matter-dashboard-model";

/** Text podľa toho, čo rýchlym akciám chýba (kľúče `lawoss.lite.*`). */
const MODEL_GAP_TEXT: Record<MatterModelGap, string> = {
  "no-model": "model_gap_no_model",
  "pick-model": "model_gap_pick_model",
  unavailable: "model_gap_unavailable",
};

type ActionId = DashboardActionId;
/** Z cockpitu stačí to, co lite ukazuje; zbytek zůstává v pro. */
export type LiteCockpit = Pick<Cockpit, "deadlines" | "tasks" | "attention" | "facts" | "parties"> & Partial<Pick<Cockpit, "events" | "client">>;

export function LiteMatterPage() {
  const locale = useLocale();
  // Bez nadpisu stránky: hlavním nadpisem je název věci (LiteMatterView), ne „Klienti a věci“.
  const [params] = useSearchParams();
  const navigate = usePageNavigation();
  // Kľúč podľa veci: pri prechode na inú vec sa vynulujú aj stavy akcií, potvrdenia a chyby.
  return <OkfPage {...litePageProps(locale)}>{(data, meta, scope) => <LiteMatterBody key={params.get("vec") ?? ""} data={data} meta={meta} scope={scope} navigate={navigate} />}</OkfPage>;
}

/** Jen přesná shoda `?vec=`; na rozdíl od `selectMatter` nikdy nespadne na první věc (akce by běžely nad jinou). */
export function matterFromParams(matters: readonly MatterOverview[], params: URLSearchParams): MatterOverview | null {
  const path = params.get("vec");
  return path === null ? null : matters.find((m) => m.path === path) ?? null;
}

/** Export pre testy správania (#495). */
export function LiteMatterBody({ data, meta, scope, navigate }: { data: OkfReadResult; meta: OkfPageMeta; scope: OkfScope | null; navigate: (to: string) => void }) {
  const locale = useLocale();
  const [params] = useSearchParams();
  const { connection } = useOkfConnection();
  const running = useRef(false);
  const [busy, setBusy] = useState<ActionId | "ask" | "setup" | null>(null);
  const [error, setError] = useState<unknown>(null);
  // „+ Nový rozhovor“ v bočnom strome zlyhal a priviedol sem: povedať to (pod tým aj medzera v modeli, ak je).
  const location = useLocation();
  useEffect(() => { if (isTreeFailure(location.state)) setError("tree"); }, [location.key, location.state]);
  const [saved, setSaved] = useState<string | null>(null);
  const queries = useQueryClient();
  const matter = matterFromParams(data.matters, params);
  // Vec v priečinku svojho klienta: v praxi „každý klient zvlášť“ nikdy nad inou vecou ani nad celou praxou (N1).
  const local = matter && scope ? localMatter(scope, matter, data.matters) : null;
  const target = !matter ? null : local;
  useMinuteTick(); // o polnoci sa posunie „dnes" aj odpočet
  useHotTitle(hotDeadlineCount(data, today()));
  // Všetky rozhovory veci z toho istého výpisu priečinka ako bočný strom („Zobraziť všetky“ vedie sem).
  const conversations = useMatterConversations(connection, scope, data, matter);
  // Bez modelu sa rýchla akcia ani nespustí; detail to povie vopred a ukáže cestu k pripojeniu.
  const modelGap = useMatterModelGap(connection);
  // Chybějící nebo neznámá cesta (smazaná nebo přejmenovaná věc): nikdy jiná věc. #495: karta povie, že sa priečinok
  // prípadu nenašiel, a ponúkne prípad s rovnakým číslom a prípady klienta.
  if (!matter) {
    const path = params.get("vec");
    return path ? <MissingMatterView notice={missingMatter(path, data.matters, data.clients)} locale={locale} />
      : <p className="lw-empty"><Link to={LITE_CLIENTS_PATH}>{t("lawoss.lite.clients_title", locale)}</Link></p>;
  }
  const cockpit = buildCockpit(data, matter.path, today());
  const input = data.inputs.find((entry) => entry.path === matter.path);

  // Rýchla akcia alebo vlastná veta z poľa chatu: tie isté kontroly a ten istý nový chat prípadu s pripravenou správou.
  async function onAction(id: ActionId | "ask" | "setup", request = "") {
    if (running.current || !matter || !target || meta.failed || !canActOnSource(data, target.workspace.id) || modelGap) return;
    const identity = { title: matter.title, matterRef: matter.matterRef, path: target.selected.path };
    const prompt = id === "ask" ? freeTextPrompt(request, identity, locale) : quickActionPrompt(id, identity, locale);
    if (!prompt) return;
    running.current = true; setBusy(id); setError(null);
    try {
      if (!connection) throw new Error(t("lawoss.integrations.error.registration_denied", locale));
      // Jen připraví koncept v nové konverzaci nad věcí; nic se neodesílá.
      // Shared client and office access remains controlled by native Permissions.
      const current = await revalidateScopeTarget(scope,connection,target.workspace.id);
      const route = await openMatterSession(current.connection, current.workspace, target.selected, target.discovered, prompt, id === "document" ? installVystupSkill : undefined);
      navigate(route);
    } catch (failure) {
      // Surová hláška může obsahovat interní pojmy; advokát vidí obecný text, diagnostika jde do konzole.
      console.warn("LAWOSS-lite: quick action failed", failure);
      setError(failure);
    } finally { running.current = false; setBusy(null); }
  }

  async function onContinue(conversation: MatterConversation) {
    if (running.current || !connection || !target || meta.failed || !canActOnSource(data, target.workspace.id)) return;
    running.current = true; setError(null);
    try {
      const current = await revalidateScopeTarget(scope,connection,target.workspace.id);
      const route = await openMatterConversation(current.connection, conversation);
      navigate(route);
    } catch (failure) {
      console.warn("LAWOSS-lite: continue conversation failed", failure);
      setError(failure);
    } finally { running.current = false; }
  }

  async function onFiles(files: File[]) {
    const office = target?.workspace;
    if (running.current || !target || meta.failed || !canActOnSource(data, target.workspace.id) || files.length === 0) return;
    running.current = true; setBusy("add_document"); setError(null); setSaved(null);
    try {
      if (!connection?.client || !office) throw new Error(t("lawoss.integrations.error.registration_denied", locale));
      const current = await revalidateScopeTarget(scope,connection,office.id);
      const result = await saveDocumentsToMatter(current.connection.client, current.workspace.id, target.selected, files);
      setSaved(result.map((r) => `${r.name} (${r.id})`).join(", "));
      // Dnes a „K zařazení“ mají nový vstup ukázat hned.
      void queries.invalidateQueries({ queryKey: ["okf-overview"] });
    } catch (failure) {
      console.warn("LAWOSS-lite: document intake failed", failure);
      setError(failure);
    } finally { running.current = false; setBusy(null); }
  }

  // Oprava typu prehľadu: jediný riadok `tags:` karty prípadu z textu, ktorý ukázal náhľad, cez natívny zápis s kontrolou obsahu.
  const sourceReady = Boolean(!meta.failed && target && canActOnSource(data, target.workspace.id));
  const ownerId = target?.workspace.id;
  async function rename(title: string, original: string) {
    if (!connection || !target || !sourceReady || !matter || running.current) throw new Error("scope_changed");
    running.current = true;
    try {
      const current = await revalidateScopeTarget(scope, connection, target.workspace.id);
      const selected = current.read.matters.find(item => item.path === target.selected.path);
      const path = matter.cardPath ?? [matter.path, DISPLAY_CARD].filter(Boolean).join("/");
      const card = locateCaseFile(scope, path, current.workspace.id);
      if (!selected || !card || selected.title !== original || selected.cardPath !== target.selected.cardPath) throw new Error("case_changed");
      await writeMatterTitle(current.connection.client, current.workspace.id, card.path, selected, title);
      await queries.invalidateQueries({ queryKey: ["okf-overview"] });
    } finally { running.current = false; }
  }

  // Fáza a ďalší krok z dlaždice: len dva ručné riadky `_STATUS.md` prípadu, s kontrolou, že súbor ukazuje to, čo advokát videl.
  async function saveStage(values: StageValues, original: StageValues) {
    if (!connection || !target || !sourceReady || !matter || running.current) throw new Error("scope_changed");
    running.current = true;
    try {
      const current = await revalidateScopeTarget(scope, connection, target.workspace.id);
      const fresh = current.read.inputs.find(item => item.path === target.selected.path);
      const status = locateCaseFile(scope, [matter.path, "_STATUS.md"].filter(Boolean).join("/"), current.workspace.id);
      if (!fresh || !status) throw new Error("case_changed");
      await saveCaseStage(current.connection.client, current.workspace.id, status.path, { input: fresh, problems: current.read.problems }, values, original, today());
      await queries.invalidateQueries({ queryKey: ["okf-overview"] });
    } finally { running.current = false; }
  }

  async function onSaveViews(before: string, families: ViewFamily[] | null) {
    if (running.current || !matter?.cardPath || !ownerId || !connection || !sourceReady) throw new Error("source_not_ready");
    running.current = true;
    try {
      await saveCaseViewTags({ scope, workspaceId: ownerId, cardPath: matter.cardPath, before, families, revalidate: () => revalidateScopeTarget(scope, connection, ownerId) });
      void queries.invalidateQueries({ queryKey: ["okf-overview"] });
    } catch (failure) {
      console.warn("LAWOSS-lite: overview type save failed", failure);
      throw failure;
    } finally { running.current = false; }
  }
  const views = input ? buildMatterViews(input, today()) : undefined;
  // Zdroj sa otvorí len v priečinku klienta prípadu; kancelária a iní klienti ostanú len textom.
  const access: SourceAccess | undefined = ownerId ? { canOpen: (file) => locateCaseFile(scope, file, ownerId) !== null, open: (file, page) => { openScopeFile(scope, file, ownerId, navigate, page); } } : undefined;
  // Obsah spisu číta miestny server z priečinka klienta; cesty dokumentov zo záznamov prevedie do toho istého priečinka.
  const contents = connection?.client && target && ownerId && (target.workspace.workspaceType ?? "local") === "local" ? <CaseContentsPanel key={target.workspace.path} client={connection.client}
    workspaceId={ownerId} root={target.workspace.path} folder={target.selected.path} revision={saved} locale={locale}
    records={input ? recordDocuments(input).flatMap((record) => { const at = locateCaseFile(scope, record.document, ownerId); return at ? [{ ...record, document: at.path }] : []; }) : []}
    onOpen={(path, page) => { if (scope) openScopeFile(scope, [scope.members.find((member) => member.workspace.id === ownerId)?.prefix, path].filter(Boolean).join("/"), ownerId, navigate, page); }} /> : null;
  const viewsEdit: ViewsEdit | undefined = matter.cardPath && ownerId && connection?.client ? {
    cardFile: matter.cardPath, disabled: !sourceReady,
    load: () => connection.client ? loadCaseCard(scope, ownerId, matter.cardPath ?? "", connection.client) : Promise.reject(new Error("source_not_ready")),
    save: onSaveViews,
  } : undefined;

  // Kľúč podľa veci: pri prechode na inú vec sa záložka, zvýraznenie aj potvrdenia vynulujú.
  return <LiteMatterView key={matter.path} matter={matter} cockpit={cockpit} busy={busy} error={error} onAction={(id) => void onAction(id)} onAsk={(request) => void onAction("ask", request)} onSetup={() => void onAction("setup")}
    dataBoxAction={sourceReady && connection && scope && target ? <MatterDataBoxPanel connection={connection} scope={scope} target={target} /> : null}
    documentsHref={ownerId ? workspaceViewRoute(ownerId, "files") : undefined}
    slovenskoSkAction={sourceReady && connection && scope && target ? <MatterSlovenskoSk connection={connection} scope={scope} target={target} /> : null}
    conversations={conversations.items} conversationsComplete={conversations.status !== "ready" || conversations.complete}
    conversationsError={conversations.status === "error" ? conversations.retry ?? (() => {}) : undefined} onContinue={(c) => void onContinue(c)}
    onFiles={(files) => void onFiles(files)} saved={saved} modelGap={modelGap} sourceReady={sourceReady}
    onRename={sourceReady ? rename : undefined} onSaveStage={sourceReady ? saveStage : undefined} contents={contents} views={views} access={access} viewsEdit={viewsEdit} readState={meta.failed || (target && !canActOnSource(data, target.workspace.id)) ? "failed" : "fresh"}
    scopePaths={input?.scopePaths}
    existingMemorySources={input?.existingMemorySources}
    truths={Object.fromEntries((input?.records ?? []).map((record) => [record.id, record.truth]))}
    client={clientCrumb(matter, input)}
    meta={meta} focusDeadline={params.get("lehota")} />;
}

export function LiteMatterView({ matter, cockpit, busy, error, onAction, onAsk, onSetup, conversations = [], conversationsComplete = true, conversationsError, onContinue, onFiles, saved = null, modelGap = null, sourceReady = true, scopePaths = [], existingMemorySources = [], truths = {}, client, meta, focusDeadline = null, views, access, onRename, onSaveStage, viewsEdit, readState = "fresh", documentsHref, slovenskoSkAction, dataBoxAction, contents }: {
  /** Obsah spisu podľa dátumu listiny; len pri miestnom priečinku klienta. */
  contents?: ReactNode;
  /** LAWOSS #722: schránka slovensko.sk pri spise. */
  slovenskoSkAction?: ReactNode;
  dataBoxAction?: ReactNode;
  matter: MatterOverview;
  /** Prehľad podľa oblasti a typu práce (`buildMatterViews`); bez neho záložka ostane pri pevných sekciách. */
  views?: MatterViews;
  /** Otvorenie zdrojového súboru položky, len v priečinku klienta prípadu. */
  access?: SourceAccess;
  /** `failed`: zdroj klienta nie je čerstvo prečítaný — prehľad hovorí „nenačítané“, nie „neevidované“. */
  readState?: "fresh" | "failed";
  /** Oprava rozpoznaného typu zápisom do karty prípadu. */
  viewsEdit?: ViewsEdit;
  onRename?: (title: string, original: string) => Promise<void>;
  /** Zápis fázy a ďalšieho kroku do `_STATUS.md` z dlaždice „Kde prípad stojí“; bez neho sa úprava neponúkne. */
  onSaveStage?: SaveStage;
  scopePaths?: readonly string[];
  existingMemorySources?: readonly string[];
  cockpit: LiteCockpit | null;
  busy: ActionId | "ask" | "setup" | null;
  /** Prázdny spis: asistent prejde dokumenty a navrhne záznamy (rýchla akcia `setup`). */
  onSetup?: () => void;
  error: unknown;
  onAction: (id: ActionId) => void;
  /** Vlastná veta z poľa chatu: nový chat prípadu s pripravenou správou (rovnako ako rýchla akcia). */
  onAsk?: (request: string) => void;
  /** `false`: zdroj veci nie je čerstvo prečítaný alebo prax sa zmenila (#168); akcie sú vypnuté. */
  sourceReady?: boolean;
  /** Všetky rozhovory veci, najnovší prvý. */
  conversations?: readonly MatterConversation[];
  /** `false`: výpis narazil na limit, staršie rozhovory môžu chýbať. */
  conversationsComplete?: boolean;
  /** Výpis zlyhal: hláška a „Skúsiť znova“ namiesto prázdnej sekcie. */
  conversationsError?: () => void;
  onContinue?: (conversation: MatterConversation) => void;
  /** Přetažené nebo vybrané soubory - uloží se do věci jako vstupy k zařazení. */
  onFiles?: (files: File[]) => void;
  /** Co se právě uložilo (pro potvrzení advokátovi). */
  saved?: string | null;
  /** Čo rýchlym akciám chýba (model); vtedy sú vypnuté okrem pridania dokumentu. */
  modelGap?: MatterModelGap | null;
  /** Pravda záznamu podle ID: v „Čo vieme" ukáže, čo záznam tvrdí, nie len jeho názov. */
  truths?: Readonly<Record<string, string>>;
  /** Meno klienta, ak ho cesta alebo pamäť pozná. */
  client?: string;
  /** Kedy sa pamäť overila a zmenila (indikátor živosti). */
  meta?: OkfPageMeta;
  /** `záznam@dátum` z odkazu na lehotu: posunie sa na ňu a krátko ju zvýrazní. */
  focusDeadline?: string | null;
  /** Dokumenty klienta prípadu (natívne Súbory) pre stĺpec „Strany“. */
  documentsHref?: string;
}) {
  const locale = useLocale();
  const text = liteText(locale);
  const [tab, setTab] = useState<"overview" | "known">("overview");
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const now = today();
  const all: CockpitDeadline[] = cockpit ? [...cockpit.deadlines.confirmed, ...cockpit.deadlines.candidates] : [];
  // Stejný výřez jako Dnes (view-rules): po lhůtě + horizont; neplatné datum vždy (k ověření).
  const deadlines = all.filter((d) => inHorizon(d.date, now, d.invalid))
    .sort((a, b) => Number(Boolean(b.invalid)) - Number(Boolean(a.invalid)) || a.date.localeCompare(b.date));
  // Lhůty a úkoly mají vlastní sekce; z pozornosti zbývají jen záznamy, které čekají na advokáta.
  const attention = cockpit?.attention.filter((row) => row.kind !== "lehota" && row.kind !== "úloha") ?? [];
  const groups = groupFacts(cockpit?.facts ?? [], locale);
  const timeline = buildTimeline(cockpit?.events ?? [], all, now);
  const tabs = [["overview", "tab_overview"], ["known", "tab_known"]] as const;
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  const focused = focusDeadline ? deadlineAnchor(...splitFocus(focusDeadline)) : null;
  const [highlight, setHighlight] = useState<string | null>(null);
  const registerRef = useRef<HTMLDetailsElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const highlightTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(highlightTimer.current), []);
  // Jedna cesta do evidencie pre odkaz na lehotu (`?lehota=`), dlaždicu aj riadky prehľadu: prehľad, otvorený register,
  // posun na riadok a krátke zvýraznenie. Bez kotvy (pracovný termín, „+N“) len posun na evidenciu.
  const showInRegister = (anchor?: string | null): number => {
    setTab("overview");
    if (registerRef.current) registerRef.current.open = true;
    return window.requestAnimationFrame(() => {
      const row = anchor ? document.getElementById(anchor) : null;
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
      (row ?? registerRef.current ?? gridRef.current)?.scrollIntoView({ block: row ? "center" : "start", behavior: motion });
      if (!row || !anchor) return;
      setHighlight(anchor);
      window.clearTimeout(highlightTimer.current);
      highlightTimer.current = window.setTimeout(() => setHighlight(null), 2200);
    });
  };
  useEffect(() => {
    if (!focused) return;
    const frame = showInRegister(focused);
    return () => window.cancelAnimationFrame(frame);
    // `showInRegister` číta len refy a stabilné settery.
  }, [focused]);
  const copyRef = () => {
    const ref = matter.matterRef;
    if (!ref) return;
    const done = (state: "ok" | "failed") => {
      setCopied(state);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 1800);
    };
    // Schránka nemusí byť dostupná (oprávnenie, nezabezpečený kontext): advokát sa to dozvie, nič nespadne.
    if (!navigator.clipboard?.writeText) { done("failed"); return; }
    navigator.clipboard.writeText(ref).then(() => done("ok"), () => done("failed"));
  };
  const onTabKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const ids = tabs.map(([id]) => id);
    const index = ids.indexOf(tab);
    const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + ids.length) % ids.length;
    setTab(ids[next]!);
    document.getElementById(`lite-tab-${ids[next]}`)?.focus();
  };
  const showKnown = () => {
    setTab("known");
    window.requestAnimationFrame(() => document.getElementById("lite-tab-known")?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  };
  // Kotvu (id) dostane len prvý výskyt lehoty; dve rovnaké lehoty v jeden deň nesmú mať rovnaké id.
  const anchored = new Set<string>();
  const anchorFor = (d: CockpitDeadline): string | undefined => {
    const anchor = deadlineAnchor(d.recordId, d.date);
    if (anchored.has(anchor)) return undefined;
    anchored.add(anchor);
    return anchor;
  };
  const recentPast = timeline.findIndex((entry) => entry.kind === "today");
  const visibleTimeline = recentPast < 0 ? timeline : timeline.slice(0, recentPast + 1 + TIMELINE_PAST_LIMIT);
  const olderTimeline = recentPast < 0 ? [] : timeline.slice(recentPast + 1 + TIMELINE_PAST_LIMIT);
  const kind = headerKind(views, matter);
  const against = counterparty(cockpit?.parties ?? []);
  // „proti“ len pri konaní, rovnako ako karta v Prehľade klienta: rozhoduje pohľad konania; kým pohľady nie sú načítané, evidovaný súd.
  const dispute = views ? views.blocks.some((block) => block.family === "procedural") : Boolean(matter.court);

  return (
    <div className="lw-matter lw-pripad" data-lawoss-lite="matter" data-dragging={dragging || undefined}
      onDragOver={(event) => { if (onFiles && event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={(event) => {
        const next = event.relatedTarget;
        if (event.currentTarget === event.target || !(next instanceof Node && event.currentTarget.contains(next))) setDragging(false);
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!onFiles || !event.dataTransfer.files.length) return;
        event.preventDefault();
        onFiles([...event.dataTransfer.files]);
      }}>
      <header className="lw-pripad-head" style={reveal(0)}>
        <p className="lw-matter-topline"><Link className="lw-matter-crumb" to={LITE_CLIENTS_PATH}>{client ?? text("clients_title")}</Link>{meta ? <LiveStamp meta={meta} locale={locale} /> : null}</p>
        <MatterTitleEditor title={matter.title} onRename={onRename} />
        {/* Jeden riadok štítkov: druh, spisová značka (kopírovanie), súd a jednoznačná protistrana. */}
        <p className="lw-pripad-pills">
          {kind ? <span className="lw-dnes-pill" data-lawoss-matter-kind="">{tagText(`kind:${kind}`, locale) ?? kind}</span> : null}
          {matter.matterRef ? <button type="button" className="lw-dnes-pill lw-matter-ref lw-matter-copy" onClick={copyRef} title={text("copy_ref")} aria-label={`${text("copy_ref")}: ${matter.matterRef}`} data-copied={copied ?? undefined}>
            {matter.matterRef}<span className="lw-matter-copy-state" aria-live="polite">{copied === "ok" ? text("copied") : copied === "failed" ? text("copy_failed") : ""}</span>
          </button> : null}
          {matter.court ? <span className="lw-dnes-pill">{matter.court}</span> : null}
          {against ? <span className="lw-dnes-pill" data-lawoss-matter-against="">{text(dispute ? "pripad_against" : "card_other_party", { name: against })}</span> : null}
        </p>
        {slovenskoSkAction}
        {dataBoxAction}
      </header>

      {/* Stavy ostávajú viditeľné aj v úzkej karte vedľa chatu, kde sa pole chatu neukazuje. */}
      {saved ? <div className="lw-status ok" role="status">{text("intake_saved", { names: saved })}</div> : null}
      {modelGap ? (
        <div className="lw-status warn lw-matter-model-gap" role="status" data-lawoss-lite="model-gap" data-gap={modelGap}>
          <span>{text(MODEL_GAP_TEXT[modelGap])}</span>
          <Link to={AI_SETTINGS_PATH}>{text("model_gap_open")}</Link>
        </div>
      ) : null}
      {onSetup && !modelGap && sourceReady && cockpit && cockpit.facts.length === 0 && cockpit.parties.length === 0 && cockpit.tasks.length === 0 ? (
        <div className="lw-matter-setup" data-lawoss-matter-setup="">
          <div><b>{text("setup_title")}</b><p>{text("setup_body")}</p></div>
          <button type="button" className="lw-matter-setup-go" disabled={busy !== null} onClick={onSetup}>{text("setup_action")}</button>
        </div>
      ) : null}
      {error ? <div className="lw-status err" role="alert"><DiagnosticMessage value={error} fallback={text("action_error_generic")} /></div> : null}
      {conversationsError ? <div className="lw-status warn" role="status" data-lawoss-lite="conversations-error">
        <span>{text("tree_load_error")}</span> <button type="button" className="lw-matter-action" onClick={conversationsError}>{text("state_retry")}</button>
      </div> : null}
      {onFiles ? <input ref={fileInput} type="file" multiple hidden data-lawoss-lite="intake-input"
        onChange={(event) => { const files = [...(event.target.files ?? [])]; event.target.value = ""; onFiles(files); }} /> : null}

      <MatterTiles matter={matter} cockpit={cockpit} views={views} readState={readState} todayIso={now} locale={locale} text={text} onReveal={showInRegister} onSaveStage={onSaveStage} />
      <MatterAxis timeline={timeline} eventCount={cockpit?.events?.length ?? 0} locale={locale} text={text} />
      <MatterColumns matter={matter} cockpit={cockpit} views={views} readState={readState} todayIso={now} locale={locale} text={text} onReveal={showInRegister} onKnown={showKnown} documentsHref={documentsHref} access={access} />
      {contents}
      <MatterChats conversations={conversations} complete={conversationsComplete} disabled={!sourceReady || busy !== null} onContinue={onContinue} locale={locale} text={text} />

      <div className="lw-matter-tabs" role="tablist" style={reveal(3)} onKeyDown={onTabKey}>
        {tabs.map(([id, key]) => (
          <button key={id} id={`lite-tab-${id}`} type="button" role="tab" className="lw-matter-tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} aria-controls={`lite-panel-${id}`} onClick={() => setTab(id)}>
            {text(key)}{id === "known" && groups.length > 0 ? <span className="lw-matter-count">{groups.reduce((sum, g) => sum + g.facts.length, 0)}</span> : null}
          </button>
        ))}
      </div>

      <div id="lite-panel-overview" role="tabpanel" aria-labelledby="lite-tab-overview" hidden={tab !== "overview"}>
        {views ? <MatterViewsPanel views={views} locale={locale} access={access} edit={viewsEdit} readState={readState} stripOmit={STRIP_IN_TILES} /> : null}
        {/* S prehľadom podľa typu je pôvodný register (časová os, lehoty, úlohy, strany) podrobnosťou na vyžiadanie. */}
        <RegisterWrap collapsed={Boolean(views)} open={Boolean(focused)} label={text("ov_register")} detailsRef={registerRef}>
        <div className="lw-matter-grid" ref={gridRef}>
          <section className="lw-matter-panel lw-matter-timeline" style={reveal(4)}>
            <h2 className="lw-matter-section">{text("matter_timeline")}</h2>
            {timeline.length === 0 ? <p className="lw-matter-empty">{text("matter_timeline_empty")}</p> : <>
              <TimelineList entries={visibleTimeline} locale={locale} text={text} />
              {olderTimeline.length > 0 ? <details className="lw-matter-older">
                <summary>{text("timeline_more", { count: olderTimeline.length })}</summary>
                <TimelineList entries={olderTimeline} locale={locale} text={text} />
              </details> : null}
            </>}
          </section>

          <div className="lw-matter-side">
            <section className="lw-matter-panel" style={reveal(5)}>
              <h2 className="lw-matter-section">{text("deadlines_title")}</h2>
              {deadlines.length === 0 ? readState === "failed"
                ? <p className="lw-matter-empty" data-lawoss-deadlines="not_loaded">{text("deadlines_not_loaded")}</p>
                : views && !views.deadlinesRecorded
                ? <p className="lw-matter-empty" data-lawoss-deadlines="unrecorded">{text("deadlines_unrecorded")} <small>{text("deadlines_unrecorded_hint")}</small></p>
                : <p className="lw-matter-empty">{text("deadlines_empty")}</p> : <ul className="lw-matter-list">
                {deadlines.map((d, index) => {
                  const anchor = anchorFor(d);
                  return (
                  <li key={deadlineKey(d, index)} id={anchor} className="lw-matter-item" data-urgency={urgencyOf(d.date, now, d.invalid)} data-highlight={(anchor && highlight === anchor) || undefined}>
                    <span className="lw-matter-cal" aria-hidden><span>{d.invalid ? "?" : weekdayShort(d.date, locale)}</span><strong>{d.invalid ? "!" : dayOfMonth(d.date)}</strong></span>
                    <span className="lw-matter-item-main">
                      <span className="lw-matter-item-title">{deadlineText(d)}</span>
                      <small>{[d.invalid ? d.date : formatDay(d.date, locale), d.source].filter(Boolean).join(" · ")}</small>
                    </span>
                    {d.invalid ? <span className="lw-matter-flag">{text("due_invalid")}</span> : d.overdue ? <span className="lw-matter-flag">{text("overdue")}</span> : !d.confirmed ? <span className="lw-matter-flag">{text("verify")}</span> : null}
                  </li>
                  );
                })}
              </ul>}
            </section>

            <section className="lw-matter-panel" style={reveal(6)}>
              <h2 className="lw-matter-section">{text("tasks_title")}</h2>
              {(cockpit?.tasks.length ?? 0) === 0 ? <p className="lw-matter-empty">{text("tasks_empty")}</p> : <ul className="lw-matter-list">
                {cockpit?.tasks.map((task) => { const due = taskDueView(task.due, now, locale); return (
                  <li key={`${task.file}/${task.id}`} className="lw-matter-item lw-matter-task" data-urgency={due?.urgency ?? "calm"}>
                    <span className="lw-matter-ring" aria-hidden />
                    <span className="lw-matter-item-main">
                      <span className="lw-matter-item-title">{task.title}</span>
                      {/* Neplatný termín: súbor, v ktorom ho treba opraviť. */}
                      {task.assignee || task.invalid ? <small>{[task.assignee, task.invalid ? task.file : undefined].filter(Boolean).join(" · ")}</small> : null}
                    </span>
                    {due ? <span className="lw-matter-chip" data-invalid={due.flag === "invalid" || undefined}>{due.label}</span> : null}
                    {due?.flag === "invalid" ? <span className="lw-matter-flag">{text("due_invalid")}</span> : due?.flag === "overdue" ? <span className="lw-matter-flag">{text("overdue")}</span> : null}
                  </li>
                ); })}
              </ul>}
            </section>

            {cockpit && cockpit.parties.length > 0 ? (
              <section className="lw-matter-panel" data-lawoss-parties style={reveal(7)}>
                <h2 className="lw-matter-section">{t("lawoss.matters.parties", locale)}</h2>
                <ul className="lw-matter-parties">
                  {cockpit.parties.map((p, i) => (
                    <li key={`${p.file}/${p.recordId}/${i}`}>
                      <span className="lw-matter-avatar" aria-hidden>{initials(p.name)}</span>
                      <span className="lw-matter-item-main">
                        <span className="lw-matter-item-title">{p.name}</span>
                        <small>{[p.role, p.contact].filter(Boolean).join(" · ")}</small>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {attention.length > 0 ? (
              <section className="lw-matter-panel lw-matter-attention" style={reveal(8)}>
                <h2 className="lw-matter-section">{text("matter_waiting")}</h2>
                {attention.map((row) => (
                  <div key={`${row.kind}/${row.id}`} className="lw-matter-item" data-lawoss-scope={row.scope}>
                    <span className="lw-matter-dot" aria-hidden />
                    <span className="lw-matter-item-main"><span className="lw-matter-item-title">{row.title}</span>{row.date ? <small>{formatDay(row.date, locale)}</small> : null}</span>
                    <span className="lw-ref">{row.scope ? text(`scope_${row.scope}`) : null}</span>
                    <span className="lw-matter-flag">{text("verify")}</span>
                  </div>
                ))}
              </section>
            ) : null}
          </div>
        </div>
        </RegisterWrap>
      </div>

      <div id="lite-panel-known" role="tabpanel" aria-labelledby="lite-tab-known" hidden={tab !== "known"}>
        {groups.length === 0 ? <p className="lw-matter-empty">{text("known_empty")}</p> : <div className="lw-matter-known">
          {groups.map((group, index) => (
            <section key={group.kind} className="lw-matter-panel" style={reveal(4 + index)}>
              <h2 className="lw-matter-section">{group.label || text("kind_other")}<span className="lw-matter-count">{group.facts.length}</span></h2>
              <ul className="lw-matter-facts">
                {group.facts.map((fact) => {
                  const openTarget = openableFactSource(fact, access);
                  const metaLine = [fact.date ? formatDay(fact.date.slice(0, 10), locale) : null, factSourceLabel(fact, locale)].filter(Boolean).join(" · ");
                  return (
                    <li key={`${fact.file}/${fact.id}`} className="lw-matter-fact">
                      <span className="lw-matter-fact-head">
                        <span className="lw-matter-item-title">{fact.title}</span>
                        {fact.provenance === "overené" ? <span className="lw-matter-ok" aria-hidden>✓</span> : <span className="lw-matter-flag">{text("verify")}</span>}
                      </span>
                      {truths[fact.id] ? <p className="lw-matter-truth">{truths[fact.id]}</p> : null}
                      {openTarget ? (
                        <small>
                          <button type="button" className="lw-views-source" data-lawoss-source={openTarget} onClick={() => access?.open(openTarget, openTarget === fact.document ? fact.page : undefined)}>
                            {metaLine || t("lawoss.lite.ov_source_short", locale)}
                          </button>
                        </small>
                      ) : <small>{metaLine}</small>}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>}
      </div>

      {scopePaths.length > 0 ? <details className="lw-matter-scope">
        <summary>{text("memory_scope")}</summary>
        <ul>{scopeLevels(scopePaths).map(({ path, level }) => <li className="break-all" key={path} data-lawoss-scope={level}><b>{text(`scope_${level}`)}</b> {path || "."}</li>)}
          {missingScopeLevels(scopePaths).map((level) => <li key={level} data-lawoss-scope-missing={level}><b>{text(`scope_${level}`)}:</b> {text(`scope_${level}_missing`)}</li>)}</ul>
      </details> : null}
      {existingMemorySources.length > 0 ? <details className="lw-matter-scope lw-matter-note" role="note">
        <summary>{text("additional_memory")} <span className="lw-matter-count">{existingMemorySources.length}</span></summary>
        <p>{text("additional_memory_note")}</p>
        <ul>{existingMemorySources.map((path) => <li className="break-all" key={path}>{path}</li>)}</ul>
        <Link className="underline" to="/settings/extensions">{text("memory_integrations")}</Link>
      </details> : null}

      <MatterDock text={text} locale={locale} busy={busy} sourceReady={sourceReady} modelGap={modelGap} onAction={onAction} onAsk={onAsk}
        onAddDocument={onFiles ? () => fileInput.current?.click() : undefined} hint={onFiles ? text(dragging ? "intake_drop" : "intake_hint") : undefined} />
    </div>
  );
}

/** Fáza a ďalší krok sú v dlaždici „Kde vec stojí“; lišta prehľadu ich v bežnom režime neopakuje. */
const STRIP_IN_TILES = ["phase", "next_step"] as const;

const TIMELINE_PAST_LIMIT = 8;

/** Pôvodný register pod prehľadom podľa typu: zbalený („Podrobný register“), otvorený pri odkaze na lehotu. */
function RegisterWrap({ collapsed, open, label, detailsRef, children }: { collapsed: boolean; open: boolean; label: string; detailsRef: RefObject<HTMLDetailsElement | null>; children: ReactNode }) {
  return collapsed ? <details ref={detailsRef} className="lw-matter-register" data-lawoss-register="" open={open || undefined}><summary>{label}</summary>{children}</details> : <>{children}</>;
}
const parseDay = (iso: string) => new Date(`${iso}T00:00:00Z`);
/** `záznam@dátum` → [záznam, dátum]; ID záznamu môže obsahovať aj `@`, dátum je za posledným. */
const splitFocus = (value: string): [string, string] => {
  const at = value.lastIndexOf("@");
  return at < 0 ? [value, ""] : [value.slice(0, at), value.slice(at + 1)];
};

const weekdayShort = (iso: string, locale: string) => new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(parseDay(iso)).replace(".", "");
const dayOfMonth = (iso: string) => parseDay(iso).getUTCDate();
const reveal = (index: number): CSSProperties & Record<"--lw-i", number> => ({ "--lw-i": index });
const initials = (name: string) => name.split(/\s+/).filter((part) => /\p{L}/u.test(part[0] ?? "")).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "·";

const FACT_KIND_KEY: Record<string, string> = {
  matter: "lawoss.matters.kind.matter", spis: "lawoss.matters.kind.matter",
  decision: "lawoss.matters.kind.decision", rozhodnutie: "lawoss.matters.kind.decision",
  subject: "lawoss.matters.kind.subject", subjekt: "lawoss.matters.kind.subject",
  question: "lawoss.matters.kind.question", otázka: "lawoss.matters.kind.question",
  screening: "lawoss.matters.kind.screening", preverenie: "lawoss.matters.kind.screening",
  claim: "lawoss.matters.kind.claim", tvrdenie: "lawoss.matters.kind.claim",
  evidence: "lawoss.matters.kind.evidence", dôkaz: "lawoss.matters.kind.evidence",
  task: "lawoss.matters.kind.task", úloha: "lawoss.matters.kind.task",
  rule: "lawoss.matters.kind.rule", pravidlo: "lawoss.matters.kind.rule",
  lesson: "lawoss.matters.kind.lesson", poučenie: "lawoss.matters.kind.lesson",
  authority: "lawoss.matters.kind.authority", prameň: "lawoss.matters.kind.authority",
  deadline: "lawoss.matters.kind.deadline", lehota: "lawoss.matters.kind.deadline",
  finding: "lawoss.matters.kind.finding", nález: "lawoss.matters.kind.finding",
  record: "lawoss.matters.kind.record", záznam: "lawoss.matters.kind.record",
  requirement: "lawoss.lite.ov_type_requirement", požiadavka: "lawoss.lite.ov_type_requirement",
  relation: "lawoss.lite.ov_type_relation", vzťah: "lawoss.lite.ov_type_relation",
  ip_right: "lawoss.lite.ov_type_ip_right",
};

/** Skupiny „Čo vieme" podľa typu záznamu, v poradí prvého výskytu - aj vlastné typy agenta. */
export function groupFacts(facts: readonly CockpitFact[], locale?: Language): { kind: string; label: string; facts: CockpitFact[] }[] {
  const groups = new Map<string, CockpitFact[]>();
  for (const fact of facts) groups.set(fact.kind, [...(groups.get(fact.kind) ?? []), fact]);
  return [...groups].map(([kind, items]) => ({ kind, label: kindTitle(kind, locale) ?? "", facts: items }));
}

/** „hearing_note" → „Hearing note"; známa popiska preložená podľa jazyka s veľkým začiatočným písmenom; prázdny typ = „ostatné". */
function kindTitle(kind: string, locale?: Language): string | undefined {
  const key = locale ? FACT_KIND_KEY[kind.trim().toLowerCase()] : undefined;
  const translated = key && locale ? t(key, locale) : kind;
  const spaced = translated.replace(/[_-]+/g, " ").trim();
  return spaced ? spaced[0]!.toUpperCase() + spaced.slice(1) : undefined;
}



/** Skill vyhotovení dokumentu do složky věci - konverzace nad věcí běží v ní. */
async function installVystupSkill(client: Parameters<NonNullable<Parameters<typeof openMatterSession>[5]>>[0], workspaceId: string): Promise<void> {
  const body = vystupSkillBody();
  await client.upsertSkill(workspaceId, { name: VYSTUP_SKILL_NAME, content: body.content, description: body.description });
  await client.upsertSkillResource(workspaceId, VYSTUP_SKILL_NAME, { name: POSTPROCESS_RESOURCE_NAME, content: postprocessSource() });
}

/** Drobček: meno klienta z tej istej funkcie ako stránka Klienti; vec bez klienta nemá drobček s menom. */
function clientCrumb(matter: MatterOverview, input: Parameters<typeof clientOf>[1]): string | undefined {
  const client = clientOf(matter, input);
  return client.key.startsWith("matter:") ? undefined : client.name;
}
