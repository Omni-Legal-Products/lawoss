import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, Eye, Folder, Mail, Search, X } from "lucide-react";
import type { LegalworkServerClient, LegalworkWorkspaceDirectoryList } from "@/app/lib/legalwork-server";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { FilePreviewPanel } from "./data-box-preview";
import { mailPaths, parseContacts, type MailContact } from "./data-box-mail";
import { dataBoxApi, type DataBoxView } from "./datove-schranky";
import {
  caseAttachmentEntries,
  confirmedDataBoxSend,
  EMPTY_LEGAL_TITLE,
  formatSize,
  legalTitle,
  MESSAGE_LIMIT_BYTES,
  MESSAGE_TYPES,
  missingReference,
  ORDINARY_LIMIT_BYTES,
  moveFile,
  parseFoundBoxes,
  recipientQuery,
  totalSize,
  type DataBoxMessage,
  type DataBoxSendResult,
  type FoundBox,
  type LegalTitleDraft,
  type MessageType,
  type SelectedFile,
} from "./data-box-message";

type Client = Pick<
  LegalworkServerClient,
  "lawossDataBoxRequest" | "listWorkspaceDirectory" | "sendDataBoxMessage" | "findDataBoxes" | "downloadWorkspaceFile"
> & Partial<Pick<LegalworkServerClient, "lawossDataBoxMailbox">>;
const optionalFields = [
  ["naseCisloJednaci", "lawoss.datove_schranky.sender_ref"],
  ["naseSpisovaZnacka", "lawoss.datove_schranky.sender_ident"],
  ["vaseCisloJednaci", "lawoss.datove_schranky.recipient_ref"],
  ["vaseSpisovaZnacka", "lawoss.datove_schranky.recipient_ident"],
  ["kRukam", "lawoss.datove_schranky.to_hands"],
] as const;

/** A reply from the mailbox: the sending box, recipient, subject, references and postal type, all still editable. */
export type ComposeInitial = {
  sender?: string;
  recipient?: string;
  subject?: string;
  refs?: Partial<Record<(typeof optionalFields)[number][0], string>>;
  messageType?: MessageType;
};
type Scope = {
  matterTitle: string;
  matterPath: string;
  workspaceId: string;
  client: Client;
  revalidate: () => Promise<void>;
  initial?: ComposeInitial;
  /** Opens the dialog at once (a reply); closing it calls `onClosed`. */
  startOpen?: boolean;
  onClosed?: () => void;
};

