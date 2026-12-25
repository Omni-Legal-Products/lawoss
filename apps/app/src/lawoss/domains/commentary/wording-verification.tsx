import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, ExternalLink, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { CommentaryProvisionDetail, PrimaryVerificationResult } from "@legalwork/types/open-commentary";
import { t, type Language } from "@/i18n";
import type { VerificationEntry } from "./use-commentary";
import { diffWording, type WordingDiff } from "./wording-diff";

type Tone = "idle" | "loading" | "ok" | "changed" | "uncompared" | "warn";
type View = "diff" | "commentary" | "official";

const EASE = [0.22, 1, 0.36, 1] as const;

function sourceName(source: PrimaryVerificationResult["source"] | "slovlex" | "esbirka", locale: Language): string {
  return source === "esbirka" ? "e-Sbírka" : source === "slovlex" ? "Slov-Lex" : t("lawoss.commentary.primary_none", locale);
}

function formatDay(value: string | null | undefined, locale: Language): string | null {
  if (!value) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "numeric",
    year: "numeric",
    ...(dateOnly ? { timeZone: "UTC" } : {}),
  }).format(date);
}

function toneOf(verification: VerificationEntry | undefined, diff: WordingDiff | null): Tone {
  if (verification?.loading) return "loading";
  const result = verification?.result;
  if (!result) return verification?.error ? "warn" : "idle";
  if (result.status !== "verified") return "warn";
  if (!diff) return "uncompared";
  return diff.identical ? "ok" : "changed";
}

/**
 * Znenie ustanovenia s pečaťou overenia. Text je na stránke raz; výsledok porovnania s primárnym
 * prameňom nesie pás pod ním a rozdiely sa zvýrazňujú priamo v texte.
 */
