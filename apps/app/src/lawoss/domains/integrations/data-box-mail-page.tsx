/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  CheckCircle2, Download, ExternalLink, Eye, FileArchive, FolderInput, HardDrive, Inbox, Lock, MailOpen, RefreshCw, Reply, Send, Unlock,
} from "lucide-react";
import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { useClientNav } from "../../lite/client-nav";
import { liteMatterLink } from "../../lite/links";
import { localMatter, useOkfConnection } from "../../okf/read-model";
import { dataBoxApi, type DataBoxView } from "./datove-schranky";
import {
  formatTime, legalTitleText, mailPaths, messageTypeKey, parseCachedMailPage, parseLocal, parseMailDetail, parseOpenUntil,
  parseSyncResult, PERIODS, replyDraft, senderTypeKey, type Direction, type MailCacheCounts, type MailDetail, type MailEnvelope,
  type MailRow, type ProcessState,
} from "./data-box-mail";
import { candidatesFromOverview, matchMessageToMatters, type MatterCandidate, type MatterMatch } from "./data-box-matcher";
import { formatSize } from "./data-box-message";
import { FilePreviewPanel, saveBytes } from "./data-box-preview";
import { MatterDataBoxComposer } from "./matter-data-box-composer";
import type { ComposeInitial } from "./data-box-composer";

const ZFO_TYPE = "application/vnd.software602.filler.form-xml-zip";
type PeriodOption = (typeof PERIODS)[number] | 0;
/** Nastavenia › Integrácie, kde je karta Datové schránky. */
export const DATA_BOX_SETTINGS_PATH = "/settings/extensions";

type QuickFilter = "all" | "unread" | "open" | "unimported" | "vodz";

/**
 * Pošta datových schránek: 3-panelové rozhraní nad šifrovanou lokální cache (offline čtení i hledání <10 ms)
 * a explicitním 15minutovým otevřením živé schránky s delta-syncem. Nic se nenačítá na pozadí (§ 17 odst. 3 z. č. 300/2008 Sb.).
 */
export function DataBoxMailPage() {
  const locale = useLocale();
  const { connection } = useOkfConnection();
  const client = connection?.client ?? null;
  if (!client?.hasDataBoxHostAccess) {
    return <MailShell locale={locale}><Alert><AlertDescription>{t("lawoss.datove_schranky.mail_desktop_only", locale)}</AlertDescription></Alert></MailShell>;
  }
  return <Mailbox client={client} locale={locale} />;
}

function MailShell({ locale, children }: { locale: Language; children: React.ReactNode }) {
  return (
    <main className="mx-auto grid w-full max-w-[90rem] gap-4 p-4 text-sm" aria-label={t("lawoss.datove_schranky.mail_title", locale)} data-lawoss-data-box-mail>
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold">{t("lawoss.datove_schranky.mail_title", locale)}</h1>
        <p className="text-muted-foreground">{t("lawoss.datove_schranky.mail_lead", locale)}</p>
      </header>
      {children}
    </main>
  );
}

type Client = NonNullable<NonNullable<ReturnType<typeof useOkfConnection>["connection"]>["client"]>;
type Selected = { id: string; direction: Direction };

function errorKey(failure: unknown) {
  if (failure instanceof LegalworkServerError) {
    if (failure.code === "data_box_mailbox_closed") return "lawoss.datove_schranky.mail_closed" as const;
    if (failure.code === "data_box_sign_in_denied") return "lawoss.datove_schranky.refused_decision" as const;
    if (failure.code === "data_box_password_expired") return "lawoss.datove_schranky.error_password_expired" as const;
    if (failure.code === "data_box_auth" || failure.code === "data_box_credentials_rejected") return "lawoss.datove_schranky.error_auth" as const;
    if (failure.code === "data_box_not_delivered_yet") return "lawoss.datove_schranky.mail_not_delivered_yet" as const;
  }
  return "lawoss.datove_schranky.mail_failed" as const;
}

const EMPTY_COUNTS: MailCacheCounts = { total: 0, unread: 0, openProcess: 0, unimported: 0 };

