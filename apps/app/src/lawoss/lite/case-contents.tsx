/** @jsxImportSource react */
/**
 * Obsah spisu na stránke prípadu: dokumenty na časovej osi podľa dátumu listiny, s pôvodom dátumu a skokom na stranu.
 * Odvodenia sú v `case-contents-model.ts`; dáta sú z toho istého lokálneho čítania priečinka ako mapa priečinka klienta.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownUp, Files, RefreshCw, Search } from "lucide-react";
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import type { Language } from "@/i18n";
import type { FolderIntake } from "@legalwork/types/folder-intake";
import type { RecordDocument } from "../../../../../lawoss/okf/cockpit";
import { useOkfAgentReads } from "../okf/overview-refresh";
import { formatDay, today } from "../okf/read-model";
import { caseContentsCopy, pageLabel } from "./case-contents-copy";
import { caseContents, contentsDays, searchContents, type ContentsDoc } from "./case-contents-model";
import { intakeKey, useLastReady } from "./client-folder-panel";
import { DayLeaf } from "./folder-map";
import { folderMapCopy } from "./folder-map-copy";
import "./pages/folder-map.css";
import "./pages/case-contents.css";

/** Riadky bez rozbalenia; dlhý spis nesmie odsunúť zvyšok prehľadu. */
const VISIBLE = 8;

export type OpenDocument = (path: string, page?: number) => void;

