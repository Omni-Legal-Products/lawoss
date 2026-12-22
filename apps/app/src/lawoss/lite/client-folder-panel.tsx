/** @jsxImportSource react */
import { FileText, FolderSearch, FolderTree, RefreshCw, Download, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { LegalworkServerError, type LegalworkServerClient, type LegalworkWorkspaceDirectoryEntry, type LegalworkWorkspaceDirectoryList } from "@/app/lib/legalwork-server";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FolderIntake, IntakeCase } from "@legalwork/types/folder-intake";
import type { DocumentGenerationCallback } from "@/react-app/domains/session/panel/document-processing";
import { intakeCopy } from "./intake-copy";
import { organizeFolderLink } from "./links";
import { today, useOkfConnection } from "../okf/read-model";
import { FolderMap } from "./folder-map";
import { folderDocs } from "./folder-map-model";
import { AI_SETTINGS_PATH, useMatterModel } from "./matter-model";
import { startModelProposal } from "../domains/roztriedenie/triage-page";
import { triageLink, triageStatus } from "../domains/roztriedenie/api";

const preferred = ["index.md", "_status.md", "status.md", "readme.md", "agents.md", "claude.md"];

export function summarizeFolder(listing: LegalworkWorkspaceDirectoryList) {
  const visible = listing.entries.filter(entry => !entry.name.startsWith(".") && !entry.name.startsWith("~$"));
  const files = visible.filter(entry => entry.kind === "file");
  const markdown = files.filter(entry => /\.md$/i.test(entry.name));
  const rank = (entry: LegalworkWorkspaceDirectoryEntry) => {
    const index = preferred.indexOf(entry.name.toLowerCase());
    return index < 0 ? preferred.length : index;
  };
  const documents = markdown.sort((a, b) => rank(a) - rank(b) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.name.localeCompare(b.name)).slice(0, 4);
  return { files: files.length, folders: visible.length - files.length, markdown: markdown.length, documents };
}

/**
 * Spracovanie priečinka klienta. Kľúč nesie server aj koreň; prehľad klienta číta ten istý záznam (`useFolderIntake`),
 * nespúšťa druhé čítanie.
 */
export const intakeKey = (baseUrl: string, root: string) => ["client-folder-intake", baseUrl, root] as const;

/**
 * Posledný stav priečinka, ktorý načítal `ClientFolderPanel` na tej istej stránke. Pri obnovení server počas čítania
 * neposiela zoznam súborov: `ready` drží posledný úplný výsledok, aby karty a mapa medzitým nezmizli.
 */
export function useFolderIntake(baseUrl: string, root: string): { data?: FolderIntake; ready?: FolderIntake } {
  const { data } = useQuery<FolderIntake>({ queryKey: intakeKey(baseUrl, root), enabled: false });
  return { data, ready: useLastReady(data, `${baseUrl}\u0000${root}`) };
}
export function useLastReady(data: FolderIntake | undefined, owner: string): FolderIntake | undefined {
  const last = useRef<{ owner: string; data: FolderIntake } | null>(null);
  if (data?.state === "ready") last.current = { owner, data };
  return last.current?.owner === owner ? last.current.data : undefined;
}

