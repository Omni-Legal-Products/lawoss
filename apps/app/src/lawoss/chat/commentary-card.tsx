/** @jsxImportSource react */
/**
 * LAWOSS: paragraf, ktorý asistent prečítal z Open Commentary, sa v chate ukáže ako karta (návrh C, MČ 15. 12. 2026):
 * kovový § štítok, krátke zhrnutie, tri dlaždice, súvisiace paragrafy, pečať overenia v prameni a tlačidlo do čítačky.
 * Skupinu skladá `components/chat/utils.ts` (PATCHES.md), vykresľuje `components/chat/message-list.tsx`.
 */
import { useInRouterContext, useNavigate } from "react-router-dom";
import { getToolName, type DynamicToolUIPart, type ToolUIPart } from "ai";
import { AlertTriangle, BookOpen, CircleDashed, ExternalLink, ShieldCheck } from "lucide-react";
import {
  CommentaryProvisionDetailSchema,
  PrimaryVerificationResultSchema,
  type CommentaryProvisionDetail,
  type PrimaryVerificationResult,
} from "@legalwork/types/open-commentary";
import { t } from "@/i18n";
import { COMMENTARY_PATH } from "@/lawoss/lite/links";
import { commentaryLawShort } from "@/lawoss/domains/commentary/tool-steps";
import "./commentary-card.css";

type Part = ToolUIPart | DynamicToolUIPart;
const TOOL = "lawoss_open_commentary";