export function WordingVerification({
  locale,
  provision,
  verification,
  wording,
  onVerify,
  onAnalyzeDiff,
}: {
  locale: Language;
  provision: CommentaryProvisionDetail;
  verification?: VerificationEntry;
  /** Vykreslené znenie z komentára (markdown), ak ho komentár obsahuje. */
  wording: ReactNode | null;
  onVerify?: () => void;
  onAnalyzeDiff?: (result: PrimaryVerificationResult) => void;
}) {
  const still = useReducedMotion() ?? false;
  const result = verification?.result ?? null;
  const diff = useMemo(
    () => (result?.status === "verified" ? diffWording(provision.sections.wording, result.officialText, provision.provisionLabel) : null),
    [result, provision.sections.wording, provision.provisionLabel],
  );
  const tone = toneOf(verification, diff);
  const [view, setView] = useState<View>("diff");
  const source = sourceName(result?.source && result.source !== "none" ? result.source : provision.jurisdiction === "sk" ? "slovlex" : "esbirka", locale);
  const effective = formatDay(result?.effectiveFrom, locale);
  const verified = formatDay(result?.verifiedAt, locale);
  const showDiffText = tone === "changed" && diff && view === "diff";
  const showOfficial = Boolean(result?.officialText) && ((tone === "changed" && view === "official") || (tone === "uncompared" && !wording));

  const title =
    tone === "loading"
      ? t("lawoss.commentary.verifying_primary", locale)
      : tone === "idle"
        ? t("lawoss.commentary.seal.idle_title", locale)
        : tone === "ok"
          ? t("lawoss.commentary.seal.ok_title", locale, { source })
          : tone === "changed"
            ? t("lawoss.commentary.vs.changed_title", locale, { source })
            : tone === "uncompared"
              ? t("lawoss.commentary.vs.uncompared_title", locale, { source })
              : result?.status === "unsupported"
                ? t("lawoss.commentary.verify_status.unsupported", locale)
                : t("lawoss.commentary.verify_status.unavailable", locale);
  const detail =
    tone === "ok"
      ? result?.amendedAfterConsolidation
        ? t("lawoss.commentary.vs.ok_amended_detail", locale)
        : t("lawoss.commentary.vs.ok_detail", locale)
      : tone === "changed"
        ? t("lawoss.commentary.vs.changed_detail", locale, { count: diff?.changes ?? 0 })
        : tone === "uncompared"
          ? t("lawoss.commentary.vs.uncompared_detail", locale)
          : tone === "warn"
            ? (verification?.error ?? result?.message ?? t("lawoss.commentary.seal.warn_desc", locale))
            : tone === "idle"
              ? t("lawoss.commentary.vs.idle_detail", locale, { source })
              : null;

  const timeline = result?.status === "verified" ? buildTimeline(provision.consolidationDate, result, tone, locale) : [];

  return (
    <section className="lw-cm-wv" data-tone={tone} data-lawoss-commentary="wording-verdict">
      {wording || showOfficial ? (
        <blockquote className="lw-cm-wording" data-lawoss-commentary="wording">
          <div className="lw-cm-wv-top">
            <small>{t("lawoss.commentary.sec.wording", locale)}</small>
            {tone === "changed" ? (
              <div className="lw-cm-wv-seg" role="group" aria-label={t("lawoss.commentary.vs.view_label", locale)}>
                {(["diff", "commentary", "official"] as const).map((mode) => (
                  <button key={mode} type="button" aria-pressed={view === mode} data-view={mode} onClick={() => setView(mode)}>
                    {mode === "diff"
                      ? t("lawoss.commentary.vs.view_diff", locale)
                      : mode === "commentary"
                        ? t("lawoss.commentary.vs.view_commentary", locale)
                        : source}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {showDiffText ? (
            <p className="lw-cm-wv-diff" data-lawoss-commentary="wording-diff">
              {diff.segments.map((seg, index) => (
                <span key={index}>
                  {index > 0 && !seg.glued ? " " : null}
                  {seg.kind === "same" ? seg.text : seg.kind === "removed" ? <del>{seg.text}</del> : <ins>{seg.text}</ins>}
                </span>
              ))}
            </p>
          ) : showOfficial ? (
            <p className="lw-cm-wv-official">{result?.officialText}</p>
          ) : (
            wording
          )}
          {showDiffText ? <p className="lw-cm-wv-legend">{t("lawoss.commentary.vs.legend", locale, { source })}</p> : null}
        </blockquote>
      ) : null}

      <div className="lw-cm-wv-strip" data-lawoss-commentary="seal" role="status">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={tone}
            className="lw-cm-wv-verdict"
            initial={still ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={still ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.28, ease: EASE }}
          >
            <SealMark tone={tone} still={still} />
            <div className="lw-cm-wv-text">
              <strong>{title}</strong>
              {detail ? <span>{detail}</span> : null}
            </div>
            <div className="lw-cm-wv-actions">
              {(tone === "changed" || tone === "uncompared") && result ? (
                <button type="button" className="lw-today-primary lw-cm-wv-agent" data-lawoss-commentary="analyze-diff-btn" onClick={() => onAnalyzeDiff?.(result)}>
                  <Sparkles size={14} aria-hidden />
                  <span>{t("lawoss.commentary.analyze_diff_btn", locale)}</span>
                </button>
              ) : null}
              {result?.sourceUrl ? (
                <a
                  className="lw-cm-btn lw-cm-btn-ghost lw-cm-wv-link"
                  href={result.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t("lawoss.commentary.open_official_source", locale)}
                >
                  <span>{source}</span>
                  <ExternalLink size={12} aria-hidden />
                </a>
              ) : null}
              {tone === "idle" ? (
                <button type="button" className="lw-cm-btn lw-cm-btn-soft" data-lawoss-commentary="verify-btn" onClick={() => onVerify?.()}>
                  <ShieldCheck size={14} aria-hidden />
                  <span>{t("lawoss.commentary.verify_primary_btn", locale)}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="lw-cm-icon-btn lw-cm-wv-again"
                  data-lawoss-commentary="verify-btn"
                  disabled={tone === "loading"}
                  title={t("lawoss.commentary.seal.again", locale)}
                  aria-label={t("lawoss.commentary.seal.again", locale)}
                  onClick={() => onVerify?.()}
                >
                  <RefreshCw size={14} className={tone === "loading" ? "lw-cm-spin" : undefined} aria-hidden />
                </button>
              )}
            </div>
          </motion.div>
        </AnimatePresence>

        {timeline.length > 1 && tone !== "loading" ? (
          <ol className="lw-cm-wv-timeline" data-lawoss-commentary="verify-timeline">
            <motion.span
              className="lw-cm-wv-line"
              aria-hidden
              initial={still ? false : { scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: 0.7, ease: EASE, delay: 0.1 }}
            />
            {timeline.map((point, index) => (
              <motion.li
                key={point.kind}
                data-kind={point.kind}
                data-alert={point.alert ? "true" : undefined}
                initial={still ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASE, delay: 0.15 + index * 0.14 }}
              >
                <span>{point.label}</span>
                <time>{point.date}</time>
              </motion.li>
            ))}
          </ol>
        ) : null}
        {tone === "loading" ? <span className="lw-cm-wv-sheen" aria-hidden /> : null}
      </div>
    </section>
  );
}

type TimelinePoint = { kind: "consolidated" | "effective" | "verified"; label: string; date: string; sort: string; alert?: boolean };

function buildTimeline(consolidationDate: string | null, result: PrimaryVerificationResult, tone: Tone, locale: Language): TimelinePoint[] {
  const points: TimelinePoint[] = [];
  const consolidated = formatDay(consolidationDate, locale);
  if (consolidationDate && consolidated) {
    points.push({ kind: "consolidated", label: t("lawoss.commentary.vs.tl_consolidated", locale), date: consolidated, sort: consolidationDate.slice(0, 10) });
  }
  const effective = formatDay(result.effectiveFrom, locale);
  if (result.effectiveFrom && effective) {
    points.push({
      kind: "effective",
      label: t("lawoss.commentary.vs.tl_effective", locale),
      date: effective,
      sort: result.effectiveFrom.slice(0, 10),
      alert: tone === "changed" && result.amendedAfterConsolidation === true,
    });
  }
  // Stabilné triedenie: pri rovnakom dni ostáva konsolidácia pred účinnosťou.
  points.sort((a, b) => a.sort.localeCompare(b.sort));
  const verified = formatDay(result.verifiedAt, locale);
  if (verified) points.push({ kind: "verified", label: t("lawoss.commentary.vs.tl_verified", locale), date: verified, sort: result.verifiedAt });
  return points;
}

function SealMark({ tone, still }: { tone: Tone; still: boolean }) {
  if (tone === "warn") return <AlertTriangle className="lw-cm-wv-mark" size={18} aria-hidden />;
  const check = tone === "ok";
  return (
    <svg className="lw-cm-wv-mark" width="22" height="22" viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="10" className="lw-cm-wv-ring" />
      {check ? (
        <motion.path
          d="M7.6 12.4l3 3 5.8-6.2"
          className="lw-cm-wv-check"
          initial={still ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.45, ease: EASE, delay: 0.18 }}
        />
      ) : tone === "changed" || tone === "uncompared" ? (
        <path d="M12 7.2v6M12 16.4v.4" className="lw-cm-wv-check" />
      ) : (
        <circle cx="12" cy="12" r="2" className="lw-cm-wv-dot" />
      )}
    </svg>
  );
}
