/** @jsxImportSource react */
/**
 * Domov klienta v bežnom režime ako pasívny prehľad spisu (alfa 14, spec-klient.md): dlaždice s číslami, karty
 * prípadov so štítkami, „Čaká na vás“, krátky zoznam lehôt a pole chatu. Rovnaký vizuálny jazyk a diely ako Dnes
 * (`pages/today-page.tsx`); odvodenia sú čisté funkcie v `client-cards.ts` a `today-model.ts`. Žiadne nové čítanie,
 * žiadne nové akcie: práca ide cez chat. Režim Pokročilé ostáva pri `ClientOverviewView`.
 */
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Check, ChevronRight, Clock, Inbox, Info, MessageSquare, ShieldCheck, Sparkles, Square } from "lucide-react";
import { t, type Language } from "@/i18n";
import { workspaceSessionRoute } from "@/react-app/shell/workspace-routes";
import type { MatterOverview, UpcomingDeadline } from "../../../../../lawoss/okf/read";
import { formatDay } from "../okf/read-model";
import { deadlineText, dueTextFromDays } from "../okf/view-rules";
import { CARDS_SHOWN, caseCards, cardPill, clientDeadlineRows, kindBreakdown, openTaskTotal, phaseMissing, termTile, type CardEvent, type CardPill, type CardStatus, type CaseCard, type InputCounts, type RecentChat, type TermTile } from "./client-cards";
import { caseDates, invalidCaseDates, waitingCounts, type TodayModel } from "./today-model";
import { CandidatesPanel, ModeSwitch, MonthCalendar, type ViewMode } from "./agenda-views";
import type { AgendaEvent } from "./agenda-model";
import { clientDeadlinesLink, LITE_INPUTS_PATH, liteDeadlineLink, liteMatterLink } from "./links";
import { SECTION_TITLE } from "./matter-views";
import { focusLinkedFolders, useLinkedFoldersFocus } from "./linked-folders-view";
import { ChatBar, DayBox, DeadlineStrip, liteText, Skeleton } from "./pages/today-page";
import { KindBar } from "./folder-map";
import { counted, folderMapCopy } from "./folder-map-copy";
import type { CaseDocuments } from "./folder-map-model";
import "./pages/client-dashboard.css";

/** Spec: najviac päť lehôt, zvyšok v registri lehôt klienta; tri posledné chaty. */
const DEADLINE_ROWS = 5;
const STRIP_DAYS = 14;

type Text = (key: string, params?: Record<string, string | number>) => string;

