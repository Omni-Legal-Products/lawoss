/** @jsxImportSource react */
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Pin,
  RefreshCw,
  Scale,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useReducedMotion } from "motion/react";
import type {
  CommentaryCatalogItem,
  CommentaryNewsResponse,
  CommentaryCatalogResponse,
  CommentaryCrossRef,
  CommentaryLawDetail,
  CommentaryProvisionDetail,
  CommentarySearchHit,
  CommentarySupplementKind,
  PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { homeRoute } from "@/react-app/shell/workspace-routes";
import { requestHomePrefill } from "../../lite/home-prefill";
import {
  buildAskAgentPrompt,
  buildCitationText,
  buildVerifyDiffPrompt,
  EXTRA_JURISDICTION_PRESETS,
  formatCacheBytes,
  groupProvisionsByChapter,
  jurisdictionBadge,
  partitionCatalog,
  PRIMARY_JURISDICTION_PRESETS,
} from "./commentary-model";
import {
  useCommentaryState,
  type CommentarySupplementOrCase,
  type SearchMode,
  type VerificationEntry,
} from "./use-commentary";
import { readCommentaryNotify, setCommentaryNotify, useCommentaryNews } from "./use-commentary-news";
import "../../lite/pages/okf-glass.css";
import "./commentary.css";

export interface CommentaryViewProps {
  locale: Language;
  connectionError?: string | null;
  jurisdiction: string;
  onChangeJurisdiction?: (jurisdiction: string) => void;
  searchQuery: string;
  onChangeSearchQuery?: (query: string) => void;
  searchMode: SearchMode;
  onChangeSearchMode?: (mode: SearchMode) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  catalog: CommentaryCatalogResponse | null;
  catalogLoading?: boolean;
  catalogError?: string | null;
  searchHits: readonly CommentarySearchHit[];
  searchLoading?: boolean;
  selectedRepo: string;
  onSelectLaw?: (repo: string, provisionKey?: string) => void;
  onTogglePin?: (item: CommentaryCatalogItem) => void;
  onRefreshCatalog?: () => void;
  /** Nové a zmenené komentáre od poslednej návštevy (MČ 16. 12. 2026). */
  news?: CommentaryNewsResponse | null;
  onMarkNewsSeen?: (repos?: readonly string[]) => void;
  notifyEnabled?: boolean;
  onToggleNotify?: (enabled: boolean) => void;
  lawDetail: CommentaryLawDetail | null;
  lawLoading?: boolean;
  lawError?: string | null;
  onSyncLaw?: () => void;
  onClearLawCache?: (repo: string) => void;
  selectedProvisionKey: string;
  onSelectProvision?: (provisionKey: string) => void;
  provisionDetail: CommentaryProvisionDetail | null;
  provisionLoading?: boolean;
  provisionError?: string | null;
  sideDoc: CommentarySupplementOrCase;
  sideDocLoading?: boolean;
  onOpenSupplement?: (kind: CommentarySupplementKind) => void;
  onOpenCaseCard?: (cardId: string) => void;
  onCloseSideDoc?: () => void;
  verification?: VerificationEntry;
  onVerifyPrimary?: () => void;
  onOpenAgentPrompt?: (prompt: string) => void;
  onCopyCitation?: (text: string) => void;
  citationCopied?: boolean;
  downloadingPinned?: boolean;
  onDownloadPinned?: () => void;
}

export function CommentaryPage() {
  const locale = useLocale();
  const navigate = useNavigate();
  const state = useCommentaryState();
  const [citationCopied, setCitationCopied] = useState(false);
  const commentaryNews = useCommentaryNews(state.api);
  const [notifyEnabled, setNotifyEnabled] = useState(readCommentaryNotify);

  const handleOpenAgentPrompt = (prompt: string) => {
    requestHomePrefill(prompt);
    navigate(homeRoute());
  };

  const handleCopyCitation = (text: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    setCitationCopied(true);
    window.setTimeout(() => setCitationCopied(false), 2000);
  };

  return (
    <CommentaryView
      locale={locale}
      connectionError={state.connectionError}
      jurisdiction={state.jurisdiction}
      onChangeJurisdiction={state.setJurisdiction}
      searchQuery={state.searchQuery}
      onChangeSearchQuery={state.setSearchQuery}
      searchMode={state.searchMode}
      onChangeSearchMode={state.setSearchMode}
      searchInputRef={state.searchInputRef}
      catalog={state.catalog}
      catalogLoading={state.catalogLoading}
      catalogError={state.catalogError}
      searchHits={state.searchHits}
      searchLoading={state.searchLoading}
      selectedRepo={state.selectedRepo}
      onSelectLaw={state.selectLaw}
      onTogglePin={state.togglePin}
      onRefreshCatalog={state.handleRefreshCatalog}
      news={commentaryNews.news}
      onMarkNewsSeen={(repos) => void commentaryNews.markSeen(repos)}
      notifyEnabled={notifyEnabled}
      onToggleNotify={(enabled) => void setCommentaryNotify(enabled).then(setNotifyEnabled)}
      lawDetail={state.lawDetail}
      lawLoading={state.lawLoading}
      lawError={state.lawError}
      onSyncLaw={state.handleSyncSelectedLaw}
      onClearLawCache={state.handleClearLawCache}
      selectedProvisionKey={state.selectedProvisionKey}
      onSelectProvision={state.selectProvision}
      provisionDetail={state.provisionDetail}
      provisionLoading={state.provisionLoading}
      provisionError={state.provisionError}
      sideDoc={state.sideDoc}
      sideDocLoading={state.sideDocLoading}
      onOpenSupplement={state.openSupplement}
      onOpenCaseCard={state.openCaseCard}
      onCloseSideDoc={() => state.setSideDoc(null)}
      verification={state.verification}
      onVerifyPrimary={state.verifyCurrentProvision}
      onOpenAgentPrompt={handleOpenAgentPrompt}
      onCopyCitation={handleCopyCitation}
      citationCopied={citationCopied}
      downloadingPinned={state.downloadingPinned}
      onDownloadPinned={state.downloadPinned}
    />
  );
}

export function CommentaryView(props: CommentaryViewProps) {
  const { locale } = props;
  const still = useReducedMotion() ?? false;
  const [showMoreCountries, setShowMoreCountries] = useState(
    EXTRA_JURISDICTION_PRESETS.some((code) => code === props.jurisdiction),
  );

  return (
    <div
      className="lw-cm-root"
      data-lawoss-commentary="root"
      data-view={props.selectedRepo ? "reader" : "library"}
      data-reduced-motion={still ? "true" : undefined}
    >
      {props.connectionError ? (
        <div className="lw-cm-banner" data-tone="danger" role="alert">
          <AlertTriangle size={16} aria-hidden />
          <span>{t(props.connectionError, locale)}</span>
        </div>
      ) : null}
      {props.selectedRepo ? (
        <ReaderView {...props} />
      ) : (
        <LibraryView
          {...props}
          showMoreCountries={showMoreCountries}
          onToggleMoreCountries={() => setShowMoreCountries((v) => !v)}
        />
      )}
    </div>
  );
}

/* ── Polica: úvod s vyhľadávaním, pripnutými kódexmi a postupom ───────────── */

const COLUMN_LIMITS = { rail: { min: 200, max: 560, initial: 272 }, aside: { min: 260, max: 600, initial: 340 } } as const;
const COLUMNS_KEY = "lawoss.commentary.columns";

type ColumnWidths = { rail: number; aside: number };

function clampColumn(side: keyof ColumnWidths, width: number): number {
  const limit = COLUMN_LIMITS[side];
  return Math.round(Math.min(limit.max, Math.max(limit.min, width)));
}

/** Šírka stĺpca s kapitolami a bočného panelu čítačky, pamätaná medzi spusteniami (MČ 16. 12. 2026). */
function useColumnWidths(): [ColumnWidths, (update: (prev: ColumnWidths) => ColumnWidths) => void] {
  const [columns, setColumnsState] = useState<ColumnWidths>(() => {
    const initial = { rail: COLUMN_LIMITS.rail.initial, aside: COLUMN_LIMITS.aside.initial };
    try {
      const saved = JSON.parse(window.localStorage.getItem(COLUMNS_KEY) ?? "null") as Partial<ColumnWidths> | null;
      if (!saved) return initial;
      return {
        rail: typeof saved.rail === "number" ? clampColumn("rail", saved.rail) : initial.rail,
        aside: typeof saved.aside === "number" ? clampColumn("aside", saved.aside) : initial.aside,
      };
    } catch {
      return initial;
    }
  });
  const setColumns = (update: (prev: ColumnWidths) => ColumnWidths) =>
    setColumnsState((prev) => {
      const raw = update(prev);
      const next = { rail: clampColumn("rail", raw.rail), aside: clampColumn("aside", raw.aside) };
      try {
        window.localStorage.setItem(COLUMNS_KEY, JSON.stringify(next));
      } catch {
        // Bez úložiska platí šírka do zatvorenia okna.
      }
      return next;
    });
  return [columns, setColumns];
}

/** Ťahadlo na okraji stĺpca: myš, šípky po 16 px, dvojklik vráti pôvodnú šírku. */
function ColumnResizer(props: { side: keyof ColumnWidths; width: number; label: string; onResize: (width: number) => void }) {
  const { side, width, onResize } = props;
  const direction = side === "rail" ? 1 : -1;
  const limit = COLUMN_LIMITS[side];
  return (
    <div
      className="lw-cm-resizer"
      data-side={side}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuemin={limit.min}
      aria-valuemax={limit.max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const target = event.currentTarget;
        const startX = event.clientX;
        const startWidth = width;
        target.setPointerCapture(event.pointerId);
        target.dataset.dragging = "";
        const move = (moveEvent: PointerEvent) => onResize(startWidth + direction * (moveEvent.clientX - startX));
        const end = () => {
          delete target.dataset.dragging;
          target.removeEventListener("pointermove", move);
          target.removeEventListener("pointerup", end);
          target.removeEventListener("pointercancel", end);
        };
        target.addEventListener("pointermove", move);
        target.addEventListener("pointerup", end);
        target.addEventListener("pointercancel", end);
      }}
      onDoubleClick={() => onResize(limit.initial)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        onResize(width + (event.key === "ArrowRight" ? 16 : -16) * direction);
      }}
    />
  );
}

