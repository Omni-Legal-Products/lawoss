import { CommentaryExcerptReportSchema, type CommentaryExcerptReport } from "./commentary-excerpt-schema";

type HostProps = { openLink?: (href: string) => void; streaming?: boolean };

function safeHttpsHref(href?: string): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href);
    return url.protocol === "https:" && !url.username && !url.password ? href : undefined;
  } catch {
    return undefined;
  }
}

export function commentaryReaderHref(repo: string, provisionKey?: string): string {
  const qs = new URLSearchParams();
  qs.set("zakon", repo);
  if (provisionKey) qs.set("p", provisionKey);
  return `/komentare?${qs.toString()}`;
}

function verificationBadge(
  verification: CommentaryExcerptReport["primaryVerification"],
): { tone: "verified" | "amended" | "unverified"; label: string } {
  if (!verification || verification.status !== "verified") {
    return { tone: "unverified", label: "Primární zdroj neověřen" };
  }
  const sourceLabel = verification.source === "esbirka" ? "e-Sbírka" : verification.source === "slovlex" ? "Slov-Lex" : "Primární zdroj";
  if (verification.amendedAfterConsolidation) {
    return { tone: "amended", label: `${sourceLabel}: po novele` };
  }
  return { tone: "verified", label: `${sourceLabel}: ověřeno` };
}

export function CommentaryExcerpt({
  rows,
  openLink,
  streaming,
}: {
  rows?: Record<string, unknown>[];
} & HostProps) {
  const first = Array.isArray(rows) ? rows[0] : undefined;
  const parsed = CommentaryExcerptReportSchema.safeParse(first);
  if (!parsed.success) {
    return (
      <div className="lw-ce-card lw-ce-empty" role="alert">
        Úryvek komentáře není k dispozici nebo má neúplná data.
      </div>
    );
  }

  const report = parsed.data;
  const badge = verificationBadge(report.primaryVerification);
  const readerHref = commentaryReaderHref(report.repo, report.provisionKey);
  const officialHref = safeHttpsHref(report.primaryVerification?.sourceUrl);
  const repoHref = safeHttpsHref(report.sourceUrl);

  return (
    <article className="lw-ce-card" data-lawoss-commentary-card="excerpt">
      <header className="lw-ce-head">
        <div className="lw-ce-meta">
          <span className="lw-ce-jur">{report.jurisdiction.toUpperCase()}</span>
          <span className="lw-ce-law">
            {report.lawTitle}
            {report.lawNumber ? ` (${report.lawNumber})` : ""}
          </span>
          {report.consolidationDate ? (
            <span className="lw-ce-date">Konsolidace {report.consolidationDate}</span>
          ) : null}
        </div>
        <span className="lw-ce-badge" data-tone={badge.tone}>
          {badge.label}
        </span>
      </header>

      <h3 className="lw-ce-title">
        <strong>{report.provisionLabel}</strong>
        {report.heading ? ` ${report.heading}` : ""}
      </h3>

      <p className="lw-ce-summary">{report.summary}</p>

      {report.keyPoints && report.keyPoints.length > 0 ? (
        <ul className="lw-ce-points">
          {report.keyPoints.map((point, idx) => (
            <li key={idx}>{point}</li>
          ))}
        </ul>
      ) : null}

      {report.crossRefs && report.crossRefs.length > 0 ? (
        <div className="lw-ce-refs">
          {report.crossRefs.map((xref, idx) =>
            !streaming && xref.targetProvisionKey && openLink ? (
              <button
                key={idx}
                type="button"
                className="lw-ce-ref-btn"
                onClick={() => openLink(commentaryReaderHref(report.repo, xref.targetProvisionKey))}
              >
                {xref.label}
              </button>
            ) : (
              <span key={idx} className="lw-ce-ref-tag">
                {xref.label}
              </span>
            ),
          )}
        </div>
      ) : null}

      <footer className="lw-ce-foot">
        <span className="lw-ce-notice">{report.secondarySourceNotice}</span>
        <div className="lw-ce-links">
          {!streaming ? (
            <a
              className="lw-ce-link"
              href={readerHref}
              onClick={(event) => {
                if (openLink) {
                  event.preventDefault();
                  openLink(readerHref);
                }
              }}
            >
              Otevřít ve čtečce
            </a>
          ) : null}
          {!streaming && officialHref ? (
            <a
              className="lw-ce-link"
              href={officialHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => {
                if (openLink) {
                  event.preventDefault();
                  openLink(officialHref);
                }
              }}
            >
              Primární pramen
            </a>
          ) : null}
          {!streaming && !officialHref && repoHref ? (
            <a
              className="lw-ce-link"
              href={repoHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => {
                if (openLink) {
                  event.preventDefault();
                  openLink(repoHref);
                }
              }}
            >
              Zdroj komentáře
            </a>
          ) : null}
        </div>
      </footer>
    </article>
  );
}
