/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2, Download, ExternalLink, Eye, FileArchive, FileEdit, FolderInput, Forward, HardDrive, Inbox, Lock, MailOpen, Plus, RefreshCw, Reply, Search, Send, SquarePen, Trash2, Unlock, X,
} from "lucide-react";
import type { ContentSearchResult } from "@legalwork/types/search";
import { isRetiredRemoteWorkspace } from "@legalwork/types/workspace";
import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { useClientNav } from "../../lite/client-nav";
import { clientOverviewLink, LITE_CLIENTS_PATH, liteMatterLink } from "../../lite/links";
import { locateInScope, localMatter, revalidateOkfOverview, today, useOkfConnection, type OkfScope } from "../../okf/read-model";
import type { OkfConnection } from "../../okf/connection";
import type { MatterOverview } from "../../../../../../lawoss/okf/read";
import { dataBoxApi, type DataBoxView } from "./datove-schranky";
import {
  formatTime, forwardDraft, legalTitleText, mailPaths, messageTypeKey, parseCachedMailPage, parseLocal, parseMailDetail, parseOpenUntil,
  parseSyncResult, PERIODS, relativeMatterPath, replyDraft, senderTypeKey, suggestMatterTitle, type Direction, type MailCacheCounts,
  type MailDetail, type MailEnvelope, type MailFile, type MailRow, type ProcessState,
} from "./data-box-mail";
import { candidatesFromOverview, certainMatch, matchMessageToMatters, type MatterMatch } from "./data-box-matcher";
import { formatSize, type FoundBox, type SelectedFile } from "./data-box-message";
import { dataBoxDraftApi, draftIdForForward, type DataBoxDraft } from "./data-box-drafts";
import {
  filterChoicesLocally, mapFileHitsToChoices, type CaseChoiceBase, type CaseFulltextHit,
} from "./data-box-case-search";
import { FilePreviewPanel, saveBytes } from "./data-box-preview";
import { MatterDataBoxComposer, type ComposerTarget } from "./matter-data-box-composer";
import type { ComposeInitial } from "./data-box-composer";
import { usePracticeJurisdiction } from "./use-practice-jurisdiction";
import "./data-box-mail.css";

const ZFO_TYPE = "application/vnd.software602.filler.form-xml-zip";
type PeriodOption = (typeof PERIODS)[number] | 0;
/** Nastavenia › Integrácie, kde je karta Datové schránky. */
export const DATA_BOX_SETTINGS_PATH = "/settings/extensions";

type QuickFilter = "all" | "unread" | "open" | "unimported" | "vodz";
type SaveMode = "existing" | "new_matter" | "client_folder";

type ClientOption = {
  workspaceId: string;
  workspacePath: string;
  prefix: string;
  label: string;
  groupKey: string | null;
  matters: MatterOverview[];
};

/**
 * Pošta datových schránek: 3-panelové LAWOSS rozhraní nad šifrovanou lokální cache (offline čtení i hledání <10 ms)
 * a explicitním 15minutovým otevřením živé schránky s delta-syncem. Nic se nenačítá na pozadí (§ 17 odst. 3 z. č. 300/2008 Sb.).
 */
export function DataBoxMailPage() {
  const locale = useLocale();
  const { connection } = useOkfConnection();
  const client = connection?.client ?? null;
  if (!client?.hasDataBoxHostAccess) {
    return <MailShell locale={locale}><div className="lw-ds-empty-shell"><Alert><AlertDescription>{t("lawoss.datove_schranky.mail_desktop_only", locale)}</AlertDescription></Alert></div></MailShell>;
  }
  return <Mailbox client={client} locale={locale} />;
}

function MailShell({ locale, topControls, notices, children }: {
  locale: Language;
  topControls?: React.ReactNode;
  notices?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <main className="lw-ds-root" aria-label={t("lawoss.datove_schranky.mail_title", locale)} data-lawoss-data-box-mail>
      <header className="lw-ds-topbar">
        <div className="lw-ds-title-wrap">
          <h1 className="lw-ds-title">{t("lawoss.datove_schranky.mail_title", locale)}</h1>
          <p className="lw-ds-lead">{t("lawoss.datove_schranky.mail_lead", locale)}</p>
        </div>
        {topControls && <div className="lw-ds-controls">{topControls}</div>}
      </header>
      {notices && <div className="lw-ds-notices">{notices}</div>}
      {children}
    </main>
  );
}

type Client = NonNullable<NonNullable<ReturnType<typeof useOkfConnection>["connection"]>["client"]>;
type MailTab = Direction | "koncepty";
type Selected = { id: string; direction: Direction };
type PreviewTarget =
  | { kind: "attachment"; file: MailFile }
  | { kind: "delivery_pdf"; messageId: string };