/** The mailbox for one connected client; exported for the synthetic browser check. */
export function Mailbox({ client, locale }: { client: Client; locale: Language }) {
  const nav = useClientNav();
  const [boxes, setBoxes] = useState<DataBoxView[] | null>(null);
  const [box, setBox] = useState("");
  const [openUntil, setOpenUntil] = useState<number | null>(null);
  const [direction, setDirection] = useState<Direction>("prijate");
  const [period, setPeriod] = useState<PeriodOption>(30);
  const [filterInput, setFilterInput] = useState("");
  const [debouncedFilter, setDebouncedFilter] = useState("");
  const [quickFilter, setQuickFilter] = useState<QuickFilter>("all");
  const [rows, setRows] = useState<MailRow[] | null>(null);
  const [counts, setCounts] = useState<MailCacheCounts>(EMPTY_COUNTS);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [error, setError] = useState<ReturnType<typeof errorKey> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const searchRef = useRef<HTMLInputElement>(null);
  const request = client.lawossDataBoxMailbox;
  const paths = useMemo(() => (box ? mailPaths(box) : null), [box]);

  const candidates = useMemo(
    () => candidatesFromOverview(nav?.data?.matters ?? [], nav?.data?.inputs ?? []),
    [nav?.data?.matters, nav?.data?.inputs],
  );

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedFilter(filterInput), 80);
    return () => clearTimeout(timer);
  }, [filterInput]);

  useEffect(() => {
    let current = true;
    dataBoxApi(client.lawossDataBoxRequest).list().then((list) => {
      if (!current) return;
      setBoxes(list);
      setBox((chosen) => chosen || list.find((item) => item.credentialState === "ok")?.id || list[0]?.id || "");
    }, () => { if (current) setBoxes([]); });
    return () => { current = false; };
  }, [client]);

  useEffect(() => {
    if (!paths) return;
    let current = true;
    setRows(null); setSelected(null); setPreview(null); setOpenUntil(null); setSyncNotice(null);
    request("GET", paths.session).then((answer) => { if (current) setOpenUntil(parseOpenUntil(answer)); }, () => undefined);
    return () => { current = false; };
  }, [paths, request]);

  // The countdown only redraws the badge; it never signs in.
  useEffect(() => {
    if (openUntil === null) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [openUntil]);
  const open = openUntil !== null && openUntil > now;

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await work(); } catch (failure) {
      const key = errorKey(failure);
      if (key === "lawoss.datove_schranky.mail_closed") setOpenUntil(null);
      setError(key);
    } finally { setBusy(false); }
  }, []);

  const loadCached = useCallback((offset: number) => {
    if (!paths) return;
    let cancelled = false;
    void request("GET", paths.cache({
      smer: direction,
      ...(period > 0 ? { dny: period } : {}),
      ...(debouncedFilter.trim() ? { q: debouncedFilter } : {}),
      ...(quickFilter === "unread" ? { neprectene: true } : {}),
      ...(quickFilter === "open" ? { vyrizeni: "nevyrizeno" } : {}),
      ...(quickFilter === "unimported" ? { nezarazene: true } : {}),
      offset,
      limit: 100,
    })).then((answer) => {
      if (cancelled) return;
      const page = parseCachedMailPage(answer);
      setRows((current) => (offset === 0 ? page.messages : [...(current ?? []), ...page.messages]));
      setCounts(page.counts);
      setSyncedAt(page.syncedAt);
      setNextOffset(page.nextOffset);
      if (page.openUntil !== null) setOpenUntil(page.openUntil);
    }, (failure) => {
      if (!cancelled) setError(errorKey(failure));
    });
    return () => { cancelled = true; };
  }, [paths, request, direction, period, debouncedFilter, quickFilter]);

  useEffect(() => loadCached(0), [loadCached]);

  const syncNow = useCallback(async () => {
    if (!paths) return;
    setSyncing(true); setError(null); setSyncNotice(null);
    try {
      const syncResult = parseSyncResult(await request("POST", paths.sync, { smer: direction, dny: period > 0 ? period : 90 }));
      if (syncResult) {
        if (syncResult.openUntil !== null) setOpenUntil(syncResult.openUntil);
        setSyncedAt(syncResult.syncedAt);
        setSyncNotice(t("lawoss.datove_schranky.mail_synced_count", locale, { count: syncResult.syncedCount }));
      }
      const page = parseCachedMailPage(await request("GET", paths.cache({
        smer: direction,
        ...(period > 0 ? { dny: period } : {}),
        ...(debouncedFilter.trim() ? { q: debouncedFilter } : {}),
        offset: 0,
        limit: 100,
      })));
      setRows(page.messages);
      setCounts(page.counts);
      setNextOffset(page.nextOffset);
    } catch (failure) {
      const key = errorKey(failure);
      if (key === "lawoss.datove_schranky.mail_closed") setOpenUntil(null);
      setError(key);
    } finally {
      setSyncing(false);
    }
  }, [paths, request, direction, period, debouncedFilter, locale]);

  const openAndSync = useCallback(() => {
    if (!paths) return;
    void run(async () => {
      const until = parseOpenUntil(await request("POST", paths.session));
      setOpenUntil(until);
      await syncNow();
    });
  }, [paths, run, request, syncNow]);

  const visible = useMemo(() => {
    const list = rows ?? [];
    return quickFilter === "vodz" ? list.filter((row) => row.largeVolume) : list;
  }, [rows, quickFilter]);

  const matchById = useMemo(() => {
    const map = new Map<string, MatterMatch[]>();
    if (candidates.length === 0) return map;
    for (const row of visible) {
      const matches = matchMessageToMatters(row, candidates);
      if (matches.length > 0) map.set(row.id, matches);
    }
    return map;
  }, [visible, candidates]);

  const account = boxes?.find((item) => item.id === box) ?? null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
        if (event.key === "Escape") target.blur();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === "Escape") {
        setPreview(null);
        return;
      }
      if ((event.key === "ArrowDown" || event.key === "j") && visible.length > 0) {
        event.preventDefault();
        const idx = selected ? visible.findIndex((r) => r.id === selected.id) : -1;
        const next = visible[Math.min(visible.length - 1, idx + 1)];
        if (next) { setSelected({ id: next.id, direction }); setPreview(null); }
      } else if ((event.key === "ArrowUp" || event.key === "k") && visible.length > 0) {
        event.preventDefault();
        const idx = selected ? visible.findIndex((r) => r.id === selected.id) : visible.length;
        const prev = visible[Math.max(0, idx - 1)];
        if (prev) { setSelected({ id: prev.id, direction }); setPreview(null); }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, selected, direction]);

  if (boxes === null) return <MailShell locale={locale}><p role="status">{t("lawoss.datove_schranky.loading", locale)}</p></MailShell>;
  // Riadok pošty je v paneli aj bez schránky (MČ 15. 12. 2026), preto tu je priama cesta k pripojeniu.
  if (boxes.length === 0) return <MailShell locale={locale}>
    <Alert><AlertDescription>{t("lawoss.datove_schranky.mail_no_box", locale)}</AlertDescription></Alert>
    <div><Button nativeButton={false} render={<Link to={DATA_BOX_SETTINGS_PATH} data-lawoss-data-box-connect="" />}>{t("lawoss.datove_schranky.mail_connect", locale)}</Button></div>
  </MailShell>;

  const layoutClass = preview !== null
    ? "grid gap-4 lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_minmax(0,1fr)]"
    : "grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]";

  return (
    <MailShell locale={locale}>
      <section className="flex flex-wrap items-end gap-3 rounded-[var(--lw-radius-xl)] border p-3" aria-label={t("lawoss.datove_schranky.mail_box", locale)}>
        <label className="grid gap-1">
          {t("lawoss.datove_schranky.mail_box", locale)}
          <select className="h-9 min-w-56 rounded-md border bg-background px-2" value={box} disabled={busy || syncing} onChange={(event) => setBox(event.target.value)}>
            {boxes.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} ({item.ownDbId}){item.environment === "test" ? ` · ${t("lawoss.datove_schranky.test_badge", locale)}` : ""}
              </option>
            ))}
          </select>
        </label>
        {open ? (
          <>
            <span className="inline-flex items-center gap-1 rounded-full border px-3 py-1" role="status" data-lawoss-data-box-session="open">
              <Unlock aria-hidden className="size-4" />
              {t("lawoss.datove_schranky.mail_open_until", locale, { time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(openUntil) })}
            </span>
            <Button type="button" size="sm" variant="outline" disabled={busy || syncing} onClick={() => void syncNow()}>
              <RefreshCw aria-hidden className={syncing ? "animate-spin" : undefined} />
              {t(syncing ? "lawoss.datove_schranky.mail_syncing" : "lawoss.datove_schranky.mail_sync", locale)}
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || syncing} onClick={() => paths && void run(async () => { await request("DELETE", paths.session); setOpenUntil(null); })}>
              <Lock aria-hidden />
              {t("lawoss.datove_schranky.mail_close", locale)}
            </Button>
          </>
        ) : (
          <Button type="button" size="sm" disabled={busy || syncing || account?.credentialState !== "ok"} onClick={openAndSync}>
            <MailOpen aria-hidden />
            {t("lawoss.datove_schranky.mail_open", locale)}
          </Button>
        )}
        {syncedAt !== null && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <HardDrive aria-hidden className="size-3.5" />
            {t("lawoss.datove_schranky.mail_cached_at", locale, { time: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(syncedAt) })}
          </span>
        )}
        <p className="basis-full text-xs text-muted-foreground">{t("lawoss.datove_schranky.mail_open_hint", locale)}</p>
      </section>
      {syncNotice && <p role="status" className="text-xs text-muted-foreground">{syncNotice}</p>}
      {error && <Alert variant="destructive"><AlertDescription>{t(error, locale)}</AlertDescription></Alert>}
      {paths && (
        <div className={layoutClass}>
          <section className="grid content-start gap-2" aria-label={t("lawoss.datove_schranky.mail_list", locale)}>
            <div className="flex flex-wrap items-center gap-2" role="tablist">
              {(["prijate", "odeslane"] as const).map((value) => (
                <Button key={value} type="button" role="tab" aria-selected={direction === value} size="sm" variant={direction === value ? "default" : "outline"}
                  disabled={busy || syncing} onClick={() => { setDirection(value); setSelected(null); setPreview(null); }}>
                  {value === "prijate" ? <Inbox aria-hidden /> : <Send aria-hidden />}
                  {t(value === "prijate" ? "lawoss.datove_schranky.mail_received" : "lawoss.datove_schranky.mail_sent", locale)}
                </Button>
              ))}
              <select className="ml-auto h-8 rounded-md border bg-background px-2" aria-label={t("lawoss.datove_schranky.mail_period", locale)} value={period} disabled={busy || syncing}
                onChange={(event) => {
                  const raw = Number(event.target.value);
                  setPeriod(raw === 0 ? 0 : (PERIODS.find((days) => days === raw) ?? 30));
                }}>
                {PERIODS.map((days) => <option key={days} value={days}>{t("lawoss.datove_schranky.mail_period_days", locale, { days })}</option>)}
                <option value={0}>{t("lawoss.datove_schranky.mail_period_all", locale)}</option>
              </select>
            </div>
            <Input ref={searchRef} value={filterInput} placeholder={t("lawoss.datove_schranky.mail_filter", locale)} aria-label={t("lawoss.datove_schranky.mail_filter", locale)} onChange={(event) => setFilterInput(event.target.value)} />
            <div className="flex flex-wrap gap-1">
              {([
                ["all", t("lawoss.datove_schranky.mail_filter_all", locale, { count: counts.total })],
                ...(direction === "prijate" ? [
                  ["unread", t("lawoss.datove_schranky.mail_filter_unread", locale, { count: counts.unread })] as const,
                  ["open", t("lawoss.datove_schranky.mail_filter_open", locale, { count: counts.openProcess })] as const,
                ] : []),
                ["unimported", t("lawoss.datove_schranky.mail_filter_unimported", locale, { count: counts.unimported })],
                ["vodz", t("lawoss.datove_schranky.mail_filter_vodz", locale)],
              ] as [QuickFilter, string][]).map(([key, label]) => (
                <Button key={key} type="button" size="xs" variant={quickFilter === key ? "default" : "outline"} onClick={() => setQuickFilter(key)}>
                  {label}
                </Button>
              ))}
            </div>
            {rows === null ? <p role="status">{t("lawoss.datove_schranky.loading", locale)}</p>
              : visible.length === 0 ? (
                <p role="status" className="text-muted-foreground">
                  {t(syncedAt === null && !open ? "lawoss.datove_schranky.mail_cached_empty" : "lawoss.datove_schranky.mail_empty", locale)}
                </p>
              )
              : (
                <ul className="grid max-h-[70dvh] gap-1 overflow-y-auto pr-1" data-lawoss-data-box-mail-list>
                  {visible.map((row) => (
                    <li key={row.id}>
                      <MailListRow row={row} direction={direction} locale={locale} active={selected?.id === row.id}
                        bestMatch={matchById.get(row.id)?.[0] ?? null}
                        choose={() => { setSelected({ id: row.id, direction }); setPreview(null); }} />
                    </li>
                  ))}
                </ul>
              )}
            {nextOffset !== null && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void loadCached(nextOffset)}>{t("lawoss.datove_schranky.mail_more", locale)}</Button>}
          </section>
          <section aria-label={t("lawoss.datove_schranky.mail_detail", locale)}>
            {selected
              ? <MessageView key={`${box}:${selected.direction}:${selected.id}`} client={client} account={account} paths={paths} selected={selected} locale={locale}
                  matches={matchById.get(selected.id) ?? []}
                  preview={preview} setPreview={setPreview}
                  onLocal={(id, local) => setRows((current) => current?.map((row) => (row.id === id ? { ...row, local } : row)) ?? null)}
                  onImported={(id, imported) => setRows((current) => current?.map((row) => (row.id === id ? { ...row, imported, hasZfo: true } : row)) ?? null)}
                  onOpenBox={openAndSync}
                  onClosed={() => setOpenUntil(null)} />
              : <p className="text-muted-foreground">{t("lawoss.datove_schranky.mail_pick", locale)}</p>}
          </section>
          {selected && preview !== null && (
            <InlineAttachmentPreview client={client} paths={paths} selected={selected} previewIndex={preview} close={() => setPreview(null)} locale={locale} />
          )}
        </div>
      )}
    </MailShell>
  );
}

