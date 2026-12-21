/** @jsxImportSource react */
/**
 * Prehľad klienta z OKF na natívnom Domove projektu (slot `extra` v `ProjectHome`, MČ 19. 10. 2026) ako portfólio
 * prípadov (spec 0020, variant C): súhrn (vstupy, najbližší termín, úlohy), prípady ako karty, časová os, lehoty
 * a malý mesiac; prepínač Prehľad / Mesiac. Pod ním pripojené priečinky klienta (`linked-folders-view.tsx`).
 * Projekt, ktorý nie je klient OKF, nedostane nič.
 */
import { ArrowUpRight, CalendarClock, FolderOpen, Inbox, ListChecks } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { SectionHeading } from "@/react-app/design-system/surface";
import { cn } from "@/lib/utils";
import type { MatterOverview, UpcomingDeadline } from "../../../../../lawoss/okf/read";
import { buildMatterViews, deadlineCoverage } from "../../../../../lawoss/okf/views";
import { familyNames } from "./matter-views";
import { canActOnSource, dayClass, formatDay, locateInScope, today } from "../okf/read-model";
import { clientIdentity } from "./client-identity";
import { ClientIdentityView } from "./client-identity-view";
import { deadlineText, urgencyOf } from "../okf/view-rules";
import { clientDeadlines, clientGroupDirectory, overviewFolder, overviewOwners, ownerOfFolder } from "./client-projects";
import { useClientNavData, usePublishedClientNav, type PublishedClientNav } from "./client-nav";
import { clientDeadlinesLink, LITE_INPUTS_PATH, liteDeadlineLink, liteMatterLink } from "./links";
import { otherClientFolders } from "./linked-folders";
import { LinkedFolders } from "./linked-folders-view";
import { appTodayTasks, buildToday, type TodayModel } from "./today-model";
import { appTaskClient, useAppTasks } from "./app-tasks";
import { agendaEvents, type AgendaEvent } from "./agenda-model";
import { CandidatesPanel, ModeSwitch, MonthCalendar, type ViewMode } from "./agenda-views";
import { CARDS_SHOWN, caseCards, caseEvents, cardDetails, cardStatus, clientTerm, inputCounts, type CardStatus, type CardTerm, type InputCounts } from "./client-cards";
import { DeadlineStrip, liteText } from "./pages/today-page";
import { useMinuteTick } from "./live";
import { useUiMode, type UiMode } from "./ui-mode";
import { ClientDashboardView } from "./client-dashboard";
import { CaseProposal, useFolderIntake } from "./client-folder-panel";
import { ClientJourney } from "./client-journey";
import { caseDocuments, clientJourney, folderDocs } from "./folder-map-model";
import { clientInitials } from "./client-cards";
import { MissingFolder } from "../domains/missing-folder";
import { unavailableWorkspaceIds } from "../okf/missing-folder";
import "./pages/okf-glass.css";
import "./pages/client-home.css";

/** Najbližšie lehoty na Domove; ďalšie sú v registri lehôt klienta. */
const DEADLINE_LIMIT = 5;
/** Pruhy úloh podľa prípadov v súhrne. */
const TASK_BARS = 4;

export function ClientOverview({ workspaceId }: { workspaceId: string }) {
  const nav = usePublishedClientNav();
  // Panel zverejní dáta v efekte toho istého vykreslenia: prvé vykreslenie počká, samostatné čítanie len bez panela.
  const [settled, setSettled] = useState(false);
  useEffect(() => { setSettled(true); }, []);
  if (nav) return <ClientOverviewFrom nav={nav} workspaceId={workspaceId} />;
  // Bočný panel už prehľad číta; samostatné okno projektu (bez panela) si ho prečíta samo.
  return settled ? <StandaloneClientOverview workspaceId={workspaceId} /> : null;
}

function StandaloneClientOverview({ workspaceId }: { workspaceId: string }) {
  return <ClientOverviewFrom nav={useClientNavData()} workspaceId={workspaceId} />;
}