export function ClientDashboardView({ workspaceId, locale, todayIso, matters, deadlines, partial = false, deadlineEvidence, readFailed = false, kinds = {}, statuses = {}, inputs, inputsFailed = false, events, today: todayModel, foreignFolders = [], pending = false, chats, folders, chat = true, identity, journey, documents = {} }: {
  workspaceId: string; locale: Language; todayIso: string; matters: readonly MatterOverview[]; deadlines: readonly UpcomingDeadline[];
  partial?: boolean; deadlineEvidence?: { recorded: number; unrecorded: number }; readFailed?: boolean;
  kinds?: Readonly<Record<string, string>>; statuses?: Readonly<Record<string, CardStatus>>;
  inputs?: InputCounts | null; inputsFailed?: boolean; events?: readonly AgendaEvent[]; today?: TodayModel; foreignFolders?: readonly string[];
  /** Úlohy aplikácie sa ešte čítajú: počty, ktoré od nich závisia, ukážu kostru, nie nulu. */
  pending?: boolean;
  /** Posledné chaty klienta z bočného panela; bez nich (nenačítané) sa blok „Pokračovať“ neukáže. */
  chats?: readonly RecentChat[];
  /** Pripojené priečinky klienta: na konci stránky pod zbaleným riadkom. */
  folders?: ReactNode;
  /** Pole chatu dole (nie pri koreni praxe, kde by chat nemal klienta). */
  chat?: boolean;
  /** Detaily klienta z jeho karty (`client-identity-view.tsx`), nad dlaždicami. */
  identity?: ReactNode;
  /** Cesta od priečinka k prehľadu (`client-journey.tsx`), kým klient nemá spracované prípady. */
  journey?: ReactNode;
  /** Dokumenty prípadov z prečítaného priečinka (kľúč = cesta prípadu). */
  documents?: Readonly<Record<string, CaseDocuments>>;
}) {
  const text = liteText(locale);
  const [mode, setMode] = useState<ViewMode>("overview");
  const month = Boolean(events) && mode === "month";
  const cards = caseCards(matters, statuses, todayIso);
  const filing = todayModel ? todayModel.inputs.length : inputs?.unfiled ?? 0;
  const known = !partial && !readFailed;
  // Nový klient bez jediného záznamu, lehoty a vstupu: prázdne dlaždice, kalendár (a bez prípadov aj ich zoznam) nič nepovedia, cesta áno.
  const fresh = Boolean(journey) && known && !pending && filing === 0 && deadlines.length === 0 && matters.every((m) => m.counts.records === 0 && m.openTasks.length === 0 && m.deadlines.length === 0)
    && !(todayModel?.deadlines.length || todayModel?.tasks.length);
  const suggestions = [text("client_chat_suggest_new"), ...(filing > 0 ? [text("chat_suggest_file")] : []), text("client_chat_suggest_deadlines")];
  // Pole chatu je súrodenec sekcie (nie jej dieťa): na stránke klienta je tak priamo v stĺpci upstream stránky a CSS
  // ho drží dole na celej stránke aj pod Úlohami a Poznámkami (client-dashboard.css, „Dok na celú stránku“).
  return <><section aria-label={text("client_overview_title")} data-lawoss-client-overview="" data-lawoss-lite="client" className="lw-client-home lw-klient">
    <div className="lw-klient-bar">
      <h2 className="lw-klient-title">{text("client_overview_title")}</h2>
      {events ? <ModeSwitch mode={mode} onChange={setMode} locale={locale} /> : null}
    </div>
    {identity}
    {partial ? <Quiet data={{ "data-lawoss-client-overview-partial": "" }} role="alert">{t("lawoss.practice.incomplete", locale)}</Quiet> : null}
    {foreignFolders.length ? <Quiet data={{ "data-lawoss-client-overview-foreign": "" }} role="note">{text("foreign_client_folders", { names: foreignFolders.join(", ") })}</Quiet> : null}

    {month && events ? <MonthCalendar events={events} todayIso={todayIso} locale={locale} variant="full" aside={<CandidatesPanel events={events} locale={locale} />} /> : <>
      {journey}
      {/* Tri čísla: „Čaká na vás“ ako prvé a pri nenulovom počte so zlatou glazúrou (návrh 30. 11. 2026). */}
      {fresh ? null : <section className="lw-dnes-tiles lw-klient-tiles" aria-label={text("tiles_label")}>
        <WaitingTile model={todayModel} filing={filing} todayIso={todayIso} text={text} known={known} pending={pending} openTasks={matters.reduce((sum, matter) => sum + matter.openTasks.length, 0)} />
        <TermTileView tile={termTile(matters, todayIso)} locale={locale} text={text} known={known} />
        <MattersTile workspaceId={workspaceId} matters={matters} kinds={kinds} text={text} />
      </section>}

      {/* Na širokom prehľade dva stĺpce: vľavo prípady a „Čaká na vás“, vpravo úlohy, 14 dní a lehoty (lepkavo);
          na úzkom pod sebou v tom istom poradí. */}
      {fresh && matters.length === 0 && !chats?.length ? null : <div className="lw-klient-layout">
        <div className="lw-klient-col lw-klient-main">
          <CaseCards cards={cards} kinds={kinds} documents={documents} todayIso={todayIso} locale={locale} text={text} />
          <WaitingPanel workspaceId={workspaceId} model={todayModel} filing={filing} todayIso={todayIso} text={text} pending={pending}
            inputs={inputs} inputsFailed={inputsFailed} evidence={matters.reduce((sum, m) => sum + m.counts.evidence, 0)} tasks={openTaskTotal(matters)} />
          {chats?.length ? <ContinueChats workspaceId={workspaceId} chats={chats} locale={locale} text={text} /> : null}
        </div>
        <aside className="lw-klient-col lw-klient-side">
          <OpenTasks matters={matters} locale={locale} text={text} />
          {todayModel && !fresh ? <DeadlineStrip deadlines={todayModel.deadlines} tasks={todayModel.tasks} todayIso={todayIso} locale={locale} text={text} compact /> : null}
          <DeadlineList workspaceId={workspaceId} deadlines={deadlines} todayIso={todayIso} locale={locale} text={text} evidence={deadlineEvidence} readFailed={readFailed} />
        </aside>
      </div>}
    </>}

    {folders ? <FoldersDisclosure workspaceId={workspaceId} text={text}>{folders}</FoldersDisclosure> : null}
  </section>
  {chat ? <ChatBar text={text} suggestions={suggestions} projectId={workspaceId} className="lw-klient-dock" /> : null}
  </>;
}

/** Tichý riadok s ikonou namiesto odseku (neúplné čítanie, cudzie priečinky, neevidované lehoty). */
function Quiet({ children, data, role }: { children: ReactNode; data: Record<`data-${string}`, string | number>; role?: "alert" | "note" }) {
  return <p className="lw-dnes-quiet lw-klient-quiet" role={role} {...data}><Info aria-hidden size={13} />{children}</p>;
}


