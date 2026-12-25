import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Eye, Folder, ArrowDown, ArrowUp, ChevronLeft, FileEdit, Mail, Search, Trash2, X } from "lucide-react";
import type { ContentSearchResult } from "@legalwork/types/search";
import type { LegalworkServerClient, LegalworkWorkspaceDirectoryList } from "@/app/lib/legalwork-server";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { filterCaseSearchResults } from "./data-box-case-search";
import { FilePreviewPanel } from "./data-box-preview";
import { mailPaths, parseContacts } from "./data-box-mail";
import { dataBoxDraftApi, draftIdForMatter, draftIdForReply, hasDraftContent, type DataBoxDraftInput } from "./data-box-drafts";
import { dataBoxApi, type DataBoxView } from "./datove-schranky";
import {
  caseAttachmentEntries,
  confirmedDataBoxSend,
  EMPTY_LEGAL_TITLE,
  formatSize,
  legalTitle,
  liveSearchQuery,
  MESSAGE_LIMIT_BYTES,
  MESSAGE_TYPES,
  missingReference,
  ORDINARY_LIMIT_BYTES,
  moveFile,
  parseFoundBoxes,
  totalSize,
  type DataBoxMessage,
  type DataBoxSendResult,
  type FoundBox,
  type LegalTitleDraft,
  type MessageType,
  type SearchScope,
  type SelectedFile,
} from "./data-box-message";

type Client = Pick<
  LegalworkServerClient,
  "lawossDataBoxRequest" | "listWorkspaceDirectory" | "sendDataBoxMessage" | "findDataBoxes" | "downloadWorkspaceFile"
> & Partial<Pick<LegalworkServerClient, "lawossDataBoxMailbox" | "searchDataBoxDirectory" | "searchContents" | "statWorkspaceFile">>;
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
  recipientInfo?: FoundBox | null;
  subject?: string;
  files?: SelectedFile[];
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
  /** Encrypted draft identifier; defaults cleanly per matter or reply message. */
  draftId?: string;
  replyToMessageId?: string | null;
  hasDraft?: boolean;
  onDraftChange?: () => void;
  /** Called right after the data message is dispatched with state `"sent"`. */
  onSent?: (messageId: string) => void | Promise<void>;
  /** Optional content rendered inside the modal above the composer fields (e.g., case selector in Mail page). */
  headerSlot?: React.ReactNode;
  /** Opens the dialog at once (a reply or resumed draft); closing it calls `onClosed`. */
  startOpen?: boolean;
  onClosed?: () => void;
};