/** Prehľad z dát panela (export pre testy správania). */
export function ClientOverviewFrom({ nav, workspaceId, mode }: { nav: PublishedClientNav; workspaceId: string;
  /** Len pre testy: režim bez úložiska (SSR inak vždy Pokročilé). */
  mode?: UiMode }) {
  useMinuteTick();
  const locale = useLocale();
  const { scope, data, model } = nav;
  const todayIso = today();
  // #168: priečinok mimo rozsahu praxe (`excludedWorkspaceIds`) prehľad klienta nedostane.
  const allowed = Boolean(scope && data && model.clients.has(workspaceId) && !nav.excludedWorkspaceIds.includes(workspaceId));
  // #271: server vráti len úlohy tohto klienta, nie prvých 200 celého stroja.
  const { tasks: rawAppTasks, complete: appTasksComplete, loading: appTasksLoading } = useAppTasks(nav.connection, workspaceId);
  // Bežný režim: pasívny prehľad (alfa 14, spec-klient.md); Pokročilé ostáva bez zmeny.
  const uiMode = useUiMode();
  const lite = (mode ?? uiMode) === "lite";
  const derived = useMemo(() => {
    if (!allowed || !scope || !data) return null;
    // Review #246 (P2): prípad zaregistrovaného vnoreného klienta (skrytého v paneli) patrí jemu, nie vonkajšiemu.
    const owners = overviewOwners(model, nav.connection?.workspaces ?? [], scope, nav.groups);
    const own = clientDeadlines(data, scope, (folder) => ownerOfFolder(owners, folder) === workspaceId, todayIso);
    const ownPaths = new Set(own.matters.map((m) => m.path));
    const ownInputs = data.inputs.filter((input) => ownPaths.has(input.path));
    const ownFolder = (relative: string) => {
      const folder = overviewFolder(scope, relative);
      return folder !== null && ownerOfFolder(owners, folder) === workspaceId;
    };
    // Review #246 (P3): klientsky `VSTUPY.md` aj bez prípadov; register, ktorý sa nedal prečítať, nie je „neevidovaný“.
    const ownClients = (data.clients ?? []).filter((client) => ownFolder(client.path));
    const intakeFailed = data.problems.some((problem) => /(?:^|\/)VSTUPY\.md$/.test(problem.path) && ownFolder(problem.path.split("/").slice(0, -1).join("/")));
    // Priečinok klienta chýba (presunutý, odpojený disk): o registri nevieme nič. Iný problém zdroja (napr. zlý
    // záznam pamäte) register nespochybní.
    const folderMissing = data.problems.some((problem) => problem.folderUnavailable !== undefined && ownFolder(problem.path));
    // #264: priečinok iného klienta v tomto klientovi nie je v prehľade, Domov to však povie.
    const foreignFolders = (data.foreignClientFolders ?? []).filter((path) => ownFolder(path.split("/").slice(0, -1).join("/")))
      .map((path) => path.slice(path.lastIndexOf("/") + 1));
    // Typ práce aj fáza a ďalší krok z tých istých súborov ako detail prípadu (views.ts).
    const views = ownInputs.map((input) => [input.path, buildMatterViews(input, todayIso), input] as const);
    const kinds = Object.fromEntries(views.map(([path, view]) => [path, familyNames(view.families, locale)]).filter(([, names]) => names));
    // Os udalostí karty len z vlastných záznamov prípadu (`caseEvents`).
    const statuses = Object.fromEntries(views.map(([, view, input]) => {
      const events = caseEvents(input);
      return [input.path, { ...cardStatus(view), ...cardDetails(view), ...(events.length ? { events } : {}) }];
    }));
    // Len vlastní klienti: `own` nesie všetkých klientov prehľadu, Domov nemá rátať priečinky na nezaradené iných.
    const source = { ...own, inputs: ownInputs, clients: ownClients };
    // N-A5-4: úlohy z „Nová úloha“ tohto klienta (projekt = jeho priečinok) aj na jeho osi a v mesiaci.
    const appTasks = appTodayTasks(rawAppTasks.filter((task) => task.projectId === workspaceId), appTaskClient(nav.connection?.workspaces ?? [], scope, data.clients ?? []));
    return { foreignFolders, own, ownInputs, ownClients, kinds, statuses, events: agendaEvents(source, appTasks), todayModel: buildToday(source, todayIso, undefined, appTasks), inputs: inputCounts(ownInputs, own.matters.map((m) => m.path), ownClients), intakeFailed, folderMissing };
  }, [allowed, scope, data, model, nav.connection, nav.groups, workspaceId, todayIso, locale, rawAppTasks]);
  const workspaceRoot = nav.connection?.workspaces.find((w) => w.id === workspaceId)?.path ?? "";
  // Ten istý záznam, ktorý načítal panel priečinka pod prehľadom (`ClientFolderPanel`); druhé čítanie sa nespúšťa.
  const intake = useFolderIntake(nav.connection?.baseUrl ?? "", workspaceRoot);
  const documents = useMemo(() => {
    if (!derived || !scope || !intake.ready) return {};
    const docs = folderDocs(intake.ready.sources, todayIso);
    return Object.fromEntries(derived.own.matters.flatMap((matter) => {
      const at = locateInScope(scope, matter.path);
      const own = at?.workspace.id === workspaceId ? caseDocuments(docs, at.path) : undefined;
      return own ? [[matter.path, own] as const] : [];
    }));
  }, [derived, scope, intake.ready, todayIso, workspaceId]);
  // #494: priečinok tohto klienta chýba: nad prehľadom (vstupy „nenačítané“) tá istá karta ako na ostatných stránkach
  // („Nájsť presunutý priečinok“, N-A7-1); ostatní klienti ju nedostanú.
  const unavailable = unavailableWorkspaceIds(data);
  const missing = unavailable.has(workspaceId) ? nav.connection?.workspaces.find((w) => w.id === workspaceId) : undefined;
  const missingCard = nav.connection && missing ? <MissingFolder connection={nav.connection} missing={missing} unavailable={unavailable} /> : null;
  if (!scope || !data || !derived) return missingCard;
  const { own, ownInputs, ownClients, kinds, statuses, events, todayModel, inputs, intakeFailed, folderMissing, foreignFolders } = derived;
  // Detaily klienta z jeho karty: klient tohto priečinka je ten s najkratšou cestou (vnorení klienti patria sebe).
  const rootClient = [...ownClients].sort((a, b) => a.path.length - b.path.length)[0];
  const cardAt = rootClient?.card ? locateInScope(scope, rootClient.card.path) : null;
  const identity = lite && rootClient?.card ? <ClientIdentityView name={rootClient.title ?? nav.connection?.workspaces.find((w) => w.id === workspaceId)?.name ?? ""}
    identity={clientIdentity(rootClient.card.fields)} card={cardAt ? { workspaceId: cardAt.workspace.id, path: cardAt.path } : null} client={nav.connection?.client ?? null}
    workspaceId={workspaceId} text={liteText(locale)} locale={locale} /> : null;
  // Iní klienti: registrovaní klienti panela a priečinky klientov z prehľadu praxe (únik medzi klientmi).
  const otherClients = otherClientFolders(workspaceRoot, (nav.connection?.workspaces ?? []).filter((w) => model.clients.has(w.id)),
    nav.groups.flatMap((group) => clientGroupDirectory(scope, group) ?? []));
  const folders = <LinkedFolders connection={nav.connection} workspaceId={workspaceId} practiceRoot={scope.practiceRoot ?? null} otherClients={otherClients} locale={locale} />;
  // Tie isté údaje pre oba režimy: poctivé stavy (#242, #246, #264, čiastočné čítanie) majú jeden zdroj.
  const shared = { workspaceId, locale, todayIso, matters: own.matters, deadlines: [...own.overdue, ...own.upcomingDeadlines],
    partial: data.coverage.status !== "complete" || !appTasksComplete, deadlineEvidence: deadlineCoverage(ownInputs), readFailed: !canActOnSource(data, workspaceId),
    kinds, statuses, inputs, inputsFailed: intakeFailed || (inputs === null && folderMissing), events, today: todayModel, foreignFolders };
  // Cesta od priečinka k prehľadu: len klient (nie koreň praxe) s dostupným priečinkom, ktorý sa číta alebo je prečítaný.
  const steps = lite && !missing && model.practiceRootId !== workspaceId && intake.data ? clientJourney(intake.data, own.matters) : null;
  const next = steps?.current === "process" ? caseCards(own.matters, statuses, todayIso).find((card) => card.matter.counts.records === 0)?.matter : undefined;
  const journey = steps && steps.current !== "done" ? <ClientJourney journey={steps} reading={intake.data?.current} locale={locale}
    propose={<CaseProposal root={workspaceRoot} files={steps.files} locale={locale} primary />} nextCase={next ? { to: liteMatterLink(next.path), title: next.title } : undefined} /> : undefined;
  if (lite) return <>{missingCard}<ClientDashboardView {...shared} pending={appTasksLoading} chats={nav.chats?.[workspaceId]} folders={folders} chat={model.practiceRootId !== workspaceId} identity={identity} journey={journey} documents={documents} /></>;
  return <div className="space-y-4">
    {missingCard}
    <ClientOverviewView {...shared} soon={own.totals.deadlinesWithin7Days} />
    {folders}
  </div>;
}