/** Prstenec dlaždice (ako na stránke Pamäť): úseky sa pri načítaní dokreslia, pri obmedzenom pohybe sú hneď celé. */
const TILE_R = 26;
const TILE_C = 2 * Math.PI * TILE_R;
function TileRing({ parts }: { parts: readonly { share: number; tone: string }[] }) {
  let offset = 0;
  return <svg className="lw-klient-ring" viewBox="0 0 64 64" aria-hidden data-lawoss-tile-ring="">
    <circle cx="32" cy="32" r={TILE_R} className="lw-klient-ring-track" />
    {parts.map((part, index) => {
      const length = Math.max(0, Math.min(1, part.share)) * TILE_C;
      const gap = parts.length > 1 && length > 6 ? 3 : 0;
      const node = length > 0 ? <circle key={index} cx="32" cy="32" r={TILE_R} className="lw-klient-ring-seg" data-tone={part.tone}
        strokeDasharray={`${length - gap} ${TILE_C}`} strokeDashoffset={-offset} transform="rotate(-90 32 32)" style={{ ["--len" as string]: `${length - gap}` }} /> : null;
      offset += length;
      return node;
    })}
  </svg>;
}

function TermTileView({ tile, locale, text, known }: { tile: TermTile; locale: Language; text: Text; known: boolean }) {
  if (tile.kind === "none") return <div className="lw-dnes-tile" data-lawoss-tile="nearest" data-state="none">
    <TileRing parts={[]} />
    <span className="lw-dnes-tile-label">{text("tile_nearest")}</span>
    <span className="lw-dnes-num" data-tone="muted">—</span>
    {known ? <span className="lw-dnes-tile-sub">{text("next_term_none")}</span> : null}
  </div>;
  return <Link className="lw-dnes-tile" to={liteMatterLink(tile.matter.path)} data-lawoss-tile="nearest" data-kind={tile.kind} data-state={tile.late ? "overdue" : "due"} data-tone={tile.tone}>
    <TileRing parts={[{ share: tile.late ? 1 : Math.max(0.06, 1 - tile.daysLeft / STRIP_DAYS), tone: tile.late ? "red" : tile.tone }]} />
    <span className="lw-dnes-tile-label">{text(tile.kind === "work" ? "tile_nearest_work" : "tile_nearest")}</span>
    {/* Číslo a štítok v jednom riadku (štítok sa zalomí pod číslo, len keď sa nezmestí): dlaždica je nízka ako na Dnes. */}
    <span className="lw-klient-num-row">
      {tile.late ? <span className="lw-dnes-num lw-dnes-num-word" data-tone="red">{text("tile_overdue")}</span>
        : <span className="lw-dnes-num" data-tone={tile.tone}>{tile.daysLeft}<small>{text("days_unit", { count: tile.daysLeft })}</small></span>}
      <span className="lw-dnes-pill" data-tone={tile.kind === "work" ? "work" : "neutral"}>{text(tile.kind === "work" ? "origin_work" : "agenda_kind_deadline")}</span>
    </span>
    <span className="lw-dnes-tile-sub lw-dnes-tile-title" title={tile.title}>{tile.title}</span>
    <span className="lw-dnes-tile-sub" title={tile.matter.title}>{tile.matter.title}</span>
  </Link>;
}

function MattersTile({ workspaceId, matters, kinds, text }: { workspaceId: string; matters: readonly MatterOverview[]; kinds: Readonly<Record<string, string>>; text: Text }) {
  const breakdown = kindBreakdown(kinds, matters.map((m) => m.path));
  // Spracovaný prípad má aspoň jeden záznam v pamäti (rovnaké pravidlo ako karta „Zatiaľ nespracované“).
  const unprocessed = matters.filter((m) => m.counts.records === 0).length;
  const total = Math.max(1, matters.length);
  return <div className="lw-dnes-tile" data-lawoss-tile="matters" data-workspace={workspaceId}>
    <TileRing parts={matters.length ? [{ share: (matters.length - unprocessed) / total, tone: "gold" }, { share: unprocessed / total, tone: "amber" }] : []} />
    <span className="lw-dnes-tile-label">{text("project_matters")}</span>
    <span className="lw-dnes-num">{matters.length}</span>
    {unprocessed ? <span className="lw-dnes-tile-sub" data-lawoss-unprocessed={unprocessed}>{text("tile_unprocessed", { count: unprocessed })}</span> : null}
    {breakdown.length ? <span className="lw-dnes-tile-sub" data-lawoss-kinds="">{breakdown.map((kind) => `${kind.label} ${kind.count}`).join(" · ")}</span> : null}
  </div>;
}

/** Termíny a nečitateľné dátumy rovnako ako na Dnes, aby „Čaká na vás“ rátalo každú položku raz. */
function waitingFor(model: TodayModel | undefined, filing: number, todayIso: string) {
  const dates = model ? caseDates(model.tasks, todayIso, STRIP_DAYS, model.deadlines) : [];
  // Bez návrhov z agendy: dlaždica sa rovná trom číslam panela (na zaradenie, po termíne, na overenie).
  return waitingCounts({ inputs: filing, deadlines: model?.deadlines ?? [], dates, unreadable: model ? invalidCaseDates(model.tasks) : [] });
}