/** Pás noviniek nad policou: čo pribudlo a čo sa zmenilo, s odkazom na každý komentár. */
function NewsStrip(props: CommentaryViewProps) {
  const { locale, news } = props;
  if (!news || news.items.length === 0) return null;
  return (
    <section className="lw-cm-news" data-lawoss-commentary="news" aria-live="polite">
      <div className="lw-cm-news-head">
        <Sparkles size={15} aria-hidden />
        <strong>{t("lawoss.commentary.news.title", locale)}</strong>
        <span className="lw-cm-news-sum">
          {t("lawoss.commentary.news.summary", locale, { added: news.newCount, updated: news.updatedCount })}
        </span>
        <div className="lw-cm-h2row-actions">
          <label className="lw-cm-news-notify">
            <input
              type="checkbox"
              checked={props.notifyEnabled === true}
              onChange={(event) => props.onToggleNotify?.(event.currentTarget.checked)}
            />
            {t("lawoss.commentary.news.notify", locale)}
          </label>
          <button type="button" className="lw-cm-btn lw-cm-btn-ghost" onClick={() => props.onMarkNewsSeen?.()}>
            <Check size={14} aria-hidden />
            {t("lawoss.commentary.news.mark_seen", locale)}
          </button>
        </div>
      </div>
      <ul className="lw-cm-news-list">
        {news.items.map((entry) => (
          <li key={entry.repo}>
            <button
              type="button"
              className="lw-cm-news-item"
              data-kind={entry.kind}
              onClick={() => {
                props.onMarkNewsSeen?.([entry.repo]);
                props.onSelectLaw?.(entry.repo);
              }}
            >
              <span className="lw-cm-jur-badge" data-jur={entry.item.jurisdiction}>
                {jurisdictionBadge(entry.item.jurisdiction)}
              </span>
              <span className="lw-cm-news-title">{entry.item.title}</span>
              <span className="lw-cm-news-kind" data-kind={entry.kind}>
                {t(
                  entry.kind === "new"
                    ? "lawoss.commentary.news.new"
                    : entry.autoUpdated
                      ? "lawoss.commentary.news.auto_updated"
                      : "lawoss.commentary.news.updated",
                  locale,
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Pripnutý = plný zlatý špendlík, nepripnutý = obrys (nie preškrtnutý, ten čítal ako „pripnuté“). */
function PinMark({ pinned, size }: { pinned: boolean; size: number }) {
  // Animácia len po zmene (MČ 16. 12. 2026), nie pri prvom vykreslení; `key` ju pri každom ťuknutí spustí znova.
  const previous = useRef(pinned);
  const [motion, setMotion] = useState<{ kind: "pin" | "unpin"; n: number } | null>(null);
  useEffect(() => {
    if (previous.current === pinned) return;
    previous.current = pinned;
    setMotion((current) => ({ kind: pinned ? "pin" : "unpin", n: (current?.n ?? 0) + 1 }));
  }, [pinned]);
  return (
    <span key={motion?.n ?? 0} className="lw-cm-pinmark" data-motion={motion?.kind}>
      <Pin size={size} aria-hidden fill={pinned ? "currentColor" : "none"} />
    </span>
  );
}

function LibraryView(
  props: CommentaryViewProps & { showMoreCountries: boolean; onToggleMoreCountries: () => void },
) {
  const { locale } = props;
  const [showAll, setShowAll] = useState(false);
  const items = props.catalog?.items ?? [];
  const { pinned, others } = useMemo(() => partitionCatalog(items), [items]);
  // Kódex odopnutý z police ostane na mieste stlmený s „Pripnúť späť“, kým advokát stránku neopustí
  // (MČ 16. 12. 2026: po kliknutí na špendlík karty z police bez slova zmizli).
  const [unpinnedHere, setUnpinnedHere] = useState<ReadonlySet<string>>(() => new Set());
  const shelf = useMemo(
    () => partitionCatalog(items.map((item) => (unpinnedHere.has(item.repo) && !item.pinned ? { ...item, pinned: true } : item))).pinned,
    [items, unpinnedHere],
  );
  const toggleShelfPin = (item: CommentaryCatalogItem) => {
    const real = items.find((entry) => entry.repo === item.repo) ?? item;
    if (real.pinned) setUnpinnedHere((prev) => new Set(prev).add(real.repo));
    props.onTogglePin?.(real);
  };
  const pinnedRemote = pinned.filter((item) => item.syncState !== "indexed");
  const pinnedReady = pinned.length - pinnedRemote.length;
  const query = props.searchQuery.trim();
  const ftsActive = props.searchMode === "fts" && Boolean(query);
  const lawsFiltered = props.searchMode === "laws" && Boolean(query);
  const visibleOthers = showAll || lawsFiltered ? others : others.slice(0, 12);

  return (
    <div className="lw-cm-library">
      <section className="lw-cm-hero" data-lawoss-commentary="hero">
        <div className="lw-cm-hero-main">
          <div className="lw-cm-eyebrow">{t("lawoss.commentary.hero.eyebrow", locale)}</div>
          <h1 className="lw-cm-hero-title">
            {t("lawoss.commentary.hero.title_a", locale)}
            <br />
            <em>{t("lawoss.commentary.hero.title_b", locale)}</em>
          </h1>
          <p className="lw-cm-hero-lead">{t("lawoss.commentary.hero.lead", locale)}</p>
          <OmniSearch {...props} />
        </div>
        <div className="lw-cm-hero-side">
          <JurisdictionSwitch
            locale={locale}
            jurisdiction={props.jurisdiction}
            onChange={props.onChangeJurisdiction}
            showMore={props.showMoreCountries}
            onToggleMore={props.onToggleMoreCountries}
          />
          <LibraryRing locale={locale} catalog={props.catalog} pinned={pinned.length} pinnedReady={pinnedReady} />
        </div>
      </section>

      {ftsActive ? (
        <FtsResults {...props} />
      ) : (
        <>
          {!lawsFiltered ? (
            <>
            <NewsStrip {...props} />
            <section className="lw-cm-shelf-wrap" data-lawoss-commentary="pinned">
              <div className="lw-cm-h2row">
                <h2>{t("lawoss.commentary.pinned_title", locale)}</h2>
                <span className="lw-cm-note">{t("lawoss.commentary.shelf.note", locale)}</span>
                <div className="lw-cm-h2row-actions">
                  <button
                    type="button"
                    className="lw-cm-btn lw-cm-btn-ghost"
                    onClick={() => props.onRefreshCatalog?.()}
                    disabled={props.catalogLoading}
                    title={t("lawoss.commentary.refresh_catalog", locale)}
                  >
                    <RefreshCw size={14} className={props.catalogLoading ? "lw-cm-spin" : undefined} aria-hidden />
                    <span>{t("lawoss.commentary.refresh_catalog", locale)}</span>
                  </button>
                  {pinnedRemote.length > 0 ? (
                    <button
                      type="button"
                      className="lw-today-primary"
                      data-lawoss-commentary="download-pinned"
                      disabled={props.downloadingPinned}
                      onClick={() => props.onDownloadPinned?.()}
                    >
                      {props.downloadingPinned ? (
                        <RefreshCw size={15} className="lw-cm-spin" aria-hidden />
                      ) : (
                        <Download size={15} aria-hidden />
                      )}
                      <span>{t("lawoss.commentary.shelf.download_all", locale, { count: pinnedRemote.length })}</span>
                    </button>
                  ) : pinned.length > 0 ? (
                    <span className="lw-cm-ready">
                      <CheckCircle2 size={14} aria-hidden />
                      {t("lawoss.commentary.shelf.all_ready", locale)}
                    </span>
                  ) : null}
                </div>
              </div>
              {shelf.length === 0 ? (
                <p className="lw-cm-muted lw-cm-shelf-empty">
                  {props.catalogLoading
                    ? t("lawoss.commentary.loading_catalog", locale)
                    : t("lawoss.commentary.shelf.empty", locale)}
                </p>
              ) : (
                <ul className="lw-cm-shelf">
                  {shelf.map((item, idx) => (
                    <BookTile
                      key={item.repo}
                      index={idx}
                      item={item}
                      locale={locale}
                      unpinned={!items.find((entry) => entry.repo === item.repo)?.pinned}
                      onOpen={() => props.onSelectLaw?.(item.repo)}
                      onTogglePin={() => toggleShelfPin(item)}
                    />
                  ))}
                </ul>
              )}
            </section>
            </>
          ) : null}

          <div className="lw-cm-library-row">
            <section className="lw-cm-panel" data-lawoss-commentary="catalog">
              <div className="lw-cm-h2row">
                <h2>
                  {lawsFiltered
                    ? t("lawoss.commentary.results.laws", locale)
                    : t("lawoss.commentary.all_laws_title", locale)}
                </h2>
                <span className="lw-cm-count">{lawsFiltered ? items.length : others.length}</span>
              </div>
              {props.catalogError ? (
                <p className="lw-cm-error" role="alert">
                  {props.catalogError}
                </p>
              ) : null}
              {props.catalogLoading && items.length === 0 ? (
                <p className="lw-cm-muted">{t("lawoss.commentary.loading_catalog", locale)}</p>
              ) : (lawsFiltered ? items : visibleOthers).length === 0 ? (
                <p className="lw-cm-muted">{t("lawoss.commentary.empty_catalog", locale)}</p>
              ) : (
                <ul className="lw-cm-law-list">
                  {(lawsFiltered ? items : visibleOthers).map((item) => (
                    <LawListItem
                      key={item.repo}
                      item={item}
                      locale={locale}
                      onSelect={() => props.onSelectLaw?.(item.repo)}
                      onTogglePin={() => props.onTogglePin?.(item)}
                    />
                  ))}
                </ul>
              )}
              {!lawsFiltered && others.length > visibleOthers.length ? (
                <button type="button" className="lw-cm-more" onClick={() => setShowAll(true)}>
                  {t("lawoss.commentary.catalog.show_all", locale, { count: others.length })}
                  <ChevronDown size={14} aria-hidden />
                </button>
              ) : null}
            </section>
            {!lawsFiltered ? <HowItWorks locale={locale} /> : null}
          </div>
        </>
      )}
    </div>
  );
}

function OmniSearch(props: CommentaryViewProps) {
  const { locale } = props;
  return (
    <div className="lw-cm-omni-wrap">
      <label className="lw-cm-omni">
        <Search size={18} className="lw-cm-omni-icon" aria-hidden />
        <input
          ref={props.searchInputRef}
          type="search"
          value={props.searchQuery}
          onChange={(e) => props.onChangeSearchQuery?.(e.target.value)}
          placeholder={
            props.searchMode === "fts"
              ? t("lawoss.commentary.search_fts_placeholder", locale)
              : t("lawoss.commentary.search_laws_placeholder", locale)
          }
          aria-label={t("lawoss.commentary.search_aria", locale)}
        />
        <kbd className="lw-cm-kbd" aria-hidden>
          /
        </kbd>
      </label>
      <div className="lw-cm-mode-switch" role="tablist" aria-label={t("lawoss.commentary.search_mode_label", locale)}>
        {(["laws", "fts"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            role="tab"
            aria-selected={props.searchMode === mode}
            className="lw-cm-seg-btn"
            data-active={props.searchMode === mode || undefined}
            onClick={() => props.onChangeSearchMode?.(mode)}
          >
            {t(mode === "laws" ? "lawoss.commentary.mode_laws" : "lawoss.commentary.mode_fts", locale)}
          </button>
        ))}
      </div>
    </div>
  );
}

function JurisdictionSwitch({
  locale,
  jurisdiction,
  onChange,
  showMore,
  onToggleMore,
}: {
  locale: Language;
  jurisdiction: string;
  onChange?: (value: string) => void;
  showMore: boolean;
  onToggleMore: () => void;
}) {
  return (
    <div className="lw-cm-jurisdictions">
      <div className="lw-cm-seg" role="radiogroup" aria-label={t("lawoss.commentary.jurisdiction_label", locale)}>
        {PRIMARY_JURISDICTION_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            role="radio"
            aria-checked={jurisdiction === preset}
            className="lw-cm-seg-btn"
            data-active={jurisdiction === preset || undefined}
            onClick={() => onChange?.(preset)}
          >
            {t(`lawoss.commentary.jurisdiction.${preset.replace(",", "_")}`, locale)}
          </button>
        ))}
        <button type="button" className="lw-cm-seg-btn" aria-expanded={showMore} onClick={onToggleMore}>
          <Globe size={12} aria-hidden />
          <span>{t("lawoss.commentary.jurisdiction.more", locale)}</span>
        </button>
      </div>
      {showMore ? (
        <div className="lw-cm-chip-row">
          {EXTRA_JURISDICTION_PRESETS.map((code) => (
            <button
              key={code}
              type="button"
              className="lw-cm-chip"
              data-active={jurisdiction === code || undefined}
              onClick={() => onChange?.(code)}
            >
              {code.toUpperCase()}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function LibraryRing({
  locale,
  catalog,
  pinned,
  pinnedReady,
}: {
  locale: Language;
  catalog: CommentaryCatalogResponse | null;
  pinned: number;
  pinnedReady: number;
}) {
  const circumference = 2 * Math.PI * 50;
  const share = pinned > 0 ? pinnedReady / pinned : 0;
  const total = catalog?.totalCount ?? 0;
  return (
    <div className="lw-cm-ring" data-lawoss-commentary="stats">
      <svg viewBox="0 0 120 120" aria-hidden>
        <defs>
          <linearGradient id="lw-cm-ring-gold" x1="0" x2="1">
            <stop offset="0" stopColor="#b98d3f" />
            <stop offset="0.5" stopColor="#f7de94" />
            <stop offset="1" stopColor="#d0a24b" />
          </linearGradient>
        </defs>
        <circle cx="60" cy="60" r="50" className="lw-cm-ring-track" />
        <circle
          cx="60"
          cy="60"
          r="50"
          className="lw-cm-ring-arc"
          stroke="url(#lw-cm-ring-gold)"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - share)}
          transform="rotate(-90 60 60)"
        />
      </svg>
      <div className="lw-cm-ring-center">
        <strong>{total.toLocaleString(locale)}</strong>
        <span>{t("lawoss.commentary.stats.total", locale)}</span>
      </div>
      <dl className="lw-cm-ring-legend">
        <div>
          <dt>
            <i data-tone="gold" />
            {t("lawoss.commentary.stats.pinned_ready", locale)}
          </dt>
          <dd>
            {pinnedReady}/{pinned}
          </dd>
        </div>
        <div>
          <dt>
            <i data-tone="ok" />
            {t("lawoss.commentary.stats.downloaded", locale)}
          </dt>
          <dd>{catalog?.indexedCount ?? 0}</dd>
        </div>
        <div>
          <dt>
            <i data-tone="calm" />
            {t("lawoss.commentary.stats.disk", locale)}
          </dt>
          <dd>{formatCacheBytes(catalog?.cacheBytes ?? 0)}</dd>
        </div>
      </dl>
    </div>
  );
}

function BookTile({
  item,
  index,
  locale,
  onOpen,
  onTogglePin,
  unpinned = false,
}: {
  item: CommentaryCatalogItem;
  index: number;
  locale: Language;
  onOpen: () => void;
  onTogglePin: () => void;
  /** Práve odopnutý: ostáva na polici stlmený, špendlík ho pripne späť. */
  unpinned?: boolean;
}) {
  const ready = item.syncState === "indexed";
  const abbr = item.shortCode ?? item.lawNumber?.split(" ")[0] ?? item.title.slice(0, 3);
  return (
    <li className="lw-cm-book" data-ready={ready || undefined} data-unpinned={unpinned || undefined} style={{ "--i": index } as CSSProperties}>
      <button type="button" className="lw-cm-book-open" onClick={onOpen}>
        <span className="lw-cm-jur-badge" data-jur={item.jurisdiction}>
          {jurisdictionBadge(item.jurisdiction)}
        </span>
        <span className="lw-cm-book-abbr">{abbr}</span>
        <span className="lw-cm-book-title">{item.title}</span>
        {item.lawNumber ? <span className="lw-cm-book-num">{item.lawNumber}</span> : null}
        <span className="lw-cm-book-state" data-state={item.syncState}>
          {item.syncState === "syncing" ? (
            <span className="lw-cm-book-bar" aria-hidden>
              <i />
            </span>
          ) : ready ? (
            <CheckCircle2 size={13} aria-hidden />
          ) : (
            <Download size={13} aria-hidden />
          )}
          {ready
            ? t("lawoss.commentary.state.indexed", locale, { count: item.provisionCount })
            : t(`lawoss.commentary.state.${item.syncState}`, locale)}
        </span>
      </button>
      <button
        type="button"
        className="lw-cm-pin-btn lw-cm-book-pin"
        title={t(unpinned ? "lawoss.commentary.pin_back" : "lawoss.commentary.unpin", locale)}
        aria-label={t(unpinned ? "lawoss.commentary.pin_back" : "lawoss.commentary.unpin", locale)}
        aria-pressed={!unpinned}
        onClick={onTogglePin}
      >
        <PinMark pinned={!unpinned} size={13} />
      </button>
    </li>
  );
}

function HowItWorks({ locale }: { locale: Language }) {
  return (
    <section className="lw-cm-panel lw-cm-how" data-lawoss-commentary="how">
      <div className="lw-cm-h2row">
        <h2>{t("lawoss.commentary.steps.title", locale)}</h2>
      </div>
      <ol className="lw-cm-steps">
        {[1, 2, 3, 4].map((n) => (
          <li key={n} style={{ "--i": n } as CSSProperties}>
            <span className="lw-cm-step-n">{n}</span>
            <strong>{t(`lawoss.commentary.steps.${n}.title`, locale)}</strong>
            <span>{t(`lawoss.commentary.steps.${n}.desc`, locale)}</span>
          </li>
        ))}
      </ol>
      <p className="lw-cm-ai-warning">
        <AlertTriangle size={14} aria-hidden />
        <span>{t("lawoss.commentary.ai_warning", locale)}</span>
      </p>
    </section>
  );
}

function FtsResults(props: CommentaryViewProps) {
  const { locale } = props;
  return (
    <section className="lw-cm-panel" aria-label={t("lawoss.commentary.fts_results_title", locale)}>
      <div className="lw-cm-h2row">
        <h2>{t("lawoss.commentary.fts_results_title", locale)}</h2>
        <span className="lw-cm-count">{props.searchHits.length}</span>
      </div>
      {props.searchLoading ? (
        <p className="lw-cm-muted">{t("lawoss.commentary.searching", locale)}</p>
      ) : props.searchHits.length === 0 ? (
        <p className="lw-cm-muted">{t("lawoss.commentary.no_fts_hits", locale)}</p>
      ) : (
        <ul className="lw-cm-hit-list">
          {props.searchHits.map((hit, idx) => (
            <li key={`${hit.repo}:${hit.provisionKey}`} style={{ "--i": idx } as CSSProperties}>
              <button type="button" className="lw-cm-hit-item" onClick={() => props.onSelectLaw?.(hit.repo, hit.provisionKey)}>
                <span className="lw-cm-hit-par">{hit.provisionLabel}</span>
                <span className="lw-cm-hit-body">
                  <span className="lw-cm-hit-top">
                    <span className="lw-cm-jur-badge" data-jur={hit.jurisdiction}>
                      {jurisdictionBadge(hit.jurisdiction)}
                    </span>
                    <span className="lw-cm-hit-law">{hit.lawTitle}</span>
                  </span>
                  {hit.heading ? <span className="lw-cm-hit-heading">{hit.heading}</span> : null}
                  <span className="lw-cm-hit-snippet">{hit.snippet}</span>
                </span>
                <ArrowRight size={15} className="lw-cm-hit-go" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function LawListItem({
  item,
  locale,
  onSelect,
  onTogglePin,
}: {
  item: CommentaryCatalogItem;
  locale: Language;
  onSelect: () => void;
  onTogglePin: () => void;
}) {
  return (
    <li className="lw-cm-law-row">
      <button type="button" className="lw-cm-law-btn" onClick={onSelect}>
        <span className="lw-cm-jur-badge" data-jur={item.jurisdiction}>
          {jurisdictionBadge(item.jurisdiction)}
        </span>
        <span className="lw-cm-law-title">{item.title}</span>
        {item.lawNumber ? <span className="lw-cm-law-num">{item.lawNumber}</span> : null}
        <span className="lw-cm-sync-dot" data-state={item.syncState} title={t(`lawoss.commentary.sync.${item.syncState}`, locale)} />
      </button>
      <button
        type="button"
        className="lw-cm-pin-btn"
        title={item.pinned ? t("lawoss.commentary.unpin", locale) : t("lawoss.commentary.pin", locale)}
        aria-label={item.pinned ? t("lawoss.commentary.unpin", locale) : t("lawoss.commentary.pin", locale)}
        aria-pressed={item.pinned}
        onClick={onTogglePin}
      >
        <PinMark pinned={item.pinned} size={14} />
      </button>
    </li>
  );
}

/* ── Čítačka: os predpisu, paragraf a overenie ──────────────────────────────── */

function ReaderView(props: CommentaryViewProps) {
  const [columns, setColumns] = useColumnWidths();
  const { locale } = props;
  const [lawFilter, setLawFilter] = useState("");
  const law = props.lawDetail;
  const item = law?.item ?? props.catalog?.items.find((entry) => entry.repo === props.selectedRepo) ?? null;
  const chapterGroups = useMemo(
    () => (law ? groupProvisionsByChapter(law.chapters, law.provisions, lawFilter) : []),
    [law, lawFilter],
  );
  const notice = t("lawoss.commentary.secondary_notice", locale);

  return (
    <div className="lw-cm-reader-shell">
      <header className="lw-cm-readerbar">
        <button type="button" className="lw-cm-btn lw-cm-btn-ghost" data-lawoss-commentary="back" onClick={() => props.onSelectLaw?.("")}>
          <ArrowLeft size={14} aria-hidden />
          <span>{t("lawoss.commentary.reader.back", locale)}</span>
        </button>
        <div className="lw-cm-crumb">
          {item ? (
            <span className="lw-cm-jur-badge" data-jur={item.jurisdiction}>
              {jurisdictionBadge(item.jurisdiction)}
            </span>
          ) : null}
          <strong>{item?.title ?? props.selectedRepo}</strong>
          {item?.lawNumber ? <span className="lw-cm-muted">{item.lawNumber}</span> : null}
        </div>
        {item ? (
          <div className="lw-cm-readerbar-actions">
            <button
              type="button"
              className="lw-cm-icon-btn"
              aria-pressed={item.pinned}
              title={item.pinned ? t("lawoss.commentary.unpin", locale) : t("lawoss.commentary.pin", locale)}
              aria-label={item.pinned ? t("lawoss.commentary.unpin", locale) : t("lawoss.commentary.pin", locale)}
              onClick={() => props.onTogglePin?.(item)}
            >
              <PinMark pinned={item.pinned} size={15} />
            </button>
            <button
              type="button"
              className="lw-cm-icon-btn"
              title={t("lawoss.commentary.resync_law", locale)}
              aria-label={t("lawoss.commentary.resync_law", locale)}
              onClick={() => props.onSyncLaw?.()}
            >
              <RefreshCw size={15} aria-hidden />
            </button>
            {item.syncState === "indexed" ? (
              <button
                type="button"
                className="lw-cm-icon-btn"
                title={t("lawoss.commentary.clear_cache", locale)}
                aria-label={t("lawoss.commentary.clear_cache", locale)}
                onClick={() => props.onClearLawCache?.(item.repo)}
              >
                <Trash2 size={15} aria-hidden />
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      {props.lawLoading ? (
        <div className="lw-cm-downloading" data-lawoss-commentary="downloading">
          <div className="lw-cm-dl-book" aria-hidden>
            <span />
            <span />
            <span>§</span>
          </div>
          <strong>{t("lawoss.commentary.syncing_law", locale)}</strong>
          <span className="lw-cm-dl-bar" aria-hidden>
            <i />
          </span>
        </div>
      ) : props.lawError ? (
        <div className="lw-cm-empty-state">
          <AlertTriangle size={20} aria-hidden />
          <p className="lw-cm-error">{props.lawError}</p>
          <button type="button" className="lw-cm-btn" onClick={() => props.onSyncLaw?.()}>
            {t("lawoss.commentary.retry", locale)}
          </button>
        </div>
      ) : law ? (
        <div
          className="lw-cm-reader-grid"
          style={{ "--cm-rail-w": `${columns.rail}px`, "--cm-aside-w": `${columns.aside}px` } as CSSProperties}
        >
          <ColumnResizer
            side="rail"
            width={columns.rail}
            label={t("lawoss.commentary.resize_outline", locale)}
            onResize={(width) => setColumns((prev) => ({ ...prev, rail: width }))}
          />
          <ColumnResizer
            side="aside"
            width={columns.aside}
            label={t("lawoss.commentary.resize_aside", locale)}
            onResize={(width) => setColumns((prev) => ({ ...prev, aside: width }))}
          />
          <nav className="lw-cm-rail" aria-label={t("lawoss.commentary.outline_label", locale)}>
            <label className="lw-cm-filter">
              <Search size={14} aria-hidden />
              <input
                type="search"
                value={lawFilter}
                onChange={(e) => setLawFilter(e.target.value)}
                placeholder={t("lawoss.commentary.filter_provisions_placeholder", locale)}
                aria-label={t("lawoss.commentary.filter_provisions_placeholder", locale)}
              />
            </label>
            <div className="lw-cm-scroll">
              {chapterGroups.length === 0 ? (
                <p className="lw-cm-muted">{t("lawoss.commentary.no_provisions", locale)}</p>
              ) : (
                chapterGroups.map((group, idx) => {
                  const current = group.provisions.some((p) => p.provisionKey === props.selectedProvisionKey);
                  return (
                    <details
                      key={group.chapter?.filename ?? `orphan-${idx}`}
                      className="lw-cm-chapter"
                      data-current={current || undefined}
                      open={Boolean(lawFilter.trim()) || current || (!props.selectedProvisionKey && idx === 0)}
                    >
                      <summary className="lw-cm-chapter-title">
                        <span>{group.chapter?.title ?? t("lawoss.commentary.other_provisions", locale)}</span>
                        <span className="lw-cm-chapter-count">{group.provisions.length}</span>
                      </summary>
                      <ul className="lw-cm-prov-list">
                        {group.provisions.map((prov) => (
                          <li key={prov.provisionKey}>
                            <button
                              type="button"
                              className="lw-cm-prov-item"
                              data-active={props.selectedProvisionKey === prov.provisionKey || undefined}
                              onClick={() => props.onSelectProvision?.(prov.provisionKey)}
                            >
                              <span className="lw-cm-prov-label">{prov.provisionLabel}</span>
                              {prov.heading !== prov.provisionLabel ? <span className="lw-cm-prov-heading">{stripLabel(prov.heading, prov.provisionLabel)}</span> : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  );
                })
              )}
            </div>
          </nav>

          <main className="lw-cm-main" aria-label={t("lawoss.commentary.reader_label", locale)}>
            {props.sideDocLoading ? (
              <div className="lw-cm-empty-state">
                <RefreshCw size={18} className="lw-cm-spin" aria-hidden />
                <p>{t("lawoss.commentary.loading_doc", locale)}</p>
              </div>
            ) : props.sideDoc ? (
              <article className="lw-cm-article" data-lawoss-commentary="side-doc">
                <button type="button" className="lw-cm-btn lw-cm-btn-ghost" onClick={() => props.onCloseSideDoc?.()}>
                  <ArrowLeft size={14} aria-hidden />
                  <span>{t("lawoss.commentary.back_to_provision", locale)}</span>
                </button>
                <h1 className="lw-cm-doc-title">{props.sideDoc.data.title}</h1>
                {props.sideDoc.kind === "case" && (props.sideDoc.data.court || props.sideDoc.data.caseNumber) ? (
                  <p className="lw-cm-muted">
                    {[props.sideDoc.data.court, props.sideDoc.data.caseNumber, props.sideDoc.data.date].filter(Boolean).join(" · ")}
                  </p>
                ) : null}
                <div className="lw-cm-prose">
                  <CommentaryMarkdown markdown={props.sideDoc.data.markdown} />
                </div>
                <Disclaimer locale={locale} notice={notice} href={props.sideDoc.data.sourceUrl} />
              </article>
            ) : props.provisionLoading ? (
              <div className="lw-cm-skeleton" aria-hidden>
                <span style={{ width: "22%" }} />
                <span style={{ width: "30%", height: 54 }} />
                <span style={{ width: "60%" }} />
                <span style={{ width: "92%", height: 80 }} />
                <span style={{ width: "84%" }} />
              </div>
            ) : props.provisionError ? (
              <div className="lw-cm-empty-state">
                <AlertTriangle size={18} aria-hidden />
                <p className="lw-cm-error">{props.provisionError}</p>
              </div>
            ) : props.provisionDetail ? (
              <ProvisionArticle
                key={props.provisionDetail.provisionKey}
                locale={locale}
                provision={props.provisionDetail}
                notice={notice}
                verification={props.verification}
                citationCopied={Boolean(props.citationCopied)}
                onSelectProvision={props.onSelectProvision}
                onOpenAgentPrompt={props.onOpenAgentPrompt}
                onCopyCitation={props.onCopyCitation}
                onOpenCaseCard={props.onOpenCaseCard}
              />
            ) : (
              <div className="lw-cm-empty-state lw-cm-pick">
                <div className="lw-cm-dl-book" aria-hidden>
                  <span />
                  <span />
                  <span>§</span>
                </div>
                <h2>{t("lawoss.commentary.pick_provision", locale)}</h2>
                <p>{t("lawoss.commentary.pick_provision_hint", locale, { count: law.provisions.length })}</p>
              </div>
            )}
          </main>

          <aside className="lw-cm-aside" aria-label={t("lawoss.commentary.aside_label", locale)}>
            {props.provisionDetail && !props.sideDoc ? (
              <VerifySeal locale={locale} verification={props.verification} provision={props.provisionDetail} onVerify={props.onVerifyPrimary} />
            ) : null}
            {props.provisionDetail && props.provisionDetail.crossRefs.length > 0 && !props.sideDoc ? (
              <section className="lw-cm-aside-sec" data-lawoss-commentary="crossrefs">
                <h3>{t("lawoss.commentary.crossrefs_label", locale)}</h3>
                <div className="lw-cm-pill-wrap">
                  {props.provisionDetail.crossRefs.slice(0, 16).map((ref, idx) => (
                    <CrossRefChip key={`${ref.label}-${idx}`} xref={ref} onJump={(key) => props.onSelectProvision?.(key)} />
                  ))}
                </div>
              </section>
            ) : null}
            {law.supplements.length > 0 ? (
              <section className="lw-cm-aside-sec">
                <h3>{t("lawoss.commentary.supplements_title", locale)}</h3>
                <div className="lw-cm-docs">
                  {law.supplements.map((sup) => (
                    <button
                      key={sup.filename}
                      type="button"
                      className="lw-cm-doc-tile"
                      data-active={props.sideDoc?.kind === "supplement" && props.sideDoc.data.kind === sup.kind ? true : undefined}
                      onClick={() => props.onOpenSupplement?.(sup.kind)}
                    >
                      <FileText size={14} aria-hidden />
                      <span>{sup.title}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {law.caseCards.length > 0 ? (
              <section className="lw-cm-aside-sec">
                <h3>
                  {t("lawoss.commentary.case_cards_title", locale)} <span className="lw-cm-count">{law.caseCards.length}</span>
                </h3>
                <ul className="lw-cm-case-list">
                  {law.caseCards.slice(0, 40).map((card) => (
                    <li key={card.cardId}>
                      <button
                        type="button"
                        className="lw-cm-case-item"
                        data-active={props.sideDoc?.kind === "case" && props.sideDoc.data.cardId === card.cardId ? true : undefined}
                        onClick={() => props.onOpenCaseCard?.(card.cardId)}
                      >
                        <Scale size={13} aria-hidden />
                        <span className="lw-cm-case-text">
                          <strong>{card.caseNumber ?? card.title}</strong>
                          {card.court || card.date ? <span>{[card.court, card.date].filter(Boolean).join(" · ")}</span> : null}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <footer className="lw-cm-aside-foot">
              <Database size={13} aria-hidden />
              <span>
                {t("lawoss.commentary.reader.local", locale, {
                  count: law.provisions.length,
                  size: formatCacheBytes(law.item.sizeBytes),
                })}
              </span>
            </footer>
          </aside>
        </div>
      ) : null}
    </div>
  );
}

function stripLabel(heading: string, label: string): string {
  const trimmed = heading.startsWith(label) ? heading.slice(label.length).replace(/^\s*[—–\-:]\s*/, "") : heading;
  return trimmed || heading;
}

function Disclaimer({ locale, notice, href }: { locale: Language; notice: string; href: string }) {
  return (
    <footer className="lw-cm-disclaimer" data-lawoss-commentary="disclaimer">
      <AlertTriangle size={13} aria-hidden />
      <span>{notice}</span>
      <a href={href} target="_blank" rel="noopener noreferrer">
        {t("lawoss.commentary.open_source_repo", locale)}
        <ExternalLink size={12} aria-hidden />
      </a>
    </footer>
  );
}

function verificationSourceLabel(source: PrimaryVerificationResult["source"] | "slovlex" | "esbirka", locale: Language): string {
  return source === "esbirka" ? "e-Sbírka" : source === "slovlex" ? "Slov-Lex" : t("lawoss.commentary.primary_none", locale);
}

function VerifySeal({
  locale,
  verification,
  provision,
  onVerify,
}: {
  locale: Language;
  verification?: VerificationEntry;
  provision: CommentaryProvisionDetail;
  onVerify?: () => void;
}) {
  const result = verification?.result;
  const expected = provision.jurisdiction === "sk" ? "slovlex" : "esbirka";
  const source = verificationSourceLabel(result?.source ?? expected, locale);
  const tone = !result
    ? "idle"
    : result.status !== "verified"
      ? "warn"
      : result.amendedAfterConsolidation
        ? "amended"
        : "ok";
  const title = !result
    ? t("lawoss.commentary.seal.idle_title", locale)
    : tone === "ok"
      ? t("lawoss.commentary.seal.ok_title", locale, { source })
      : tone === "amended"
        ? t("lawoss.commentary.seal.amended_title", locale, { source })
        : t(`lawoss.commentary.verify_status.${result.status}`, locale);
  const desc = !result
    ? t("lawoss.commentary.seal.idle_desc", locale, { source })
    : tone === "ok"
      ? t("lawoss.commentary.seal.ok_desc", locale)
      : tone === "amended"
        ? t("lawoss.commentary.seal.amended_desc", locale)
        : (result.message ?? t("lawoss.commentary.seal.warn_desc", locale));
  return (
    <section className="lw-cm-seal" data-tone={tone} data-lawoss-commentary="seal">
      <svg className="lw-cm-seal-mark" width="46" height="46" viewBox="0 0 46 46" aria-hidden>
        <circle cx="23" cy="23" r="21" className="lw-cm-seal-ring" />
        <circle cx="23" cy="23" r="15" className="lw-cm-seal-core" />
        {tone === "ok" ? (
          <path d="M16 23.5l5 5 9-10" className="lw-cm-seal-check" />
        ) : tone === "idle" ? (
          <path d="M23 15v9M23 29v.5" className="lw-cm-seal-check" />
        ) : (
          <path d="M23 15v9M23 29v.5" className="lw-cm-seal-check" />
        )}
      </svg>
      <div className="lw-cm-seal-text">
        <strong>{title}</strong>
        <span>{desc}</span>
      </div>
      <button
        type="button"
        className="lw-cm-btn lw-cm-btn-soft"
        data-lawoss-commentary="verify-btn"
        disabled={verification?.loading}
        onClick={() => onVerify?.()}
      >
        {verification?.loading ? <RefreshCw size={14} className="lw-cm-spin" aria-hidden /> : <ShieldCheck size={14} aria-hidden />}
        <span>
          {verification?.loading
            ? t("lawoss.commentary.verifying_primary", locale)
            : result
              ? t("lawoss.commentary.seal.again", locale)
              : t("lawoss.commentary.verify_primary_btn", locale)}
        </span>
      </button>
    </section>
  );
}

function ProvisionArticle({
  locale,
  provision,
  notice,
  verification,
  citationCopied,
  onSelectProvision,
  onOpenAgentPrompt,
  onCopyCitation,
  onOpenCaseCard,
}: {
  locale: Language;
  provision: CommentaryProvisionDetail;
  notice: string;
  verification?: VerificationEntry;
  citationCopied: boolean;
  onSelectProvision?: (provisionKey: string) => void;
  onOpenAgentPrompt?: (prompt: string) => void;
  onCopyCitation?: (text: string) => void;
  onOpenCaseCard?: (cardId: string) => void;
}) {
  const sections: ReadonlyArray<{ key: keyof CommentaryProvisionDetail["sections"]; labelKey: string }> = [
    { key: "commentary", labelKey: "lawoss.commentary.sec.commentary" },
    { key: "crossReferences", labelKey: "lawoss.commentary.sec.cross_references" },
    { key: "practicalImpact", labelKey: "lawoss.commentary.sec.practical_impact" },
    { key: "caseLaw", labelKey: "lawoss.commentary.sec.case_law" },
    { key: "counterarguments", labelKey: "lawoss.commentary.sec.counterarguments" },
    { key: "conclusion", labelKey: "lawoss.commentary.sec.conclusion" },
  ];
  const wording = provision.sections.wording?.trim();
  const hasAnyStructuredSection = Boolean(wording) || sections.some((s) => Boolean(provision.sections[s.key]?.trim()));
  const heading = stripLabel(provision.heading, provision.provisionLabel);

  return (
    <article className="lw-cm-article" data-lawoss-commentary="provision">
      <div className="lw-cm-article-meta">
        {provision.chapterTitle ? <span className="lw-cm-muted">{provision.chapterTitle}</span> : null}
        {provision.consolidationDate ? (
          <span className="lw-cm-chip">{t("lawoss.commentary.consolidated_at", locale, { date: provision.consolidationDate })}</span>
        ) : null}
        <span className="lw-cm-chip" data-tone="warn">
          {t("lawoss.commentary.ai_chip", locale)}
        </span>
      </div>
      <div className="lw-cm-title-row">
        <div>
          <div className="lw-cm-par">{provision.provisionLabel}</div>
          {heading && heading !== provision.provisionLabel ? <h1 className="lw-cm-par-heading">{heading}</h1> : null}
        </div>
        <div className="lw-cm-prevnext">
          <button
            type="button"
            className="lw-cm-icon-btn"
            disabled={!provision.prevProvisionKey}
            title={t("lawoss.commentary.prev_provision", locale)}
            aria-label={t("lawoss.commentary.prev_provision", locale)}
            onClick={() => provision.prevProvisionKey && onSelectProvision?.(provision.prevProvisionKey)}
          >
            <ArrowLeft size={16} aria-hidden />
          </button>
          <button
            type="button"
            className="lw-cm-icon-btn"
            disabled={!provision.nextProvisionKey}
            title={t("lawoss.commentary.next_provision", locale)}
            aria-label={t("lawoss.commentary.next_provision", locale)}
            onClick={() => provision.nextProvisionKey && onSelectProvision?.(provision.nextProvisionKey)}
          >
            <ArrowRight size={16} aria-hidden />
          </button>
        </div>
      </div>

      {wording ? (
        <blockquote className="lw-cm-wording" data-lawoss-commentary="wording">
          <small>{t("lawoss.commentary.sec.wording", locale)}</small>
          <CommentaryMarkdown markdown={wording} onJumpProvision={onSelectProvision} />
        </blockquote>
      ) : null}

      {verification?.error ? (
        <div className="lw-cm-banner" data-tone="danger" role="alert">
          <AlertTriangle size={16} aria-hidden />
          <span>{verification.error}</span>
        </div>
      ) : null}
      {verification?.result ? (
        <PrimaryComparisonPanel
          locale={locale}
          provision={provision}
          result={verification.result}
          onAnalyzeDiff={() => onOpenAgentPrompt?.(buildVerifyDiffPrompt(provision, verification.result!, locale))}
        />
      ) : null}

      <div className="lw-cm-prose">
        {hasAnyStructuredSection ? (
          sections.map((sec) => {
            const text = provision.sections[sec.key]?.trim();
            if (!text) return null;
            return (
              <section key={sec.key} className="lw-cm-prose-section" data-section={sec.key}>
                {sec.key !== "commentary" ? <h3>{t(sec.labelKey, locale)}</h3> : null}
                <CommentaryMarkdown markdown={text} onJumpProvision={onSelectProvision} />
              </section>
            );
          })
        ) : (
          <CommentaryMarkdown markdown={provision.rawMarkdown} onJumpProvision={onSelectProvision} />
        )}
      </div>

      {provision.linkedCaseCards.length > 0 ? (
        <section className="lw-cm-linked-cases">
          <h3>{t("lawoss.commentary.linked_cases_title", locale)}</h3>
          <div className="lw-cm-linked-case-grid">
            {provision.linkedCaseCards.map((card) => (
              <button key={card.cardId} type="button" className="lw-cm-linked-case-card" onClick={() => onOpenCaseCard?.(card.cardId)}>
                <Scale size={14} aria-hidden />
                <span>
                  <strong>{card.caseNumber ?? card.title}</strong>
                  <span>{[card.court, card.date].filter(Boolean).join(" · ")}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <div className="lw-cm-actions">
        <button
          type="button"
          className="lw-today-primary"
          data-lawoss-commentary="ask-agent-btn"
          onClick={() => onOpenAgentPrompt?.(buildAskAgentPrompt(provision, locale))}
        >
          <Sparkles size={15} aria-hidden />
          <span>{t("lawoss.commentary.ask_agent_btn", locale)}</span>
        </button>
        <button type="button" className="lw-cm-btn lw-cm-btn-ghost" onClick={() => onCopyCitation?.(buildCitationText(provision))}>
          {citationCopied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
          <span>{citationCopied ? t("lawoss.commentary.citation_copied", locale) : t("lawoss.commentary.copy_citation_btn", locale)}</span>
        </button>
      </div>

      <Disclaimer locale={locale} notice={notice} href={provision.sourceUrl} />
    </article>
  );
}

function PrimaryComparisonPanel({
  locale,
  provision,
  result,
  onAnalyzeDiff,
}: {
  locale: Language;
  provision: CommentaryProvisionDetail;
  result: PrimaryVerificationResult;
  onAnalyzeDiff: () => void;
}) {
  const sourceLabel = verificationSourceLabel(result.source, locale);
  return (
    <section
      className="lw-cm-compare"
      data-lawoss-commentary="compare-panel"
      data-status={result.status}
      data-amended={result.amendedAfterConsolidation ? "true" : undefined}
    >
      <div className="lw-cm-compare-head">
        <span className="lw-cm-status-badge" data-status={result.amendedAfterConsolidation ? "amended" : result.status}>
          {result.status === "verified" && !result.amendedAfterConsolidation ? (
            <CheckCircle2 size={14} aria-hidden />
          ) : (
            <AlertTriangle size={14} aria-hidden />
          )}
          <span>
            {result.amendedAfterConsolidation
              ? t("lawoss.commentary.amended_warning", locale)
              : t(`lawoss.commentary.verify_status.${result.status}`, locale)}
          </span>
        </span>
        <span className="lw-cm-chip">{sourceLabel}</span>
        {result.effectiveFrom ? (
          <span className="lw-cm-muted">{t("lawoss.commentary.effective_from", locale, { date: result.effectiveFrom })}</span>
        ) : null}
        <div className="lw-cm-compare-actions">
          <button type="button" className="lw-cm-btn lw-cm-btn-soft" data-lawoss-commentary="analyze-diff-btn" onClick={onAnalyzeDiff}>
            <Sparkles size={14} aria-hidden />
            <span>{t("lawoss.commentary.analyze_diff_btn", locale)}</span>
          </button>
          {result.sourceUrl ? (
            <a className="lw-cm-btn lw-cm-btn-ghost" href={result.sourceUrl} target="_blank" rel="noopener noreferrer">
              <span>{t("lawoss.commentary.open_official_source", locale)}</span>
              <ExternalLink size={13} aria-hidden />
            </a>
          ) : null}
        </div>
      </div>
      {result.message ? <p className="lw-cm-compare-msg">{result.message}</p> : null}
      <div className="lw-cm-compare-grid">
        <div className="lw-cm-compare-col">
          <h4>
            {t("lawoss.commentary.compare_commentary_col", locale)}
            {provision.consolidationDate ? ` (${provision.consolidationDate})` : ""}
          </h4>
          <div className="lw-cm-compare-body">
            {provision.sections.wording?.trim() ? (
              <CommentaryMarkdown markdown={provision.sections.wording} />
            ) : (
              <p className="lw-cm-muted">{t("lawoss.commentary.no_local_wording", locale)}</p>
            )}
          </div>
        </div>
        <div className="lw-cm-compare-col" data-side="official">
          <h4>
            {t("lawoss.commentary.compare_official_col", locale)} ({sourceLabel})
            {result.citation ? ` · ${result.citation}` : ""}
          </h4>
          <div className="lw-cm-compare-body">
            {result.officialText ? (
              <pre className="lw-cm-official-text">{result.officialText}</pre>
            ) : (
              <p className="lw-cm-muted">{t("lawoss.commentary.no_official_text", locale)}</p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function CrossRefChip({
  xref,
  onJump,
}: {
  xref: CommentaryCrossRef;
  onJump: (provisionKey: string) => void;
}) {
  if (xref.targetProvisionKey && !xref.targetRepo) {
    return (
      <button
        type="button"
        className="lw-cm-xref-chip"
        onClick={() => onJump(xref.targetProvisionKey!)}
      >
        {xref.label}
      </button>
    );
  }
  return <span className="lw-cm-xref-chip lw-cm-xref-static">{xref.label}</span>;
}

/**
 * Lightweight, safe React Markdown block renderer (no HTML injection).
 */
export function CommentaryMarkdown({
  markdown,
  onJumpProvision,
}: {
  markdown: string;
  onJumpProvision?: (provisionKey: string) => void;
}) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        codeLines.push(lines[i]!);
        i++;
      }
      i++;
      blocks.push(
        <pre key={`pre-${i}`} className="lw-cm-codeblock">
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Headings
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1]!.length;
      const text = hMatch[2]!.trim();
      blocks.push(
        level <= 2 ? (
          <h4 key={`h-${i}`}>{renderInline(text, onJumpProvision)}</h4>
        ) : (
          <h5 key={`h-${i}`}>{renderInline(text, onJumpProvision)}</h5>
        ),
      );
      i++;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith("> ")) {
        quoteLines.push(lines[i]!.trimStart().slice(2));
        i++;
      }
      blocks.push(
        <blockquote key={`bq-${i}`}>
          <p>{renderInline(quoteLines.join(" "), onJumpProvision)}</p>
        </blockquote>,
      );
      continue;
    }

    // Markdown table
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1]!)) {
      const headerCells = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim() !== "") {
        rows.push(splitTableRow(lines[i]!));
        i++;
      }
      blocks.push(
        <div key={`tbl-${i}`} className="lw-cm-table-wrap">
          <table>
            <thead>
              <tr>
                {headerCells.map((cell, ci) => (
                  <th key={ci}>{renderInline(cell, onJumpProvision)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInline(cell, onJumpProvision)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onJumpProvision)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, onJumpProvision)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^(#{1,4}\s|>\s|```|\s*[-*]\s|\s*\d+\.\s)/.test(lines[i]!)
    ) {
      para.push(lines[i]!.trim());
      i++;
    }
    // Riadky odsekov zákona ostanú oddelené (pre-line v znení), inde sa zobrazia ako medzera.
    blocks.push(<p key={`p-${i}`}>{renderInline(para.join("\n"), onJumpProvision)}</p>);
  }

  return <>{blocks}</>;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function renderInline(text: string, onJumpProvision?: (key: string) => void): ReactNode[] {
  // Tokenize markdown links, inline code, bold, and clickable standalone § citations.
  const tokenPattern =
    /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|§\s*\d+[a-z]?)/gi;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<Fragment key={`t-${idx++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0]!;
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={`b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(<code key={`c-${idx++}`}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("[")) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const href = safeHref(linkMatch[2]!);
        parts.push(
          href ? (
            <a key={`a-${idx++}`} href={href} target="_blank" rel="noopener noreferrer">
              {linkMatch[1]}
            </a>
          ) : (
            <span key={`a-${idx++}`}>{linkMatch[1]}</span>
          ),
        );
      } else {
        parts.push(<Fragment key={`t-${idx++}`}>{token}</Fragment>);
      }
    } else if (/^§\s*\d+[a-z]?$/i.test(token) && onJumpProvision) {
      // Kľúč ako na serveri (`normalizeProvisionKey`): „§ 7a“ → „7a“ (MČ 16. 12. 2026: odkazy viedli na „par-1“).
      const normalized = token.replace(/^§\s*/, "").toLowerCase();
      parts.push(
        <button
          key={`par-${idx++}`}
          type="button"
          className="lw-cm-inline-par"
          onClick={() => onJumpProvision(normalized)}
        >
          {token}
        </button>,
      );
    } else {
      parts.push(<Fragment key={`t-${idx++}`}>{token}</Fragment>);
    }
    lastIndex = tokenPattern.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(<Fragment key={`t-${idx++}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return parts;
}