export function ClientOverviewView({ foreignFolders = [], workspaceId, locale, todayIso, matters, deadlines, soon, partial = false, deadlineEvidence, readFailed = false, kinds = {}, statuses = {}, inputs, inputsFailed = false, events, today: todayModel }: {
  workspaceId: string; locale: Language; todayIso: string; matters: readonly MatterOverview[]; deadlines: readonly UpcomingDeadline[];
  /** Lehoty do 7 dní, spočítané ako register (`totals.deadlinesWithin7Days`). */
  soon: number;
  /** Pokrytie praxe nie je úplné (#168): prehľad to povie, aby „žiadne lehoty“ neznelo ako istota. */
  partial?: boolean;
  /** Koľko prípadov klienta lehoty eviduje: bez evidencie „neevidované“, nie „žiadne“. */
  deadlineEvidence?: { recorded: number; unrecorded: number };
  /** Zdroj klienta sa nepodarilo čerstvo prečítať: lehoty sú „nenačítané“. */
  readFailed?: boolean;
  /** Rozpoznaný typ práce podľa cesty prípadu (napr. „Konanie · Duševné vlastníctvo“). */
  kinds?: Readonly<Record<string, string>>;
  /** Fáza a ďalší krok prípadu z `_STATUS.md` (kľúč = cesta prípadu). */
  statuses?: Readonly<Record<string, CardStatus>>;
  /** Vstupy klienta z `VSTUPY.md`; `null` = neevidované, `undefined` = karta sa neukáže. */
  inputs?: InputCounts | null;
  /** Niektorý `VSTUPY.md` klienta sa nedal prečítať: bez počtov „nenačítané“, s počtami „čiastočné“. */
  inputsFailed?: boolean;
  /** Udalosti klienta pre mesiac (spec 0020); bez nich sa prepínač ani mesiac neukážu. */
  events?: readonly AgendaEvent[];
  /** Lehoty a termíny klienta pre 14-dňovú časovú os. */
  today?: TodayModel;
  /** #264: mená priečinkov iného klienta vo vnútri tohto klienta; v prehľade nie sú. */
  foreignFolders?: readonly string[];
}) {
  const [mode, setMode] = useState<ViewMode>("overview");
  const [showAll, setShowAll] = useState(false);
  const evidence = matters.reduce((sum, m) => sum + m.counts.evidence, 0);
  const title = t("lawoss.lite.client_overview_title", locale);
  const mattersLabel = t("lawoss.lite.project_matters", locale);
  const cards = caseCards(matters, statuses, todayIso);
  const shown = showAll ? cards : cards.slice(0, CARDS_SHOWN);
  const month = Boolean(events) && mode === "month";
  return <section aria-label={title} data-lawoss-client-overview="" className="lw-client-home">
    <SectionHeading title={title} action={events ? <ModeSwitch mode={mode} onChange={setMode} locale={locale} /> : undefined} />
    {partial ? <p className="lw-status warn" role="alert" data-lawoss-client-overview-partial="">{t("lawoss.practice.incomplete", locale)}</p> : null}
    {foreignFolders.length ? <p className="lw-status" role="note" data-lawoss-client-overview-foreign="">{t("lawoss.lite.foreign_client_folders", { names: foreignFolders.join(", "), lng: locale })}</p> : null}
    {month && events ? <MonthCalendar events={events} todayIso={todayIso} locale={locale} variant="full" aside={<CandidatesPanel events={events} locale={locale} />} /> : <>
      <section className="lw-client-cases" aria-label={mattersLabel}>
        <h3 className="lw-client-title"><FolderOpen aria-hidden size={16} />{mattersLabel}<span className="lw-matter-count">{matters.length}</span></h3>
        {matters.length === 0 ? <p className="lw-client-empty">{t("lawoss.lite.project_matters_empty", locale)}</p> : <div className="lw-client-grid">
          {shown.map((card) => <CaseCardView key={card.matter.path} matter={card.matter} term={card.term} invalid={card.invalid} status={card.status} kind={kinds[card.matter.path]} todayIso={todayIso} locale={locale} />)}
        </div>}
        {!showAll && cards.length > CARDS_SHOWN ? <button type="button" className="lw-client-more" onClick={() => setShowAll(true)}>{t("lawoss.lite.cards_show_all", locale, { count: cards.length })}</button> : null}
      </section>

      <div className="lw-client-summary">
        {inputs !== undefined ? <InputsCard counts={inputs} failed={inputsFailed} evidence={evidence} locale={locale} /> : null}
        <TermCard term={clientTerm(matters, todayIso)} soon={soon} todayIso={todayIso} locale={locale} />
        <TasksCard matters={matters} locale={locale} />
      </div>

      {todayModel ? <DeadlineStrip deadlines={todayModel.deadlines} tasks={todayModel.tasks} todayIso={todayIso} locale={locale} text={liteText(locale)} /> : null}

      <div className={cn("lw-client-time", events ? "" : "lw-client-time-single")}>
        <section className="lw-month-panel">
          <h3 className="lw-client-title"><CalendarClock aria-hidden size={16} />{t("lawoss.lite.client_overview_deadlines", locale)}</h3>
          {deadlines.length === 0 ? <p className="lw-client-empty" data-lawoss-deadlines={readFailed ? "not_loaded" : deadlineEvidence && deadlineEvidence.recorded === 0 ? "unrecorded" : undefined}>
            {readFailed ? t("lawoss.lite.deadlines_not_loaded", locale)
              : deadlineEvidence && deadlineEvidence.recorded === 0 ? <>{t("lawoss.lite.deadlines_unrecorded", locale)} {t("lawoss.lite.deadlines_unrecorded_hint", locale)}</>
              : t("lawoss.lite.client_overview_no_deadlines", locale)}
          </p> : <ul className="lw-client-list">
            {deadlines.slice(0, DEADLINE_LIMIT).map((d, index) => <li key={`${d.matter.path}/${d.recordId}/${d.date}/${index}`}>
              <Link to={liteDeadlineLink(d.matter.path, d.recordId, d.date)} className="lw-agenda-item" data-kind="deadline">
                <span className={cn("lw-client-day", dayClass(d.date, todayIso))}>{formatDay(d.date, locale)}</span>
                <span className="lw-agenda-main"><span className="lw-agenda-name">{deadlineText(d)}</span><small>{d.matter.title}</small></span>
              </Link>
            </li>)}
          </ul>}
          {!readFailed && deadlineEvidence && deadlineEvidence.recorded > 0 && deadlineEvidence.unrecorded > 0
            ? <p className="lw-client-empty" data-lawoss-deadlines="partial">{t("lawoss.lite.deadlines_partial_note", locale, { count: deadlineEvidence.unrecorded })}</p> : null}
          <Link to={clientDeadlinesLink(workspaceId)} className="lw-client-link">{t("lawoss.lite.client_deadlines_all", locale)}</Link>
        </section>
        {events ? <MonthCalendar events={events} todayIso={todayIso} locale={locale} variant="compact" /> : null}
      </div>
    </>}
  </section>;
}