function WaitingTile({ model, filing, todayIso, text, known, pending, openTasks }: { model?: TodayModel; filing: number; todayIso: string; text: Text; known: boolean; pending: boolean; openTasks: number }) {
  const waiting = waitingFor(model, filing, todayIso);
  const parts = [{ count: waiting.filing, label: text("wait_filing") }, { count: waiting.overdue, label: text("wait_overdue") }, { count: waiting.verify, label: text("wait_verify") }]
    .filter((part) => part.count > 0).map((part) => `${part.count} ${part.label}`);
  const scrollToWaiting = () => {
    const el = typeof document !== "undefined" ? document.getElementById("lw-klient-waiting") : null;
    const motion = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    el?.scrollIntoView({ block: "start", behavior: motion });
  };
  if (!pending && waiting.total > 0) {
    return <button type="button" className="lw-dnes-tile" onClick={scrollToWaiting} data-lawoss-tile="waiting" data-gold>
      <TileRing parts={[{ share: 1, tone: "gold" }]} />
      <span className="lw-dnes-tile-label">{text("tile_waiting")}</span>
      <span className="lw-dnes-num" data-tone="gold">{waiting.total}</span>
      <span className="lw-dnes-tile-sub">{parts.join(" · ")}</span>
    </button>;
  }
  return <div className="lw-dnes-tile" data-lawoss-tile="waiting">
    <TileRing parts={!pending && known && openTasks === 0 ? [{ share: 1, tone: "green" }] : []} />
    <span className="lw-dnes-tile-label">{text("tile_waiting")}</span>
    {/* Úlohy bez termínu nie sú „po termíne“, ale klient ich má otvorené: dlaždica nesmie tvrdiť, že nič nečaká. */}
    {pending ? <Skeleton /> : known && openTasks > 0 ? <>
      <span className="lw-dnes-num" data-tone="muted" data-lawoss-tile-open-tasks="">{openTasks}</span>
      <span className="lw-dnes-tile-sub">{text("wait_tasks")}</span>
    </> : known ? <>
      <span className="lw-dnes-num" data-tone="green"><Check aria-hidden size={28} /></span>
      <span className="lw-dnes-tile-sub">{text("wait_none")}</span>
    </> : <span className="lw-dnes-num" data-tone="muted">—</span>}
  </div>;
}

const isCardUrgent = (card: CaseCard, todayIso: string): boolean => {
  const pill = cardPill(card, todayIso);
  return pill.kind === "invalid" || pill.kind === "late" || (pill.kind === "due" && (pill.tone === "red" || pill.tone === "amber"));
};

function CaseCards({ cards, kinds, documents, todayIso, locale, text }: { cards: readonly CaseCard[]; kinds: Readonly<Record<string, string>>; documents: Readonly<Record<string, CaseDocuments>>; todayIso: string; locale: Language; text: Text }) {
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const [urgentOnly, setUrgentOnly] = useState(false);
  const hasUrgent = cards.some((card) => isCardUrgent(card, todayIso));
  const needle = query.trim().toLowerCase();
  const filtered = cards.filter((card) => {
    if (urgentOnly && !isCardUrgent(card, todayIso)) return false;
    if (!needle) return true;
    const hay = [card.matter.title, card.matter.matterRef, card.matter.court, kinds[card.matter.path], card.status.phase, card.status.nextStep].filter(Boolean).join(" ").toLowerCase();
    return hay.includes(needle);
  });
  const filtering = Boolean(needle) || urgentOnly;
  const shown = showAll || filtering ? filtered : filtered.slice(0, CARDS_SHOWN);
  // Nespracovaný prípad fázu mať nemôže; tichý riadok len pri spracovaných (test 15. 12. 2026).
  const missing = phaseMissing(cards.filter((card) => card.matter.counts.records > 0));
  const showTools = cards.length > 3 || (cards.length > 1 && hasUrgent);
  return <section className="lw-klient-cases" aria-labelledby="lw-klient-cases">
    <div className="lw-klient-cases-head">
      <h2 id="lw-klient-cases" className="lw-dnes-h2">{text("project_matters")}<span className="lw-klient-count">{cards.length}</span></h2>
      {showTools ? <div className="lw-klient-cases-tools" data-lawoss-cases-filter="">
        {hasUrgent ? <div className="lw-mode" role="group" aria-label={text("lehoty_kind_label")}>
          <button type="button" aria-pressed={!urgentOnly} onClick={() => setUrgentOnly(false)}>{text("lehoty_kind_all")}</button>
          <button type="button" aria-pressed={urgentOnly} onClick={() => setUrgentOnly(true)}>{text("hot_title")}</button>
        </div> : null}
        {cards.length > 3 ? <input type="search" className="lw-klient-search" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder={text("nav_search")} aria-label={text("nav_search")} data-lawoss-cases-search="" /> : null}
      </div> : null}
    </div>
    {cards.length === 0 ? <p className="lw-today-empty">{text("project_matters_empty")}</p>
      : filtered.length === 0 ? <p className="lw-today-empty">{text("lehoty_empty")}</p>
      : <div className="lw-klient-grid">
        {shown.map((card) => <CaseCardView key={card.matter.path} card={card} kind={kinds[card.matter.path]} documents={documents[card.matter.path]} todayIso={todayIso} locale={locale} text={text} />)}
      </div>}
    {!showAll && !filtering && cards.length > CARDS_SHOWN ? <button type="button" className="lw-dnes-secondary lw-klient-all" onClick={() => setShowAll(true)}>{text("cards_show_all", { count: cards.length })}</button> : null}
    {missing > 0 ? <p className="lw-dnes-quiet" data-lawoss-phase-missing={missing}><Info aria-hidden size={13} />{text("client_phase_missing", { count: missing })}</p> : null}
  </section>;
}