export function ClientFolderPanel({ root, projectId, workspaceId, client, generate, onOpen, onRefresh, compact = false }: {
  root: string; projectId: string; workspaceId: string; client: LegalworkServerClient; generate?: DocumentGenerationCallback;
  /** Bežný režim: priečinok je jeden riadok pod prehľadom klienta; rozbalí sa sám, keď treba niečo skontrolovať. */
  compact?: boolean;
  listing?: LegalworkWorkspaceDirectoryList; onOpen: (entry: LegalworkWorkspaceDirectoryEntry) => void; onRefresh: () => Promise<void>;
}) {
  const locale = useLocale(), label = intakeCopy[locale];
  const queries = useQueryClient();
  const key = intakeKey(client.baseUrl, root);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [shown, setShown] = useState(25), [filter, setFilter] = useState("");
  const query = useQuery({ queryKey: key, queryFn: ({signal}) => client.clientFolderIntake(workspaceId, { action: "open" }, signal),
    retry: false, refetchOnWindowFocus: false, refetchInterval: q => q.state.data?.state === "scanning" ? 400 : false });
  const data = query.data;
  const notified = useRef("");
  useEffect(() => {
    if (data?.state === "ready" && notified.current !== data.run) {
      notified.current = data.run;
      void queries.invalidateQueries({ queryKey: ["okf-overview"] });
    }
  }, [data?.state, data?.run, queries]);
  const refresh = async () => {
    setBusy(true); setError("");
    try {
      await queries.cancelQueries({ queryKey: key });
      queries.setQueryData(key, await client.clientFolderIntake(workspaceId, { action: "refresh" }));
      await onRefresh();
    } catch(e) { setError(String(e)); } finally { setBusy(false); }
  };
  const save = async (cases: IntakeCase[]) => {
    if (!data) return;
    setError("");
    let saved;
    try { saved = await client.clientFolderIntake(workspaceId, { action: "save", run: data.run, cases }); }
    catch (e) {
      // Server medzitým prečítal priečinok znova: zobrazený beh už neplatí. Načítam aktuálny a skúsim raz.
      if (!(e instanceof LegalworkServerError) || e.code !== "intake_changed") throw e;
      const current = await client.clientFolderIntake(workspaceId, { action: "open" });
      queries.setQueryData(key, current);
      if (current.state !== "ready") throw new Error(label.stale);
      saved = await client.clientFolderIntake(workspaceId, { action: "save", run: current.run, cases });
    }
    queries.setQueryData(key, saved);
    await onRefresh();
  };
  const download = () => {
    if (!data) return;
    const lines = ["# " + (root.split(/[\\/]/u).pop() || label.files), "", "## " + label.cases, ...data.cases.map(c => "- " + c.title + " (" + c.source + ")" + (c.phase ? " · " + c.phase : "")), "", "## " + label.files, ...data.sources.filter(f => !f.helper).map(f => "- " + f.path + " · " + (f.state === "indexed" ? label.indexed : f.state === "partial" ? label.partial : label.skipped) + (f.excerpt ? "\n  " + f.excerpt : ""))];
    const href = URL.createObjectURL(new Blob([lines.join("\n")], {type:"text/markdown;charset=utf-8"}));
    const a = document.createElement("a"); a.href = href; a.download = "PREHLAD-LAWOSS.md"; a.click(); setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  const [term, setTerm] = useState("");
  useEffect(() => { const timer = setTimeout(() => setTerm(filter.trim()), 250); return () => clearTimeout(timer); }, [filter]);
  const matches = useQuery({queryKey:["client-intake-search", ...key, data?.run, term], enabled: !!term && data?.state === "ready",
    queryFn: ({signal}) => client.searchClientFolderIntake(workspaceId, data!.run, term, signal), retry:false});
  const sources = (term ? matches.data ?? [] : data?.sources ?? []).filter(f => !f.helper);
  const highlights = data?.sources.filter(f => f.excerpt && !f.helper).slice(0,3) ?? [];
  const scanning = !query.error && (!data || data.state === "scanning");
  const [expanded, setExpanded] = useState(false);
  // Chyba a čítanie priečinka sú dôvod ukázať panel celý aj bez kliknutia. Návrhy z nadpisov a názvov súborov nie
  // (test 16. 12. 2026: 35 „prípadov“ z e-mailov a poznámok); prípady navrhuje model z obsahu, tlačidlo je aj v riadku.
  const ready = useLastReady(data, `${client.baseUrl}\u0000${root}`);
  const docs = useMemo(() => folderDocs(ready?.sources ?? [], today()), [ready]);
  const attention = Boolean(error || query.error) || data?.state === "failed";
  const organize = organizeFolderLink(root);
  const proposal = <CaseProposal root={root} files={data?.files ?? 0} locale={locale} />;
  // Prvé čítanie v bežnom režime ukazuje cesta klienta navrchu prehľadu; mapa pribudne, keď je čo ukázať.
  if (compact && !attention && !expanded && !ready) return <section aria-label={t("lawoss.lite.folder_sources", locale)} className="lw-klient-folder-line" data-lawoss-client-folder="scanning">
    <FolderSearch aria-hidden size={15} className="motion-safe:animate-pulse" /><span role="status">{label.scan}… {data?.files || ""}</span>
  </section>;
  if (compact && ready && !attention && !expanded) return <section aria-label={t("lawoss.lite.folder_sources", locale)} className="lw-klient-folder" data-lawoss-client-folder="compact">
    <FolderMap docs={docs} coverage={ready} coverageLabels={{ indexed: label.indexed, partial: label.partial, skipped: label.skipped }} locale={locale}
      onOpen={(doc) => onOpen({ path: doc.path, name: doc.name, kind: "file" })}
      actions={<>
        <span className="lw-fmap-propose">{proposal}</span>
        <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>{t("lawoss.lite.folder_show", locale)}</Button>
        <Button variant="ghost" size="icon-sm" disabled={busy || scanning} onClick={() => void refresh()} aria-label={t("lawoss.lite.folder_refresh", locale)} title={t("lawoss.lite.folder_refresh", locale)}><RefreshCw aria-hidden className={scanning ? "motion-safe:animate-spin" : ""} /></Button>
      </>} />
  </section>;
  return <section aria-label={t("lawoss.lite.folder_sources", locale)} className="space-y-4 rounded-xl border border-border/60 bg-card p-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><FolderSearch aria-hidden size={17} />{t("lawoss.lite.folder_sources", locale)}</h2>
      {compact && expanded && !attention ? <Button variant="ghost" size="sm" onClick={() => setExpanded(false)}>{t("lawoss.lite.folder_hide", locale)}</Button> : null}
      <Button variant="ghost" size="sm" disabled={busy || data?.state === "scanning"} onClick={() => void refresh()}><RefreshCw aria-hidden className={scanning ? "motion-safe:animate-spin" : ""}/>{t("lawoss.lite.folder_refresh", locale)}</Button>
    </header>
    <p className="break-all text-xs text-muted-foreground" title={root}>{root}</p>
    {scanning && <p role="status">{label.scan}… {data?.files || ""}</p>}
    {data && <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{([[label.files, data.files], [label.indexed, data.indexed], [label.partial, data.partial], [label.skipped, data.skipped]] as const).map(([name, count]) =>
      <div key={name} className="rounded-lg bg-muted/40 px-3 py-2"><div className="text-lg font-semibold tabular-nums">{count}</div><span className="text-xs text-muted-foreground">{name}</span></div>)}</div>}
    {(error || query.error || data?.state === "failed") && <p role="alert" className="text-sm text-destructive">{label.error} · {error || query.error?.message || data?.issues.at(-1)}</p>}
    {data?.state === "ready" && <>
      {/* MČ 16. 12. 2026: prípady navrhuje model z obsahu celého priečinka (usporiadanie, prvý krok), nie zoznam súborov. */}
      <div className="space-y-2 rounded-lg border border-border/60 p-3" data-lawoss-client-folder-cases="">
        <h3 className="flex items-center gap-2 text-sm font-medium"><Sparkles aria-hidden size={15} />{label.aiTitle}</h3>
        <p className="text-xs text-muted-foreground">{label.aiLead}</p>
        {data.registered ? <p className="text-xs">{label.registered.replace("{count}", String(data.registered))}</p> : null}
        <div className="flex flex-wrap items-center gap-2">{proposal}</div>
      </div>
      {/* Návrhy z nadpisov a názvov súborov len zbalené, po jednom, ak model nie je k dispozícii; hromadné zaevidovanie nie. */}
      {!!data.suggestions.length && <details className="text-sm" data-lawoss-client-folder-by-name=""><summary className="cursor-pointer text-muted-foreground">{label.byName} ({data.suggestions.length})</summary>
        <div className="mt-2 space-y-2">{data.suggestions.map(c => <div key={c.source} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 text-sm"><div className="min-w-0"><p>{c.title}</p><small className="break-all">{c.source}</small></div><Button size="sm" variant="outline" disabled={busy} onClick={async () => { setBusy(true); try { await save([c]); } catch(e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } }}>{label.saveOne}</Button></div>)}</div>
      </details>}
      {highlights.length > 0 && <div className="grid gap-2 sm:grid-cols-2">{highlights.map(f => <button key={f.path} className="min-w-0 rounded-lg border border-border/60 p-3 text-left hover:bg-muted/40" onClick={() => onOpen({path:f.path,name:f.path.split("/").at(-1)!,kind:"file"})}><span className="block truncate text-sm font-semibold">{f.path.split("/").at(-1)}</span><span className="mt-1 line-clamp-3 block text-xs leading-relaxed text-muted-foreground">{f.excerpt}</span></button>)}</div>}
      <details className="border-t border-border/50 pt-3 text-sm"><summary className="cursor-pointer font-medium">{label.detail} ({data.files})</summary>
        <input type="search" maxLength={200} className="my-2 w-full rounded border px-2 py-1" aria-label={label.files} placeholder={label.files} value={filter} onChange={e => {setFilter(e.target.value); setShown(25);}}/>
        {matches.error && <p role="alert">{matches.error.message}</p>}
        <ul className="max-h-64 overflow-auto">{sources.slice(0,shown).map(f => <li key={f.path} className="border-b border-border/40 py-2">
          <button className="flex items-start gap-2 text-left font-medium" onClick={() => onOpen({path:f.path, name:f.path.split("/").at(-1)!, kind:"file"})}><FileText size={15} className="mt-0.5 shrink-0"/><span className="break-all">{f.path}</span></button>
          <p className="mt-1 text-xs text-muted-foreground">{f.state === "indexed" ? label.indexed : f.state === "partial" ? label.partial : label.skipped}{f.excerpt && " · " + f.excerpt}</p></li>)}</ul>
        {sources.length > shown && <Button size="sm" variant="ghost" onClick={() => setShown(shown + 50)}>+ {Math.min(50, sources.length-shown)}</Button>}
      </details>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={download}><Download/>{label.download}</Button>
        <Button size="sm" variant="ghost" nativeButton={false} render={<Link to={organize}/>}><FolderTree/>{t("lawoss.lite.folder_organize",locale)}</Button></div>
    </>}
    {data?.issues.length ? <details className="text-xs"><summary>{label.issues} ({data.issues.length})</summary><ul>{data.issues.map((issue,i) => <li key={i}>{issue}</li>)}</ul></details> : null}
  </section>;
}

/**
 * „Navrhnúť prípady pomocou AI“ (MČ 16. 12. 2026): jeden klik ukáže, čo sa modelu odošle, druhý spustí rozhovor
 * so skillom roztried-spis, ktorý celý priečinok prečíta a prípady navrhne. Žiadny dialóg pripájania priečinka.
 * Priečinok, ktorý LAWOSS smie usporiadať (klon alebo na mieste), dostane návrh do náhľadu („Skontrolovať návrh“);
 * inak model ukáže tabuľku v rozhovore a prípady založí až po odpovedi advokáta.
 */
export function CaseProposal({ root, files, locale, primary = false }: { root: string; files: number; locale: keyof typeof intakeCopy;
  /** Hlavná (zlatá) akcia cesty klienta. */
  primary?: boolean }) {
  const label = intakeCopy[locale];
  const navigate = useNavigate();
  const { connection } = useOkfConnection();
  const { gap, model } = useMatterModel(connection);
  const status = useQuery({ queryKey: ["lawoss-triage-status", connection?.baseUrl, root], enabled: Boolean(connection?.client), retry: false, staleTime: 30_000,
    queryFn: () => triageStatus(connection!.client!, root) });
  const [asking, setAsking] = useState(false), [starting, setStarting] = useState(false), [failure, setFailure] = useState("");
  const organizable = status.data?.trial === true;
  const start = async () => {
    if (!connection) return;
    setStarting(true); setFailure("");
    try {
      const mode = status.data?.trial ? (status.data.mode === "in_place" ? "in_place" : "clone") : "read";
      const route = await startModelProposal(connection, root, locale, mode, model);
      // Prehľad ostáva v pamäti: po návrate nemá visieť „Spúšťam model…“.
      setAsking(false); setStarting(false);
      navigate(route);
    } catch (e) { setFailure(e instanceof Error ? e.message : String(e)); setStarting(false); }
  };
  return <>
    {primary && !asking ? <button type="button" className="lw-today-primary lw-journey-go" aria-expanded={false} onClick={() => setAsking(true)} data-lawoss-client-folder-ai=""><Sparkles aria-hidden size={15} />{label.aiOpen}</button>
      : <Button variant={asking ? "secondary" : "outline"} size="sm" aria-expanded={asking} onClick={() => setAsking(!asking)} data-lawoss-client-folder-ai=""><Sparkles aria-hidden />{label.aiOpen}</Button>}
    {organizable ? <Button variant="ghost" size="sm" nativeButton={false} render={<Link to={triageLink(root)} data-lawoss-client-folder-review="" />}>{label.review}</Button> : null}
    {asking ? <div className="basis-full space-y-2 rounded-lg border border-border/60 bg-muted/30 p-3 text-sm" role="group" data-lawoss-client-folder-confirm="">
      {gap ? <p>{label.noModel} <Link className="underline" to={AI_SETTINGS_PATH}>{label.noModelLink}</Link></p> : <>
        <p className="text-muted-foreground">{label.confirm.replace("{files}", String(files))}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={starting || !connection} onClick={() => void start()} data-lawoss-client-folder-start="">{starting ? label.starting : label.go}</Button>
          <Button size="sm" variant="ghost" disabled={starting} onClick={() => setAsking(false)}>{label.cancel}</Button>
        </div>
      </>}
      {failure ? <p role="alert" className="text-destructive">{failure}</p> : null}
    </div> : null}
  </>;
}