function InlineAttachmentPreview({ client, paths, selected, previewIndex, close, locale }: {
  client: Client; paths: Paths; selected: Selected; previewIndex: number; close: () => void; locale: Language;
}) {
  const loadPreview = useCallback(
    () => client.downloadDataBoxMailboxFile(paths.attachment(selected.id, selected.direction, previewIndex)),
    [client, paths, selected, previewIndex],
  );
  return (
    <FilePreviewPanel
      inline
      name={`#${previewIndex + 1}`}
      load={loadPreview}
      close={close}
      heading={t("lawoss.datove_schranky.preview", locale)}
    />
  );
}

const PROCESS_KEYS = {
  nevyrizeno: "lawoss.datove_schranky.process_open",
  "vyrizuje-se": "lawoss.datove_schranky.process_working",
  vyrizeno: "lawoss.datove_schranky.process_done",
} as const;

function MailListRow({ row, direction, locale, active, bestMatch, choose }: {
  row: MailRow; direction: Direction; locale: Language; active: boolean; bestMatch: MatterMatch | null; choose: () => void;
}) {
  const other = direction === "prijate" ? row.senderName ?? row.senderBoxId : row.recipientName ?? row.recipientBoxId;
  const unread = direction === "prijate" && !row.local.read;
  const type = messageTypeKey(row.messageType);
  return (
    <button type="button" onClick={choose} aria-current={active ? "true" : undefined} data-lawoss-data-box-mail-row={row.id}
      className={`grid w-full gap-0.5 rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted ${active ? "border-primary bg-muted/40" : ""}`}>
      <span className="flex items-center justify-between gap-2">
        <span className={`min-w-0 truncate ${unread ? "font-semibold" : ""}`}>{row.annotation ?? "—"}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{formatTime(row.deliveryTime, locale)}</span>
      </span>
      <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{other ?? "—"}</span>
        {row.senderRefNumber && <span>· {row.senderRefNumber}</span>}
        {row.hasZfo && <HardDrive aria-label={t("lawoss.datove_schranky.mail_cached_badge", locale)} className="size-3 shrink-0 text-muted-foreground" />}
        {row.largeVolume && <span className="rounded-full border px-1.5">VoDZ</span>}
        {row.messageType && row.messageType !== "V" && type && <span className="rounded-full border px-1.5">{t(type, locale)}</span>}
        {direction === "prijate" && <span className="rounded-full border px-1.5">{t(PROCESS_KEYS[row.local.process], locale)}</span>}
        {bestMatch?.reason === "imported" && bestMatch.inputId && (
          <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-1.5 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="size-3" />
            {t("lawoss.datove_schranky.mail_in_case", locale, { matter: bestMatch.matterTitle, input: bestMatch.inputId })}
          </span>
        )}
        {unread && <span className="sr-only">{t("lawoss.datove_schranky.mail_unread", locale)}</span>}
      </span>
    </button>
  );
}