function PillView({ pill, locale, text }: { pill: CardPill; locale: Language; text: Text }) {
  switch (pill.kind) {
    case "invalid": return <span className="lw-dnes-pill" data-tone="red" data-kind="invalid">{`${`? ${pill.raw}`.trim()} · ${text("due_invalid")}`}</span>;
    case "late": return <span className="lw-dnes-pill" data-tone="red" data-kind={pill.term.kind} title={formatDay(pill.term.date, locale)}>{text("tile_overdue")}</span>;
    case "due": return <span className="lw-dnes-pill" data-tone={pill.tone} data-kind={pill.term.kind} title={`${formatDay(pill.term.date, locale)} · ${text(pill.term.kind === "work" ? "origin_work" : "agenda_kind_deadline")}`}>{dueTextFromDays(pill.daysLeft, locale)}</span>;
    case "none": return <span className="lw-dnes-pill" data-tone="muted" data-kind="none">{text("card_no_date")}</span>;
  }
}

function CaseCardView({ card, kind, documents, todayIso, locale, text }: { card: CaseCard; kind?: string; documents?: CaseDocuments; todayIso: string; locale: Language; text: Text }) {
  const { matter, status } = card;
  const meta = [matter.matterRef, matter.court].filter(Boolean).join(" · ");
  // Prípad bez jediného záznamu v pamäti ešte nikto nespracoval: tichšia karta s výzvou, vedie na stránku prípadu.
  const unprocessed = matter.counts.records === 0;
  const details = Boolean(status.against || status.facts?.length);
  return <Link to={liteMatterLink(matter.path)} className="lw-dnes-card lw-klient-card" title={matter.title} data-unprocessed={unprocessed || undefined}>
    <span className="lw-dnes-card-top">
      {kind ? <span className="lw-dnes-pill lw-klient-kind" data-lawoss-matter-kind="" title={kind}>{kind}</span> : <span />}
      <PillView pill={cardPill(card, todayIso)} locale={locale} text={text} />
    </span>
    {/* Najviac dva riadky názvu („…“), celý názov je v `title` karty. */}
    <b className="lw-dnes-card-title lw-klient-card-title">{matter.title}</b>
    {/* Druhý riadok: druhá strana (len ak ju prípad má) a riadky podľa druhu veci; spor sa nepredpokladá. */}
    {details ? <span className="lw-klient-details">
      {status.against ? <span className="lw-klient-against" data-lawoss-card-against="" title={status.against}>{text(status.dispute ? "pripad_against" : "card_other_party", { name: status.against })}</span> : null}
      {status.facts?.map((fact) => <span key={fact.section} className="lw-klient-fact" data-lawoss-card-fact={fact.section} title={fact.value}>
        <span className="lw-klient-fact-label">{t(SECTION_TITLE[fact.section], locale)}</span>{fact.value}
      </span>)}
    </span> : null}
    {documents ? <CaseDocs documents={documents} todayIso={todayIso} locale={locale} /> : null}
    {unprocessed ? <span className="lw-klient-setup" data-lawoss-card-unprocessed="">
      <span className="lw-klient-setup-note"><Sparkles aria-hidden size={13} />{text("card_unprocessed")}</span>
      <span className="lw-klient-setup-go" aria-hidden>{text("setup_action")}<ArrowRight size={13} /></span>
    </span> : null}
    {status.phase ? <span className="lw-klient-phase-row">
      <span className="lw-klient-phase" title={text("card_phase")}><span className="sr-only">{text("card_phase")}: </span>{status.phase}</span>
      {status.stale ? <span className="lw-case-stale">{text("card_phase_stale")}</span> : null}
    </span> : null}
    {status.events?.length ? <EventRail events={status.events} todayIso={todayIso} locale={locale} text={text} /> : null}
    {status.nextStep ? <span className="lw-klient-next" title={status.nextStep}><span className="lw-klient-next-label">{text("card_next_step")}</span><span className="lw-klient-next-text">{status.nextStep}</span></span> : null}
    {/* Jeden nízky riadok dole: spisová značka · súd vľavo, počet úloh vpravo. Bez vlastnej bublinky (`title`): po
        kliknutí na kartu ostala systémová bublinka „SYN-M002/2026 · SYN testový súd“ visieť až v Nastaveniach (test
        alfy 14. 11.). Značka aj súd sú na karte viditeľné. */}
    {meta || matter.openTasks.length ? <span className="lw-klient-foot">
      {meta ? <span className="lw-klient-ref">{meta}</span> : <span />}
      {matter.openTasks.length ? <small>{text("tasks_short")} {matter.openTasks.length}</small> : null}
    </span> : null}
  </Link>;
}