const RING_R = 30;
const RING_C = 2 * Math.PI * RING_R;

/** Prstenec vstupov z `VSTUPY.md`: spracované / čakajú na spracovanie / nezaradené; bez registra „neevidované“. */
function InputsCard({ counts, failed, evidence, locale }: { counts: InputCounts | null; failed: boolean; evidence: number; locale: Language }) {
  const total = counts ? counts.processed + counts.waiting + counts.unfiled : 0;
  const parts = counts ? [
    { key: "processed", value: counts.processed, label: t("lawoss.lite.inputs_processed", locale) },
    { key: "waiting", value: counts.waiting, label: t("lawoss.lite.inputs_waiting", locale) },
    { key: "unfiled", value: counts.unfiled, label: t("lawoss.lite.inputs_unfiled", locale) },
  ] : [];
  let offset = 0;
  return <section className="lw-month-panel lw-client-card" data-lawoss-inputs={counts ? total : failed ? "not_loaded" : "unrecorded"} data-lawoss-inputs-partial={counts && failed ? "" : undefined}>
    <h3 className="lw-client-title"><Inbox aria-hidden size={16} />{t("lawoss.lite.inputs_ring_title", locale)}</h3>
    {counts ? <div className="lw-client-ring-row">
      <svg className="lw-client-ring" viewBox="0 0 80 80" role="img" aria-label={parts.map((p) => `${p.label}: ${p.value}`).join(", ")}>
        <circle cx="40" cy="40" r={RING_R} className="lw-client-ring-track" />
        {total > 0 ? parts.map((part) => {
          const length = (part.value / total) * RING_C;
          const segment = <circle key={part.key} cx="40" cy="40" r={RING_R} data-part={part.key} strokeDasharray={`${length} ${RING_C - length}`} strokeDashoffset={-offset} transform="rotate(-90 40 40)" />;
          offset += length;
          return part.value > 0 ? segment : null;
        }) : null}
        <text x="40" y="45" textAnchor="middle">{total}</text>
      </svg>
      <ul className="lw-client-ring-legend">
        {parts.map((part) => <li key={part.key} data-part={part.key}><i aria-hidden /><b>{part.value}</b> {part.label}</li>)}
      </ul>
    </div> : <p className="lw-client-empty">{t(failed ? "lawoss.lite.inputs_not_loaded" : "lawoss.lite.inputs_unrecorded", locale)}</p>}
    {counts && failed ? <p className="lw-client-empty" role="note">{t("lawoss.lite.inputs_partial", locale)}</p> : null}
    <dl className="lw-client-mini">
      <div><dt>{t("lawoss.lite.client_overview_evidence", locale)}</dt><dd>{evidence}</dd></div>
    </dl>
    {counts && counts.unfiled > 0 ? <Link to={LITE_INPUTS_PATH} className="lw-client-link">{t("lawoss.lite.inputs_open_list", locale)}</Link> : null}
  </section>;
}

