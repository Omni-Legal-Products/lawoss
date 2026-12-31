/** LAWOSS (návrh č. 97): karta panela s úradným textom citovaného ustanovenia. */
import { isDecisionTarget, parseCitation, type CitedTarget } from "@legalwork/types/lawoss-source-citation";
import { datedTarget, sourceKey } from "./source-store";

export type LegalSourceTab = { id: string; type: "legal-source"; label: string; href: string; quote?: string };

const MAX_QUOTE = 2_000;

function hrefOf(citation: CitedTarget): string {
  if (isDecisionTarget(citation)) return `lawoss-zdroj://sk/rozhodnutie/${encodeURIComponent(citation.reference)}${citation.point ? `?bod=${citation.point}` : ""}`;
  const target = datedTarget(citation);
  return `lawoss-zdroj://${target.jurisdiction}/predpis/${target.number}/${target.year}/${target.provision}?k=${target.date}`;
}

export function legalSourceTab(target: CitedTarget, label: string, quote: string | null): LegalSourceTab {
  return {
    id: `legal-source:${sourceKey(target)}`,
    type: "legal-source",
    label,
    href: hrefOf(target),
    quote: quote?.slice(0, MAX_QUOTE),
  };
}

export function restoreLegalSourceTab(value: Record<string, unknown>): LegalSourceTab | null {
  const target = typeof value.href === "string" ? parseCitation(value.href) : null;
  return target && typeof value.label === "string" ? legalSourceTab(target, value.label, typeof value.quote === "string" ? value.quote : null) : null;
}

export const sameLegalSourceTab = (left: LegalSourceTab, right: LegalSourceTab): boolean =>
  left.id === right.id && left.label === right.label && left.href === right.href && left.quote === right.quote;
