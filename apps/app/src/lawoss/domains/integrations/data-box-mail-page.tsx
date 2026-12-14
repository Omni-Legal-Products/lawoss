/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Eye, FileArchive, FolderInput, Inbox, Lock, MailOpen, Reply, Send, Unlock } from "lucide-react";
import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { useClientNav } from "../../lite/client-nav";
import { localMatter, useOkfConnection } from "../../okf/read-model";
import { dataBoxApi, type DataBoxView } from "./datove-schranky";
import {
  formatTime, legalTitleText, mailPaths, parseLocal, matchesFilter, messageTypeKey, parseMailDetail, parseMailPage, parseOpenUntil, PERIODS, periodRange,
  replyDraft, senderTypeKey, type Direction, type MailDetail, type MailEnvelope, type MailRow, type ProcessState,
} from "./data-box-mail";
import { formatSize } from "./data-box-message";
import { FilePreviewPanel, saveBytes } from "./data-box-preview";
import { MatterDataBoxComposer } from "./matter-data-box-composer";
import type { ComposeInitial } from "./data-box-composer";

const ZFO_TYPE = "application/vnd.software602.filler.form-xml-zip";

/**
 * Pošta datových schránek (alfa): přijaté a odeslané zprávy, celá obálka, přílohy, doručenka, uložení do případu
 * a odpověď. Nic se nenačítá samo: schránku otevře advokát jedním nativním souhlasem na 15 minut.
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
    <main className="mx-auto grid w-full max-w-6xl gap-4 p-4 text-sm" aria-label={t("lawoss.datove_schranky.mail_title", locale)} data-lawoss-data-box-mail>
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

/** The mailbox for one connected client; exported for the synthetic browser check. */
export function Mailbox({ client, locale }: { client: Client; locale: Language }) {
  const [boxes, setBoxes] = useState<DataBoxView[] | null>(null);
  const [box, setBox] = useState("");
  const [openUntil, setOpenUntil] = useState<number | null>(null);
  const [direction, setDirection] = useState<Direction>("prijate");
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>(30);
  const [filter, setFilter] = useState("");
  const [rows, setRows] = useState<MailRow[] | null>(null);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof errorKey> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const request = client.lawossDataBoxMailbox;
  const paths = useMemo(() => (box ? mailPaths(box) : null), [box]);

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
    setRows(null); setSelected(null); setOpenUntil(null);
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

  const load = useCallback((offset: number) => paths && run(async () => {
    const page = parseMailPage(await request("GET", paths.list(direction, periodRange(period, new Date()), offset)));
    setRows((current) => (offset === 0 ? page.messages : [...(current ?? []), ...page.messages]));
    setNextOffset(page.nextOffset);
  }), [paths, run, request, direction, period]);

  // Load page 0 only when opening the box or switching direction/period.
  useEffect(() => { if (open) void load(0); }, [open, direction, period]);

  const visible = useMemo(() => (rows ?? []).filter((row) => matchesFilter(row, filter)), [rows, filter]);
  const account = boxes?.find((item) => item.id === box) ?? null;

  if (boxes === null) return <MailShell locale={locale}><p role="status">{t("lawoss.datove_schranky.loading", locale)}</p></MailShell>;
  if (boxes.length === 0) return <MailShell locale={locale}><Alert><AlertDescription>{t("lawoss.datove_schranky.mail_no_box", locale)}</AlertDescription></Alert></MailShell>;

  return (
    <MailShell locale={locale}>
      <section className="flex flex-wrap items-end gap-3 rounded-[var(--lw-radius-xl)] border p-3" aria-label={t("lawoss.datove_schranky.mail_box", locale)}>
        <label className="grid gap-1">
          {t("lawoss.datove_schranky.mail_box", locale)}
          <select className="h-9 min-w-56 rounded-md border bg-background px-2" value={box} disabled={busy} onChange={(event) => setBox(event.target.value)}>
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
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => paths && void run(async () => { await request("DELETE", paths.session); setOpenUntil(null); setRows(null); setSelected(null); })}>
              <Lock aria-hidden />
              {t("lawoss.datove_schranky.mail_close", locale)}
            </Button>
          </>
        ) : (
          <Button type="button" size="sm" disabled={busy || account?.credentialState !== "ok"} onClick={() => paths && void run(async () => setOpenUntil(parseOpenUntil(await request("POST", paths.session))))}>
            <MailOpen aria-hidden />
            {t("lawoss.datove_schranky.mail_open", locale)}
          </Button>
        )}
        <p className="basis-full text-muted-foreground">{t("lawoss.datove_schranky.mail_open_hint", locale)}</p>
      </section>
      {error && <Alert variant="destructive"><AlertDescription>{t(error, locale)}</AlertDescription></Alert>}
      {open && paths && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <section className="grid content-start gap-2" aria-label={t("lawoss.datove_schranky.mail_list", locale)}>
            <div className="flex flex-wrap items-center gap-2" role="tablist">
              {(["prijate", "odeslane"] as const).map((value) => (
                <Button key={value} type="button" size="sm" role="tab" aria-selected={direction === value} variant={direction === value ? "default" : "outline"}
                  disabled={busy} onClick={() => { setDirection(value); setSelected(null); }}>
                  {value === "prijate" ? <Inbox aria-hidden /> : <Send aria-hidden />}
                  {t(value === "prijate" ? "lawoss.datove_schranky.mail_received" : "lawoss.datove_schranky.mail_sent", locale)}
                </Button>
              ))}
              <select className="h-8 rounded-md border bg-background px-2" aria-label={t("lawoss.datove_schranky.mail_period", locale)} value={period} disabled={busy}
                onChange={(event) => setPeriod(PERIODS.find((days) => String(days) === event.target.value) ?? 30)}>
                {PERIODS.map((days) => <option key={days} value={days}>{t("lawoss.datove_schranky.mail_period_days", locale, { days })}</option>)}
              </select>
            </div>
            <Input value={filter} placeholder={t("lawoss.datove_schranky.mail_filter", locale)} aria-label={t("lawoss.datove_schranky.mail_filter", locale)} onChange={(event) => setFilter(event.target.value)} />
            {rows === null ? <p role="status">{t("lawoss.datove_schranky.loading", locale)}</p>
              : visible.length === 0 ? <p role="status">{t("lawoss.datove_schranky.mail_empty", locale)}</p>
              : (
                <ul className="grid gap-1" data-lawoss-data-box-mail-list>
                  {visible.map((row) => (
                    <li key={row.id}>
                      <MailListRow row={row} direction={direction} locale={locale} active={selected?.id === row.id}
                        choose={() => setSelected({ id: row.id, direction })} />
                    </li>
                  ))}
                </ul>
              )}
            {nextOffset !== null && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void load(nextOffset)}>{t("lawoss.datove_schranky.mail_more", locale)}</Button>}
          </section>
          <section aria-label={t("lawoss.datove_schranky.mail_detail", locale)}>
            {selected
              ? <MessageView key={`${box}:${selected.direction}:${selected.id}`} client={client} account={account} paths={paths} selected={selected} locale={locale}
                  onLocal={(id, local) => setRows((current) => current?.map((row) => (row.id === id ? { ...row, local } : row)) ?? null)}
                  onClosed={() => setOpenUntil(null)} />
              : <p className="text-muted-foreground">{t("lawoss.datove_schranky.mail_pick", locale)}</p>}
          </section>
        </div>
      )}
    </MailShell>
  );
}