const TERM_KIND: Record<CardTerm["kind"], string> = { deadline: "lawoss.lite.agenda_kind_deadline", work: "lawoss.lite.agenda_kind_work" };

function TermCard({ term, soon, todayIso, locale }: { term?: CardTerm & { matter: MatterOverview }; soon: number; todayIso: string; locale: Language }) {
  return <section className="lw-month-panel lw-client-card" data-lawoss-next-term={term?.kind ?? "none"} data-urgency={term ? urgencyOf(term.date, todayIso) : undefined}>
    <h3 className="lw-client-title"><CalendarClock aria-hidden size={16} />{t("lawoss.lite.next_term_title", locale)}</h3>
    {term ? <Link to={liteMatterLink(term.matter.path)} className="lw-client-term">
      <strong>{formatDay(term.date, locale)}</strong>
      <span className="lw-client-term-kind">{t(TERM_KIND[term.kind], locale)}</span>
      <span className="lw-agenda-name">{term.title}</span>
      <small>{term.matter.title}</small>
    </Link> : <p className="lw-client-empty">{t("lawoss.lite.next_term_none", locale)}</p>}
    <dl className="lw-client-mini">
      <div><dt>{t("lawoss.lite.client_overview_week", locale)}</dt><dd>{soon}</dd></div>
    </dl>
  </section>;
}