/** Čo prípad má v priečinku: počet a zloženie dokumentov a najnovší z nich. Platí aj pred spracovaním prípadu. */
function CaseDocs({ documents, todayIso, locale }: { documents: CaseDocuments; todayIso: string; locale: Language }) {
  const copy = folderMapCopy[locale];
  const { latest } = documents;
  return <span className="lw-klient-docs" data-lawoss-card-documents={documents.count} title={documents.kinds.map(({ kind, count }) => `${copy.kinds[kind]} ${count}`).join(" · ")}>
    <KindBar kinds={documents.kinds} />
    <span className="lw-klient-docs-count">{counted(copy.documents, documents.count, locale)}</span>
    {latest?.day ? <span className="lw-klient-docs-latest">{shortDay(latest.day, todayIso, locale)} · {latest.name}</span> : null}
  </span>;
}

/** Krátky dátum bez dňa v týždni; iný rok než letošný sa dopíše. */
const shortDay = (iso: string, todayIso: string, locale: Language) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", timeZone: "UTC",
  ...(iso.slice(0, 4) === todayIso.slice(0, 4) ? {} : { year: "numeric" }) }).format(new Date(`${iso}T00:00:00Z`));

/** Os posledných udalostí prípadu: bodky na tenkej čiare, krátky dátum a jeden orezaný riadok textu (celý v `title`). */
function EventRail({ events, todayIso, locale, text }: { events: readonly CardEvent[]; todayIso: string; locale: Language; text: Text }) {
  return <span className="lw-klient-rail" data-lawoss-card-events={events.length}>
    <span className="sr-only">{text("card_events")}: </span>
    {events.map((event, index) => <span key={`${event.date}:${index}`} className="lw-klient-rail-step" title={`${formatDay(event.date, locale)} · ${event.text}`}
      data-last={index === events.length - 1 || undefined}>
      <i aria-hidden className="lw-klient-rail-dot" />
      <span className="lw-klient-rail-date">{shortDay(event.date, todayIso, locale)}</span>
      <span className="lw-klient-rail-text"> {event.text}{index < events.length - 1 ? <span className="sr-only">; </span> : null}</span>
    </span>)}
  </span>;
}

/** „Čaká na vás“: tri čísla ako na Dnes, pod nimi vstupy klienta a otvorené úlohy jedným riadkom. */
function WaitingPanel({ workspaceId, model, filing, todayIso, text, pending, inputs, inputsFailed, evidence, tasks }: { workspaceId: string; model?: TodayModel; filing: number; todayIso: string; text: Text; pending: boolean;
  inputs?: InputCounts | null; inputsFailed: boolean; evidence: number; tasks: number }) {
  const waiting = waitingFor(model, filing, todayIso);
  // Keď nič nečaká a nie je čo ukázať, stačí dlaždica „Čaká na vás“ (test 15. 12. 2026: tri nuly pod sebou boli šum).
  if (!pending && waiting.total === 0 && tasks === 0 && (inputs === undefined || (inputs === null && !inputsFailed))) return null;
  const deadlinesLink = clientDeadlinesLink(workspaceId);
  const minis = [
    { kind: "filing", to: LITE_INPUTS_PATH, count: waiting.filing, icon: <Inbox aria-hidden size={16} />, tone: "gold", label: text("wait_filing"), wait: false },
    { kind: "overdue", to: deadlinesLink, count: waiting.overdue, icon: <Clock aria-hidden size={16} />, tone: "red", label: text("wait_overdue"), wait: pending },
    { kind: "verify", to: deadlinesLink, count: waiting.verify, icon: <ShieldCheck aria-hidden size={16} />, tone: "amber", label: text("wait_verify"), wait: false },
  ];
  return <section className="lw-dnes-panel" aria-labelledby="lw-klient-waiting">
    <h2 id="lw-klient-waiting" className="lw-dnes-h2">{text("tile_waiting")}</h2>
    <div className="lw-dnes-minis">
      {minis.map((mini) => <Link key={mini.kind} className="lw-dnes-mini" to={mini.to} data-tone={mini.tone} data-zero={!mini.wait && mini.count === 0 || undefined} data-lawoss-waiting={mini.kind}>
        <span className="lw-dnes-mini-icon">{mini.icon}</span>
        {mini.wait ? <Skeleton small /> : <b>{mini.count}</b>}
        <span>{mini.label}</span>
      </Link>)}
    </div>
    {inputs !== undefined ? <InputsLine counts={inputs} failed={inputsFailed} evidence={evidence} text={text} /> : null}
    {tasks > 0 ? <Link className="lw-dnes-tasks-row lw-klient-tasks" to={deadlinesLink} data-lawoss-tasks-count={tasks}>
      <span>{text("tasks_row", { count: tasks })}</span>
      <span className="lw-dnes-tasks-link">{text("nav_deadlines_tasks")}<ArrowRight aria-hidden size={14} /></span>
    </Link> : null}
  </section>;
}