type Paths = ReturnType<typeof mailPaths>;

function MessageView({ client, account, paths, selected, locale, matches, preview, setPreview, onLocal, onImported, onOpenBox, onClosed }: {
  client: Client; account: DataBoxView | null; paths: Paths; selected: Selected; locale: Language;
  matches: readonly MatterMatch[]; preview: number | null; setPreview: (index: number | null) => void;
  onLocal: (id: string, local: MailRow["local"]) => void;
  onImported: (id: string, imported: NonNullable<MailRow["imported"]>) => void;
  onOpenBox: () => void;
  onClosed: () => void;
}) {
  const nav = useClientNav();
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof errorKey> | null>(null);
  const [action, setAction] = useState<"save" | "reply" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingQuick, setSavingQuick] = useState(false);
  const request = client.lawossDataBoxMailbox;
  const marked = useRef(false);

  useEffect(() => {
    let current = true;
    setDetail(null); setFailure(null); setNotice(null); setAction(null);
    marked.current = false;
    request("GET", paths.detail(selected.id, selected.direction)).then((answer) => {
      if (!current) return;
      const parsed = parseMailDetail(answer);
      setDetail(parsed);
      if (selected.direction === "prijate" && !parsed.local.read && !marked.current) {
        marked.current = true;
        void request("PATCH", paths.state(selected.id, selected.direction), { precteno: true }).then((state) => {
          const local = state && typeof state === "object" && "local" in state ? parseLocal(state.local) : null;
          if (current && local) { setDetail((now) => (now ? { ...now, local } : now)); onLocal(selected.id, local); }
        }, () => undefined);
      }
    }, (error: unknown) => {
      if (!current) return;
      const key = errorKey(error);
      if (key === "lawoss.datove_schranky.mail_closed") onClosed();
      setFailure(key);
    });
    return () => { current = false; };
  }, [request, paths, selected, onLocal, onClosed]);

  const setLocal = useCallback((change: { precteno?: boolean; vyrizeni?: ProcessState }) => {
    void request("PATCH", paths.state(selected.id, selected.direction), change).then((state) => {
      const local = state && typeof state === "object" && "local" in state ? parseLocal(state.local) : null;
      if (local) { setDetail((now) => (now ? { ...now, local } : now)); onLocal(selected.id, local); }
    }, () => setFailure("lawoss.datove_schranky.mail_failed"));
  }, [request, paths, selected, onLocal]);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (event.metaKey || event.ctrlKey || event.altKey || !detail) return;
      if (event.key === "r") { event.preventDefault(); setAction((cur) => (cur === "reply" ? null : "reply")); }
      else if (event.key === "i") { event.preventDefault(); setAction((cur) => (cur === "save" ? null : "save")); }
      else if (event.key === "u" && selected.direction === "prijate") { event.preventDefault(); setLocal({ precteno: !detail.local.read }); }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [detail, selected.direction, setLocal]);

  const download = (suffix: string, name: string, type: string | null) =>
    client.downloadDataBoxMailboxFile(suffix).then((file) => saveBytes(file.data, name, type), (error: unknown) => setFailure(errorKey(error)));

  if (failure && !detail) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{t(failure === "lawoss.datove_schranky.mail_closed" ? "lawoss.datove_schranky.mail_need_open_detail" : failure, locale)}</span>
          {failure === "lawoss.datove_schranky.mail_closed" && (
            <Button type="button" size="sm" variant="outline" onClick={onOpenBox}>
              <MailOpen aria-hidden />
              {t("lawoss.datove_schranky.mail_open", locale)}
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  }
  if (!detail) return <p role="status">{t("lawoss.datove_schranky.loading", locale)}</p>;

  const envelope = detail.envelope;
  const draft = selected.direction === "prijate" ? replyDraft(envelope) : null;
  const importedMatch = matches.find((m) => m.reason === "imported") ?? null;
  const suggestedMatch = !importedMatch ? (matches[0] ?? null) : null;
  const matters = nav?.data?.matters ?? [];

  const quickSaveSuggested = async (match: MatterMatch) => {
    const matter = matters.find((m) => m.path === match.matterPath);
    const target = matter && nav?.scope ? localMatter(nav.scope, matter, matters) : null;
    if (!target) return;
    setSavingQuick(true); setFailure(null);
    try {
      const answer = await request("POST", paths.import(envelope.id, selected.direction), {
        workspaceId: target.workspace.id,
        spis: target.selected.path,
        smer: selected.direction,
      });
      const inputId = answer && typeof answer === "object" && "inputId" in answer && typeof answer.inputId === "string" ? answer.inputId : "";
      if (inputId) onImported(envelope.id, { workspaceId: target.workspace.id, matterPath: target.selected.path, inputId });
      setNotice(t("lawoss.datove_schranky.mail_saved", locale, { input: inputId, matter: target.selected.title }));
    } catch (error) {
      setFailure(errorKey(error));
    } finally {
      setSavingQuick(false);
    }
  };

  return (
    <article className="grid gap-4 rounded-[var(--lw-radius-xl)] border p-4" data-lawoss-data-box-message={envelope.id}>
      <header className="grid gap-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="text-lg font-semibold">{envelope.annotation ?? "—"}</h2>
          {importedMatch && importedMatch.inputId && (
            <Link to={liteMatterLink(importedMatch.matterPath)} className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-300">
              <CheckCircle2 className="size-3.5" />
              {t("lawoss.datove_schranky.mail_in_case", locale, { matter: importedMatch.matterTitle, input: importedMatch.inputId })}
              <ExternalLink className="size-3" />
            </Link>
          )}
        </div>
        <p className="text-muted-foreground">{t("lawoss.datove_schranky.mail_message_id", locale)} {envelope.id}{envelope.statusText ? ` · ${envelope.statusText}` : ""}</p>
      </header>
      <div className="flex flex-wrap gap-2">
        {draft && <Button type="button" size="sm" onClick={() => setAction(action === "reply" ? null : "reply")} aria-expanded={action === "reply"}><Reply aria-hidden />{t("lawoss.datove_schranky.mail_reply", locale)}</Button>}
        {suggestedMatch && (
          <Button type="button" size="sm" variant="secondary" disabled={savingQuick} onClick={() => void quickSaveSuggested(suggestedMatch)}>
            <FolderInput aria-hidden />
            {t("lawoss.datove_schranky.mail_save_suggested", locale, { matter: suggestedMatch.matterTitle })}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => setAction(action === "save" ? null : "save")} aria-expanded={action === "save"}><FolderInput aria-hidden />{t("lawoss.datove_schranky.mail_save_case", locale)}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => void download(paths.signed(envelope.id, selected.direction), `${selected.direction === "prijate" ? "DDZ" : "ODZ"}_${envelope.id}.zfo`, ZFO_TYPE)}><FileArchive aria-hidden />{t("lawoss.datove_schranky.mail_save_zfo", locale)}</Button>
        {detail.events && <Button type="button" size="sm" variant="outline" onClick={() => void download(paths.delivery(envelope.id, selected.direction), `DOD_${envelope.id}.zfo`, ZFO_TYPE)}><Download aria-hidden />{t("lawoss.datove_schranky.mail_save_receipt", locale)}</Button>}
        {selected.direction === "prijate" && (
          <select className="h-8 rounded-md border bg-background px-2" aria-label={t("lawoss.datove_schranky.process_label", locale)} value={detail.local.process}
            onChange={(event) => setLocal({ vyrizeni: (["nevyrizeno", "vyrizuje-se", "vyrizeno"] as const).find((value) => value === event.target.value) ?? "nevyrizeno" })}>
            {(["nevyrizeno", "vyrizuje-se", "vyrizeno"] as const).map((value) => <option key={value} value={value}>{t(PROCESS_KEYS[value], locale)}</option>)}
          </select>
        )}
        {selected.direction === "prijate" && detail.local.read && <Button type="button" size="sm" variant="ghost" onClick={() => setLocal({ precteno: false })}>{t("lawoss.datove_schranky.mail_mark_unread", locale)}</Button>}
      </div>
      {failure && <Alert variant="destructive"><AlertDescription>{t(failure, locale)}</AlertDescription></Alert>}
      {notice && <p role="status">{notice}</p>}
      {action && (
        <CaseAction kind={action} locale={locale} draft={draft} account={account}
          defaultMatterPath={importedMatch?.matterPath ?? suggestedMatch?.matterPath ?? ""}
          save={(workspaceId, spis) => request("POST", paths.import(envelope.id, selected.direction), { workspaceId, spis, smer: selected.direction })}
          done={(text, importedRef) => { setNotice(text); setAction(null); if (importedRef) onImported(envelope.id, importedRef); }}
          failed={(error) => setFailure(errorKey(error))} />
      )}
      <Envelope envelope={envelope} direction={selected.direction} locale={locale} />
      <section className="grid gap-2" aria-label={t("lawoss.datove_schranky.mail_files", locale)}>
        <h3 className="font-medium">{t("lawoss.datove_schranky.mail_files", locale)} ({detail.files.length})</h3>
        <ul className="grid gap-1" data-lawoss-data-box-mail-files>
          {detail.files.map((file) => (
            <li key={file.index} className={`flex items-center gap-2 rounded-md border px-2 py-1 ${preview === file.index ? "border-primary bg-muted/40" : ""}`}>
              <span className={file.metaType === "main" ? "shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground" : "shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground"}>
                {t(file.metaType === "main" ? "lawoss.datove_schranky.main_document" : "lawoss.datove_schranky.enclosure", locale)}
              </span>
              <span className="min-w-0 flex-1 break-all">{file.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatSize(file.size, locale)}</span>
              <Button type="button" size="icon-sm" variant={preview === file.index ? "secondary" : "ghost"} aria-label={`${t("lawoss.datove_schranky.preview", locale)}: ${file.name}`}
                onClick={() => setPreview(preview === file.index ? null : file.index)}><Eye /></Button>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={t("lawoss.datove_schranky.mail_save_file", locale, { name: file.name })}
                onClick={() => void download(paths.attachment(envelope.id, selected.direction, file.index), file.name, file.mimeType)}><Download /></Button>
            </li>
          ))}
        </ul>
        {detail.unreadableFiles.length > 0 && <p role="alert">{t("lawoss.datove_schranky.mail_unreadable", locale, { names: detail.unreadableFiles.join(", ") })}</p>}
      </section>
      <section className="grid gap-1" aria-label={t("lawoss.datove_schranky.mail_events", locale)}>
        <h3 className="font-medium">{t("lawoss.datove_schranky.mail_events", locale)}</h3>
        {detail.events?.length
          ? <ol className="grid gap-0.5">{detail.events.map((event, index) => <li key={index}><span className="text-muted-foreground">{formatTime(event.time, locale)}</span> {event.description ?? "—"}</li>)}</ol>
          : <p className="text-muted-foreground">{t("lawoss.datove_schranky.mail_no_events", locale)}</p>}
      </section>
      <p className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.mail_signature_note", locale)}</p>
    </article>
  );
}

