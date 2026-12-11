import { useId, type ReactNode } from "react";
import { LegalComparisonReportSchema, type LegalComparisonReport } from "./legal-comparison-schema";

type LinkHost = { openLink?: (href: string) => void; streaming?: boolean };
const statuses = {
  applicable: "Použiteľné na tento prípad",
  conditional: "Podmienene použiteľné",
  comparison: "Len na porovnanie",
  unknown: "Použiteľnosť zatiaľ neurčená",
};

export function legalSourceHref(href?: string) {
  if (!href) return undefined;
  try {
    const url = new URL(href);
    return url.protocol === "https:" && !url.username && !url.password ? href : undefined;
  } catch { return undefined; }
}

function Citation({ label, href, openLink, streaming }: { label: string; href?: string } & LinkHost) {
  const safe = legalSourceHref(href);
  return safe && !streaming ? <a className="lw-legal-source" href={safe} target="_blank" rel="noopener noreferrer" onClick={event => {
    if (openLink) { event.preventDefault(); openLink(safe); }
  }}>{label}</a> : <span className="lw-legal-citation">{label}</span>;
}

/** Geometry from lawoss/brand/lawoss-mark.svg, guarded by the asset parity test. */
export function LawossSeal() {
  const gradient = `lw-legal-gold-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return <svg viewBox="154 102 172 188" aria-hidden="true" focusable="false">
    <defs><linearGradient id={gradient} x1="0.12" y1="1" x2="0.82" y2="0">
      <stop stopColor="#AA8039" /><stop offset=".27" stopColor="#D0A24B" /><stop offset=".5" stopColor="#F2D788" /><stop offset=".58" stopColor="#E7C46A" /><stop offset=".8" stopColor="#B98D3F" /><stop offset="1" stopColor="#F7DE94" />
    </linearGradient></defs>
    <g fill={`url(#${gradient})`}>
      <path d="M222 258 A73 73 0 1 1 258 258" fill="none" stroke={`url(#${gradient})`} strokeWidth="5" />
      <path d="M193 152H287V160H193ZM199 165H281V173H199ZM204 181H226V260H217V194Q217 184 204 181ZM236 181H244V261H236ZM254 181H276Q263 184 263 194V258L254 261Z" />
    </g>
  </svg>;
}

function LawSide({ side, mode, host }: { side: LegalComparisonReport["questions"][number]["earlier"]; mode: "A" | "B"; host: LinkHost }) {
  // Absence of a source can never inherit a positive applicability badge.
  const status = !side.provisions.length ? "unknown" : side.status ?? "unknown";
  return <section className="lw-legal-law">
    <div className="lw-legal-law-head">
      {mode === "B" && <span className="lw-legal-tag" data-status={status}>{statuses[status]}</span>}
      <h3>{side.title}</h3>
      {mode === "B" && side.condition && <p>{side.condition}</p>}
    </div>
    <div className="lw-legal-law-body">
      {side.provisions.map((provision, index) => <article key={index}>
        <h4>{provision.title}</h4>
        <p>{provision.text}</p>
        <Citation {...provision.citation} {...host} />
        <p className="lw-legal-version">{provision.version}</p>
        {provision.excerpt && <details><summary>Presné znenie</summary><blockquote>{provision.excerpt}</blockquote></details>}
      </article>)}
      {(side.missing || !side.provisions.length) && <p className="lw-legal-gap">{side.missing || "Prameň sa nepodarilo overiť. Táto strana porovnania zostáva neúplná."}</p>}
    </div>
  </section>;
}

export function LegalComparison({ rows, ...host }: { rows: unknown } & LinkHost) {
  const result = Array.isArray(rows) && rows.length === 1 ? LegalComparisonReportSchema.safeParse(rows[0]) : null;
  if (!result?.success) return <p className="lw-legal-invalid" role="alert">Právne porovnanie nemá úplné údaje. Použite textový výstup a overte chýbajúce podklady.</p>;
  const report = result.data;
  const timeline = report.mode === "B" ? report.timeline ?? [] : [];
  const review = report.review ?? [];
  const blocks: ReactNode[] = [];
  if (timeline.length) blocks.push(<section key="timeline"><h2>Rozhodné dátumy</h2><ol className="lw-legal-timeline">{timeline.map((event, index) => <li key={index}><strong>{event.date}</strong><p>{event.text}</p>{event.source && <Citation {...event.source} {...host} />}</li>)}</ol></section>);
  if (review.length) blocks.push(<section key="review" className="lw-legal-review"><h2>Čo ešte overiť</h2><ul>{review.map((item, index) => <li key={index}>{item}</li>)}</ul></section>);
  return <article className="lw-legal-report" data-mode={report.mode}>
    <div className="lw-legal-page">
      <header className="lw-legal-header"><div className="lw-legal-brand"><LawossSeal /><span>LAWOSS</span></div><p>Stav overenia k<br /><strong>{report.verifiedAt}</strong></p></header>
      <section className="lw-legal-title">
        <div className="lw-legal-ornament" aria-hidden="true"><LawossSeal /></div>
        <p className="lw-legal-mode">{report.mode === "A" ? "Porovnanie právnej úpravy" : "Použiteľné právo na konkrétny prípad"} · Slovenská republika</p>
        <h1>{report.title}</h1><p>{report.introduction}</p>
      </section>
      <section className="lw-legal-conclusion">
        <p className="lw-legal-label">{report.mode === "A" ? "Hlavné rozdiely" : "Záver a jeho podmienky"}</p>
        <h2>{report.summary.title}</h2><p>{report.summary.text}</p>
        {report.summary.citation && <Citation {...report.summary.citation} {...host} />}
      </section>
      {report.questions.map((question, index) => <section className="lw-legal-question" key={index}>
        <h2>{question.title}</h2>
        <div className="lw-legal-pair"><LawSide side={question.earlier} mode={report.mode} host={host} /><LawSide side={question.later} mode={report.mode} host={host} /></div>
        <div className="lw-legal-difference"><h3>Čo sa vecne mení</h3><div><p>{question.difference}</p><p>{question.impact}</p><p className="lw-legal-correspondence">{question.correspondence}</p></div></div>
      </section>)}
      {blocks.length > 0 && <div className="lw-legal-bottom" data-columns={blocks.length}>{blocks}</div>}
      <section className="lw-legal-sources"><h2>Pramene a overenie</h2>{report.sources.length ? <ul>{report.sources.map((source, index) => <li key={index}><Citation {...source} {...host} /><p>{source.detail}</p></li>)}</ul> : <p>Oficiálne pramene sa nepodarilo overiť.</p>}{report.limitations && <p className="lw-legal-limitations">{report.limitations}</p>}</section>
      <footer><span>Pracovný podklad na kontrolu advokátom.</span><span>LAWOSS · OZ 2027 · {report.verifiedAt}</span></footer>
    </div>
  </article>;
}