/** Vstupy z `VSTUPY.md` jedným riadkom; bez registra „neevidované“, nečitateľný register „nenačítané“, nie nula. */
function InputsLine({ counts, failed, evidence, text }: { counts: InputCounts | null; failed: boolean; evidence: number; text: Text }) {
  const total = counts ? counts.processed + counts.waiting + counts.unfiled : 0;
  return <p className="lw-klient-inputs" data-lawoss-inputs={counts ? total : failed ? "not_loaded" : "unrecorded"} data-lawoss-inputs-partial={counts && failed ? "" : undefined}>
    <span className="lw-klient-inputs-title">{text("inputs_ring_title")}</span>
    {counts ? <>
      <span><b>{counts.processed}</b> {text("inputs_processed")}</span>
      <span><b>{counts.waiting}</b> {text("inputs_waiting")}</span>
      <span><b>{counts.unfiled}</b> {text("inputs_unfiled")}</span>
    </> : <span>{text(failed ? "inputs_not_loaded" : "inputs_unrecorded")}</span>}
    <span>{text("client_overview_evidence")} <b>{evidence}</b></span>
    {counts && failed ? <span className="lw-klient-inputs-note" role="note">{text("inputs_partial")}</span> : null}
  </p>;
}

/** Lehoty klienta v štýle „Čo horí“: štvorček dní a štítok pôvodu, najviac päť, potom register lehôt klienta. */
function DeadlineList({ workspaceId, deadlines, todayIso, locale, text, evidence, readFailed }: { workspaceId: string; deadlines: readonly UpcomingDeadline[]; todayIso: string; locale: Language; text: Text;
  evidence?: { recorded: number; unrecorded: number }; readFailed: boolean }) {
  const { rows, more } = clientDeadlineRows(deadlines, todayIso, DEADLINE_ROWS);
  const unrecorded = !readFailed && evidence?.recorded === 0;
  return <section className="lw-dnes-panel" aria-labelledby="lw-klient-deadlines">
    <h2 id="lw-klient-deadlines" className="lw-dnes-h2">{text("client_overview_deadlines")}</h2>
    {rows.length === 0 ? <p className="lw-today-callout" data-lawoss-deadlines={readFailed ? "not_loaded" : unrecorded ? "unrecorded" : undefined}>
      <Info aria-hidden size={15} /><span>{text(readFailed ? "deadlines_not_loaded" : unrecorded ? "deadlines_unrecorded" : "client_overview_no_deadlines")}</span>
    </p> : <ul className="lw-dnes-list">
      {rows.map((row) => <li key={row.key}>
        <Link className="lw-dnes-item" data-kind="deadline" data-invalid={row.daysLeft === null || undefined}
          to={row.deadline.invalid ? liteMatterLink(row.deadline.matter.path) : liteDeadlineLink(row.deadline.matter.path, row.deadline.recordId, row.deadline.date)}>
          <DayBox daysLeft={row.daysLeft} tone={row.tone} text={text} />
          <span className="lw-dnes-item-text">
            <b title={deadlineText(row.deadline)}>{deadlineText(row.deadline)}</b>
            <span>{row.deadline.matter.title}{row.deadline.invalid ? <span className="lw-today-raw"> · {row.deadline.raw ?? row.deadline.date}</span> : <> · {formatDay(row.deadline.date, locale)}</>}</span>
          </span>
          <span className="lw-dnes-pill" data-tone={row.origin === "instruction" ? "amber" : "neutral"}>{text(row.origin === "instruction" ? "origin_instruction" : "origin_recorded")}</span>
        </Link>
      </li>)}
    </ul>}
    {/* #242: prípady bez evidovaných lehôt ostanú viditeľné tichým riadkom, aj keď iné prípady lehoty majú. */}
    {!readFailed && evidence && evidence.recorded > 0 && evidence.unrecorded > 0
      ? <p className="lw-dnes-quiet" data-lawoss-deadlines="partial"><Info aria-hidden size={13} />{text("deadlines_partial_note", { count: evidence.unrecorded })}</p> : null}
    <Link to={clientDeadlinesLink(workspaceId)} className="lw-dnes-more" data-lawoss-more="deadlines">{more > 0 ? `${text("more_items", { count: more })} · ` : ""}{text("client_deadlines_all")}</Link>
  </section>;
}