export function CaseContents({ docs, state, locale, onOpen, onRefresh }: {
  docs: readonly ContentsDoc[]; state: "reading" | "ready" | "failed"; locale: Language; onOpen: OpenDocument; onRefresh: () => void;
}) {
  const copy = caseContentsCopy[locale], kinds = folderMapCopy[locale].kinds;
  const [newest, setNewest] = useState(false);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const found = useMemo(() => searchContents(docs, query, (doc) => `${kinds[doc.kind]} ${doc.day ? formatDay(doc.day, locale) : ""}`), [docs, query, kinds, locale]);
  const days = useMemo(() => {
    let left = all || query ? Infinity : VISIBLE;
    return contentsDays(found, newest).flatMap((group) => { const shown = group.docs.slice(0, left); left -= shown.length; return shown.length ? [{ ...group, docs: shown }] : []; });
  }, [found, newest, all, query]);
  const reading = state === "reading";
  return <section className="lw-dnes-panel lw-obsah lw-fmap" aria-labelledby="lw-obsah" data-lawoss-case-contents={docs.length}>
    <header className="lw-obsah-head">
      <h2 id="lw-obsah" className="lw-dnes-h2"><Files aria-hidden size={16} />{copy.title}{docs.length ? <span className="lw-pripad-count">{docs.length}</span> : null}</h2>
      {docs.length > 1 ? <>
        <label className="lw-obsah-search"><Search aria-hidden size={13} /><input type="search" maxLength={200} value={query} placeholder={copy.search} aria-label={copy.search} onChange={(event) => setQuery(event.target.value)} /></label>
        <button type="button" className="lw-pripad-link" data-lawoss-contents-order={newest ? "newest" : "oldest"} onClick={() => setNewest(!newest)}><ArrowDownUp aria-hidden size={13} />{newest ? copy.newest : copy.oldest}</button>
      </> : null}
      <button type="button" className="lw-pripad-link" disabled={reading} onClick={onRefresh} aria-label={copy.refresh} title={copy.refresh}><RefreshCw aria-hidden size={14} className={reading ? "motion-safe:animate-spin" : undefined} /></button>
    </header>
    {state === "failed" ? <p className="lw-dnes-quiet" role="alert">{copy.failed}</p> : null}
    {docs.length === 0 ? state === "failed" ? null : <p className="lw-dnes-quiet" role="status">{reading ? copy.reading : copy.empty}</p> : <>
      <p className="lw-obsah-note">{copy.note}</p>
      {found.length === 0 ? <p className="lw-dnes-quiet" role="status">{copy.noMatch}</p> : <ol className="lw-obsah-days">
        {days.map((group, index) => {
          const year = group.day?.slice(0, 4);
          return <Fragment key={group.day ?? "none"}>
            {year !== days[index - 1]?.day?.slice(0, 4) || index === 0 ? <li className="lw-obsah-year" data-none={!year || undefined}>{year ?? copy.undated}</li> : null}
            <li className="lw-obsah-day" data-day={group.day ?? ""}>
              {group.day ? <DayLeaf day={group.day} locale={locale} /> : <span className="lw-obsah-dot" aria-hidden />}
              <ul>{group.docs.map((doc) => <li key={doc.path} style={{ ["--kind" as string]: `var(--fm-${doc.kind})` }}>
                <button type="button" className="lw-obsah-doc" data-lawoss-document={doc.path} title={doc.path} aria-label={folderMapCopy[locale].open.replace("{name}", doc.name)} onClick={() => onOpen(doc.path)}>
                  <b>{doc.name}</b>
                  <small><i aria-hidden />{kinds[doc.kind]}{doc.basis ? <span data-basis={doc.basis}>{copy.basis[doc.basis]}</span> : null}</small>
                </button>
                {doc.conflict.length ? <span className="lw-dnes-pill" data-tone="amber" title={copy.conflictTitle.replace("{days}", doc.conflict.map((day) => formatDay(day, locale)).join(", "))}>{copy.conflict}</span> : null}
                {doc.pages.map(({ page, title }) => <button key={page} type="button" className="lw-obsah-page" title={title} aria-label={`${copy.openAt.replace("{name}", doc.name).replace("{page}", String(page))}: ${title}`} onClick={() => onOpen(doc.path, page)}>{pageLabel(page, locale)}</button>)}
              </li>)}</ul>
            </li>
          </Fragment>;
        })}
      </ol>}
      {!query && docs.length > VISIBLE ? <button type="button" className="lw-pripad-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? copy.less : copy.more.replace("{count}", String(docs.length))}</button> : null}
    </>}
  </section>;
}

/** Čítanie priečinka klienta pre jeden prípad; pri otvorení stránky sa vždy obnoví, aby nechýbali nové súbory. */
export function CaseContentsPanel({ client, workspaceId, root, folder, records, revision, locale, onOpen }: {
  client: LegalworkServerClient; workspaceId: string; root: string; folder: string; records: readonly RecordDocument[];
  /** Zmení sa, keď do prípadu pribudol dokument. */
  revision: string | null; locale: Language; onOpen: OpenDocument;
}) {
  const fresh = useRef(false);
  const query = useQuery<FolderIntake>({ queryKey: intakeKey(client.baseUrl, root), retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => { const result = await client.clientFolderIntake(workspaceId, { action: fresh.current ? "open" : "refresh" }, signal); fresh.current = true; return result; },
    refetchInterval: (q) => q.state.data?.state === "scanning" ? 400 : false });
  const { refetch } = query;
  const refresh = () => { fresh.current = false; void refetch(); };
  // Súbor, ktorý práve zapísal asistent v chate, sa ukáže bez kliknutia na obnovenie.
  const change = `${revision ?? ""}:${useOkfAgentReads()}`;
  const seen = useRef(change);
  useEffect(() => { if (seen.current === change) return; seen.current = change; fresh.current = false; void refetch(); }, [change, refetch]);
  const ready = useLastReady(query.data, `${client.baseUrl}\u0000${root}`);
  const docs = useMemo(() => caseContents(ready?.sources ?? [], folder, records, today()), [ready, folder, records]);
  const state = query.error || query.data?.state === "failed" ? "failed" : query.data?.state === "ready" ? "ready" : "reading";
  return <CaseContents docs={docs} state={state} locale={locale} onOpen={onOpen} onRefresh={refresh} />;
}