type ComposeLaunch =
  | { kind: "new" }
  | { kind: "reply"; envelope: MailEnvelope; direction: Direction; defaultMatterPath: string; defaultWorkspaceId?: string; imported?: MailRow["imported"] }
  | { kind: "forward"; envelope: MailEnvelope; direction: Direction; defaultMatterPath: string; defaultWorkspaceId?: string; imported?: MailRow["imported"] };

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
  const [tab, setTab] = useState<MailTab>("prijate");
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
  const [drafts, setDrafts] = useState<DataBoxDraft[]>([]);
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [compose, setCompose] = useState<ComposeLaunch | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [error, setError] = useState<ReturnType<typeof errorKey> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const searchRef = useRef<HTMLInputElement>(null);
  const request = client.lawossDataBoxMailbox;
  const paths = useMemo(() => (box ? mailPaths(box) : null), [box]);

  const candidates = useMemo(
    () => candidatesFromOverview(nav?.data?.matters ?? [], nav?.data?.inputs ?? [], nav?.scope),
    [nav?.data?.matters, nav?.data?.inputs, nav?.scope],
  );

  const clientOptions = useMemo<ClientOption[]>(() => {
    const scope = nav?.scope;
    if (!scope) return [];
    const matters = nav?.data?.matters ?? [];
    const clientCards = nav?.data?.clients ?? [];
    const groups = nav?.groups ?? [];
    return scope.members
      .filter((member) => !isRetiredRemoteWorkspace(member.workspace))
      .map((member) => {
        const card = clientCards.find((item) => item.path === member.prefix);
        const label = card?.title?.trim() || member.workspace.displayName || member.workspace.name || member.prefix || member.workspace.path;
        const clientMatters = matters.filter((item) => locateInScope(scope, item.path)?.workspace.id === member.workspace.id);
        const groupKey = member.prefix && groups.some((g) => g.key === `client:${member.prefix}`) ? `client:${member.prefix}` : null;
        return {
          workspaceId: member.workspace.id,
          workspacePath: member.workspace.path,
          prefix: member.prefix,
          label,
          groupKey,
          matters: clientMatters,
        };
      });
  }, [nav?.scope, nav?.data?.matters, nav?.data?.clients, nav?.groups]);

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

  const reloadDrafts = useCallback(() => {
    void dataBoxDraftApi(client.lawossDataBoxRequest)
      .list()
      .then((list) => setDrafts(list))
      .catch(() => undefined);
  }, [client]);

  useEffect(() => {
    reloadDrafts();
  }, [reloadDrafts]);

  useEffect(() => {
    if (!paths) return;
    let current = true;
    setRows(null); setSelected(null); setPreviewTarget(null); setOpenUntil(null); setSyncNotice(null);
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

  const [syncRun, setSyncRun] = useState(0);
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
        ...(quickFilter === "unread" ? { neprectene: true } : {}),
        ...(quickFilter === "open" ? { vyrizeni: "nevyrizeno" } : {}),
        ...(quickFilter === "unimported" ? { nezarazene: true } : {}),
        offset: 0,
        limit: 100,
      })));
      setRows(page.messages);
      setCounts(page.counts);
      setNextOffset(page.nextOffset);
      setSyncRun((count) => count + 1);
    } catch (failure) {
      const key = errorKey(failure);
      if (key === "lawoss.datove_schranky.mail_closed") setOpenUntil(null);
      setError(key);
    } finally {
      setSyncing(false);
    }
  }, [paths, request, direction, period, debouncedFilter, quickFilter, locale]);

  const openAndSync = useCallback(() => {
    if (!paths) return;
    void run(async () => {
      const until = parseOpenUntil(await request("POST", paths.session));
      setOpenUntil(until);
      await syncNow();
    });
  }, [paths, run, request, syncNow]);

  const handleLocal = useCallback((id: string, local: MailRow["local"]) => {
    setRows((current) => current?.map((row) => (row.id === id ? { ...row, local } : row)) ?? null);
  }, []);

  const handleImported = useCallback((id: string, imported: NonNullable<MailRow["imported"]>) => {
    setRows((current) => current?.map((row) => (row.id === id ? { ...row, imported, hasZfo: true } : row)) ?? null);
  }, []);

  const handleClosed = useCallback(() => {
    setOpenUntil(null);
  }, []);

  const visible = useMemo(() => {
    const list = rows ?? [];
    return quickFilter === "vodz" ? list.filter((row) => row.largeVolume) : list;
  }, [rows, quickFilter]);

  const visibleDrafts = useMemo(() => {
    const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const needle = fold(debouncedFilter.trim());
    if (!needle) return drafts;
    return drafts.filter((item) => {
      const hay = fold([
        item.subject,
        item.matterTitle,
        item.matterPath,
        item.recipient,
        item.pickedRecipient?.name ?? "",
        ...Object.values(item.refs),
      ].filter(Boolean).join(" "));
      return hay.includes(needle);
    });
  }, [drafts, debouncedFilter]);

  const selectedDraft = useMemo(
    () => drafts.find((item) => item.id === selectedDraftId) ?? null,
    [drafts, selectedDraftId],
  );

  const matchById = useMemo(() => {
    const map = new Map<string, MatterMatch[]>();
    if (candidates.length === 0 && !visible.some((row) => row.imported)) return map;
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
      if (compose !== null || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === "Escape") {
        setPreviewTarget(null);
        return;
      }
      if ((event.key === "ArrowDown" || event.key === "j") && visible.length > 0) {
        event.preventDefault();
        const idx = selected ? visible.findIndex((r) => r.id === selected.id) : -1;
        const next = visible[Math.min(visible.length - 1, idx + 1)];
        if (next) { setSelected({ id: next.id, direction }); setPreviewTarget(null); }
      } else if ((event.key === "ArrowUp" || event.key === "k") && visible.length > 0) {
        event.preventDefault();
        const idx = selected ? visible.findIndex((r) => r.id === selected.id) : visible.length;
        const prev = visible[Math.max(0, idx - 1)];
        if (prev) { setSelected({ id: prev.id, direction }); setPreviewTarget(null); }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, selected, direction, compose]);

  if (boxes === null) return <MailShell locale={locale}><div className="lw-ds-empty-shell"><p role="status">{t("lawoss.datove_schranky.loading", locale)}</p></div></MailShell>;
  // Riadok pošty je v paneli aj bez schránky (MČ 15. 12. 2026), preto tu je priama cesta k pripojeniu.
  if (boxes.length === 0) {
    return (
      <MailShell locale={locale}>
        <div className="lw-ds-empty-shell">
          <Alert><AlertDescription>{t("lawoss.datove_schranky.mail_no_box", locale)}</AlertDescription></Alert>
          <div><Button nativeButton={false} render={<Link to={DATA_BOX_SETTINGS_PATH} data-lawoss-data-box-connect="" />}>{t("lawoss.datove_schranky.mail_connect", locale)}</Button></div>
        </div>
      </MailShell>
    );
  }

  const topControls = (
    <>
      <select className="lw-ds-select" aria-label={t("lawoss.datove_schranky.mail_box", locale)} value={box} disabled={busy || syncing} onChange={(event) => setBox(event.target.value)}>
        {boxes.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label} ({item.ownDbId}){item.environment === "test" ? ` · ${t("lawoss.datove_schranky.test_badge", locale)}` : ""}
          </option>
        ))}
      </select>
      <Button type="button" size="sm" data-lawoss-data-box-new-message="" disabled={!nav?.connection?.client?.hasDataBoxHostAccess || clientOptions.length === 0}
        onClick={() => setCompose({ kind: "new" })}>
        <SquarePen aria-hidden />
        {t("lawoss.datove_schranky.mail_new_message", locale)}
      </Button>
      {open ? (
        <>
          <span className="lw-ds-session-badge" role="status" data-lawoss-data-box-session="open">
            <Unlock aria-hidden className="size-3.5" />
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
        <Button type="button" size="sm" disabled={busy || syncing || account?.credentialState !== "ok"} onClick={openAndSync} title={t("lawoss.datove_schranky.mail_open_hint", locale)}>
          <MailOpen aria-hidden />
          {t("lawoss.datove_schranky.mail_open", locale)}
        </Button>
      )}
      {syncedAt !== null && (
        <span className="lw-ds-cache-meta" title={t("lawoss.datove_schranky.mail_open_hint", locale)}>
          <HardDrive aria-hidden className="size-3.5" />
          {t("lawoss.datove_schranky.mail_cached_at", locale, { time: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(syncedAt) })}
        </span>
      )}
    </>
  );

  const notices = (syncNotice || error) ? (
    <>
      {syncNotice && <p role="status" className="text-xs text-muted-foreground">{syncNotice}</p>}
      {error && <Alert variant="destructive"><AlertDescription>{t(error, locale)}</AlertDescription></Alert>}
    </>
  ) : undefined;

  return (
    <MailShell locale={locale} topControls={topControls} notices={notices}>
      {paths && (
        <div className="lw-ds-body" data-preview={tab !== "koncepty" && selected && previewTarget !== null ? "true" : "false"}>
          <section className="lw-ds-col-list" aria-label={t("lawoss.datove_schranky.mail_list", locale)}>
            <div className="lw-ds-list-head">
              <div className="lw-ds-tabs" role="tablist">
                {(["prijate", "odeslane"] as const).map((value) => (
                  <Button key={value} type="button" role="tab" aria-selected={tab === value} size="sm" variant={tab === value ? "default" : "outline"}
                    disabled={busy || syncing} onClick={() => { setTab(value); setDirection(value); setSelected(null); setPreviewTarget(null); }}>
                    {value === "prijate" ? <Inbox aria-hidden /> : <Send aria-hidden />}
                    {t(value === "prijate" ? "lawoss.datove_schranky.mail_received" : "lawoss.datove_schranky.mail_sent", locale)}
                  </Button>
                ))}
                <Button type="button" role="tab" aria-selected={tab === "koncepty"} size="sm" variant={tab === "koncepty" ? "default" : "outline"}
                  disabled={busy || syncing} onClick={() => { setTab("koncepty"); setPreviewTarget(null); reloadDrafts(); }}>
                  <FileEdit aria-hidden />
                  {t("lawoss.datove_schranky.mail_drafts", locale)}
                  {drafts.length > 0 && (
                    <span className="ml-0.5 rounded-full bg-background/20 px-1.5 text-[11px] font-semibold">
                      {drafts.length}
                    </span>
                  )}
                </Button>
                {tab !== "koncepty" && (
                  <select className="lw-ds-select ml-auto h-8" aria-label={t("lawoss.datove_schranky.mail_period", locale)} value={period} disabled={busy || syncing}
                    onChange={(event) => {
                      const raw = Number(event.target.value);
                      setPeriod(raw === 0 ? 0 : (PERIODS.find((days) => days === raw) ?? 30));
                    }}>
                    {PERIODS.map((days) => <option key={days} value={days}>{t("lawoss.datove_schranky.mail_period_days", locale, { days })}</option>)}
                    <option value={0}>{t("lawoss.datove_schranky.mail_period_all", locale)}</option>
                  </select>
                )}
              </div>
              <Input ref={searchRef} value={filterInput} placeholder={t("lawoss.datove_schranky.mail_filter", locale)} aria-label={t("lawoss.datove_schranky.mail_filter", locale)} onChange={(event) => setFilterInput(event.target.value)} />
              {tab !== "koncepty" && (
                <div className="lw-ds-chip-row">
                  {([
                    ["all", t("lawoss.datove_schranky.mail_filter_all", locale, { count: counts.total })],
                    ...(direction === "prijate" ? [
                      ["unread", t("lawoss.datove_schranky.mail_filter_unread", locale, { count: counts.unread })] as const,
                      ["open", t("lawoss.datove_schranky.mail_filter_open", locale, { count: counts.openProcess })] as const,
                    ] : []),
                    ["unimported", t("lawoss.datove_schranky.mail_filter_unimported", locale, { count: counts.unimported })],
                    ["vodz", t("lawoss.datove_schranky.mail_filter_vodz", locale)],
                  ] as [QuickFilter, string][]).map(([key, label]) => (
                    <button key={key} type="button" className="lw-ds-chip" data-active={quickFilter === key ? "true" : undefined} onClick={() => setQuickFilter(key)}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {tab === "koncepty" ? (
              visibleDrafts.length === 0 ? (
                <div className="p-4">
                  <p role="status" className="text-muted-foreground">{t("lawoss.datove_schranky.mail_drafts_empty", locale)}</p>
                </div>
              ) : (
                <ul className="lw-ds-list-scroll" data-lawoss-data-box-draft-list>
                  {visibleDrafts.map((item) => (
                    <li key={item.id}>
                      <DraftListRow
                        draft={item}
                        locale={locale}
                        active={selectedDraftId === item.id}
                        choose={() => setSelectedDraftId(item.id)}
                      />
                    </li>
                  ))}
                </ul>
              )
            ) : rows === null ? <div className="p-4"><p role="status">{t("lawoss.datove_schranky.loading", locale)}</p></div>
              : visible.length === 0 ? (
                <div className="p-4">
                  <p role="status" className="text-muted-foreground">
                    {t(syncedAt === null && !open ? "lawoss.datove_schranky.mail_cached_empty" : "lawoss.datove_schranky.mail_empty", locale)}
                  </p>
                </div>
              )
              : (
                <ul className="lw-ds-list-scroll" data-lawoss-data-box-mail-list>
                  {visible.map((row) => (
                    <li key={row.id}>
                      <MailListRow row={row} direction={direction} locale={locale} active={selected?.id === row.id}
                        bestMatch={matchById.get(row.id)?.[0] ?? null} clientOptions={clientOptions}
                        choose={() => { setSelected({ id: row.id, direction }); setPreviewTarget(null); }} />
                    </li>
                  ))}
                  {nextOffset !== null && (
                    <li>
                      <Button type="button" variant="outline" size="sm" className="w-full" disabled={busy} onClick={() => void loadCached(nextOffset)}>
                        {t("lawoss.datove_schranky.mail_more", locale)}
                      </Button>
                    </li>
                  )}
                </ul>
              )}
          </section>
          <section className="lw-ds-col-detail" aria-label={t("lawoss.datove_schranky.mail_detail", locale)}>
            {tab === "koncepty" ? (
              selectedDraft
                ? <DraftDetailView
                    key={selectedDraft.id}
                    draft={selectedDraft}
                    boxes={boxes ?? []}
                    client={client}
                    locale={locale}
                    onDeleted={() => { setSelectedDraftId(null); reloadDrafts(); }}
                    onUpdated={reloadDrafts}
                  />
                : <div className="lw-ds-detail-placeholder"><p>{t("lawoss.datove_schranky.mail_draft_pick", locale)}</p></div>
            ) : selected ? (
              <MessageView key={`${box}:${selected.direction}:${selected.id}`} client={client} paths={paths} selected={selected} locale={locale}
                clientOptions={clientOptions} matches={matchById.get(selected.id) ?? []}
                previewTarget={previewTarget} setPreviewTarget={setPreviewTarget} modalOpen={compose !== null}
                onLocal={handleLocal} onImported={handleImported} onCompose={setCompose} onOpenBox={openAndSync} onClosed={handleClosed} syncRun={syncRun} />
            ) : (
              <div className="lw-ds-detail-placeholder"><p>{t("lawoss.datove_schranky.mail_pick", locale)}</p></div>
            )}
          </section>
          {tab !== "koncepty" && selected && previewTarget !== null && (
            <section className="lw-ds-col-preview" aria-label={t("lawoss.datove_schranky.preview", locale)}>
              <InlineMailPreview client={client} paths={paths} selectedId={selected.id} selectedDirection={selected.direction} target={previewTarget} close={() => setPreviewTarget(null)} locale={locale} />
            </section>
          )}
        </div>
      )}
      {compose !== null && paths && nav?.connection && nav?.scope && (
        <MailComposeModal
          compose={compose}
          client={client}
          paths={paths}
          account={account}
          clientOptions={clientOptions}
          connection={nav.connection}
          scope={nav.scope}
          locale={locale}
          onDraftChange={reloadDrafts}
          onImported={handleImported}
          onClosed={() => { setCompose(null); reloadDrafts(); }}
        />
      )}
    </MailShell>
  );
}

function InlineMailPreview({ client, paths, selectedId, selectedDirection, target, close, locale }: {
  client: Client; paths: Paths; selectedId: string; selectedDirection: Direction; target: PreviewTarget; close: () => void; locale: Language;
}) {
  const fileIndex = target.kind === "attachment" ? target.file.index : null;
  const loadPreview = useCallback(
    () => client.downloadDataBoxMailboxFile(
      fileIndex !== null
        ? paths.attachment(selectedId, selectedDirection, fileIndex)
        : paths.deliveryPdf(selectedId, selectedDirection),
    ),
    [client, paths, selectedId, selectedDirection, fileIndex],
  );
  const name = target.kind === "attachment" ? target.file.name : `DOD_${target.messageId}.pdf`;
  const mimeType = target.kind === "attachment" ? target.file.mimeType : "application/pdf";
  return (
    <FilePreviewPanel
      inline
      name={name}
      mimeType={mimeType}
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

function MailListRow({ row, direction, locale, active, bestMatch, clientOptions, choose }: {
  row: MailRow; direction: Direction; locale: Language; active: boolean; bestMatch: MatterMatch | null;
  clientOptions: readonly ClientOption[]; choose: () => void;
}) {
  const other = direction === "prijate" ? row.senderName ?? row.senderBoxId : row.recipientName ?? row.recipientBoxId;
  const unread = direction === "prijate" && !row.local.read;
  const type = messageTypeKey(row.messageType);
  const importedLabel = bestMatch?.reason === "imported" && bestMatch.inputId
    ? bestMatch.isClientRoot
      ? t("lawoss.datove_schranky.mail_in_client_folder", locale, {
          client: clientOptions.find((c) => c.workspaceId === bestMatch.workspaceId)?.label ?? "—",
          input: bestMatch.inputId,
        })
      : t("lawoss.datove_schranky.mail_in_case", locale, { matter: bestMatch.matterTitle, input: bestMatch.inputId })
    : null;
  return (
    <button type="button" onClick={choose} aria-current={active ? "true" : undefined} data-lawoss-data-box-mail-row={row.id}
      className="lw-ds-row" data-active={active ? "true" : undefined}>
      <span className="lw-ds-row-top">
        <span className="lw-ds-row-subject" data-unread={unread ? "true" : undefined}>
          {unread && <span className="lw-ds-unread-dot" aria-hidden />}
          <span className="lw-ds-row-subject-text" title={row.annotation ?? undefined}>{row.annotation ?? "—"}</span>
        </span>
        <span className="lw-ds-row-time">{formatTime(row.deliveryTime, locale)}</span>
      </span>
      <span className="lw-ds-row-meta">
        <span className="lw-ds-row-sender" title={other ?? undefined}>{other ?? "—"}</span>
        {row.senderRefNumber && <span>· {row.senderRefNumber}</span>}
        {row.hasZfo && <HardDrive aria-label={t("lawoss.datove_schranky.mail_cached_badge", locale)} className="size-3 shrink-0 text-muted-foreground" />}
        {row.largeVolume && <span className="lw-ds-pill">VoDZ</span>}
        {row.messageType && row.messageType !== "V" && type && <span className="lw-ds-pill">{t(type, locale)}</span>}
        {direction === "prijate" && <span className="lw-ds-pill">{t(PROCESS_KEYS[row.local.process], locale)}</span>}
        {importedLabel && (
          <span className="lw-ds-badge-imported">
            <CheckCircle2 className="size-3" />
            {importedLabel}
          </span>
        )}
        {unread && <span className="sr-only">{t("lawoss.datove_schranky.mail_unread", locale)}</span>}
      </span>
    </button>
  );
}

const MATCH_REASON_KEYS = {
  imported: "lawoss.datove_schranky.match_ref",
  matter_ref: "lawoss.datove_schranky.match_ref",
  matter_ref_other_court: "lawoss.datove_schranky.match_ref_other_court",
  court_ref: "lawoss.datove_schranky.match_court",
  party: "lawoss.datove_schranky.match_party",
} as const;

type Paths = ReturnType<typeof mailPaths>;

function DraftListRow({ draft, locale, active, choose }: {
  draft: DataBoxDraft; locale: Language; active: boolean; choose: () => void;
}) {
  const recipientLabel = draft.pickedRecipient?.name || draft.recipient || "—";
  return (
    <button type="button" onClick={choose} aria-current={active ? "true" : undefined} data-lawoss-data-box-draft-row={draft.id}
      className="lw-ds-row" data-active={active ? "true" : undefined}>
      <span className="lw-ds-row-top">
        <span className="lw-ds-row-subject">
          <span className="lw-ds-row-subject-text" title={draft.subject || undefined}>
            {draft.subject.trim() || t("lawoss.datove_schranky.draft_untitled", locale)}
          </span>
        </span>
        <span className="lw-ds-row-time">{formatTime(new Date(draft.updatedAt).toISOString(), locale)}</span>
      </span>
      <span className="lw-ds-row-meta">
        <span className="lw-ds-row-sender" title={recipientLabel}>{recipientLabel}</span>
        {draft.matterTitle && <span className="lw-ds-pill">{draft.matterTitle}</span>}
        {draft.files.length > 0 && (
          <span className="lw-ds-pill">{t("lawoss.datove_schranky.draft_attachments_count", locale, { count: draft.files.length })}</span>
        )}
      </span>
    </button>
  );
}

function DraftDetailView({ draft, boxes, client, locale, onDeleted, onUpdated }: {
  draft: DataBoxDraft;
  boxes: readonly DataBoxView[];
  client: Client;
  locale: Language;
  onDeleted: () => void;
  onUpdated: () => void;
}) {
  const nav = useClientNav();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const matters = nav?.data?.matters ?? [];
  const target = useMemo<ComposerTarget | null>(() => {
    if (!nav?.scope) return null;
    if (draft.matterPath === "") {
      const member = nav.scope.members.find((m) => m.workspace.id === draft.workspaceId && !isRetiredRemoteWorkspace(m.workspace));
      return member ? { workspace: member.workspace, selected: { path: "", title: draft.matterTitle } } : null;
    }
    const match = matters.find((m) => {
      const loc = locateInScope(nav.scope!, m.path);
      return loc ? loc.workspace.id === draft.workspaceId && loc.path === draft.matterPath : m.path === draft.matterPath;
    });
    return match ? localMatter(nav.scope, match, matters) : null;
  }, [nav?.scope, matters, draft.workspaceId, draft.matterPath, draft.matterTitle]);

  const senderBox = boxes.find((b) => b.id === draft.sender) ?? null;
  const recipientLabel = draft.pickedRecipient
    ? [draft.pickedRecipient.name, draft.recipient && `(${draft.recipient})`].filter(Boolean).join(" ")
    : (draft.recipient || "—");

  async function removeDraft() {
    if (deleting) return;
    setDeleting(true);
    try {
      await dataBoxDraftApi(client.lawossDataBoxRequest).remove(draft.id);
      onDeleted();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <article className="lw-ds-detail-scroll" data-lawoss-data-box-draft={draft.id}>
      <header className="lw-ds-detail-head">
        <div className="lw-ds-detail-title-row">
          <h2 className="lw-ds-detail-title">{draft.subject.trim() || t("lawoss.datove_schranky.draft_untitled", locale)}</h2>
          <span className="lw-ds-pill">{t("lawoss.datove_schranky.draft_badge", locale)}</span>
        </div>
        <p className="lw-ds-detail-sub">
          {draft.matterTitle}
          {draft.matterPath ? ` · ${draft.matterPath}` : ""}
          {" · "}
          {t("lawoss.datove_schranky.draft_updated", locale, {
            time: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(draft.updatedAt),
          })}
        </p>
      </header>
      <div className="lw-ds-actions-bar">
        <Button type="button" size="sm" disabled={!target || !nav?.connection || !nav?.scope} onClick={() => setEditing(true)}>
          <FileEdit aria-hidden />
          {t("lawoss.datove_schranky.draft_continue", locale)}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={deleting} onClick={() => void removeDraft()}>
          <Trash2 aria-hidden />
          {t("lawoss.datove_schranky.draft_delete", locale)}
        </Button>
      </div>
      {(!target || !nav?.connection || !nav?.scope) && (
        <p role="status" className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.draft_matter_unavailable", locale)}</p>
      )}
      {editing && target && nav?.connection && nav?.scope && (
        <MatterDataBoxComposer
          connection={nav.connection}
          scope={nav.scope}
          target={target}
          draftId={draft.id}
          replyToMessageId={draft.replyToMessageId ?? null}
          startOpen
          onClosed={() => { setEditing(false); onUpdated(); }}
          onDraftChange={onUpdated}
        />
      )}
      <dl className="lw-ds-envelope-grid">
        <div className="contents">
          <dt>{t("lawoss.datove_schranky.sender", locale)}</dt>
          <dd>{senderBox ? `${senderBox.label} (${senderBox.ownDbId})` : (draft.sender || "—")}</dd>
        </div>
        <div className="contents">
          <dt>{t("lawoss.datove_schranky.mail_field_recipient", locale)}</dt>
          <dd>{recipientLabel}</dd>
        </div>
        {draft.refs.naseCisloJednaci && (
          <div className="contents">
            <dt>{t("lawoss.datove_schranky.sender_ref", locale)}</dt>
            <dd>{draft.refs.naseCisloJednaci}</dd>
          </div>
        )}
        {draft.refs.vaseCisloJednaci && (
          <div className="contents">
            <dt>{t("lawoss.datove_schranky.recipient_ref", locale)}</dt>
            <dd>{draft.refs.vaseCisloJednaci}</dd>
          </div>
        )}
      </dl>
      <section className="lw-ds-section" aria-label={t("lawoss.datove_schranky.attachments", locale)}>
        <h3>{t("lawoss.datove_schranky.attachments", locale)} ({draft.files.length})</h3>
        {draft.files.length > 0 ? (
          <ul className="lw-ds-attachments">
            {draft.files.map((file, idx) => (
              <li key={file.path} className="lw-ds-attachment-row">
                <span className={idx === 0 ? "shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground" : "lw-ds-pill"}>
                  {t(idx === 0 ? "lawoss.datove_schranky.main_document" : "lawoss.datove_schranky.enclosure", locale)}
                </span>
                <span className="min-w-0 flex-1 break-all" title={file.path}>{file.path.split("/").pop() ?? file.path}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{file.size === null ? "?" : formatSize(file.size, locale)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.no_files", locale)}</p>
        )}
      </section>
    </article>
  );
}

function MessageView({ client, paths, selected, locale, clientOptions, matches, previewTarget, setPreviewTarget, modalOpen, onLocal, onImported, onCompose, onOpenBox, onClosed, syncRun }: {
  client: Client; paths: Paths; selected: Selected; locale: Language;
  clientOptions: readonly ClientOption[];
  matches: readonly MatterMatch[]; previewTarget: PreviewTarget | null; setPreviewTarget: (target: PreviewTarget | null) => void;
  modalOpen: boolean;
  onLocal: (id: string, local: MailRow["local"]) => void;
  onImported: (id: string, imported: NonNullable<MailRow["imported"]>) => void;
  onCompose: (launch: ComposeLaunch) => void;
  onOpenBox: () => void;
  onClosed: () => void;
  syncRun: number;
}) {
  const nav = useClientNav();
  const queries = useQueryClient();
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof errorKey> | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingQuick, setSavingQuick] = useState(false);
  const request = client.lawossDataBoxMailbox;
  const marked = useRef(false);
  const onLocalRef = useRef(onLocal);
  onLocalRef.current = onLocal;
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  useEffect(() => {
    let current = true;
    setDetail(null); setFailure(null); setNotice(null); setSaveOpen(false);
    marked.current = false;
    request("GET", paths.detail(selected.id, selected.direction)).then((answer) => {
      if (!current) return;
      const parsed = parseMailDetail(answer);
      setDetail(parsed);
      if (selected.direction === "prijate" && !parsed.local.read && !marked.current) {
        marked.current = true;
        void request("PATCH", paths.state(selected.id, selected.direction), { precteno: true }).then((state) => {
          const local = state && typeof state === "object" && "local" in state ? parseLocal(state.local) : null;
          if (current && local) { setDetail((now) => (now ? { ...now, local } : now)); onLocalRef.current(selected.id, local); }
        }, () => undefined);
      }
    }, (error: unknown) => {
      if (!current) return;
      const key = errorKey(error);
      if (key === "lawoss.datove_schranky.mail_closed") onClosedRef.current();
      setFailure(key);
    });
    return () => { current = false; };
  }, [request, paths, selected.id, selected.direction]);

  // Po aktualizaci z ISDS ukáže otevřený detail čerstvou doručenku; rozepsané uložení do případu zůstane.
  const shownSync = useRef(syncRun);
  useEffect(() => {
    if (shownSync.current === syncRun) return;
    shownSync.current = syncRun;
    let current = true;
    request("GET", paths.detail(selected.id, selected.direction)).then((answer) => {
      if (current) setDetail(parseMailDetail(answer));
    }, () => undefined);
    return () => { current = false; };
  }, [syncRun, request, paths, selected.id, selected.direction]);

  const setLocal = useCallback((change: { precteno?: boolean; vyrizeni?: ProcessState }) => {
    void request("PATCH", paths.state(selected.id, selected.direction), change).then((state) => {
      const local = state && typeof state === "object" && "local" in state ? parseLocal(state.local) : null;
      if (local) { setDetail((now) => (now ? { ...now, local } : now)); onLocalRef.current(selected.id, local); }
    }, () => setFailure("lawoss.datove_schranky.mail_failed"));
  }, [request, paths, selected.id, selected.direction]);

  const importedMatch = matches.find((m) => m.reason === "imported") ?? null;
  const importedRef: MailRow["imported"] = importedMatch && importedMatch.inputId && importedMatch.workspaceId
    ? { workspaceId: importedMatch.workspaceId, matterPath: importedMatch.matterPath, inputId: importedMatch.inputId }
    : null;
  const suggestedMatch = !importedMatch ? certainMatch(matches) : null;
  const possibleMatches = !importedMatch && !suggestedMatch ? matches.slice(0, 3) : [];
  const defaultMatch = importedMatch ?? suggestedMatch;
  const defaultMatterPath = defaultMatch?.isClientRoot ? "" : (defaultMatch?.matterPath ?? "");
  const defaultWorkspaceId = defaultMatch?.workspaceId;
  const composeAvailable = Boolean(nav?.connection?.client?.hasDataBoxHostAccess && clientOptions.length > 0);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (modalOpen || event.metaKey || event.ctrlKey || event.altKey || !detail) return;
      if (event.key === "r" && selected.direction === "prijate" && detail.envelope.senderBoxId && composeAvailable) {
        event.preventDefault();
        onCompose({
          kind: "reply", envelope: detail.envelope, direction: selected.direction, defaultMatterPath,
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}), imported: importedRef,
        });
      } else if (event.key === "f" && composeAvailable) {
        event.preventDefault();
        onCompose({
          kind: "forward", envelope: detail.envelope, direction: selected.direction, defaultMatterPath,
          ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}), imported: importedRef,
        });
      } else if (event.key === "i") {
        event.preventDefault();
        setSaveOpen((cur) => !cur);
      } else if (event.key === "u" && selected.direction === "prijate") {
        event.preventDefault();
        setLocal({ precteno: !detail.local.read });
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [detail, selected.direction, modalOpen, composeAvailable, defaultMatterPath, defaultWorkspaceId, importedRef, onCompose, setLocal]);

  const download = (suffix: string, name: string, type: string | null) =>
    client.downloadDataBoxMailboxFile(suffix).then((file) => saveBytes(file.data, name, type), (error: unknown) => setFailure(errorKey(error)));

  if (failure && !detail) {
    return (
      <div className="p-4">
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
      </div>
    );
  }
  if (!detail) return <div className="p-4"><p role="status">{t("lawoss.datove_schranky.loading", locale)}</p></div>;

  const envelope = detail.envelope;
  const canReply = selected.direction === "prijate" && replyDraft(envelope) !== null;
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
      revalidateOkfOverview(queries);
      setNotice(t("lawoss.datove_schranky.mail_saved", locale, { input: inputId, matter: target.selected.title }));
    } catch (error) {
      setFailure(errorKey(error));
    } finally {
      setSavingQuick(false);
    }
  };

  const importedClient = importedMatch?.isClientRoot
    ? clientOptions.find((c) => c.workspaceId === importedMatch.workspaceId) ?? null
    : null;
  const importedLink = importedMatch?.isClientRoot
    ? (importedClient?.groupKey ? clientOverviewLink(importedClient.groupKey) : LITE_CLIENTS_PATH)
    : importedMatch
      ? liteMatterLink(importedMatch.matterPath)
      : null;

  return (
    <article className="lw-ds-detail-scroll" data-lawoss-data-box-message={envelope.id}>
      <header className="lw-ds-detail-head">
        <div className="lw-ds-detail-title-row">
          <h2 className="lw-ds-detail-title">{envelope.annotation ?? "—"}</h2>
          {importedMatch && importedMatch.inputId && importedLink && (
            <Link to={importedLink} className="lw-ds-badge-imported">
              <CheckCircle2 className="size-3.5" />
              {importedMatch.isClientRoot
                ? t("lawoss.datove_schranky.mail_in_client_folder", locale, { client: importedClient?.label ?? "—", input: importedMatch.inputId })
                : t("lawoss.datove_schranky.mail_in_case", locale, { matter: importedMatch.matterTitle, input: importedMatch.inputId })}
              <ExternalLink className="size-3" />
            </Link>
          )}
        </div>
        <p className="lw-ds-detail-sub">{t("lawoss.datove_schranky.mail_message_id", locale)} {envelope.id}{envelope.statusText ? ` · ${envelope.statusText}` : ""}</p>
      </header>
      <div className="lw-ds-actions-bar">
        {canReply && (
          <Button type="button" size="sm" data-lawoss-data-box-reply="" disabled={!composeAvailable}
            onClick={() => onCompose({
              kind: "reply", envelope, direction: selected.direction, defaultMatterPath,
              ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}), imported: importedRef,
            })}>
            <Reply aria-hidden />{t("lawoss.datove_schranky.mail_reply", locale)}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" data-lawoss-data-box-forward="" disabled={!composeAvailable}
          onClick={() => onCompose({
            kind: "forward", envelope, direction: selected.direction, defaultMatterPath,
            ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}), imported: importedRef,
          })}>
          <Forward aria-hidden />{t("lawoss.datove_schranky.mail_forward", locale)}
        </Button>
        {suggestedMatch && (
          <Button type="button" size="sm" variant="secondary" disabled={savingQuick} onClick={() => void quickSaveSuggested(suggestedMatch)}>
            <FolderInput aria-hidden />
            {t("lawoss.datove_schranky.mail_save_suggested", locale, { matter: suggestedMatch.matterTitle })}
            {` · ${t(MATCH_REASON_KEYS.matter_ref, locale)}`}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => setSaveOpen(!saveOpen)} aria-expanded={saveOpen}><FolderInput aria-hidden />{t("lawoss.datove_schranky.mail_save_case", locale)}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => void download(paths.signed(envelope.id, selected.direction), `${selected.direction === "prijate" ? "DDZ" : "ODZ"}_${envelope.id}.zfo`, ZFO_TYPE)}><FileArchive aria-hidden />{t("lawoss.datove_schranky.mail_save_zfo", locale)}</Button>
        {detail.events && (
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => void download(paths.deliveryPdf(envelope.id, selected.direction), `DOD_${envelope.id}.pdf`, "application/pdf")}>
              <Download aria-hidden />{t("lawoss.datove_schranky.mail_save_receipt_pdf", locale)}
            </Button>
            <Button type="button" size="sm" variant={previewTarget?.kind === "delivery_pdf" ? "secondary" : "outline"}
              onClick={() => setPreviewTarget(previewTarget?.kind === "delivery_pdf" ? null : { kind: "delivery_pdf", messageId: envelope.id })}>
              <Eye aria-hidden />{t("lawoss.datove_schranky.mail_preview_receipt_pdf", locale)}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void download(paths.delivery(envelope.id, selected.direction), `DOD_${envelope.id}.zfo`, ZFO_TYPE)}>
              <Download aria-hidden />{t("lawoss.datove_schranky.mail_save_receipt", locale)}
            </Button>
          </>
        )}
        {selected.direction === "prijate" && (
          <select className="lw-ds-select h-8" aria-label={t("lawoss.datove_schranky.process_label", locale)} value={detail.local.process}
            onChange={(event) => setLocal({ vyrizeni: (["nevyrizeno", "vyrizuje-se", "vyrizeno"] as const).find((value) => value === event.target.value) ?? "nevyrizeno" })}>
            {(["nevyrizeno", "vyrizuje-se", "vyrizeno"] as const).map((value) => <option key={value} value={value}>{t(PROCESS_KEYS[value], locale)}</option>)}
          </select>
        )}
        {selected.direction === "prijate" && detail.local.read && <Button type="button" size="sm" variant="ghost" onClick={() => setLocal({ precteno: false })}>{t("lawoss.datove_schranky.mail_mark_unread", locale)}</Button>}
      </div>
      {possibleMatches.length > 0 && (
        <p className="text-xs text-muted-foreground" data-lawoss-data-box-possible-matches="">
          {t("lawoss.datove_schranky.mail_possible_match", locale)}{" "}
          {possibleMatches.map((match) => `${match.matterTitle} (${t(MATCH_REASON_KEYS[match.reason], locale)})`).join(", ")}
        </p>
      )}
      {failure && <Alert variant="destructive"><AlertDescription>{t(failure, locale)}</AlertDescription></Alert>}
      {notice && <p role="status" className="text-xs font-medium text-[var(--ds-ok)]">{notice}</p>}
      {saveOpen && (
        <CaseAction locale={locale} client={client} envelope={envelope}
          clientOptions={clientOptions} defaultMatterPath={importedMatch?.matterPath || suggestedMatch?.matterPath || ""}
          save={(workspaceId, spis) => request("POST", paths.import(envelope.id, selected.direction), { workspaceId, spis, smer: selected.direction })}
          done={(text, importedRef) => { setNotice(text); setSaveOpen(false); if (importedRef) onImported(envelope.id, importedRef); }}
          failed={(error) => setFailure(errorKey(error))} />
      )}
      <Envelope envelope={envelope} direction={selected.direction} locale={locale} />
      <section className="lw-ds-section" aria-label={t("lawoss.datove_schranky.mail_files", locale)}>
        <h3>{t("lawoss.datove_schranky.mail_files", locale)} ({detail.files.length})</h3>
        <ul className="lw-ds-attachments" data-lawoss-data-box-mail-files>
          {detail.files.map((file) => {
            const isPreviewActive = previewTarget?.kind === "attachment" && previewTarget.file.index === file.index;
            return (
            <li key={file.index} className="lw-ds-attachment-row" data-active={isPreviewActive ? "true" : undefined}>
              <span className={file.metaType === "main" ? "shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground" : "lw-ds-pill"}>
                {t(file.metaType === "main" ? "lawoss.datove_schranky.main_document" : "lawoss.datove_schranky.enclosure", locale)}
              </span>
              <span className="min-w-0 flex-1 break-all">{file.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatSize(file.size, locale)}</span>
              <Button type="button" size="icon-sm" variant={isPreviewActive ? "secondary" : "ghost"} aria-label={`${t("lawoss.datove_schranky.preview", locale)}: ${file.name}`}
                onClick={() => setPreviewTarget(isPreviewActive ? null : { kind: "attachment", file })}><Eye /></Button>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={t("lawoss.datove_schranky.mail_save_file", locale, { name: file.name })}
                onClick={() => void download(paths.attachment(envelope.id, selected.direction, file.index), file.name, file.mimeType)}><Download /></Button>
            </li>
            );
          })}
        </ul>
        {detail.unreadableFiles.length > 0 && <p role="alert">{t("lawoss.datove_schranky.mail_unreadable", locale, { names: detail.unreadableFiles.join(", ") })}</p>}
      </section>
      <section className="lw-ds-section" aria-label={t("lawoss.datove_schranky.mail_events", locale)}>
        <h3>{t("lawoss.datove_schranky.mail_events", locale)}</h3>
        {detail.events?.length
          ? <ol className="grid gap-1 text-xs">{detail.events.map((event, index) => <li key={index}><span className="text-muted-foreground">{formatTime(event.time, locale)}</span> {event.description ?? "—"}</li>)}</ol>
          : <p className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.mail_no_events", locale)}</p>}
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
    <dl className="lw-ds-envelope-grid" data-lawoss-data-box-envelope={direction}>
      {rows.filter(([, value]) => value !== null && value !== "").map(([key, value]) => (
        <div key={key} className="contents">
          <dt>{t(key, locale)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

type ComposeChoice = CaseChoiceBase & { target: ComposerTarget };

/** Kompaktní výběr spisu s vyhledáváním podle názvu, sp. zn. i fulltextem ve spisové dokumentaci. */
function SearchableCasePicker({
  choices,
  selectedKey,
  onSelect,
  searchContents,
  locale,
  disabled,
}: {
  choices: readonly ComposeChoice[];
  selectedKey: string;
  onSelect: (key: string) => void;
  searchContents?: Client["searchContents"];
  locale: Language;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [fulltextHits, setFulltextHits] = useState<Map<string, CaseFulltextHit[]>>(() => new Map());

  const selected = choices.find((c) => c.key === selectedKey) ?? null;
  const trimmed = query.trim();

  useEffect(() => {
    if (!open || !searchContents || trimmed.length < 2) {
      setSearching(false);
      setFulltextHits(new Map());
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      const wsIds = [...new Set(choices.map((c) => c.workspaceId))].slice(0, 12);
      void (async () => {
        const collected: ContentSearchResult[] = [];
        for (let i = 0; i < wsIds.length; i += 4) {
          if (controller.signal.aborted) return;
          const batch = wsIds.slice(i, i + 4);
          const results = await Promise.allSettled(
            batch.map((wsId) => searchContents(wsId, "files", trimmed, controller.signal)),
          );
          for (const res of results) {
            if (res.status === "fulfilled") collected.push(...res.value.items);
          }
        }
        if (!controller.signal.aborted) {
          setFulltextHits(mapFileHitsToChoices(collected, choices));
          setSearching(false);
        }
      })().catch(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, searchContents, trimmed, choices]);

  const localMatches = useMemo(() => filterChoicesLocally(choices, query), [choices, query]);
  const combinedMatches = useMemo(() => {
    const byKey = new Map<string, ComposeChoice>();
    for (const item of localMatches) byKey.set(item.key, item);
    if (trimmed.length >= 2) {
      for (const choice of choices) {
        if (fulltextHits.has(choice.key) && !byKey.has(choice.key)) byKey.set(choice.key, choice);
      }
    }
    return [...byKey.values()];
  }, [localMatches, choices, trimmed, fulltextHits]);

  if (!open) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs" data-lawoss-data-box-case-picker>
        <div className="min-w-0 flex-1 truncate" title={selected ? `${selected.clientLabel} · ${selected.label}` : undefined}>
          <span className="text-muted-foreground">{t("lawoss.datove_schranky.mail_choose_case", locale)}: </span>
          {selected ? (
            <>
              <span className="font-medium text-foreground">{selected.clientLabel}</span>
              <span className="text-muted-foreground"> · </span>
              <span className="font-medium text-foreground">{selected.label}</span>
            </>
          ) : (
            <span>{t("lawoss.datove_schranky.mail_case_not_selected", locale)}</span>
          )}
        </div>
        <Button type="button" size="xs" variant="outline" data-lawoss-data-box-case-picker-toggle="" disabled={disabled}
          onClick={() => setOpen(true)}>
          <Search className="size-3" aria-hidden />
          {t(selected ? "lawoss.datove_schranky.mail_case_change" : "lawoss.datove_schranky.mail_case_select", locale)}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-2 rounded-md border bg-background p-2 text-xs" data-lawoss-data-box-case-picker="open">
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Input
            autoFocus
            data-lawoss-data-box-case-search=""
            value={query}
            disabled={disabled}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("lawoss.datove_schranky.mail_case_search_placeholder", locale)}
            aria-label={t("lawoss.datove_schranky.mail_case_search_placeholder", locale)}
            className="h-8 pr-7 text-xs"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={t("lawoss.datove_schranky.recipient_change", locale)}
              className="absolute top-2 right-2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <Button type="button" size="xs" variant="ghost" onClick={() => { setOpen(false); setQuery(""); }}>
          {t("lawoss.datove_schranky.mail_close", locale)}
        </Button>
      </div>
      {searching && (
        <p role="status" className="text-[11px] text-muted-foreground">{t("lawoss.datove_schranky.mail_case_search_searching", locale)}</p>
      )}
      <ul className="grid max-h-56 gap-1 overflow-y-auto" data-lawoss-data-box-case-results>
        {combinedMatches.length > 0 ? combinedMatches.map((choice) => {
          const docHits = trimmed.length >= 2 ? (fulltextHits.get(choice.key) ?? []) : [];
          const active = choice.key === selectedKey;
          return (
            <li key={choice.key}>
              <button
                type="button"
                className={`grid w-full gap-0.5 rounded px-2 py-1.5 text-left hover:bg-muted ${active ? "bg-muted font-medium" : ""}`}
                onClick={() => {
                  onSelect(choice.key);
                  setOpen(false);
                  setQuery("");
                }}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {choice.clientLabel} · {choice.label}
                  </span>
                  {docHits.length > 0 && (
                    <span className="shrink-0 rounded-full border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                      {t("lawoss.datove_schranky.mail_case_fulltext_badge", locale)}
                    </span>
                  )}
                </span>
                {choice.matterPath && (
                  <span className="truncate text-[11px] text-muted-foreground">{choice.matterPath}</span>
                )}
                {docHits.map((hit) => (
                  <span key={hit.filePath} className="mt-0.5 block rounded bg-muted/60 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    <span className="font-medium text-foreground">{hit.fileName}: </span>
                    <span className="line-clamp-2">{hit.excerpt}</span>
                  </span>
                ))}
              </button>
            </li>
          );
        }) : (
          !searching && (
            <li className="px-2 py-1.5 text-muted-foreground" role="status">
              {t("lawoss.datove_schranky.mail_case_search_none", locale)}
            </li>
          )
        )}
      </ul>
    </div>
  );
}

/** Přímé odeslání nové zprávy, 1-kliková odpověď nebo přeposlání zprávy přímo z Pošty datových schránek. */
function MailComposeModal({
  compose,
  client,
  paths,
  account,
  clientOptions,
  connection,
  scope,
  locale,
  onDraftChange,
  onImported,
  onClosed,
}: {
  compose: ComposeLaunch;
  client: Client;
  paths: Paths;
  account: DataBoxView | null;
  clientOptions: readonly ClientOption[];
  connection: OkfConnection;
  scope: OkfScope;
  locale: Language;
  onDraftChange: () => void;
  onImported: (id: string, imported: NonNullable<MailRow["imported"]>) => void;
  onClosed: () => void;
}) {
  const nav = useClientNav();
  const queries = useQueryClient();
  const allMatters = nav?.data?.matters ?? [];

  const flatChoices = useMemo<ComposeChoice[]>(() => {
    const out: ComposeChoice[] = [];
    for (const opt of clientOptions) {
      const member = scope.members.find((m) => m.workspace.id === opt.workspaceId);
      if (!member || isRetiredRemoteWorkspace(member.workspace)) continue;
      for (const matter of opt.matters) {
        const lm = localMatter(scope, matter, allMatters);
        if (!lm) continue;
        out.push({
          key: `${opt.workspaceId}::${matter.path}`,
          workspaceId: opt.workspaceId,
          matterPath: matter.path,
          clientLabel: opt.label,
          label: matter.matterRef ? `${matter.title} · ${matter.matterRef}` : matter.title,
          matterRef: matter.matterRef ?? null,
          isRoot: false,
          target: lm,
        });
      }
      out.push({
        key: `${opt.workspaceId}::`,
        workspaceId: opt.workspaceId,
        matterPath: "",
        clientLabel: opt.label,
        label: t("lawoss.datove_schranky.mail_client_root_option", locale, { client: opt.label }),
        matterRef: null,
        isRoot: true,
        target: { workspace: member.workspace, selected: { path: "", title: opt.label } },
      });
    }
    return out;
  }, [clientOptions, scope, allMatters, locale]);

  const initialKey = useMemo(() => {
    if (flatChoices.length === 0) return "";
    if (compose.kind !== "new") {
      if (compose.defaultWorkspaceId !== undefined) {
        const exact = flatChoices.find((c) => c.key === `${compose.defaultWorkspaceId}::${compose.defaultMatterPath}`);
        if (exact) return exact.key;
      }
      if (compose.defaultMatterPath) {
        const byPath = flatChoices.find((c) => c.target.selected.path === compose.defaultMatterPath);
        if (byPath) return byPath.key;
      }
    }
    // Bez jisté shody zůstane výběr prázdný; případ vybírá advokát.
    return "";
  }, [flatChoices, compose]);

  const [selectedKey, setSelectedKey] = useState(initialKey);
  useEffect(() => {
    if (!flatChoices.some((c) => c.key === selectedKey)) setSelectedKey(initialKey);
  }, [flatChoices, selectedKey, initialKey]);

  const selectedChoice = flatChoices.find((c) => c.key === selectedKey) ?? null;

  const [saveOnSend, setSaveOnSend] = useState(false);
  const [savingOriginal, setSavingOriginal] = useState(false);
  const [saveOriginalError, setSaveOriginalError] = useState<ReturnType<typeof errorKey> | null>(null);
  const [savedRefs, setSavedRefs] = useState<NonNullable<MailRow["imported"]>[]>(() =>
    compose.kind !== "new" && compose.imported ? [compose.imported] : [],
  );

  const [prepared, setPrepared] = useState<{
    choiceKey: string;
    messageId: string;
    files: SelectedFile[];
    skipped: string[];
  } | null>(null);
  const [prepError, setPrepError] = useState<ReturnType<typeof errorKey> | null>(null);

  const forwardEnvelopeId = compose.kind === "forward" ? compose.envelope.id : null;
  const forwardDirection = compose.kind === "forward" ? compose.direction : null;
  const selectedWorkspaceId = selectedChoice?.target.workspace.id ?? "";
  const selectedMatterPath = selectedChoice?.target.selected.path ?? "";

  useEffect(() => {
    if (compose.kind !== "forward" || !forwardEnvelopeId || !forwardDirection || !selectedChoice) {
      setPrepared(null);
      setPrepError(null);
      return;
    }
    let active = true;
    setPrepError(null);
    setPrepared((cur) => (cur && cur.choiceKey === selectedChoice.key && cur.messageId === forwardEnvelopeId ? cur : null));
    void client.lawossDataBoxMailbox("POST", paths.prepareForward(forwardEnvelopeId), {
      workspaceId: selectedWorkspaceId,
      spis: selectedMatterPath,
      smer: forwardDirection,
    }).then((raw) => {
      if (!active) return;
      const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      const rawFiles = Array.isArray(obj?.files) ? obj.files : [];
      const files: SelectedFile[] = rawFiles.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const rec = item as Record<string, unknown>;
        return typeof rec.path === "string" && rec.path
          ? [{ path: rec.path, size: typeof rec.size === "number" && Number.isFinite(rec.size) ? rec.size : null }]
          : [];
      });
      const skipped = Array.isArray(obj?.skipped)
        ? obj.skipped.filter((s): s is string => typeof s === "string" && s.length > 0)
        : [];
      setPrepared({ choiceKey: selectedChoice.key, messageId: forwardEnvelopeId, files, skipped });
    }, (err: unknown) => {
      if (!active) return;
      setPrepError(errorKey(err));
    });
    return () => { active = false; };
  }, [compose.kind, forwardEnvelopeId, forwardDirection, selectedChoice?.key, selectedWorkspaceId, selectedMatterPath, client, paths]);

  if (!selectedChoice) {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) onClosed(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("lawoss.datove_schranky.compose", locale)}</DialogTitle>
            <DialogDescription>{t("lawoss.datove_schranky.mail_compose_case_label", locale)}</DialogDescription>
          </DialogHeader>
          {flatChoices.length === 0
            ? <Alert><AlertDescription>{t("lawoss.datove_schranky.mail_no_clients", locale)}</AlertDescription></Alert>
            : <SearchableCasePicker choices={flatChoices} selectedKey="" onSelect={setSelectedKey} searchContents={client.searchContents} locale={locale} />}
          <div className="flex justify-end">
            <Button type="button" variant="outline" size="sm" onClick={onClosed}>{t("lawoss.datove_schranky.mail_close", locale)}</Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  const savedInSelected = savedRefs.find(
    (ref) => ref.workspaceId === selectedChoice.workspaceId && ref.matterPath === selectedChoice.matterPath,
  ) ?? null;

  async function saveOriginalToCase(target: ComposerTarget) {
    if (compose.kind === "new" || savingOriginal) return;
    setSavingOriginal(true);
    setSaveOriginalError(null);
    try {
      const answer = await client.lawossDataBoxMailbox("POST", paths.import(compose.envelope.id, compose.direction), {
        workspaceId: target.workspace.id,
        spis: target.selected.path,
        smer: compose.direction,
      });
      const inputId = answer && typeof answer === "object" && "inputId" in answer && typeof answer.inputId === "string"
        ? answer.inputId
        : "";
      const ref = { workspaceId: target.workspace.id, matterPath: target.selected.path, inputId };
      if (inputId) {
        onImported(compose.envelope.id, ref);
        setSavedRefs((cur) => [
          ...cur.filter((item) => !(item.workspaceId === ref.workspaceId && item.matterPath === ref.matterPath)),
          ref,
        ]);
      }
      revalidateOkfOverview(queries);
    } catch (error) {
      setSaveOriginalError(errorKey(error));
    } finally {
      setSavingOriginal(false);
    }
  }

  const caseSelector = (
    <div className="grid gap-2 border-b pb-3">
      <SearchableCasePicker
        choices={flatChoices}
        selectedKey={selectedChoice.key}
        onSelect={(key) => { setSelectedKey(key); setSaveOriginalError(null); }}
        searchContents={client.searchContents}
        locale={locale}
        disabled={savingOriginal}
      />
      {compose.kind !== "new" && (
        <div className="grid gap-1 text-xs" data-lawoss-data-box-save-original>
          {savedInSelected ? (
            <p role="status" className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
              {t("lawoss.datove_schranky.mail_original_already_saved", locale, { input: savedInSelected.inputId || "—" })}
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-muted-foreground">
                <input
                  type="checkbox"
                  checked={saveOnSend}
                  disabled={savingOriginal}
                  onChange={(event) => setSaveOnSend(event.target.checked)}
                />
                <span>{t("lawoss.datove_schranky.mail_save_original_on_send", locale)}</span>
              </label>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-lawoss-data-box-save-original-now=""
                disabled={savingOriginal}
                onClick={() => void saveOriginalToCase(selectedChoice.target)}
              >
                <FolderInput className="size-3" aria-hidden />
                {t(savingOriginal ? "lawoss.datove_schranky.mail_save_original_saving" : "lawoss.datove_schranky.mail_save_original_now", locale)}
              </Button>
            </div>
          )}
          {saveOriginalError && (
            <p role="alert" className="text-destructive">{t(saveOriginalError, locale)}</p>
          )}
        </div>
      )}
      {compose.kind === "forward" && prepared && prepared.skipped.length > 0 && (
        <Alert>
          <AlertDescription className="text-xs">
            {t("lawoss.datove_schranky.mail_forward_skipped", locale, { names: prepared.skipped.join(", ") })}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );

  const handleSent = compose.kind !== "new"
    ? async () => {
        if (saveOnSend && !savedInSelected) await saveOriginalToCase(selectedChoice.target);
      }
    : undefined;

  if (compose.kind === "forward") {
    const ready = prepared && prepared.choiceKey === selectedChoice.key && prepared.messageId === compose.envelope.id ? prepared : null;
    if (!ready) {
      return (
        <Dialog open onOpenChange={(open) => { if (!open) onClosed(); }}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t("lawoss.datove_schranky.compose", locale)}</DialogTitle>
              <DialogDescription>
                {t("lawoss.datove_schranky.case", locale)} · {selectedChoice.target.selected.title}
                {selectedChoice.target.selected.path && <> · {selectedChoice.target.selected.path}</>}
              </DialogDescription>
            </DialogHeader>
            {caseSelector}
            {prepError ? (
              <div className="grid gap-3">
                <Alert variant="destructive"><AlertDescription>{t(prepError, locale)}</AlertDescription></Alert>
                <div className="flex justify-end">
                  <Button type="button" variant="outline" size="sm" onClick={onClosed}>{t("lawoss.datove_schranky.mail_close", locale)}</Button>
                </div>
              </div>
            ) : (
              <p role="status" className="text-sm text-muted-foreground">{t("lawoss.datove_schranky.mail_forward_preparing", locale)}</p>
            )}
          </DialogContent>
        </Dialog>
      );
    }
    const fwd = forwardDraft(compose.envelope);
    const initial: ComposeInitial = {
      ...(account?.allowSend ? { sender: account.id } : {}),
      subject: fwd.subject,
      files: ready.files,
    };
    return (
      <MatterDataBoxComposer
        connection={connection}
        scope={scope}
        target={selectedChoice.target}
        initial={initial}
        draftId={draftIdForForward(selectedChoice.target.workspace.id, selectedChoice.target.selected.path, compose.envelope.id)}
        headerSlot={caseSelector}
        onDraftChange={onDraftChange}
        {...(handleSent ? { onSent: handleSent } : {})}
        startOpen
        onClosed={onClosed}
      />
    );
  }

  if (compose.kind === "reply") {
    const draft = replyDraft(compose.envelope);
    if (!draft) return null;
    const recipientInfo: FoundBox = {
      id: draft.recipient,
      name: compose.envelope.senderName,
      ic: null,
      address: compose.envelope.senderAddress,
      publicAuthority: null,
    };
    const initial: ComposeInitial = {
      ...(account?.allowSend ? { sender: account.id } : {}),
      recipient: draft.recipient,
      recipientInfo,
      subject: draft.subject,
      refs: draft.refs,
      ...(draft.messageType ? { messageType: draft.messageType } : {}),
    };
    return (
      <MatterDataBoxComposer
        connection={connection}
        scope={scope}
        target={selectedChoice.target}
        initial={initial}
        replyToMessageId={compose.envelope.id}
        headerSlot={caseSelector}
        onDraftChange={onDraftChange}
        {...(handleSent ? { onSent: handleSent } : {})}
        startOpen
        onClosed={onClosed}
      />
    );
  }

  const newInitial: ComposeInitial | undefined = account?.allowSend ? { sender: account.id } : undefined;
  return (
    <MatterDataBoxComposer
      connection={connection}
      scope={scope}
      target={selectedChoice.target}
      {...(newInitial ? { initial: newInitial } : {})}
      headerSlot={caseSelector}
      onDraftChange={onDraftChange}
      startOpen
      onClosed={onClosed}
    />
  );
}

/** „Uložit do případu“ (klient → případ / nový případ jedním klikem / složka klienta). */
function CaseAction({ locale, client, envelope, clientOptions, defaultMatterPath, save, done, failed }: {
  locale: Language; client: Client; envelope: MailEnvelope;
  clientOptions: readonly ClientOption[]; defaultMatterPath: string;
  save: (workspaceId: string, spis: string) => Promise<unknown>;
  done: (text: string, imported?: NonNullable<MailRow["imported"]>) => void;
  failed: (error: unknown) => void;
}) {
  const nav = useClientNav();
  const queries = useQueryClient();
  const practiceJurisdiction = usePracticeJurisdiction();
  const matters = nav?.data?.matters ?? [];

  const initialClient = (defaultMatterPath && clientOptions.find((c) => c.matters.some((m) => m.path === defaultMatterPath))) || null;
  const [clientId, setClientId] = useState(initialClient?.workspaceId ?? "");
  const selectedClient = clientOptions.find((c) => c.workspaceId === clientId) ?? null;
  const [saveMode, setSaveMode] = useState<SaveMode>("existing");
  const [matterPath, setMatterPath] = useState(initialClient ? defaultMatterPath : "");
  const [newTitle, setNewTitle] = useState(() => suggestMatterTitle(envelope));
  const [matterKind, setMatterKind] = useState<"contentious" | "non_contentious">("contentious");
  const [matterArea, setMatterArea] = useState("");
  const [working, setWorking] = useState(false);

  const onSelectClient = (nextWorkspaceId: string) => {
    setClientId(nextWorkspaceId);
    const nextClient = clientOptions.find((c) => c.workspaceId === nextWorkspaceId) ?? null;
    if (!nextClient || nextClient.matters.length === 0) {
      setSaveMode("new_matter");
      setMatterPath("");
    } else {
      setSaveMode("existing");
      setMatterPath("");
    }
  };

  const existingChoices = useMemo<ComposeChoice[]>(() => {
    if (!selectedClient || !nav?.scope) return [];
    const out: ComposeChoice[] = [];
    for (const matter of selectedClient.matters) {
      const lm = localMatter(nav.scope, matter, matters);
      if (!lm) continue;
      out.push({
        key: `${selectedClient.workspaceId}::${matter.path}`,
        workspaceId: selectedClient.workspaceId,
        matterPath: matter.path,
        clientLabel: selectedClient.label,
        label: matter.matterRef ? `${matter.title} · ${matter.matterRef}` : matter.title,
        matterRef: matter.matterRef ?? null,
        isRoot: false,
        target: lm,
      });
    }
    return out;
  }, [selectedClient, nav?.scope, matters]);

  if (!nav?.scope || clientOptions.length === 0) return <p role="status">{t("lawoss.datove_schranky.mail_no_clients", locale)}</p>;

  const effectiveMode: SaveMode = selectedClient && selectedClient.matters.length === 0 && saveMode === "existing" ? "new_matter" : saveMode;
  const effectiveMatterPath = selectedClient?.matters.some((m) => m.path === matterPath) ? matterPath : "";
  const existingTarget = (() => {
    const matter = matters.find((item) => item.path === effectiveMatterPath);
    return matter && nav?.scope ? localMatter(nav.scope, matter, matters) : null;
  })();

  const saveToExisting = async () => {
    if (!existingTarget || working) return;
    setWorking(true);
    try {
      const answer = await save(existingTarget.workspace.id, existingTarget.selected.path);
      const input = answer && typeof answer === "object" && "inputId" in answer && typeof answer.inputId === "string" ? answer.inputId : "";
      revalidateOkfOverview(queries);
      done(
        t("lawoss.datove_schranky.mail_saved", locale, { input, matter: existingTarget.selected.title }),
        input ? { workspaceId: existingTarget.workspace.id, matterPath: existingTarget.selected.path, inputId: input } : undefined,
      );
    } catch (error) {
      failed(error);
    } finally {
      setWorking(false);
    }
  };

  const createAndSave = async () => {
    if (!selectedClient || !newTitle.trim() || working) return;
    setWorking(true);
    try {
      const title = newTitle.trim();
      const docLang = locale === "sk" ? "sk" : locale === "en" ? "en" : "cs";
      const jur = practiceJurisdiction === "sk" ? "sk" : "cz";
      const planned = await client.planOnboarding({
        action: "matter",
        clientRoot: selectedClient.workspacePath,
        parent: selectedClient.workspacePath,
        title,
        date: today(),
        kind: matterKind,
        area: matterArea.trim() || "obecné",
        jurisdiction: jur,
        language: docLang,
      });
      const applied = await client.applyOnboarding({ id: planned.id, fingerprint: planned.fingerprint, confirm: true });
      const relPath = applied.matterRoot ? relativeMatterPath(selectedClient.workspacePath, applied.matterRoot) : null;
      if (relPath === null || relPath === "") throw new Error("New case folder could not be resolved.");
      const answer = await save(selectedClient.workspaceId, relPath);
      const input = answer && typeof answer === "object" && "inputId" in answer && typeof answer.inputId === "string" ? answer.inputId : "";
      revalidateOkfOverview(queries);
      done(
        t("lawoss.datove_schranky.mail_created_and_saved", locale, { input, matter: title }),
        input ? { workspaceId: selectedClient.workspaceId, matterPath: relPath, inputId: input } : undefined,
      );
    } catch (error) {
      failed(error);
    } finally {
      setWorking(false);
    }
  };

  const saveToClientFolder = async () => {
    if (!selectedClient || working) return;
    setWorking(true);
    try {
      const answer = await save(selectedClient.workspaceId, "");
      const input = answer && typeof answer === "object" && "inputId" in answer && typeof answer.inputId === "string" ? answer.inputId : "";
      revalidateOkfOverview(queries);
      done(
        t("lawoss.datove_schranky.mail_saved_client_folder", locale, { input, client: selectedClient.label }),
        input ? { workspaceId: selectedClient.workspaceId, matterPath: "", inputId: input } : undefined,
      );
    } catch (error) {
      failed(error);
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="lw-ds-save-panel" data-lawoss-data-box-case-action="save">
      <label className="lw-ds-field">
        {t("lawoss.datove_schranky.mail_choose_client", locale)}
        <select className="lw-ds-select" value={selectedClient?.workspaceId ?? ""} disabled={working} onChange={(event) => onSelectClient(event.target.value)}>
          <option value="" disabled>{t("lawoss.datove_schranky.mail_client_not_selected", locale)}</option>
          {clientOptions.map((c) => (
            <option key={c.workspaceId} value={c.workspaceId}>{c.label}</option>
          ))}
        </select>
      </label>

      {selectedClient && selectedClient.matters.length === 0 && (
        <p className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.mail_client_no_cases_hint", locale)}</p>
      )}

      {selectedClient && <div className="lw-ds-mode-tabs" role="tablist">
        {selectedClient.matters.length > 0 && (
          <button type="button" role="tab" aria-selected={effectiveMode === "existing"} data-active={effectiveMode === "existing" ? "true" : undefined}
            className="lw-ds-mode-btn" disabled={working} onClick={() => setSaveMode("existing")}>
            {t("lawoss.datove_schranky.mail_save_mode_existing", locale)}
          </button>
        )}
        <button type="button" role="tab" aria-selected={effectiveMode === "new_matter"} data-active={effectiveMode === "new_matter" ? "true" : undefined}
          className="lw-ds-mode-btn" disabled={working} onClick={() => setSaveMode("new_matter")}>
          {t("lawoss.datove_schranky.mail_save_mode_new", locale)}
        </button>
        <button type="button" role="tab" aria-selected={effectiveMode === "client_folder"} data-active={effectiveMode === "client_folder" ? "true" : undefined}
          className="lw-ds-mode-btn" disabled={working} onClick={() => setSaveMode("client_folder")}>
          {t("lawoss.datove_schranky.mail_save_mode_client_folder", locale)}
        </button>
      </div>}

      {effectiveMode === "existing" && selectedClient && (
        <div className="grid gap-2">
          <SearchableCasePicker
            choices={existingChoices}
            selectedKey={`${selectedClient.workspaceId}::${effectiveMatterPath}`}
            onSelect={(key) => {
              const found = existingChoices.find((c) => c.key === key);
              if (found) setMatterPath(found.matterPath);
            }}
            searchContents={client.searchContents}
            locale={locale}
            disabled={working}
          />
          <div>
            <Button type="button" size="sm" disabled={working || !existingTarget} onClick={() => void saveToExisting()}>
              <FolderInput aria-hidden />
              {t("lawoss.datove_schranky.mail_save_here", locale)}
            </Button>
          </div>
        </div>
      )}

      {effectiveMode === "new_matter" && selectedClient && (
        <div className="grid gap-3">
          <label className="lw-ds-field">
            {t("lawoss.datove_schranky.mail_new_case_title", locale)}
            <Input value={newTitle} maxLength={80} disabled={working} onChange={(event) => setNewTitle(event.target.value)} />
          </label>
          <div className="lw-ds-new-case-grid">
            <label className="lw-ds-field">
              {t("lawoss.datove_schranky.mail_new_case_kind", locale)}
              <select className="lw-ds-select" value={matterKind} disabled={working} onChange={(event) => setMatterKind(event.target.value === "non_contentious" ? "non_contentious" : "contentious")}>
                <option value="contentious">{t("lawoss.datove_schranky.mail_new_case_contentious", locale)}</option>
                <option value="non_contentious">{t("lawoss.datove_schranky.mail_new_case_non_contentious", locale)}</option>
              </select>
            </label>
            <label className="lw-ds-field">
              {t("lawoss.datove_schranky.mail_new_case_area", locale)}
              <Input value={matterArea} placeholder="obecné" disabled={working} onChange={(event) => setMatterArea(event.target.value)} />
            </label>
          </div>
          <div>
            <Button type="button" size="sm" disabled={working || !newTitle.trim()} onClick={() => void createAndSave()}>
              <Plus aria-hidden />
              {t(working ? "lawoss.datove_schranky.mail_creating_and_saving" : "lawoss.datove_schranky.mail_create_and_save", locale)}
            </Button>
          </div>
        </div>
      )}

      {effectiveMode === "client_folder" && selectedClient && (
        <div className="grid gap-2">
          <p className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.mail_save_client_folder_hint", locale, { client: selectedClient.label })}</p>
          <div>
            <Button type="button" size="sm" disabled={working} onClick={() => void saveToClientFolder()}>
              <FolderInput aria-hidden />
              {t("lawoss.datove_schranky.mail_save_client_folder_btn", locale)}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