function Envelope({ envelope, direction, locale }: { envelope: MailEnvelope; direction: Direction; locale: Language }) {
  const yesNo = (value: boolean | null) => (value === null ? "—" : t(value ? "lawoss.datove_schranky.yes" : "lawoss.datove_schranky.no", locale));
  const type = messageTypeKey(envelope.messageType);
  const senderType = senderTypeKey(envelope.senderType);
  const rows: [Parameters<typeof t>[0], string | null][] = [
    ["lawoss.datove_schranky.mail_field_type", type ? t(type, locale) : envelope.messageType],
    ["lawoss.datove_schranky.mail_field_size", envelope.attachmentSizeKb === null ? null : formatSize(envelope.attachmentSizeKb * 1024, locale)],
    ["lawoss.datove_schranky.mail_field_vodz", envelope.largeVolume ? t("lawoss.datove_schranky.yes", locale) : null],
    ["lawoss.datove_schranky.mail_field_sender", [envelope.senderName, envelope.senderBoxId && `(${envelope.senderBoxId})`].filter(Boolean).join(" ") || null],
    ["lawoss.datove_schranky.mail_field_sender_address", envelope.senderAddress],
    ["lawoss.datove_schranky.mail_field_sender_type", senderType ? t(senderType, locale) : envelope.senderType === null ? null : String(envelope.senderType)],
    ["lawoss.datove_schranky.mail_field_recipient", [envelope.recipientName, envelope.recipientBoxId && `(${envelope.recipientBoxId})`].filter(Boolean).join(" ") || null],
    ["lawoss.datove_schranky.mail_field_recipient_address", envelope.recipientAddress],
    ["lawoss.datove_schranky.mail_field_sender_ref", envelope.senderRefNumber],
    ["lawoss.datove_schranky.mail_field_sender_ident", envelope.senderIdent],
    ["lawoss.datove_schranky.mail_field_recipient_ref", envelope.recipientRefNumber],
    ["lawoss.datove_schranky.mail_field_recipient_ident", envelope.recipientIdent],
    ["lawoss.datove_schranky.mail_field_to_hands", envelope.toHands],
    ["lawoss.datove_schranky.mail_field_personal", yesNo(envelope.personalDelivery)],
    ["lawoss.datove_schranky.mail_field_fiction", envelope.allowSubstDelivery === null ? null : t(envelope.allowSubstDelivery ? "lawoss.datove_schranky.mail_fiction_allowed" : "lawoss.datove_schranky.mail_fiction_forbidden", locale)],
    ["lawoss.datove_schranky.mail_field_legal", legalTitleText(envelope.legalTitle)],
    ["lawoss.datove_schranky.mail_field_delivered", formatTime(envelope.deliveryTime, locale)],
    ["lawoss.datove_schranky.mail_field_accepted", formatTime(envelope.acceptanceTime, locale)],
    ["lawoss.datove_schranky.mail_field_status", envelope.status === null ? null : `${envelope.status}${envelope.statusText ? ` – ${envelope.statusText}` : ""}`],
  ];
  return (
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[minmax(10rem,auto)_1fr]" data-lawoss-data-box-envelope={direction}>
      {rows.filter(([, value]) => value !== null && value !== "").map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{t(key, locale)}</dt>
          <dd className="break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** „Uložit do případu“ and „Odpovědět“ both start by choosing the case; the reply then opens the send dialog prefilled. */
function CaseAction({ kind, locale, draft, account, defaultMatterPath, save, done, failed }: {
  kind: "save" | "reply"; locale: Language; draft: ReturnType<typeof replyDraft>; account: DataBoxView | null; defaultMatterPath: string;
  save: (workspaceId: string, spis: string) => Promise<unknown>;
  done: (text: string, imported?: NonNullable<MailRow["imported"]>) => void;
  failed: (error: unknown) => void;
}) {
  const nav = useClientNav();
  const [path, setPath] = useState(defaultMatterPath);
  const [replying, setReplying] = useState(false);
  const matters = nav?.data?.matters ?? [];
  const target = useMemo(() => {
    const matter = matters.find((item) => item.path === path);
    return matter && nav?.scope ? localMatter(nav.scope, matter, matters) : null;
  }, [matters, path, nav?.scope]);
  if (!nav?.scope || !nav.connection || matters.length === 0) return <p role="status">{t("lawoss.datove_schranky.mail_no_cases", locale)}</p>;
  const initial: ComposeInitial | null = draft ? {
    ...(account?.allowSend ? { sender: account.id } : {}), recipient: draft.recipient, subject: draft.subject, refs: draft.refs,
    ...(draft.messageType ? { messageType: draft.messageType } : {}),
  } : null;
  return (
    <div className="grid gap-2 rounded-md border p-3" data-lawoss-data-box-case-action={kind}>
      <label className="grid gap-1">
        {t("lawoss.datove_schranky.mail_choose_case", locale)}
        <select className="h-9 rounded-md border bg-background px-2" value={path} onChange={(event) => { setPath(event.target.value); setReplying(false); }}>
          <option value="">{t("lawoss.datove_schranky.mail_choose_case_none", locale)}</option>
          {matters.map((matter) => <option key={matter.path} value={matter.path}>{matter.title}{matter.matterRef ? ` · ${matter.matterRef}` : ""}</option>)}
        </select>
      </label>
      {kind === "save" && (
        <Button type="button" size="sm" disabled={!target} onClick={() => target && void save(target.workspace.id, target.selected.path).then((answer) => {
          const input = answer && typeof answer === "object" && "inputId" in answer && typeof answer.inputId === "string" ? answer.inputId : "";
          done(t("lawoss.datove_schranky.mail_saved", locale, { input, matter: target.selected.title }), input ? { workspaceId: target.workspace.id, matterPath: target.selected.path, inputId: input } : undefined);
        }, failed)}>
          <FolderInput aria-hidden />{t("lawoss.datove_schranky.mail_save_here", locale)}
        </Button>
      )}
      {kind === "reply" && target && initial && (
        replying
          ? <MatterDataBoxComposer connection={nav.connection} scope={nav.scope} target={target} initial={initial} startOpen onClosed={() => setReplying(false)} />
          : <Button type="button" size="sm" onClick={() => setReplying(true)}><Reply aria-hidden />{t("lawoss.datove_schranky.mail_reply_compose", locale)}</Button>
      )}
    </div>
  );
}
