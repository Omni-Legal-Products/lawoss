/** @jsxImportSource react */
import { Fragment, useMemo, useState, type ReactNode, type RefObject } from "react";
import { useNavigate } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  FileText,
  Globe,
  Pin,
  PinOff,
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
}

export function CommentaryPage() {
  const locale = useLocale();
  const navigate = useNavigate();
  const state = useCommentaryState();
  const [citationCopied, setCitationCopied] = useState(false);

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
    />
  );
}

export function CommentaryView(props: CommentaryViewProps) {
  const { locale } = props;
  const still = useReducedMotion() ?? false;
  const [lawFilter, setLawFilter] = useState("");
  const [showMoreCountries, setShowMoreCountries] = useState(
    EXTRA_JURISDICTION_PRESETS.some((code) => code === props.jurisdiction),
  );

  const items = props.catalog?.items ?? [];
  const { pinned, others } = useMemo(() => partitionCatalog(items), [items]);
  const chapterGroups = useMemo(
    () =>
      props.lawDetail
        ? groupProvisionsByChapter(props.lawDetail.chapters, props.lawDetail.provisions, lawFilter)
        : [],
    [props.lawDetail, lawFilter],
  );

  const secondaryNotice =
    props.provisionDetail?.secondarySourceNotice ??
    props.lawDetail?.secondarySourceNotice ??
    t("lawoss.commentary.secondary_notice", locale);

  return (
    <div
      className="lw-cm-root"
      data-lawoss-commentary="root"
      data-reduced-motion={still ? "true" : undefined}
    >
      <header className="lw-cm-topbar">
        <div className="lw-cm-topbar-title">
          <BookOpen className="lw-cm-topbar-icon" size={20} strokeWidth={1.6} aria-hidden />
          <div>
            <h1>{t("lawoss.commentary.title", locale)}</h1>
            <p className="lw-cm-subtitle">{t("lawoss.commentary.subtitle", locale)}</p>
          </div>
        </div>
        <div className="lw-cm-topbar-meta">
          {props.catalog ? (
            <span className="lw-cm-cache-pill" title={t("lawoss.commentary.cache_title", locale)}>
              <Database size={14} aria-hidden />
              <span>
                {t("lawoss.commentary.cache_stats", locale, {
                  indexed: props.catalog.indexedCount,
                  total: props.catalog.totalCount,
                  size: formatCacheBytes(props.catalog.cacheBytes),
                })}
              </span>
            </span>
          ) : null}
          <button
            type="button"
            className="lw-cm-btn lw-cm-btn-ghost"
            onClick={() => props.onRefreshCatalog?.()}
            disabled={props.catalogLoading}
          >
            <RefreshCw size={14} className={props.catalogLoading ? "lw-cm-spin" : undefined} aria-hidden />
            <span>{t("lawoss.commentary.refresh_catalog", locale)}</span>
          </button>
        </div>
      </header>

      {props.connectionError ? (
        <div className="lw-cm-banner" data-tone="danger" role="alert">
          <AlertTriangle size={16} aria-hidden />
          <span>{t(props.connectionError, locale)}</span>
        </div>
      ) : null}

      <div className="lw-cm-grid">
        {/* LEFT COLUMN: Library / Jurisdictions / Pinned / FTS5 Search */}
        <aside className="lw-cm-pane lw-cm-library" aria-label={t("lawoss.commentary.library_label", locale)}>
          <div className="lw-cm-search-box">
            <div className="lw-cm-search-input-wrap">
              <Search size={15} className="lw-cm-search-icon" aria-hidden />
              <input
                ref={props.searchInputRef}
                type="search"
                className="lw-cm-search-input"
                value={props.searchQuery}
                onChange={(e) => props.onChangeSearchQuery?.(e.target.value)}
                placeholder={
                  props.searchMode === "fts"
                    ? t("lawoss.commentary.search_fts_placeholder", locale)
                    : t("lawoss.commentary.search_laws_placeholder", locale)
                }
                aria-label={t("lawoss.commentary.search_aria", locale)}
              />
              <kbd className="lw-cm-kbd" aria-hidden>/</kbd>
            </div>
            <div className="lw-cm-mode-switch" role="tablist" aria-label={t("lawoss.commentary.search_mode_label", locale)}>
              <button
                type="button"
                role="tab"
                aria-selected={props.searchMode === "laws"}
                className="lw-cm-mode-btn"
                data-active={props.searchMode === "laws" || undefined}
                onClick={() => props.onChangeSearchMode?.("laws")}
              >
                {t("lawoss.commentary.mode_laws", locale)}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={props.searchMode === "fts"}
                className="lw-cm-mode-btn"
                data-active={props.searchMode === "fts" || undefined}
                onClick={() => props.onChangeSearchMode?.("fts")}
              >
                {t("lawoss.commentary.mode_fts", locale)}
              </button>
            </div>
          </div>

          <div className="lw-cm-jurisdictions">
            <div className="lw-cm-chip-row">
              {PRIMARY_JURISDICTION_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="lw-cm-chip"
                  data-active={props.jurisdiction === preset || undefined}
                  onClick={() => props.onChangeJurisdiction?.(preset)}
                >
                  {t(`lawoss.commentary.jurisdiction.${preset.replace(",", "_")}`, locale)}
                </button>
              ))}
              <button
                type="button"
                className="lw-cm-chip lw-cm-chip-more"
                aria-expanded={showMoreCountries}
                onClick={() => setShowMoreCountries((v) => !v)}
              >
                <Globe size={12} aria-hidden />
                <span>{t("lawoss.commentary.jurisdiction.more", locale)}</span>
              </button>
            </div>
            {showMoreCountries ? (
              <div className="lw-cm-chip-row lw-cm-chip-extra">
                {EXTRA_JURISDICTION_PRESETS.map((code) => (
                  <button
                    key={code}
                    type="button"
                    className="lw-cm-chip"
                    data-active={props.jurisdiction === code || undefined}
                    onClick={() => props.onChangeJurisdiction?.(code)}
                  >
                    {code.toUpperCase()}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="lw-cm-scroll">
            {props.searchMode === "fts" && props.searchQuery.trim() ? (
              <section className="lw-cm-section" aria-label={t("lawoss.commentary.fts_results_title", locale)}>
                <div className="lw-cm-section-head">
                  <h2>{t("lawoss.commentary.fts_results_title", locale)}</h2>
                  <span>{props.searchHits.length}</span>
                </div>
                {props.searchLoading ? (
                  <p className="lw-cm-muted">{t("lawoss.commentary.searching", locale)}</p>
                ) : props.searchHits.length === 0 ? (
                  <p className="lw-cm-muted">{t("lawoss.commentary.no_fts_hits", locale)}</p>
                ) : (
                  <ul className="lw-cm-hit-list">
                    {props.searchHits.map((hit) => (
                      <li key={`${hit.repo}:${hit.provisionKey}`}>
                        <button
                          type="button"
                          className="lw-cm-hit-item"
                          data-active={
                            props.selectedRepo === hit.repo &&
                            props.selectedProvisionKey === hit.provisionKey
                              ? true
                              : undefined
                          }
                          onClick={() => props.onSelectLaw?.(hit.repo, hit.provisionKey)}
                        >
                          <div className="lw-cm-hit-top">
                            <span className="lw-cm-jur-badge">{jurisdictionBadge(hit.jurisdiction)}</span>
                            <strong>{hit.provisionLabel}</strong>
                            <span className="lw-cm-hit-law">{hit.lawTitle}</span>
                          </div>
                          {hit.heading ? <div className="lw-cm-hit-heading">{hit.heading}</div> : null}
                          <p className="lw-cm-hit-snippet">{hit.snippet}</p>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : (
              <>
                {props.catalogError ? (
                  <p className="lw-cm-error" role="alert">
                    {props.catalogError}
                  </p>
                ) : null}
                {pinned.length > 0 ? (
                  <section className="lw-cm-section" data-lawoss-commentary="pinned">
                    <div className="lw-cm-section-head">
                      <h2>{t("lawoss.commentary.pinned_title", locale)}</h2>
                      <span>{pinned.length}</span>
                    </div>
                    <ul className="lw-cm-law-list">
                      {pinned.map((item) => (
                        <LawListItem
                          key={item.repo}
                          item={item}
                          active={props.selectedRepo === item.repo}
                          locale={locale}
                          onSelect={() => props.onSelectLaw?.(item.repo)}
                          onTogglePin={() => props.onTogglePin?.(item)}
                        />
                      ))}
                    </ul>
                  </section>
                ) : null}

                <section className="lw-cm-section" data-lawoss-commentary="catalog">
                  <div className="lw-cm-section-head">
                    <h2>{t("lawoss.commentary.all_laws_title", locale)}</h2>
                    <span>{others.length}</span>
                  </div>
                  {props.catalogLoading && items.length === 0 ? (
                    <p className="lw-cm-muted">{t("lawoss.commentary.loading_catalog", locale)}</p>
                  ) : others.length === 0 && pinned.length === 0 ? (
                    <p className="lw-cm-muted">{t("lawoss.commentary.empty_catalog", locale)}</p>
                  ) : (
                    <ul className="lw-cm-law-list">
                      {others.map((item) => (
                        <LawListItem
                          key={item.repo}
                          item={item}
                          active={props.selectedRepo === item.repo}
                          locale={locale}
                          onSelect={() => props.onSelectLaw?.(item.repo)}
                          onTogglePin={() => props.onTogglePin?.(item)}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )}
          </div>
        </aside>

        {/* MIDDLE COLUMN: Structure (Chapters, Provisions, Supplements, Case cards) */}
        <aside className="lw-cm-pane lw-cm-outline" aria-label={t("lawoss.commentary.outline_label", locale)}>
          {props.lawLoading ? (
            <div className="lw-cm-empty-state">
              <RefreshCw size={18} className="lw-cm-spin" aria-hidden />
              <p>{t("lawoss.commentary.syncing_law", locale)}</p>
            </div>
          ) : props.lawError ? (
            <div className="lw-cm-empty-state">
              <AlertTriangle size={18} aria-hidden />
              <p className="lw-cm-error">{props.lawError}</p>
              <button type="button" className="lw-cm-btn" onClick={() => props.onSyncLaw?.()}>
                {t("lawoss.commentary.retry", locale)}
              </button>
            </div>
          ) : !props.lawDetail ? (
            <div className="lw-cm-empty-state">
              <BookOpen size={18} aria-hidden />
              <p>{t("lawoss.commentary.pick_law", locale)}</p>
            </div>
          ) : (
            <>
              <div className="lw-cm-outline-head">
                <div className="lw-cm-outline-title-row">
                  <span className="lw-cm-jur-badge">{jurisdictionBadge(props.lawDetail.item.jurisdiction)}</span>
                  <strong>{props.lawDetail.item.lawNumber ?? props.lawDetail.item.shortCode ?? props.lawDetail.item.repo}</strong>
                  <div className="lw-cm-outline-actions">
                    <button
                      type="button"
                      className="lw-cm-icon-btn"
                      title={t("lawoss.commentary.resync_law", locale)}
                      onClick={() => props.onSyncLaw?.()}
                    >
                      <RefreshCw size={14} aria-hidden />
                    </button>
                    {props.lawDetail.item.syncState === "indexed" ? (
                      <button
                        type="button"
                        className="lw-cm-icon-btn"
                        title={t("lawoss.commentary.clear_cache", locale)}
                        onClick={() => props.onClearLawCache?.(props.lawDetail!.item.repo)}
                      >
                        <Trash2 size={14} aria-hidden />
                      </button>
                    ) : null}
                  </div>
                </div>
                <input
                  type="search"
                  className="lw-cm-filter-input"
                  value={lawFilter}
                  onChange={(e) => setLawFilter(e.target.value)}
                  placeholder={t("lawoss.commentary.filter_provisions_placeholder", locale)}
                  aria-label={t("lawoss.commentary.filter_provisions_placeholder", locale)}
                />
              </div>

              <div className="lw-cm-scroll">
                {props.lawDetail.supplements.length > 0 ? (
                  <div className="lw-cm-subsection">
                    <div className="lw-cm-subsection-title">{t("lawoss.commentary.supplements_title", locale)}</div>
                    <div className="lw-cm-pill-wrap">
                      {props.lawDetail.supplements.map((sup) => (
                        <button
                          key={sup.filename}
                          type="button"
                          className="lw-cm-doc-pill"
                          data-active={
                            props.sideDoc?.kind === "supplement" && props.sideDoc.data.kind === sup.kind
                              ? true
                              : undefined
                          }
                          onClick={() => props.onOpenSupplement?.(sup.kind)}
                        >
                          <FileText size={12} aria-hidden />
                          <span>{sup.title}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="lw-cm-chapters">
                  {chapterGroups.map((group, idx) => (
                    <details
                      key={group.chapter?.filename ?? `orphan-${idx}`}
                      className="lw-cm-chapter"
                      open={
                        Boolean(lawFilter.trim()) ||
                        idx === 0 ||
                        group.provisions.some((p) => p.provisionKey === props.selectedProvisionKey)
                      }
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
                              {prov.heading ? <span className="lw-cm-prov-heading">{prov.heading}</span> : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                </div>

                {props.lawDetail.caseCards.length > 0 ? (
                  <div className="lw-cm-subsection">
                    <div className="lw-cm-subsection-title">
                      {t("lawoss.commentary.case_cards_title", locale)} ({props.lawDetail.caseCards.length})
                    </div>
                    <ul className="lw-cm-case-list">
                      {props.lawDetail.caseCards.slice(0, 40).map((card) => (
                        <li key={card.cardId}>
                          <button
                            type="button"
                            className="lw-cm-case-item"
                            data-active={
                              props.sideDoc?.kind === "case" && props.sideDoc.data.cardId === card.cardId
                                ? true
                                : undefined
                            }
                            onClick={() => props.onOpenCaseCard?.(card.cardId)}
                          >
                            <Scale size={13} aria-hidden />
                            <div className="lw-cm-case-text">
                              <strong>{card.caseNumber ?? card.title}</strong>
                              {card.court || card.date ? (
                                <span>
                                  {[card.court, card.date].filter(Boolean).join(" · ")}
                                </span>
                              ) : null}
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </aside>

        {/* RIGHT COLUMN: Reader / Side-by-side Live Verification / Case Card / Supplement */}
        <main className="lw-cm-pane lw-cm-reader" aria-label={t("lawoss.commentary.reader_label", locale)}>
          {props.sideDocLoading ? (
            <div className="lw-cm-empty-state">
              <RefreshCw size={18} className="lw-cm-spin" aria-hidden />
              <p>{t("lawoss.commentary.loading_doc", locale)}</p>
            </div>
          ) : props.sideDoc ? (
            <article className="lw-cm-article" data-lawoss-commentary="side-doc">
              <div className="lw-cm-article-head">
                <button type="button" className="lw-cm-btn lw-cm-btn-ghost" onClick={() => props.onCloseSideDoc?.()}>
                  <ArrowLeft size={14} aria-hidden />
                  <span>{t("lawoss.commentary.back_to_provision", locale)}</span>
                </button>
                <h2>{props.sideDoc.data.title}</h2>
                {props.sideDoc.kind === "case" && (props.sideDoc.data.court || props.sideDoc.data.caseNumber) ? (
                  <p className="lw-cm-muted">
                    {[props.sideDoc.data.court, props.sideDoc.data.caseNumber, props.sideDoc.data.date]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                ) : null}
              </div>
              <div className="lw-cm-prose">
                <CommentaryMarkdown markdown={props.sideDoc.data.markdown} />
              </div>
              <footer className="lw-cm-disclaimer" data-lawoss-commentary="disclaimer">
                <span>{props.sideDoc.data.secondarySourceNotice}</span>
                <a href={props.sideDoc.data.sourceUrl} target="_blank" rel="noopener noreferrer">
                  {t("lawoss.commentary.open_source_repo", locale)}
                  <ExternalLink size={12} aria-hidden />
                </a>
              </footer>
            </article>
          ) : props.provisionLoading ? (
            <div className="lw-cm-empty-state">
              <RefreshCw size={18} className="lw-cm-spin" aria-hidden />
              <p>{t("lawoss.commentary.loading_provision", locale)}</p>
            </div>
          ) : props.provisionError ? (
            <div className="lw-cm-empty-state">
              <AlertTriangle size={18} aria-hidden />
              <p className="lw-cm-error">{props.provisionError}</p>
            </div>
          ) : !props.provisionDetail ? (
            <div className="lw-cm-empty-state">
              <BookOpen size={22} aria-hidden />
              <p>{t("lawoss.commentary.pick_provision", locale)}</p>
            </div>
          ) : (
            <ProvisionArticle
              locale={locale}
              provision={props.provisionDetail}
              secondaryNotice={secondaryNotice}
              verification={props.verification}
              citationCopied={Boolean(props.citationCopied)}
              onSelectProvision={props.onSelectProvision}
              onVerifyPrimary={props.onVerifyPrimary}
              onOpenAgentPrompt={props.onOpenAgentPrompt}
              onCopyCitation={props.onCopyCitation}
              onOpenCaseCard={props.onOpenCaseCard}
            />
          )}
        </main>
      </div>
    </div>
  );
}

function LawListItem({
  item,
  active,
  locale,
  onSelect,
  onTogglePin,
}: {
  item: CommentaryCatalogItem;
  active: boolean;
  locale: Language;
  onSelect: () => void;
  onTogglePin: () => void;
}) {
  return (
    <li className="lw-cm-law-row" data-active={active || undefined}>
      <button type="button" className="lw-cm-law-btn" onClick={onSelect}>
        <div className="lw-cm-law-top">
          <span className="lw-cm-jur-badge">{jurisdictionBadge(item.jurisdiction)}</span>
          {item.lawNumber ? <span className="lw-cm-law-num">{item.lawNumber}</span> : null}
          <span className="lw-cm-sync-dot" data-state={item.syncState} title={t(`lawoss.commentary.sync.${item.syncState}`, locale)} />
        </div>
        <div className="lw-cm-law-title">{item.title}</div>
        <div className="lw-cm-law-meta">
          {item.provisionCount > 0 ? (
            <span>{t("lawoss.commentary.provision_count", locale, { count: item.provisionCount })}</span>
          ) : (
            <span>{t(`lawoss.commentary.sync.${item.syncState}`, locale)}</span>
          )}
          {item.consolidationDate ? <span>· {item.consolidationDate}</span> : null}
        </div>
      </button>
      <button
        type="button"
        className="lw-cm-pin-btn"
        aria-label={item.pinned ? t("lawoss.commentary.unpin", locale) : t("lawoss.commentary.pin", locale)}
        aria-pressed={item.pinned}
        onClick={onTogglePin}
      >
        {item.pinned ? <Pin size={14} aria-hidden /> : <PinOff size={14} aria-hidden />}
      </button>
    </li>
  );
}

function ProvisionArticle({
  locale,
  provision,
  secondaryNotice,
  verification,
  citationCopied,
  onSelectProvision,
  onVerifyPrimary,
  onOpenAgentPrompt,
  onCopyCitation,
  onOpenCaseCard,
}: {
  locale: Language;
  provision: CommentaryProvisionDetail;
  secondaryNotice: string;
  verification?: VerificationEntry;
  citationCopied: boolean;
  onSelectProvision?: (provisionKey: string) => void;
  onVerifyPrimary?: () => void;
  onOpenAgentPrompt?: (prompt: string) => void;
  onCopyCitation?: (text: string) => void;
  onOpenCaseCard?: (cardId: string) => void;
}) {
  const sections: ReadonlyArray<{ key: keyof CommentaryProvisionDetail["sections"]; labelKey: string }> = [
    { key: "wording", labelKey: "lawoss.commentary.sec.wording" },
    { key: "commentary", labelKey: "lawoss.commentary.sec.commentary" },
    { key: "crossReferences", labelKey: "lawoss.commentary.sec.cross_references" },
    { key: "practicalImpact", labelKey: "lawoss.commentary.sec.practical_impact" },
    { key: "caseLaw", labelKey: "lawoss.commentary.sec.case_law" },
    { key: "counterarguments", labelKey: "lawoss.commentary.sec.counterarguments" },
    { key: "conclusion", labelKey: "lawoss.commentary.sec.conclusion" },
  ];

  const hasAnyStructuredSection = sections.some((s) => Boolean(provision.sections[s.key]?.trim()));

  return (
    <article className="lw-cm-article" data-lawoss-commentary="provision">
      <div className="lw-cm-article-sticky">
        <div className="lw-cm-article-crumb">
          <span className="lw-cm-jur-badge">{jurisdictionBadge(provision.jurisdiction)}</span>
          <span>{provision.lawTitle}</span>
          {provision.lawNumber ? <span className="lw-cm-muted">({provision.lawNumber})</span> : null}
          {provision.consolidationDate ? (
            <span className="lw-cm-consolidation-pill">
              {t("lawoss.commentary.consolidated_at", locale, { date: provision.consolidationDate })}
            </span>
          ) : null}
        </div>

        <div className="lw-cm-article-title-row">
          <div>
            <h2>
              <span className="lw-cm-prov-badge">{provision.provisionLabel}</span>
              {provision.heading ? <span> {provision.heading}</span> : null}
            </h2>
            {provision.chapterTitle ? <p className="lw-cm-muted">{provision.chapterTitle}</p> : null}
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

        <div className="lw-cm-actions">
          <button
            type="button"
            className="lw-cm-btn lw-cm-btn-primary"
            data-lawoss-commentary="verify-btn"
            disabled={verification?.loading}
            onClick={() => onVerifyPrimary?.()}
          >
            <ShieldCheck size={15} aria-hidden />
            <span>
              {verification?.loading
                ? t("lawoss.commentary.verifying_primary", locale)
                : t("lawoss.commentary.verify_primary_btn", locale)}
            </span>
          </button>

          <button
            type="button"
            className="lw-cm-btn lw-cm-btn-secondary"
            data-lawoss-commentary="ask-agent-btn"
            onClick={() => onOpenAgentPrompt?.(buildAskAgentPrompt(provision, locale))}
          >
            <Sparkles size={15} aria-hidden />
            <span>{t("lawoss.commentary.ask_agent_btn", locale)}</span>
          </button>

          <button
            type="button"
            className="lw-cm-btn lw-cm-btn-ghost"
            onClick={() => onCopyCitation?.(buildCitationText(provision))}
          >
            {citationCopied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
            <span>
              {citationCopied
                ? t("lawoss.commentary.citation_copied", locale)
                : t("lawoss.commentary.copy_citation_btn", locale)}
            </span>
          </button>
        </div>
      </div>

      {/* Live primary-source side-by-side comparison */}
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
          onAnalyzeDiff={() =>
            onOpenAgentPrompt?.(buildVerifyDiffPrompt(provision, verification.result!, locale))
          }
        />
      ) : null}

      {/* Clickable § cross-references strip */}
      {provision.crossRefs.length > 0 ? (
        <div className="lw-cm-xrefs" data-lawoss-commentary="crossrefs">
          <span className="lw-cm-xrefs-label">{t("lawoss.commentary.crossrefs_label", locale)}</span>
          <div className="lw-cm-pill-wrap">
            {provision.crossRefs.map((ref, idx) => (
              <CrossRefChip
                key={`${ref.label}-${idx}`}
                xref={ref}
                onJump={(key) => onSelectProvision?.(key)}
              />
            ))}
          </div>
        </div>
      ) : null}

      {/* Structured sections or fallback raw markdown */}
      <div className="lw-cm-prose">
        {hasAnyStructuredSection ? (
          sections.map((sec) => {
            const text = provision.sections[sec.key]?.trim();
            if (!text) return null;
            return (
              <section key={sec.key} className="lw-cm-prose-section" data-section={sec.key}>
                <h3>{t(sec.labelKey, locale)}</h3>
                <CommentaryMarkdown
                  markdown={text}
                  onJumpProvision={onSelectProvision}
                />
              </section>
            );
          })
        ) : (
          <CommentaryMarkdown
            markdown={provision.rawMarkdown}
            onJumpProvision={onSelectProvision}
          />
        )}
      </div>

      {/* Linked Case Cards */}
      {provision.linkedCaseCards.length > 0 ? (
        <section className="lw-cm-linked-cases">
          <h3>{t("lawoss.commentary.linked_cases_title", locale)}</h3>
          <div className="lw-cm-linked-case-grid">
            {provision.linkedCaseCards.map((card) => (
              <button
                key={card.cardId}
                type="button"
                className="lw-cm-linked-case-card"
                onClick={() => onOpenCaseCard?.(card.cardId)}
              >
                <Scale size={14} aria-hidden />
                <div>
                  <strong>{card.caseNumber ?? card.title}</strong>
                  <span>{[card.court, card.date].filter(Boolean).join(" · ")}</span>
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <footer className="lw-cm-disclaimer" data-lawoss-commentary="disclaimer">
        <span>{secondaryNotice}</span>
        <a href={provision.sourceUrl} target="_blank" rel="noopener noreferrer">
          {t("lawoss.commentary.open_source_repo", locale)}
          <ExternalLink size={12} aria-hidden />
        </a>
      </footer>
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
  const sourceLabel =
    result.source === "esbirka"
      ? "e-Sbírka"
      : result.source === "slovlex"
        ? "Slov-Lex"
        : t("lawoss.commentary.primary_none", locale);

  return (
    <section
      className="lw-cm-compare"
      data-lawoss-commentary="compare-panel"
      data-status={result.status}
      data-amended={result.amendedAfterConsolidation ? "true" : undefined}
    >
      <div className="lw-cm-compare-head">
        <div className="lw-cm-compare-badges">
          <span className="lw-cm-status-badge" data-status={result.status}>
            {result.status === "verified" ? (
              <CheckCircle2 size={14} aria-hidden />
            ) : (
              <AlertTriangle size={14} aria-hidden />
            )}
            <span>{t(`lawoss.commentary.verify_status.${result.status}`, locale)}</span>
          </span>
          <span className="lw-cm-source-badge">{sourceLabel}</span>
          {result.effectiveFrom ? (
            <span className="lw-cm-muted">
              {t("lawoss.commentary.effective_from", locale, { date: result.effectiveFrom })}
            </span>
          ) : null}
          {result.amendedAfterConsolidation ? (
            <span className="lw-cm-amend-badge">
              {t("lawoss.commentary.amended_warning", locale)}
            </span>
          ) : null}
        </div>
        <div className="lw-cm-compare-actions">
          <button
            type="button"
            className="lw-cm-btn lw-cm-btn-secondary"
            data-lawoss-commentary="analyze-diff-btn"
            onClick={onAnalyzeDiff}
          >
            <Sparkles size={14} aria-hidden />
            <span>{t("lawoss.commentary.analyze_diff_btn", locale)}</span>
          </button>
          {result.sourceUrl ? (
            <a
              className="lw-cm-btn lw-cm-btn-ghost"
              href={result.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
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
        <div className="lw-cm-compare-col">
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
    blocks.push(<p key={`p-${i}`}>{renderInline(para.join(" "), onJumpProvision)}</p>);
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
      const normalized = `par-${token.replace(/^§\s*/, "").toLowerCase()}`;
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