function inputField(part: Part, key: string): string | undefined {
  const input: unknown = part.input;
  const value: unknown = input && typeof input === "object" ? Reflect.get(input, key) : undefined;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseOutput(output: unknown): unknown {
  try {
    return typeof output === "string" ? JSON.parse(output) : output;
  } catch {
    return null;
  }
}

/** Prečítaný paragraf s platným výstupom, alebo `null` (krok potom ostane bežným riadkom). */
export function commentaryProvisionOf(part: Part): CommentaryProvisionDetail | null {
  if (getToolName(part) !== TOOL || inputField(part, "action") !== "provision" || part.state !== "output-available") return null;
  const parsed = CommentaryProvisionDetailSchema.safeParse(parseOutput(part.output));
  return parsed.success ? parsed.data : null;
}

export function commentaryVerificationOf(part: Part): PrimaryVerificationResult | null {
  if (getToolName(part) !== TOOL || inputField(part, "action") !== "verify_primary" || part.state !== "output-available") return null;
  const parsed = PrimaryVerificationResultSchema.safeParse(parseOutput(part.output));
  return parsed.success ? parsed.data : null;
}

/** Ten istý paragraf toho istého komentára: overenie sa pripojí ku karte. */
export function commentaryIdentity(part: Part): string | null {
  const repo = inputField(part, "repo");
  const provision = inputField(part, "provision")?.replace(/^§\s*/, "").toLowerCase();
  return getToolName(part) === TOOL && repo && provision ? `${repo}#${provision}` : null;
}

const plain = (markdown: string): string =>
  markdown
    .replace(/^>\s?/gm, "")
    .replace(/^#+\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** Prvé vety do dĺžky `max`, bez useknutého slova. */
function sentences(markdown: string, max: number): string {
  const paragraph = plain(markdown.split(/\n\s*\n/).find((block) => plain(block).length > 0) ?? "");
  if (paragraph.length <= max) return paragraph;
  const parts = paragraph.match(/[^.!?]+[.!?]+(?:\s|$)/g) ?? [];
  let text = "";
  for (const sentence of parts) {
    if ((text + sentence).length > max) break;
    text += sentence;
  }
  return (text || `${paragraph.slice(0, max - 1).replace(/\s+\S*$/, "")}…`).trim();
}

function keyPoints(detail: CommentaryProvisionDetail): { label: string; text: string }[] {
  const tiles = [
    { label: t("lawoss.commentary.card.impact"), source: detail.sections.practicalImpact },
    { label: t("lawoss.commentary.card.counter"), source: detail.sections.counterarguments },
    { label: t("lawoss.commentary.card.conclusion"), source: detail.sections.conclusion },
  ];
  return tiles.filter((tile) => tile.source.trim()).map((tile) => ({ label: tile.label, text: sentences(tile.source, 150) }));
}

function Seal({ verification, jurisdiction }: { verification: PrimaryVerificationResult | null; jurisdiction: string }) {
  const source = verification?.source === "esbirka" || (!verification && jurisdiction === "cz") ? "e-Sbírka" : "Slov-Lex";
  if (!verification || verification.status !== "verified") {
    return (
      <span className="lw-cmc-seal" data-state="idle">
        <CircleDashed aria-hidden className="size-3.5" />
        {verification ? t("lawoss.commentary.seal.warn_desc") : t("lawoss.commentary.card.unverified")}
      </span>
    );
  }
  if (verification.amendedAfterConsolidation) {
    return (
      <span className="lw-cmc-seal" data-state="amended">
        <AlertTriangle aria-hidden className="size-3.5" />
        {t("lawoss.commentary.seal.amended_title", { source })}
      </span>
    );
  }
  return (
    <span className="lw-cmc-seal" data-state="ok">
      <ShieldCheck aria-hidden className="size-3.5" />
      {t("lawoss.commentary.seal.ok_title", { source })}
    </span>
  );
}

function OpenReader({ repo, provisionKey }: { repo: string; provisionKey: string }) {
  const navigate = useNavigate();
  const params = new URLSearchParams({ zakon: repo, p: provisionKey });
  return (
    <button type="button" className="lw-today-primary lw-cmc-open" data-lawoss-commentary="open-reader" onClick={() => navigate(`${COMMENTARY_PATH}?${params.toString()}`)}>
      <BookOpen aria-hidden className="size-4" />
      {t("lawoss.commentary.card.open_reader")}
    </button>
  );
}

export function CommentaryChatCard({ part, verification }: { part: Part; verification?: Part }) {
  const inRouter = useInRouterContext();
  const detail = commentaryProvisionOf(part);
  if (!detail) return null;
  const verified = verification ? commentaryVerificationOf(verification) : null;
  const law = [detail.lawTitle, detail.lawNumber].filter(Boolean).join(" · ") || commentaryLawShort(detail.repo);
  const points = keyPoints(detail);
  const refs = detail.crossRefs.slice(0, 4);
  const sourceUrl = verified?.sourceUrl ?? null;
  // Nadpis zo servera má tvar „§ 420a — Prevádzková činnosť“; § je už veľký štítok.
  const title = detail.heading.replace(detail.provisionLabel, "").replace(/^\s*[—–:-]\s*/, "").trim();
  return (
    <article className="lw-cmc" data-lawoss-commentary="chat-card" aria-label={`${detail.provisionLabel} ${law}`}>
      <header className="lw-cmc-head">
        <span className="lw-cmc-jur" data-j={detail.jurisdiction}>{detail.jurisdiction.toUpperCase()}</span>
        <span className="lw-cmc-law">{law}</span>
        {detail.consolidationDate ? <span className="lw-cmc-chip">{detail.consolidationDate}</span> : null}
        <Seal verification={verified} jurisdiction={detail.jurisdiction} />
      </header>
      <div className="lw-cmc-title">
        <span className="lw-cmc-par">{detail.provisionLabel}</span>
        {title ? <h3>{title}</h3> : null}
      </div>
      <p className="lw-cmc-sum">{sentences(detail.sections.commentary || detail.sections.wording, 320)}</p>
      {points.length ? (
        <div className="lw-cmc-points">
          {points.map((point) => (
            <div key={point.label}><b>{point.label}</b>{point.text}</div>
          ))}
        </div>
      ) : null}
      {refs.length ? (
        <div className="lw-cmc-refs">
          {refs.map((ref) => <span key={ref.label}>{ref.label}</span>)}
        </div>
      ) : null}
      <footer className="lw-cmc-foot">
        <span className="lw-cmc-note">{t("lawoss.commentary.card.note")}</span>
        {sourceUrl ? (
          <a className="lw-cmc-src" href={sourceUrl} target="_blank" rel="noreferrer">
            {verified?.source === "esbirka" ? "e-Sbírka" : "Slov-Lex"}
            <ExternalLink aria-hidden className="size-3" />
          </a>
        ) : null}
        {inRouter ? <OpenReader repo={detail.repo} provisionKey={detail.provisionKey} /> : null}
      </footer>
    </article>
  );
}