export function DataBoxComposer(props: Scope) {
  const locale = useLocale();
  const [open, setOpen] = useState(props.startOpen === true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DataBoxSendResult | null>(null);
  const terminal = result?.state === "sent" || result?.state === "unknown";
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Mail aria-hidden />
        {t("lawoss.datove_schranky.compose", locale)}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (busy) return;
          setOpen(value);
          if (!value) props.onClosed?.();
        }}
      >
        <DialogContent showCloseButton={!busy} className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{t("lawoss.datove_schranky.compose", locale)}</DialogTitle>
            <DialogDescription>
              {t("lawoss.datove_schranky.case", locale)} · {props.matterTitle}
              {props.matterPath && <> · {props.matterPath}</>}
            </DialogDescription>
          </DialogHeader>
          {terminal ? (
            <div className="grid gap-4">
              <p role={result.state === "unknown" ? "alert" : "status"}>
                {result.state === "unknown"
                  ? t("lawoss.datove_schranky.unknown", locale)
                  : t("lawoss.datove_schranky.sent", locale, { id: result.id })}
              </p>
              {result.state === "sent" && result.recordProblem && (
                <p role="alert">{t("lawoss.datove_schranky.record_problem", locale)}</p>
              )}
              <Button type="button" variant="outline" onClick={() => setResult(null)}>
                {result.state === "unknown"
                  ? t("lawoss.datove_schranky.checked_sent", locale)
                  : t("lawoss.datove_schranky.new_message", locale)}
              </Button>
            </div>
          ) : (
            open && (
              <ComposeFields {...props} busy={busy} setBusy={setBusy} result={result} setResult={setResult} />
            )
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function ComposeFields({
  initial,
  matterPath,
  workspaceId,
  client,
  revalidate,
  busy,
  setBusy,
  result,
  setResult,
}: Scope & {
  busy: boolean;
  setBusy: (value: boolean) => void;
  result: DataBoxSendResult | null;
  setResult: (value: DataBoxSendResult | null) => void;
}) {
  const locale = useLocale();
  const [boxes, setBoxes] = useState<DataBoxView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [sender, setSender] = useState(initial?.sender ?? "");
  const [recipient, setRecipient] = useState(initial?.recipient ?? "");
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [contacts, setContacts] = useState<MailContact[]>([]);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [refs, setRefs] = useState<Partial<Record<(typeof optionalFields)[number][0], string>>>(initial?.refs ?? {});
  const [personal, setPersonal] = useState(false);
  const [title, setTitle] = useState<LegalTitleDraft>(EMPTY_LEGAL_TITLE);
  const [messageType, setMessageType] = useState<MessageType | "">(initial?.messageType ?? "");
  const running = useRef(false),
    alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    let current = true;
    void dataBoxApi(client.lawossDataBoxRequest)
      .list()
      .then(
        (list) => {
          if (current) setBoxes(list.filter((box) => box.allowSend && box.credentialState === "ok"));
        },
        () => {
          if (current) setFailed(true);
        },
      );
    return () => {
      current = false;
      alive.current = false;
    };
  }, [client]);

  useEffect(() => {
    const mailbox = client.lawossDataBoxMailbox;
    if (!mailbox || !sender) { setContacts([]); return; }
    let current = true;
    const timer = setTimeout(() => {
      void mailbox("GET", mailPaths(sender).contacts(recipient.trim(), 6)).then(
        (answer) => { if (current) setContacts(parseContacts(answer)); },
        () => { if (current) setContacts([]); },
      );
    }, 100);
    return () => { current = false; clearTimeout(timer); };
  }, [client, sender, recipient]);
  const size = totalSize(files);
  const overLimit = size.bytes > MESSAGE_LIMIT_BYTES;
  const largeVolume = !overLimit && size.bytes > ORDINARY_LIMIT_BYTES;
  const zmocneni = legalTitle(title);
  const lacking = missingReference(messageType, refs);
  const ready =
    boxes?.some((box) => box.id === sender) &&
    /^[a-z0-9]{7}$/.test(recipient.trim()) &&
    subject.trim() &&
    files.length > 0 &&
    !overLimit &&
    zmocneni !== null &&
    lacking === null;
  async function submit() {
    if (!ready || running.current) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    const message: DataBoxMessage = {
      spis: matterPath,
      prijemce: recipient.trim(),
      vec: subject.trim(),
      prilohy: files.map((file) => file.path),
      doVlastnichRukou: personal,
    };
    for (const [field] of optionalFields) if (refs[field]?.trim()) message[field] = refs[field]?.trim();
    if (zmocneni) message.zmocneni = zmocneni;
    if (messageType) message.typZpravy = messageType;
    try {
      await revalidate();
      if (!alive.current) return;
      const outcome = await confirmedDataBoxSend(() =>
        client.sendDataBoxMessage(workspaceId, sender, message),
      );
      if (alive.current) setResult(outcome);
    } catch {
      if (alive.current) setResult({ state: "not-sent" });
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const limit = formatSize(MESSAGE_LIMIT_BYTES, locale);
  return (
    <div className="grid gap-4 text-sm">
      {preview !== null && (
        <FilePreview client={client} workspaceId={workspaceId} path={preview} main={files[0]?.path === preview} close={() => setPreview(null)} />
      )}
      <div hidden={preview !== null} className="grid gap-4">
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <label className="grid gap-1">
          {t("lawoss.datove_schranky.sender", locale)}
          <select
            className="h-9 w-full rounded-md border bg-background px-2"
            value={sender}
            onChange={(event) => setSender(event.target.value)}
          >
            <option value="">{t("lawoss.datove_schranky.choose_box", locale)}</option>
            {boxes?.map((box) => (
              <option key={box.id} value={box.id}>
                {box.label} ({box.ownDbId})
                {box.environment === "test" ? " · " + t("lawoss.datove_schranky.test_badge", locale) : ""}
              </option>
            ))}
          </select>
        </label>
        {failed ? (
          <p role="alert">{t("lawoss.datove_schranky.compose_load_failed", locale)}</p>
        ) : boxes === null ? (
          <p role="status">{t("lawoss.datove_schranky.loading", locale)}</p>
        ) : (
          boxes.length === 0 && <p role="status">{t("lawoss.datove_schranky.no_sender", locale)}</p>
        )}
        <label className="grid gap-1">
          {t("lawoss.datove_schranky.recipient", locale)}
          <Input
            value={recipient}
            maxLength={7}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => setRecipient(event.target.value)}
          />
        </label>
        {contacts.length > 0 && !/^[a-z0-9]{7}$/.test(recipient.trim()) && (
          <div className="grid gap-1 rounded-md border p-2" data-lawoss-data-box-contacts>
            <span className="text-xs font-medium text-muted-foreground">{t("lawoss.datove_schranky.contacts_known", locale)}</span>
            <ul className="grid max-h-32 gap-1 overflow-y-auto">
              {contacts.map((contact) => (
                <li key={contact.id}>
                  <button type="button" className="w-full rounded px-2 py-1 text-left text-xs hover:bg-muted"
                    onClick={() => setRecipient(contact.id)}>
                    <span className="font-medium">{contact.name ?? contact.id}</span>
                    <span className="ml-2 text-muted-foreground">{contact.id}{contact.address ? ` · ${contact.address}` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="grid gap-2">
          <Button type="button" size="sm" variant="outline" className="justify-self-start" aria-expanded={searching} onClick={() => setSearching(!searching)}>
            <Search aria-hidden />
            {t("lawoss.datove_schranky.search_open", locale)}
          </Button>
          {searching && (
            <RecipientSearch client={client} workspaceId={workspaceId} sender={boxes?.some((box) => box.id === sender) ? sender : null}
              choose={(id) => { setRecipient(id); setSearching(false); }} />
          )}
        </div>
        <label className="grid gap-1">
          {t("lawoss.datove_schranky.subject", locale)}
          <Input value={subject} maxLength={255} onChange={(event) => setSubject(event.target.value)} />
        </label>
        <section className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">{t("lawoss.datove_schranky.attachments", locale)}</h3>
            <div className="flex gap-2">
            {files[0] && (
              <Button type="button" size="sm" variant="outline" onClick={() => setPreview(files[0]!.path)}>
                <Eye aria-hidden />
                {t("lawoss.datove_schranky.preview_main", locale)}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={picking}
              onClick={() => setPicking(!picking)}
            >
              {t("lawoss.datove_schranky.select_files", locale)}
            </Button>
            </div>
          </div>
          {files.length > 0 && (
            <>
              <p className="text-muted-foreground">{t("lawoss.datove_schranky.order_hint", locale)}</p>
              <ol className="grid gap-1" data-lawoss-data-box-files>
                {files.map((file, index) => {
                  const name = file.path.split("/").pop() ?? file.path;
                  return (
                    <li key={file.path} className="flex items-center gap-2 rounded-md border px-2 py-1">
                      <span className={index === 0 ? "shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground" : "shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground"}>
                        {t(index === 0 ? "lawoss.datove_schranky.main_document" : "lawoss.datove_schranky.enclosure", locale)}
                      </span>
                      <span className="min-w-0 flex-1 break-all" title={file.path}>{name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{file.size === null ? "?" : formatSize(file.size, locale)}</span>
                      <Button type="button" size="icon-sm" variant="ghost" disabled={index === 0}
                        aria-label={t("lawoss.datove_schranky.move_up", locale, { name })} onClick={() => setFiles((current) => moveFile(current, index, -1))}>
                        <ArrowUp />
                      </Button>
                      <Button type="button" size="icon-sm" variant="ghost" disabled={index === files.length - 1}
                        aria-label={t("lawoss.datove_schranky.move_down", locale, { name })} onClick={() => setFiles((current) => moveFile(current, index, 1))}>
                        <ArrowDown />
                      </Button>
                      <Button type="button" size="icon-sm" variant="ghost" aria-label={`${t("lawoss.datove_schranky.preview", locale)}: ${name}`} onClick={() => setPreview(file.path)}>
                        <Eye />
                      </Button>
                      <Button type="button" size="icon-sm" variant="ghost"
                        aria-label={t("lawoss.datove_schranky.remove_file", locale, { name })}
                        onClick={() => setFiles((current) => current.filter((item) => item.path !== file.path))}>
                        <X />
                      </Button>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
          <div className="grid gap-1" data-lawoss-data-box-size>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className={overLimit ? "h-full bg-destructive" : "h-full bg-primary"} style={{ width: `${Math.max(size.bytes > 0 ? 1 : 0, Math.min(100, (size.bytes / MESSAGE_LIMIT_BYTES) * 100))}%` }} />
            </div>
            <p className={overLimit ? "text-destructive" : "text-muted-foreground"} role={overLimit ? "alert" : undefined}>
              {overLimit
                ? t("lawoss.datove_schranky.size_over", locale, { limit })
                : t("lawoss.datove_schranky.size_total", locale, { size: formatSize(size.bytes, locale), limit })}
            </p>
            {!size.complete && <p className="text-muted-foreground">{t("lawoss.datove_schranky.size_unknown", locale)}</p>}
            {largeVolume && <p role="status">{t("lawoss.datove_schranky.size_large", locale)}</p>}
          </div>
          {picking && (
            <CaseFiles
              workspaceId={workspaceId}
              matterPath={matterPath}
              client={client}
              selected={files.map((file) => file.path)}
              toggle={(path, fileSize) =>
                setFiles((current) =>
                  current.some((item) => item.path === path)
                    ? current.filter((item) => item.path !== path)
                    : current.length < 50
                      ? [...current, { path, size: fileSize }]
                      : current,
                )
              }
            />
          )}
        </section>
        <details open={Boolean(initial?.refs && Object.keys(initial.refs).length) || Boolean(initial?.messageType)}>
          <summary className="cursor-pointer font-medium">
            {t("lawoss.datove_schranky.optional", locale)}
          </summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {optionalFields.map(([key, label]) => (
              <label key={key} className="grid gap-1">
                {t(label, locale)}
                <Input
                  maxLength={50}
                  value={refs[key] ?? ""}
                  onChange={(event) => setRefs({ ...refs, [key]: event.target.value })}
                />
              </label>
            ))}
          </div>
          <label className="mt-2 flex items-center gap-2">
            <input
              type="checkbox"
              checked={personal}
              onChange={(event) => setPersonal(event.target.checked)}
            />
            {t("lawoss.datove_schranky.personal", locale)}
          </label>
          <fieldset className="mt-3 grid gap-2" data-lawoss-data-box-legal-title>
            <legend className="font-medium">{t("lawoss.datove_schranky.legal_title", locale)}</legend>
            <div className="grid grid-cols-5 gap-2">
              {([
                ["zakon", "lawoss.datove_schranky.legal_law", 4],
                ["rok", "lawoss.datove_schranky.legal_year", 4],
                ["paragraf", "lawoss.datove_schranky.legal_sect", 10],
                ["odstavec", "lawoss.datove_schranky.legal_par", 10],
                ["pismeno", "lawoss.datove_schranky.legal_point", 10],
              ] as const).map(([key, label, max]) => (
                <label key={key} className="grid gap-1">
                  {t(label, locale)}
                  <Input maxLength={max} value={title[key]} inputMode={key === "zakon" || key === "rok" ? "numeric" : undefined}
                    onChange={(event) => setTitle({ ...title, [key]: event.target.value })} />
                </label>
              ))}
            </div>
            {zmocneni === null && <p role="alert">{t("lawoss.datove_schranky.legal_incomplete", locale)}</p>}
          </fieldset>
          <label className="mt-3 grid gap-1">
            {t("lawoss.datove_schranky.message_type", locale)}
            <select className="h-9 w-full rounded-md border bg-background px-2" value={messageType}
              onChange={(event) => setMessageType(MESSAGE_TYPES.find((type) => type === event.target.value) ?? "")}>
              <option value="">{t("lawoss.datove_schranky.message_type_none", locale)}</option>
              <option value="I">{t("lawoss.datove_schranky.message_type_I", locale)}</option>
              <option value="O">{t("lawoss.datove_schranky.message_type_O", locale)}</option>
              <option value="E">{t("lawoss.datove_schranky.message_type_E", locale)}</option>
            </select>
          </label>
          <p className="mt-1 text-muted-foreground">{t("lawoss.datove_schranky.message_type_hint", locale)}</p>
          {lacking && <p role="alert">{t(lacking === "I" ? "lawoss.datove_schranky.message_type_needs_I" : "lawoss.datove_schranky.message_type_needs_O", locale)}</p>}
        </details>
      </fieldset>
      {result?.state === "not-sent" && (
        <p role="alert">{t(result.reason ?? "lawoss.datove_schranky.not_sent", locale)}</p>
      )}
      <p className="text-muted-foreground" role={busy ? "status" : undefined}>
        {busy ? t("lawoss.datove_schranky.pending", locale) : t("lawoss.datove_schranky.review_hint", locale)}
      </p>
      <Button type="button" disabled={!ready || busy} onClick={() => void submit()}>
        {t("lawoss.datove_schranky.review_send", locale)}
      </Button>
      </div>
    </div>
  );
}

function RecipientSearch({ client, workspaceId, sender, choose }: Pick<Scope, "client" | "workspaceId"> & { sender: string | null; choose: (id: string) => void }) {
  const locale = useLocale();
  const [text, setText] = useState("");
  const [state, setState] = useState<{ phase: "idle" | "searching" | "failed" } | { phase: "done"; boxes: FoundBox[]; truncated: boolean }>({ phase: "idle" });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const query = recipientQuery(text);
  async function search() {
    if (!sender || !query || state.phase === "searching") return;
    setState({ phase: "searching" });
    try {
      const found = parseFoundBoxes(await client.findDataBoxes(workspaceId, sender, query));
      if (alive.current) setState({ phase: "done", ...found });
    } catch {
      if (alive.current) setState({ phase: "failed" });
    }
  }
  return (
    <div className="grid gap-2 rounded-md border p-2" data-lawoss-data-box-search>
      <p className="text-muted-foreground">{t(sender ? "lawoss.datove_schranky.search_hint" : "lawoss.datove_schranky.search_need_sender", locale)}</p>
      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <Input value={text} maxLength={200} placeholder={t("lawoss.datove_schranky.search_label", locale)} aria-label={t("lawoss.datove_schranky.search_label", locale)}
          disabled={!sender} onChange={(event) => setText(event.target.value)} />
        <Button type="submit" size="sm" disabled={!sender || !query || state.phase === "searching"}>{t("lawoss.datove_schranky.search_button", locale)}</Button>
      </form>
      {text.trim() && !query && <p className="text-muted-foreground">{t("lawoss.datove_schranky.search_short", locale)}</p>}
      {state.phase === "searching" && <p role="status">{t("lawoss.datove_schranky.pending", locale)}</p>}
      {state.phase === "failed" && <p role="alert">{t("lawoss.datove_schranky.search_failed", locale)}</p>}
      {state.phase === "done" && (state.boxes.length === 0 ? <p role="status">{t("lawoss.datove_schranky.search_none", locale)}</p> : (
        <ul className="grid max-h-52 gap-1 overflow-y-auto">
          {state.boxes.map((box) => (
            <li key={box.id}>
              <button type="button" className="w-full rounded-md px-2 py-1 text-left hover:bg-muted" aria-label={t("lawoss.datove_schranky.search_use", locale, { name: box.name ?? box.id })} onClick={() => choose(box.id)}>
                <span className="block font-medium">{box.name ?? box.id}</span>
                <span className="block text-xs text-muted-foreground">
                  {[box.id, box.ic && `IČO ${box.ic}`, box.publicAuthority ? t("lawoss.datove_schranky.public_authority", locale) : null, box.address].filter(Boolean).join(" · ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ))}
      {state.phase === "done" && state.truncated && <p className="text-muted-foreground">{t("lawoss.datove_schranky.search_truncated", locale)}</p>}
    </div>
  );
}

function FilePreview({ client, workspaceId, path, main, close }: Pick<Scope, "client" | "workspaceId"> & { path: string; main: boolean; close: () => void }) {
  const locale = useLocale();
  const load = useCallback(() => client.downloadWorkspaceFile(workspaceId, path), [client, workspaceId, path]);
  return <FilePreviewPanel name={path.split("/").pop() ?? path} close={close} load={load}
    heading={t(main ? "lawoss.datove_schranky.main_document" : "lawoss.datove_schranky.enclosure", locale)} />;
}

function CaseFiles({
  client,
  workspaceId,
  matterPath,
  selected,
  toggle,
}: Pick<Scope, "client" | "workspaceId" | "matterPath"> & {
  selected: string[];
  toggle: (path: string, size: number | null) => void;
}) {
  const locale = useLocale();
  const [folder, setFolder] = useState(matterPath);
  const [page, setPage] = useState<LegalworkWorkspaceDirectoryList | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setPage(null);
    setError(false);
    void client
      .listWorkspaceDirectory(workspaceId, folder, { within: matterPath, signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted)
          setPage({ ...list, entries: caseAttachmentEntries(list, matterPath, folder) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [client, workspaceId, matterPath, folder]);
  return (
    <div className="grid max-h-52 gap-1 overflow-y-auto rounded-md border p-2">
      {folder !== matterPath && (
        <Button
          variant="ghost"
          size="sm"
          className="justify-start"
          onClick={() => setFolder(folder.split("/").slice(0, -1).join("/"))}
        >
          <ChevronLeft />
          {t("lawoss.datove_schranky.folder_up", locale)}
        </Button>
      )}
      {error ? (
        <p role="alert">{t("lawoss.datove_schranky.compose_load_failed", locale)}</p>
      ) : !page || page.path !== folder ? (
        <p role="status">{t("lawoss.datove_schranky.loading", locale)}</p>
      ) : (
        <>
          {!page.entries.length && <p>{t("lawoss.datove_schranky.no_files", locale)}</p>}
          {page.entries.map((entry) =>
            entry.kind === "dir" ? (
              <Button
                key={entry.path}
                variant="ghost"
                size="sm"
                className="justify-start"
                onClick={() => setFolder(entry.path)}
              >
                <Folder />
                {entry.name}
              </Button>
            ) : (
              <label key={entry.path} className="flex min-h-8 items-center gap-2">
                <input
                  type="checkbox"
                  checked={selected.includes(entry.path)}
                  disabled={!selected.includes(entry.path) && selected.length >= 50}
                  onChange={() => toggle(entry.path, typeof entry.size === "number" ? entry.size : null)}
                />
                {entry.name}
              </label>
            ),
          )}
          {page.truncated && <p role="status">{t("lawoss.datove_schranky.file_limit", locale)}</p>}
        </>
      )}
    </div>
  );
}