/** Úlohy v jednom zozname naprieč prípadmi, aj tie bez termínu (skúška 30. 11. 2026: tri úlohy v pamäti, na stránke žiadna). */
const TASKS_SHOWN = 6;
function OpenTasks({ matters, locale, text }: { matters: readonly MatterOverview[]; locale: Language; text: Text }) {
  const tasks = matters.flatMap((matter) => matter.openTasks.map((task) => ({ task, matter })))
    .sort((a, b) => (a.task.due ?? "9999").localeCompare(b.task.due ?? "9999") || a.task.title.localeCompare(b.task.title, locale));
  if (!tasks.length) return null;
  return <section className="lw-dnes-panel lw-klient-open-tasks" aria-labelledby="lw-klient-open-tasks" data-lawoss-open-tasks={tasks.length}>
    <h2 id="lw-klient-open-tasks" className="lw-dnes-h2">{text("open_tasks_title")}<span className="lw-klient-count">{tasks.length}</span></h2>
    <ul className="lw-dnes-list">
      {tasks.slice(0, TASKS_SHOWN).map(({ task, matter }) => <li key={`${matter.path}:${task.id}`}>
        <Link className="lw-dnes-item" to={liteMatterLink(matter.path)} data-lawoss-open-task={task.id}>
          <span className="lw-dnes-mini-icon" aria-hidden><Square size={15} /></span>
          <span className="lw-dnes-item-text"><b title={task.title}>{task.title}</b><span>{matter.title}</span></span>
          <small className="lw-klient-when">{task.invalid ? `? ${task.due?.trim() ?? ""}`.trim() : task.due ? formatDay(task.due.slice(0, 10), locale) : text("card_no_date")}</small>
        </Link>
      </li>)}
    </ul>
    {tasks.length > TASKS_SHOWN ? <p className="lw-dnes-quiet">{text("more_items", { count: tasks.length - TASKS_SHOWN })}</p> : null}
  </section>;
}

/** „Pokračovať“: posledné chaty klienta, ktoré už načítal bočný panel; dokumenty nie (nemajú poradie podľa času). */
function ContinueChats({ workspaceId, chats, locale, text }: { workspaceId: string; chats: readonly RecentChat[]; locale: Language; text: Text }) {
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric" });
  return <section className="lw-dnes-panel lw-klient-continue" aria-labelledby="lw-klient-continue">
    <h2 id="lw-klient-continue" className="lw-dnes-h2">{text("continue_title")}</h2>
    <ul className="lw-dnes-list">
      {chats.map((item) => <li key={item.id}>
        <Link className="lw-dnes-item" to={workspaceSessionRoute(workspaceId, item.id)} data-lawoss-chat={item.id}>
          <span className="lw-dnes-mini-icon" aria-hidden><MessageSquare size={16} /></span>
          <span className="lw-dnes-item-text"><b title={item.title}>{item.title}</b></span>
          {item.updated ? <small className="lw-klient-when">{day.format(new Date(item.updated))}</small> : null}
        </Link>
      </li>)}
    </ul>
  </section>;
}

/** Pripojené priečinky na konci stránky, predvolene zbalené; panel ich otvorí („Pripojené priečinky“ v paneli). */
function FoldersDisclosure({ workspaceId, text, children }: { workspaceId: string; text: Text; children: ReactNode }) {
  const focused = useLinkedFoldersFocus() === workspaceId;
  const [open, setOpen] = useState(false);
  const shown = open || focused;
  return <section className="lw-klient-folders" data-lawoss-client-folders={shown ? "open" : "closed"}>
    <button type="button" className="lw-dnes-tasks-row lw-klient-folders-toggle" aria-expanded={shown} onClick={() => {
      // Otvorené z panela: zatvorenie zabudne aj zvýraznenie, inak by sa riadok hneď znova otvoril.
      if (shown && focused) focusLinkedFolders(null);
      setOpen(!shown);
    }}>
      <span>{text("linked_folders_title")}</span>
      <ChevronRight aria-hidden size={14} className="lw-klient-chevron" />
    </button>
    {shown ? <div className="lw-klient-folders-body">{children}</div> : null}
  </section>;
}