/** Otvorené úlohy zo záznamov prípadov (rovnaký zdroj ako Dnes) a ich rozdelenie podľa prípadov. */
function TasksCard({ matters, locale }: { matters: readonly MatterOverview[]; locale: Language }) {
  const rows = matters.filter((m) => m.openTasks.length > 0).sort((a, b) => b.openTasks.length - a.openTasks.length);
  const total = new Set(matters.flatMap((m) => m.openTasks.map((task) => task.file ?? `${m.path}\u0000${task.id}`))).size;
  const max = rows[0]?.openTasks.length ?? 1;
  return <section className="lw-month-panel lw-client-card" title={t("lawoss.lite.client_overview_tasks_hint", locale)}>
    <h3 className="lw-client-title"><ListChecks aria-hidden size={16} />{t("lawoss.lite.client_overview_tasks", locale)}</h3>
    <strong className="lw-client-big">{total}</strong>
    {rows.length ? <ul className="lw-client-bars">
      {rows.slice(0, TASK_BARS).map((m) => <li key={m.path}>
        <span title={m.title}>{m.title}</span>
        <i aria-hidden style={{ width: `${Math.max(8, (m.openTasks.length / max) * 100)}%` }} />
        <b>{m.openTasks.length}</b>
      </li>)}
    </ul> : null}
  </section>;
}

