/** @jsxImportSource react */
/**
 * LAWOSS (návrh č. 97): citácia predpisu v odpovedi ako odkaz so stavom a zoznam „Citované zdroje“ pod odpoveďou.
 * Odkaz vykresľuje `components/markdown/markdown.tsx`, zoznam `components/chat/message-list.tsx` (PATCHES.md).
 */
import { useEffect, useMemo, type RefObject } from "react";
import type { UIMessage } from "ai";
import { Check, CircleHelp, Loader2, SearchX, TriangleAlert } from "lucide-react";
import { isDecisionTarget, parseCitation, sourceCitations, type CitedTarget, type OfficialTextResult } from "@legalwork/types/lawoss-source-citation";
import { useMessageList } from "@/components/chat/message-list-provider";
import { t } from "@/i18n";
import { formatUiDate } from "@/lawoss/i18n/format-date";
import { useRequestPanelTab } from "@/react-app/domains/session/panel/panel-tab-destination";
import { checkSource, requestSource, sourceEntry, sourceKey, subscribeSources, useSources, type SourceCheck, type SourceState } from "./source-store";
import { legalSourceTab } from "./source-tab";
import "./source-citations.css";

const STATE_LABEL: Record<SourceState, () => string> = {
  match: () => t("lawoss.source.match"),
  mismatch: () => t("lawoss.source.mismatch"),
  not_found: () => t("lawoss.source.not_found"),
  unverified: () => t("lawoss.source.unverified"),
  checking: () => t("lawoss.source.checking"),
  unchecked: () => t("lawoss.source.unchecked"),
};
const STATE_ICON = { match: Check, mismatch: TriangleAlert, not_found: SearchX, unverified: CircleHelp, checking: Loader2, unchecked: CircleHelp };

export const formatDay = (day: string): string => formatUiDate(`${day}T12:00:00`);

/** Súd, spisová značka a deň vydania, ako ich vrátil register. */
export const decisionLine = (result: OfficialTextResult | null): string =>
  result ? [result.lawTitle, result.citation, result.date ? formatDay(result.date) : null].filter(Boolean).join(" · ") : "";

export function SourceStateBadge({ state }: { state: SourceState }) {
  const Icon = STATE_ICON[state];
  return <span className="lw-src-state" data-state={state}><Icon aria-hidden="true" />{STATE_LABEL[state]()}</span>;
}

const escapeAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * HTML odkazu; `null` = nie je to odkaz LAWOSS. Kým appka nepozná úradnú adresu, odkaz nemá `href`, aby sa
 * vlastná schéma nedostala do skopírovaného textu. Neplatná citácia ostane obyčajným textom.
 */
export function sourceCitationHtml(href: string, title: string | null | undefined, inner: string): string | null {
  if (!/^lawoss-zdroj:/i.test(href)) return null;
  if (!parseCitation(href)) return inner;
  return `<a role="button" tabindex="0" class="lw-src-link" data-lawoss-source="${escapeAttribute(href)}"${title ? ` data-lawoss-quote="${escapeAttribute(title)}"` : ""}>${inner}</a>`;
}

/** Stav a klik na citácie vo vykreslenom bloku. Text odpovede sa pri zmene stavu znova nevykresľuje. */
export function useSourceCitationLinks(rootRef: RefObject<HTMLElement | null>, html: string): void {
  const openTab = useRequestPanelTab();
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !html.includes("data-lawoss-source")) return;

    const update = () => {
      for (const link of root.querySelectorAll<HTMLElement>("a[data-lawoss-source]")) {
        const target = parseCitation(link.dataset.lawossSource ?? "");
        if (!target) continue;
        const { state, result } = checkSource(target, link.dataset.lawossQuote ?? null);
        if (link.dataset.state === state) continue;
        link.dataset.state = state;
        const hint = state === "unchecked" ? t("lawoss.source.open") : STATE_LABEL[state]();
        link.title = hint;
        link.setAttribute("aria-label", `${link.textContent?.trim() ?? ""}, ${hint}`);
        if (result?.status === "found" && result.sourceUrl) link.setAttribute("href", result.sourceUrl);
        else link.removeAttribute("href");
      }
    };
    const open = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
      const link = event.target instanceof Element ? event.target.closest<HTMLElement>("a[data-lawoss-source]") : null;
      const target = link && parseCitation(link.dataset.lawossSource ?? "");
      if (!link || !target) return;
      event.preventDefault();
      event.stopPropagation();
      openTab(legalSourceTab(target, link.textContent?.trim() || (isDecisionTarget(target) ? target.reference : `§ ${target.provision}`), link.dataset.lawossQuote ?? null), { preview: true, besideChat: true });
    };

    update();
    const unsubscribe = subscribeSources(update);
    root.addEventListener("click", open);
    root.addEventListener("keydown", open);
    return () => {
      unsubscribe();
      root.removeEventListener("click", open);
      root.removeEventListener("keydown", open);
    };
  }, [rootRef, html, openTab]);
}