export function DataBoxComposer(props: Scope) {
  const locale = useLocale();
  const [open, setOpen] = useState(props.startOpen === true);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [result, setResult] = useState<DataBoxSendResult | null>(null);
  const terminal = result?.state === "sent" || result?.state === "unknown";

  useEffect(() => {
    if (!open || preview === null) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [open, preview]);

  return (
    <>
      {!props.startOpen && (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Mail aria-hidden />
          {t("lawoss.datove_schranky.compose", locale)}
          {props.hasDraft && (
            <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
              <FileEdit className="size-2.5" aria-hidden />
              {t("lawoss.datove_schranky.draft_badge", locale)}
            </span>
          )}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (busy) return;
          if (!value && preview !== null) {
            setPreview(null);
            return;
          }
          setPreview(null);
          setOpen(value);
          if (!value) props.onClosed?.();
        }}
      >
        <DialogContent
          showCloseButton={!busy && preview === null}
          className={preview !== null ? "max-h-[92dvh] overflow-y-auto sm:max-w-4xl" : "max-h-[90dvh] overflow-y-auto sm:max-w-2xl"}
        >
          <DialogHeader>
            <DialogTitle>{t("lawoss.datove_schranky.compose", locale)}</DialogTitle>
            <DialogDescription>
              {t("lawoss.datove_schranky.case", locale)} · {props.matterTitle}
              {props.matterPath && <> · {props.matterPath}</>}
            </DialogDescription>
          </DialogHeader>
          {!terminal && preview === null && props.headerSlot}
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
              <ComposeFields
                {...props}
                busy={busy}
                setBusy={setBusy}
                preview={preview}
                setPreview={setPreview}
                result={result}
                setResult={setResult}
              />
            )
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function ComposeFields({
  initial,
  draftId: explicitDraftId,
  replyToMessageId,
  onDraftChange,
  onSent,
  matterTitle,
  matterPath,
  workspaceId,
  client,
  revalidate,
  busy,
  setBusy,
  preview,
  setPreview,
  result,
  setResult,
}: Scope & {
  busy: boolean;
  setBusy: (value: boolean) => void;
  preview: string | null;
  setPreview: (value: string | null) => void;
  result: DataBoxSendResult | null;
  setResult: (value: DataBoxSendResult | null) => void;
}) {
  const locale = useLocale();
  const draftId = explicitDraftId
    ?? (replyToMessageId ? draftIdForReply(workspaceId, matterPath, replyToMessageId) : draftIdForMatter(workspaceId, matterPath));
  const initialPickedRecipient: FoundBox | null =
    initial?.recipientInfo ??
    (initial?.recipient && /^[a-z0-9]{7}$/.test(initial.recipient)
      ? { id: initial.recipient, name: null, ic: null, address: null, publicAuthority: null }
      : null);
  const initialFiles: SelectedFile[] = initial?.files ? [...initial.files] : [];
  function initialSnapshot(sender: string) {
    return JSON.stringify({
      sender,
      recipient: initial?.recipient ?? "",
      pickedRecipient: initialPickedRecipient,
      subject: initial?.subject ?? "",
      files: initialFiles,
      refs: initial?.refs ?? {},
      personal: false,
      title: EMPTY_LEGAL_TITLE,
      messageType: initial?.messageType ?? "",
    });
  }
  const [boxes, setBoxes] = useState<DataBoxView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [sender, setSender] = useState(initial?.sender ?? "");
  const [recipient, setRecipient] = useState(initial?.recipient ?? "");
  const [pickedRecipient, setPickedRecipient] = useState<FoundBox | null>(initialPickedRecipient);
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [files, setFiles] = useState<SelectedFile[]>(initialFiles);
  const [picking, setPicking] = useState(false);
  const [refs, setRefs] = useState<Partial<Record<(typeof optionalFields)[number][0], string>>>(initial?.refs ?? {});
  const [personal, setPersonal] = useState(false);
  const [title, setTitle] = useState<LegalTitleDraft>(EMPTY_LEGAL_TITLE);
  const [messageType, setMessageType] = useState<MessageType | "">(initial?.messageType ?? "");
  const [hydrated, setHydrated] = useState(false);
  const [hydrationSeq, setHydrationSeq] = useState(0);
  const [draftState, setDraftState] = useState<
    | { phase: "idle" | "saving" | "discarding" | "error" }
    | { phase: "restored" | "saved"; updatedAt: number }
  >({ phase: "idle" });
  const running = useRef(false);
  const alive = useRef(false);
  const lastSavedSnapshot = useRef<string | null>(null);
  const sentSuccess = useRef(false);
  const pendingDraftRef = useRef<{ input: DataBoxDraftInput; snapshot: string; saving: boolean } | null>(null);
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;

  const flushDraft = useCallback(() => {
    const change = pendingDraftRef.current;
    if (!change || change.saving) return;
    change.saving = true;
    // Even an edit back to the original text needs saving once an intervening
    // version has left the renderer.
    lastSavedSnapshot.current = null;
    void dataBoxDraftApi(client.lawossDataBoxRequest).save(change.input).then((saved) => {
      if (pendingDraftRef.current !== change) return;
      if (saved?.id !== change.input.id) throw new Error("Missing draft receipt");
      pendingDraftRef.current = null;
      lastSavedSnapshot.current = change.snapshot;
      if (alive.current) setDraftState({ phase: "saved", updatedAt: saved.updatedAt });
      onDraftChangeRef.current?.();
    }).catch(() => {
      change.saving = false;
      if (alive.current && pendingDraftRef.current === change) setDraftState({ phase: "error" });
    });
  }, [client]);

  useEffect(() => {
    alive.current = true;
    let current = true;
    void dataBoxApi(client.lawossDataBoxRequest)
      .list()
      .then(
        (list) => {
          if (!current) return;
          const allowed = list.filter((box) => box.allowSend && box.credentialState === "ok");
          setBoxes(allowed);
          setSender((chosen) => chosen || (allowed.length === 1 ? (allowed[0]?.id ?? "") : ""));
        },
        () => {
          if (current) setFailed(true);
        },
      );
    void dataBoxDraftApi(client.lawossDataBoxRequest)
      .list({ workspaceId, matterPath }, draftId)
      .then((drafts) => {
        if (!current) return;
        const found = drafts.find((item) => item.id === draftId);
        if (found) {
          const restoredRefs: Partial<Record<(typeof optionalFields)[number][0], string>> = {};
          for (const [key] of optionalFields) {
            if (typeof found.refs[key] === "string") restoredRefs[key] = found.refs[key];
          }
          if (found.sender) setSender(found.sender);
          setRecipient(found.recipient);
          setPickedRecipient(found.pickedRecipient);
          setSubject(found.subject);
          setFiles(found.files);
          setRefs(restoredRefs);
          setPersonal(found.personal);
          setTitle(found.title);
          setMessageType(found.messageType);
          lastSavedSnapshot.current = JSON.stringify({
            sender: found.sender,
            recipient: found.recipient,
            pickedRecipient: found.pickedRecipient,
            subject: found.subject,
            files: found.files,
            refs: found.refs,
            personal: found.personal,
            title: found.title,
            messageType: found.messageType,
          });
          setDraftState({ phase: "restored", updatedAt: found.updatedAt });
          setHydrationSeq((n) => n + 1);
        } else {
          lastSavedSnapshot.current = initialSnapshot(initial?.sender ?? "");
        }
        setHydrated(true);
      })
      .catch(() => {
        if (!current) return;
        setHydrated(true);
      });
    return () => {
      current = false;
      alive.current = false;
      flushDraft();
    };
  }, [client, draftId, workspaceId, matterPath, flushDraft]);

  const snapshotRefs: Record<string, string> = {};
  for (const [key] of optionalFields) {
    const val = refs[key];
    if (typeof val === "string" && val.length > 0) snapshotRefs[key] = val;
  }
  const currentDraftInput: DataBoxDraftInput = {
    id: draftId,
    workspaceId,
    matterPath,
    matterTitle,
    sender,
    recipient,
    pickedRecipient,
    subject,
    files,
    refs: snapshotRefs,
    personal,
    title,
    messageType,
    replyToMessageId: replyToMessageId ?? null,
  };
  const draftContentPresent = hasDraftContent(currentDraftInput);
  const snapshotString = JSON.stringify({
    sender,
    recipient,
    pickedRecipient,
    subject,
    files,
    refs: snapshotRefs,
    personal,
    title,
    messageType,
  });

  useEffect(() => {
    if (!hydrated || sentSuccess.current) return;
    if (snapshotString === lastSavedSnapshot.current || !draftContentPresent) {
      if (pendingDraftRef.current) setDraftState({ phase: "idle" });
      pendingDraftRef.current = null;
      return;
    }
    setDraftState({ phase: "saving" });
    pendingDraftRef.current = { input: currentDraftInput, snapshot: snapshotString, saving: false };
    const timer = setTimeout(flushDraft, 400);
    return () => clearTimeout(timer);
  }, [hydrated, snapshotString, draftContentPresent, flushDraft]);

  async function discardDraft() {
    setDraftState({ phase: "discarding" });
    pendingDraftRef.current = null;
    try {
      await dataBoxDraftApi(client.lawossDataBoxRequest).remove(draftId);
    } catch {
      if (alive.current) setDraftState({ phase: "error" });
      return;
    }
    onDraftChangeRef.current?.();
    if (!alive.current) return;
    lastSavedSnapshot.current = initialSnapshot(sender);
    setRecipient(initial?.recipient ?? "");
    setPickedRecipient(initialPickedRecipient);
    setSubject(initial?.subject ?? "");
    setFiles(initialFiles);
    setRefs(initial?.refs ?? {});
    setPersonal(false);
    setTitle(EMPTY_LEGAL_TITLE);
    setMessageType(initial?.messageType ?? "");
    setHydrationSeq((n) => n + 1);
    setDraftState({ phase: "idle" });
  }
  const disabled = busy || !hydrated || draftState.phase === "discarding";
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
    if (!ready || disabled || running.current) return;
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
      if (outcome.state === "sent") {
        sentSuccess.current = true;
        pendingDraftRef.current = null;
        void Promise.resolve(onSentRef.current?.(outcome.id)).catch(() => undefined);
        void dataBoxDraftApi(client.lawossDataBoxRequest)
          .remove(draftId)
          .then(() => onDraftChangeRef.current?.())
          .catch(() => undefined);
      }
      if (alive.current) setResult(outcome);
    } catch {
      if (alive.current) setResult({ state: "not-sent" });
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const limit = formatSize(MESSAGE_LIMIT_BYTES, locale);
  const draftTimeLabel = draftState.phase === "saved" || draftState.phase === "restored"
    ? new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(draftState.updatedAt)
    : "";
  return (
    <div className="grid gap-4 text-sm">
      {preview !== null && (
        <FilePreview client={client} workspaceId={workspaceId} path={preview} main={files[0]?.path === preview} close={() => setPreview(null)} />
      )}
      <div hidden={preview !== null} className="grid gap-4">
      {(draftState.phase !== "idle" || draftContentPresent) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-xs" data-lawoss-data-box-draft-bar>
          <span className="flex items-center gap-1.5 text-muted-foreground" role={draftState.phase === "error" ? "alert" : "status"}>
            <FileEdit className="size-3.5 shrink-0" aria-hidden />
            {draftState.phase === "error" ? t("lawoss.datove_schranky.error_generic", locale)
              : draftState.phase === "saving"
              ? t("lawoss.datove_schranky.draft_saving", locale)
              : draftState.phase === "restored"
                ? t("lawoss.datove_schranky.draft_restored", locale)
                : draftState.phase === "saved"
                  ? t("lawoss.datove_schranky.draft_saved", locale, { time: draftTimeLabel })
                  : t("lawoss.datove_schranky.draft_badge", locale)}
          </span>
          <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={() => void discardDraft()}>
            <Trash2 className="size-3.5" aria-hidden />
            {t("lawoss.datove_schranky.draft_discard", locale)}
          </Button>
        </div>
      )}
      <fieldset disabled={disabled} className="grid min-w-0 gap-4">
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
        <UnifiedRecipientPicker
          key={hydrationSeq}
          client={client}
          workspaceId={workspaceId}
          sender={boxes?.some((box) => box.id === sender) ? sender : null}
          recipient={recipient}
          picked={pickedRecipient}
          onDirectId={(id) => { setRecipient(id); setPickedRecipient(null); }}
          onPick={(box) => { setRecipient(box.id); setPickedRecipient(box); }}
          onClear={() => { setRecipient(""); setPickedRecipient(null); }}
        />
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
              onResolveSize={(path, fileSize) =>
                setFiles((current) =>
                  current.map((item) => (item.path === path && item.size === null ? { ...item, size: fileSize } : item)),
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
      <Button type="button" disabled={!ready || disabled} onClick={() => void submit()}>
        {t("lawoss.datove_schranky.review_send", locale)}
      </Button>
      </div>
    </div>
  );
}

type SuggestedBox = FoundBox & { origin: "contact" | "directory" | "isds" };

const SEARCH_SCOPES: readonly { value: SearchScope; labelKey: "lawoss.datove_schranky.search_scope_all" | "lawoss.datove_schranky.search_scope_po" | "lawoss.datove_schranky.search_scope_fo" | "lawoss.datove_schranky.search_scope_ovm" | "lawoss.datove_schranky.search_scope_pfo" }[] = [
  { value: "ALL", labelKey: "lawoss.datove_schranky.search_scope_all" },
  { value: "PO", labelKey: "lawoss.datove_schranky.search_scope_po" },
  { value: "FO", labelKey: "lawoss.datove_schranky.search_scope_fo" },
  { value: "OVM", labelKey: "lawoss.datove_schranky.search_scope_ovm" },
  { value: "PFO", labelKey: "lawoss.datove_schranky.search_scope_pfo" },
];

function UnifiedRecipientPicker({
  client,
  workspaceId,
  sender,
  recipient,
  picked,
  onDirectId,
  onPick,
  onClear,
}: Pick<Scope, "client" | "workspaceId"> & {
  sender: string | null;
  recipient: string;
  picked: FoundBox | null;
  onDirectId: (id: string) => void;
  onPick: (box: FoundBox) => void;
  onClear: () => void;
}) {
  const locale = useLocale();
  const [queryText, setQueryText] = useState(recipient);
  const [scope, setScope] = useState<SearchScope>("ALL");
  const [instantBoxes, setInstantBoxes] = useState<SuggestedBox[]>([]);
  const [loadingInstant, setLoadingInstant] = useState(false);
  const [liveState, setLiveState] = useState<
    | { phase: "idle" | "searching" | "failed" }
    | { phase: "done"; boxes: SuggestedBox[]; truncated: boolean }
  >({ phase: "idle" });
  const inputRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (picked) return;
    const q = queryText.trim();
    if (q.length < 2) {
      setInstantBoxes([]);
      setLoadingInstant(false);
      return;
    }
    let current = true;
    setLoadingInstant(true);
    const timer = setTimeout(() => {
      const mailbox = client.lawossDataBoxMailbox;
      const contactsPromise = mailbox && sender
        ? mailbox("GET", mailPaths(sender).contacts(q, 8))
            .then((ans) => parseContacts(ans).map((c): SuggestedBox => ({
              id: c.id,
              name: c.name,
              ic: c.ic,
              address: c.address,
              publicAuthority: c.publicAuthority,
              ...(c.type ? { type: c.type } : {}),
              origin: "contact",
            })))
            .catch(() => [] as SuggestedBox[])
        : Promise.resolve([] as SuggestedBox[]);
      const directoryPromise = client.searchDataBoxDirectory
        ? client.searchDataBoxDirectory(q, 12)
            .then((ans) => parseFoundBoxes(ans).boxes.map((b): SuggestedBox => ({ ...b, origin: "directory" })))
            .catch(() => [] as SuggestedBox[])
        : Promise.resolve([] as SuggestedBox[]);

      void Promise.all([contactsPromise, directoryPromise]).then(([contacts, dir]) => {
        if (!current) return;
        const merged = new Map<string, SuggestedBox>();
        for (const item of contacts) merged.set(item.id, item);
        for (const item of dir) if (!merged.has(item.id)) merged.set(item.id, item);
        setInstantBoxes([...merged.values()]);
        setLoadingInstant(false);
      });
    }, 120);
    return () => { current = false; clearTimeout(timer); };
  }, [client, sender, queryText, picked]);

  const liveQuery = liveSearchQuery(queryText, scope);

  async function runLiveSearch() {
    if (!sender || !liveQuery || liveState.phase === "searching") return;
    setLiveState({ phase: "searching" });
    try {
      const stringParams = Object.fromEntries(
        Object.entries(liveQuery).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
      const found = parseFoundBoxes(await client.findDataBoxes(workspaceId, sender, stringParams));
      if (!alive.current) return;
      setLiveState({
        phase: "done",
        boxes: found.boxes.map((b): SuggestedBox => ({ ...b, origin: "isds" })),
        truncated: found.truncated,
      });
    } catch {
      if (alive.current) setLiveState({ phase: "failed" });
    }
  }

  const combined = new Map<string, SuggestedBox>();
  for (const item of instantBoxes) combined.set(item.id, item);
  if (liveState.phase === "done") {
    for (const item of liveState.boxes) if (!combined.has(item.id)) combined.set(item.id, item);
  }
  const suggestions = [...combined.values()];
  const trimmed = queryText.trim();

  if (picked) {
    return (
      <div className="grid gap-1.5" data-lawoss-data-box-search>
        <span className="font-medium">{t("lawoss.datove_schranky.recipient_selected", locale)}</span>
        <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate">{picked.name ?? picked.id}</span>
            </div>
            <p className="truncate text-muted-foreground">
              {[picked.id, picked.ic && `IČO ${picked.ic}`, picked.type, picked.address].filter(Boolean).join(" · ")}
            </p>
          </div>
          <Button type="button" size="xs" variant="ghost" onClick={() => {
            onClear();
            setQueryText("");
            setInstantBoxes([]);
            setLiveState({ phase: "idle" });
            setTimeout(() => inputRef.current?.focus(), 0);
          }}>
            <X className="size-3.5" />
            {t("lawoss.datove_schranky.recipient_change", locale)}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-2" data-lawoss-data-box-search>
      <label className="grid gap-1">
        {t("lawoss.datove_schranky.recipient_search_label", locale)}
        <Input
          ref={inputRef}
          value={queryText}
          maxLength={200}
          placeholder={t("lawoss.datove_schranky.search_unified_placeholder", locale)}
          aria-label={t("lawoss.datove_schranky.recipient_search_label", locale)}
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => {
            const value = event.target.value;
            setQueryText(value);
            setLiveState({ phase: "idle" });
            const trimmedVal = value.trim();
            if (/^[a-z0-9]{7}$/i.test(trimmedVal) && /[a-z]/i.test(trimmedVal)) {
              onDirectId(trimmedVal.toLowerCase());
            } else {
              onDirectId("");
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && liveQuery && sender) {
              event.preventDefault();
              void runLiveSearch();
            }
          }}
        />
      </label>

      {trimmed.length >= 2 && (
        <div className="grid gap-2 rounded-md border p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1" role="group" aria-label={t("lawoss.datove_schranky.search_scope_all", locale)}>
              {SEARCH_SCOPES.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setScope(item.value)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] ${scope === item.value ? "border-primary bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {t(item.labelKey, locale)}
                </button>
              ))}
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!sender || !liveQuery || liveState.phase === "searching"}
              onClick={() => void runLiveSearch()}
            >
              <Search aria-hidden />
              {t(liveState.phase === "searching" ? "lawoss.datove_schranky.pending" : "lawoss.datove_schranky.search_live_isds", locale)}
            </Button>
          </div>

          {!sender && (
            <p className="text-[11px] text-muted-foreground">{t("lawoss.datove_schranky.search_need_sender", locale)}</p>
          )}
          {loadingInstant && suggestions.length === 0 && (
            <p role="status" className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.loading", locale)}</p>
          )}
          {liveState.phase === "failed" && (
            <p role="alert" className="text-xs text-destructive">{t("lawoss.datove_schranky.search_failed", locale)}</p>
          )}

          {suggestions.length > 0 ? (
            <ul className="grid max-h-56 gap-1 overflow-y-auto" data-lawoss-data-box-contacts>
              {suggestions.map((box) => (
                <li key={box.id}>
                  <button
                    type="button"
                    className="w-full rounded-md px-2 py-1.5 text-left hover:bg-muted"
                    aria-label={t("lawoss.datove_schranky.search_use", locale, { name: box.name ?? box.id })}
                    onClick={() => onPick(box)}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-medium">{box.name ?? box.id}</span>
                      <span className="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {box.type ?? (box.origin === "contact" ? t("lawoss.datove_schranky.contacts_known", locale) : "OVM")}
                      </span>
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[box.id, box.ic && `IČO ${box.ic}`, box.publicAuthority ? t("lawoss.datove_schranky.public_authority", locale) : null, box.address].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            !loadingInstant && liveState.phase !== "searching" && (
              <p role="status" className="text-xs text-muted-foreground">
                {t(liveState.phase === "done" ? "lawoss.datove_schranky.search_none" : "lawoss.datove_schranky.search_try_live", locale)}
              </p>
            )
          )}
          {liveState.phase === "done" && liveState.truncated && (
            <p className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.search_truncated", locale)}</p>
          )}
        </div>
      )}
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
  onResolveSize,
}: Pick<Scope, "client" | "workspaceId" | "matterPath"> & {
  selected: string[];
  toggle: (path: string, size: number | null) => void;
  onResolveSize?: (path: string, size: number) => void;
}) {
  const locale = useLocale();
  const [folder, setFolder] = useState(matterPath);
  const [page, setPage] = useState<LegalworkWorkspaceDirectoryList | null>(null);
  const [error, setError] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchState, setSearchState] = useState<
    | { phase: "idle" | "searching" | "failed" }
    | { phase: "done"; items: ContentSearchResult[]; preparing: number }
  >({ phase: "idle" });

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

  const trimmedSearch = searchQuery.trim();
  const searchContents = client.searchContents;
  useEffect(() => {
    if (!searchContents || trimmedSearch.length < 2) {
      setSearchState({ phase: "idle" });
      return;
    }
    const controller = new AbortController();
    setSearchState({ phase: "searching" });
    const timer = setTimeout(() => {
      void searchContents(workspaceId, "files", trimmedSearch, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setSearchState({
            phase: "done",
            items: filterCaseSearchResults(res.items, matterPath),
            preparing: res.preparing ?? 0,
          });
        })
        .catch(() => {
          if (!controller.signal.aborted) setSearchState({ phase: "failed" });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchContents, workspaceId, matterPath, trimmedSearch]);

  const pickSearchResult = (path: string) => {
    const wasSelected = selected.includes(path);
    toggle(path, null);
    if (!wasSelected && client.statWorkspaceFile) {
      void client.statWorkspaceFile(workspaceId, path).then((info) => {
        if (typeof info.size === "number" && Number.isFinite(info.size)) onResolveSize?.(path, info.size);
      }, () => undefined);
    }
  };

  return (
    <div className="grid gap-2 rounded-md border p-2">
      {searchContents && (
        <div className="relative flex items-center gap-1">
          <Input
            data-lawoss-data-box-file-search=""
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={t("lawoss.datove_schranky.case_files_search_placeholder", locale)}
            aria-label={t("lawoss.datove_schranky.case_files_search_placeholder", locale)}
            className="h-8 pr-7 text-xs"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label={t("lawoss.datove_schranky.recipient_change", locale)}
              className="absolute right-2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      )}
      <div className="grid max-h-52 gap-1 overflow-y-auto">
        {searchContents && trimmedSearch.length >= 2 ? (
          searchState.phase === "searching" ? (
            <p role="status" className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.mail_case_search_searching", locale)}</p>
          ) : searchState.phase === "failed" ? (
            <p role="alert" className="text-xs text-destructive">{t("lawoss.datove_schranky.compose_load_failed", locale)}</p>
          ) : searchState.phase === "done" && searchState.items.length === 0 ? (
            <p role="status" className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.mail_case_search_none", locale)}</p>
          ) : searchState.phase === "done" ? (
            <>
              {searchState.items.map((item) => {
                const path = item.path!;
                const checked = selected.includes(path);
                const relDisplay = matterPath && path.startsWith(`${matterPath}/`) ? path.slice(matterPath.length + 1) : path;
                const excerpt = item.excerpt && item.excerpt !== path ? item.excerpt : "";
                return (
                  <label key={path} className="grid gap-0.5 rounded px-1.5 py-1 hover:bg-muted/60">
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && selected.length >= 50}
                        onChange={() => pickSearchResult(path)}
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">{item.title || relDisplay}</span>
                    </span>
                    <span className="pl-5 truncate text-[11px] text-muted-foreground" title={relDisplay}>{relDisplay}</span>
                    {excerpt && <span className="pl-5 line-clamp-2 text-[11px] text-muted-foreground">{excerpt}</span>}
                  </label>
                );
              })}
              {searchState.preparing > 0 && (
                <p className="text-[11px] text-muted-foreground">{t("lawoss.datove_schranky.case_files_search_preparing", locale)}</p>
              )}
            </>
          ) : null
        ) : (
          <>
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
          </>
        )}
      </div>
    </div>
  );
}