const PROCESS_KEYS = {
  nevyrizeno: "lawoss.datove_schranky.process_open",
  "vyrizuje-se": "lawoss.datove_schranky.process_working",
  vyrizeno: "lawoss.datove_schranky.process_done",
} as const;

function MailListRow({ row, direction, locale, active, choose }: { row: MailRow; direction: Direction; locale: Language; active: boolean; choose: () => void }) {
  const other = direction === "prijate" ? row.senderName ?? row.senderBoxId : row.recipientName ?? row.recipientBoxId;
  const unread = direction === "prijate" && !row.local.read;
  const type = messageTypeKey(row.messageType);
  return (
    <button type="button" onClick={choose} aria-current={active ? "true" : undefined} data-lawoss-data-box-mail-row={row.id}
      className={`grid w-full gap-0.5 rounded-md border px-3 py-2 text-left hover:bg-muted ${active ? "border-primary" : ""}`}>
      <span className="flex items-center justify-between gap-2">
        <span className={`min-w-0 truncate ${unread ? "font-semibold" : ""}`}>{row.annotation ?? "—"}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{formatTime(row.deliveryTime, locale)}</span>
      </span>
      <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{other ?? "—"}</span>
        {row.senderRefNumber && <span>· {row.senderRefNumber}</span>}
        {row.statusText && <span className="rounded-full border px-1.5">{row.statusText}</span>}
        {row.largeVolume && <span className="rounded-full border px-1.5">VoDZ</span>}
        {row.messageType && row.messageType !== "V" && type && <span className="rounded-full border px-1.5">{t(type, locale)}</span>}
        {direction === "prijate" && <span className="rounded-full border px-1.5">{t(PROCESS_KEYS[row.local.process], locale)}</span>}
        {unread && <span className="sr-only">{t("lawoss.datove_schranky.mail_unread", locale)}</span>}
      </span>
    </button>
  );
}

