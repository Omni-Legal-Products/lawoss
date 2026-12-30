/** @jsxImportSource react */
/** LAWOSS (návrh č. 97): panel s úradným textom citovaného ustanovenia a zvýraznenou pasážou. */
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { ExternalLink, Loader2, RotateCw } from "lucide-react";
import { parseSourceCitation, type OfficialTextResult } from "@legalwork/types/lawoss-source-citation";
import { openDesktopUrl } from "@/app/lib/desktop";
import { t } from "@/i18n";
import type { QuoteRange } from "./source-quote";
import { formatDay, SourceStateBadge } from "./source-citations";
import { checkSource, datedTarget, requestSource, useSources, type SourceCheck, type SourceClient } from "./source-store";
import type { LegalSourceTab } from "./source-tab";

const PORTAL: Record<OfficialTextResult["source"], string> = { slovlex: "Slov-Lex", esbirka: "e-Sbírka" };

function lawName(result: OfficialTextResult): string {
  // Úplná citácia e-Sbírky názov obsahuje, Slov-Lex vracia názov a číslo zvlášť.
  return result.source === "slovlex" && result.lawTitle ? `${result.lawTitle} (${result.citation})` : result.citation;
}

/** Text po odsekoch; zvýraznenie môže prechádzať cez ich hranicu. */
export function OfficialText({ text, ranges }: { text: string; ranges: QuoteRange[] }) {
  let offset = 0;
  return text.split("\n").map((line, index) => {
    const start = offset;
    offset += line.length + 1;
    const parts: ReactNode[] = [];
    let at = 0;
    for (const range of ranges) {
      const from = Math.max(range.start - start, at);
      const to = Math.min(range.end - start, line.length);
      if (to <= from) continue;
      parts.push(line.slice(at, from), <mark key={from}>{line.slice(from, to)}</mark>);
      at = to;
    }
    return line.trim() ? <p key={index}>{parts}{line.slice(at)}</p> : null;
  });
}

function explanation({ state, reason, result }: SourceCheck, date: string): string | null {
  const day = formatDay(date);
  if (state === "mismatch") return t("lawoss.source.mismatch_detail", { date: day });
  if (state === "not_found") {
    return result?.status === "law_not_found" ? t("lawoss.source.law_not_found_detail", { date: day }) : t("lawoss.source.provision_not_found_detail", { date: day });
  }
  if (state === "unverified") return reason === "no_quote" ? t("lawoss.source.no_quote_detail") : t("lawoss.source.unavailable_detail");
  return null;
}

export function LegalSourcePanel({ tab, client }: { tab: LegalSourceTab; client: SourceClient | null }) {
  const version = useSources();
  const target = useMemo(() => {
    const parsed = parseSourceCitation(tab.href);
    return parsed && datedTarget(parsed);
  }, [tab.href]);
  const textRef = useRef<HTMLDivElement>(null);
  const check = useMemo(() => target && checkSource(target, tab.quote ?? null), [target, tab.quote, version]);

  useEffect(() => {
    if (client && target) requestSource(client, target, { urgent: true });
  }, [client, target]);
  const text = check?.result?.text ?? null;
  useEffect(() => {
    if (text) textRef.current?.querySelector("mark")?.scrollIntoView({ block: "center" });
  }, [text, tab.quote]);

  if (!target || !check) return null;
  const { result, state, ranges } = check;
  const detail = explanation(check, target.date);
  const url = result?.sourceUrl ?? null;
  return (
    <article className="lw-src-panel">
      <header>
        <h2>{tab.label}</h2>
        {result ? <p>{lawName(result)}</p> : null}
        {result?.effectiveFrom
          ? <p>{t("lawoss.source.version_detail", { from: formatDay(result.effectiveFrom), date: formatDay(target.date) })}</p>
          : null}
        <SourceStateBadge state={state} />
      </header>
      {detail ? <div className="lw-src-detail" data-state={state} role="status">
        <p>{detail}</p>
        {tab.quote && state !== "match" ? <blockquote>{tab.quote}</blockquote> : null}
        {check.reason === "unavailable" && client
          ? <button type="button" onClick={() => requestSource(client, target, { urgent: true, retry: true })}><RotateCw aria-hidden="true" />{t("lawoss.source.retry")}</button>
          : null}
      </div> : null}
      {state === "checking" ? <p className="lw-src-loading" role="status"><Loader2 aria-hidden="true" />{t("lawoss.source.loading")}</p> : null}
      {text ? <div className="lw-src-paper" ref={textRef} tabIndex={0} aria-label={t("lawoss.source.official_text")}><OfficialText text={text} ranges={ranges} /></div> : null}
      <footer>
        {url && result ? <button type="button" onClick={() => void openDesktopUrl(url)}><ExternalLink aria-hidden="true" />{t("lawoss.source.open_official", { portal: PORTAL[result.source] })}</button> : null}
        {text ? <p>{t("lawoss.source.meaning")}</p> : null}
      </footer>
    </article>
  );
}