type CitedSource = { key: string; target: CitedTarget; label: string; quotes: Array<{ quote: string | null; label: string }> };

/** Každé ustanovenie raz; citáty z viacerých miest odpovede ostanú pri ňom. */
export function citedSources(messages: UIMessage[]): CitedSource[] {
  const sources = new Map<string, CitedSource>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type !== "text") continue;
      for (const { target, label, quote } of sourceCitations(part.text)) {
        const key = sourceKey(target);
        const source = sources.get(key);
        if (!source) sources.set(key, { key, target, label, quotes: [{ quote, label }] });
        else if (!source.quotes.some((cited) => cited.quote === quote)) source.quotes.push({ quote, label });
      }
    }
  }
  return [...sources.values()];
}

const WORST: SourceState[] = ["not_found", "mismatch", "checking", "unchecked", "unverified", "match"];

/** Pri viacerých citátoch rozhoduje najhorší výsledok a klik otvorí práve ten. Chýbajúci citát nezhorší ten, ktorý sedí. */
function worstCheck(source: CitedSource): SourceCheck & { quote: string | null; label: string } {
  const quotes = source.quotes.length > 1 ? source.quotes.filter(({ quote }) => quote !== null) : source.quotes;
  const checks = quotes.map(({ quote, label }) => ({ ...checkSource(source.target, quote), quote, label }));
  return checks.reduce((worst, check) => WORST.indexOf(check.state) < WORST.indexOf(worst.state) ? check : worst);
}

const MAX_AUTOMATIC = 12;

export function CitedSources({ messages, automatic }: { messages: UIMessage[]; automatic: boolean }) {
  const { legalworkClient } = useMessageList();
  const openTab = useRequestPanelTab();
  useSources();
  const sources = useMemo(() => citedSources(messages), [messages]);

  useEffect(() => {
    if (automatic && legalworkClient) for (const source of sources.slice(0, MAX_AUTOMATIC)) requestSource(legalworkClient, source.target);
  }, [automatic, legalworkClient, sources]);

  if (!sources.length) return null;
  const unchecked = sources.filter((source) => !sourceEntry(source.target));
  return (
    <section className="lw-src-list" aria-label={t("lawoss.source.list_title")}>
      <header>
        <span>{t("lawoss.source.list_title")}</span>
        {unchecked.length && legalworkClient && !automatic
          ? <button type="button" onClick={() => { for (const source of unchecked) requestSource(legalworkClient, source.target); }}>{t("lawoss.source.check")}</button>
          : null}
      </header>
      <ul>
        {sources.map((source) => {
          const { state, result, quote, label } = worstCheck(source);
          return <li key={source.key}>
            <button type="button" onClick={() => openTab(legalSourceTab(source.target, label, quote), { preview: true, besideChat: true })}>
              <span>
                <b>{source.label}</b>
                <small>{isDecisionTarget(source.target) ? decisionLine(result) : [result?.citation, result?.effectiveFrom ? t("lawoss.source.version_from", { date: formatDay(result.effectiveFrom) }) : null].filter(Boolean).join(" · ")}</small>
              </span>
              <SourceStateBadge state={state} />
            </button>
          </li>;
        })}
      </ul>
      <p>{t("lawoss.source.meaning")}</p>
    </section>
  );
}