type Paths = ReturnType<typeof mailPaths>;

function MessageView({ client, account, paths, selected, locale, onLocal, onClosed }: {
  client: Client; account: DataBoxView | null; paths: Paths; selected: Selected; locale: Language;
  onLocal: (id: string, local: MailRow["local"]) => void; onClosed: () => void;
}) {
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof errorKey> | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [action, setAction] = useState<"save" | "reply" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const request = client.lawossDataBoxMailbox;
  const marked = useRef(false);

  useEffect(() => {
    let current = true;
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

  const setLocal = (change: { precteno?: boolean; vyrizeni?: ProcessState }) => {
    void request("PATCH", paths.state(selected.id, selected.direction), change).then((state) => {
      const local = state && typeof state === "object" && "local" in state ? parseLocal(state.local) : null;
      if (local) { setDetail((now) => (now ? { ...now, local } : now)); onLocal(selected.id, local); }
    }, () => setFailure("lawoss.datove_schranky.mail_failed"));
  };
  const download = (suffix: string, name: string, type: string | null) =>
    client.downloadDataBoxMailboxFile(suffix).then((file) => saveBytes(file.data, name, type), (error: unknown) => setFailure(errorKey(error)));

  const loadPreview = useCallback(() => client.downloadDataBoxMailboxFile(paths.attachment(selected.id, selected.direction, preview ?? 0)), [client, paths, selected, preview]);

  if (failure && !detail) return <Alert variant="destructive"><AlertDescription>{t(failure, locale)}</AlertDescription></Alert>;
  if (!detail) return <p role="status">{t("lawoss.datove_schranky.loading", locale)}</p>;
  const envelope = detail.envelope;
  const previewed = preview === null ? null : detail.files.find((file) => file.index === preview) ?? null;
  if (previewed) {
    return <FilePreviewPanel name={previewed.name} load={loadPreview} close={() => setPreview(null)}
      heading={t(previewed.metaType === "main" ? "lawoss.datove_schranky.main_document" : "lawoss.datove_schranky.enclosure", locale)} />;
  }
  const draft = selected.direction === "prijate" ? replyDraft(envelope) : null;
  return (
    <article className="grid gap-4 rounded-[var(--lw-radius-xl)] border p-4" data-lawoss-data-box-message={envelope.id}>
      <header className="grid gap-1">
        <h2 className="text-lg font-semibold">{envelope.annotation ?? "—"}</h2>
        <p className="text-muted-foreground">{t("lawoss.datove_schranky.mail_message_id", locale)} {envelope.id}{envelope.statusText ? ` · ${envelope.statusText}` : ""}</p>
      </header>
      <div className="flex flex-wrap gap-2">
        {draft && <Button type="button" size="sm" onClick={() => setAction(action === "reply" ? null : "reply")} aria-expanded={action === "reply"}><Reply aria-hidden />{t("lawoss.datove_schranky.mail_reply", locale)}</Button>}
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
          save={(workspaceId, spis) => request("POST", paths.import(envelope.id, selected.direction), { workspaceId, spis, smer: selected.direction })}
          done={(text) => { setNotice(text); setAction(null); }} failed={(error) => setFailure(errorKey(error))} />
      )}
      <Envelope envelope={envelope} direction={selected.direction} locale={locale} />
      <section className="grid gap-2" aria-label={t("lawoss.datove_schranky.mail_files", locale)}>
        <h3 className="font-medium">{t("lawoss.datove_schranky.mail_files", locale)} ({detail.files.length})</h3>
        <ul className="grid gap-1" data-lawoss-data-box-mail-files>
          {detail.files.map((file) => (
            <li key={file.index} className="flex items-center gap-2 rounded-md border px-2 py-1">
              <span className={file.metaType === "main" ? "shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground" : "shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground"}>
                {t(file.metaType === "main" ? "lawoss.datove_schranky.main_document" : "lawoss.datove_schranky.enclosure", locale)}
              </span>
              <span className="min-w-0 flex-1 break-all">{file.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatSize(file.size, locale)}</span>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={`${t("lawoss.datove_schranky.preview", locale)}: ${file.name}`} onClick={() => setPreview(file.index)}><Eye /></Button>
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
function CaseAction({ kind, locale, draft, account, save, done, failed }: {
  kind: "save" | "reply"; locale: Language; draft: ReturnType<typeof replyDraft>; account: DataBoxView | null;
  save: (workspaceId: string, spis: string) => Promise<unknown>; done: (text: string) => void; failed: (error: unknown) => void;
}) {
  const nav = useClientNav();
  const [path, setPath] = useState("");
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
          done(t("lawoss.datove_schranky.mail_saved", locale, { input, matter: target.selected.title }));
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