function CaseCardView({ matter, term, invalid, status, kind, todayIso, locale }: { matter: MatterOverview; term?: CardTerm; invalid?: string; status: CardStatus; kind?: string; todayIso: string; locale: Language }) {
  return <Link to={liteMatterLink(matter.path)} className="lw-case" data-urgency={invalid !== undefined ? "hot" : term ? urgencyOf(term.date, todayIso) : undefined} title={matter.title}>
    <span className="lw-case-top">
      <span className="lw-case-title">{matter.title}</span>
      <ArrowUpRight aria-hidden size={15} className="lw-case-arrow" />
    </span>
    {matter.matterRef || kind ? <span className="lw-case-meta">
      {matter.matterRef ? <span className="lw-today-ref">{matter.matterRef}</span> : null}
      {kind ? <span data-lawoss-matter-kind="">{kind}</span> : null}
    </span> : null}
    <span className="lw-case-line lw-case-phase" data-missing={status.phase ? undefined : ""} title={t("lawoss.lite.card_phase", locale)}>
      <i aria-hidden className="lw-case-dot" />
      <span className="sr-only">{t("lawoss.lite.card_phase", locale)}: </span>
      {status.phase ? <span>{status.phase}</span> : <em>{t("lawoss.lite.card_phase_missing", locale)}</em>}
      {status.stale ? <span className="lw-case-stale">{t("lawoss.lite.card_phase_stale", locale)}</span> : null}
    </span>
    {status.nextStep ? <span className="lw-case-line"><small>{t("lawoss.lite.card_next_step", locale)}</small><span>{status.nextStep}</span></span> : null}
    <span className="lw-case-foot">
      {/* N-A7-4: neplatný dátum má prednosť pred termínom, rovnako ako na Dnes (vždy a navrchu). */}
      <span className="lw-case-term" data-kind={invalid !== undefined ? "invalid" : term?.kind}>{invalid !== undefined
        ? `${`? ${invalid}`.trim()} · ${t("lawoss.lite.due_invalid", locale)}`
        : term ? `${formatDay(term.date, locale)} · ${t(TERM_KIND[term.kind], locale)}`
        : t("lawoss.lite.card_no_date", locale)}</span>
      <span>{t("lawoss.lite.tasks_short", locale)} {matter.openTasks.length}</span>
    </span>
  </Link>;
}

/**
 * Iniciály klienta pred názvom v hlavičke (🟡 LAWOSS hák `leading` v `project-home.tsx`): len v bežnom režime a len
 * pri klientovi OKF, ktorého pozná bočný panel. Meno je to isté ako v hlavičke.
 */
export function ClientInitials({ workspaceId, name }: { workspaceId: string; name: string }) {
  const nav = usePublishedClientNav();
  const lite = useUiMode() === "lite";
  const initials = clientInitials(name);
  if (!lite || !initials || !nav?.model.clients.has(workspaceId)) return null;
  return <span className="lw-klient-initials" aria-hidden data-lawoss-client-initials="">{initials}</span>;
}
