import { useEffect, useRef, useState } from "react";
import { ChevronLeft, Folder, Mail, X } from "lucide-react";
import type { LegalworkServerClient, LegalworkWorkspaceDirectoryList } from "@/app/lib/legalwork-server";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { dataBoxApi, type DataBoxView } from "./datove-schranky";
import {
  caseAttachmentEntries,
  confirmedDataBoxSend,
  type DataBoxMessage,
  type DataBoxSendResult,
} from "./data-box-message";

type Client = Pick<
  LegalworkServerClient,
  "lawossDataBoxRequest" | "listWorkspaceDirectory" | "sendDataBoxMessage"
>;
type Scope = {
  matterTitle: string;
  matterPath: string;
  workspaceId: string;
  client: Client;
  revalidate: () => Promise<void>;
};
const optionalFields = [
  ["naseCisloJednaci", "lawoss.datove_schranky.sender_ref"],
  ["naseSpisovaZnacka", "lawoss.datove_schranky.sender_ident"],
  ["vaseCisloJednaci", "lawoss.datove_schranky.recipient_ref"],
  ["vaseSpisovaZnacka", "lawoss.datove_schranky.recipient_ident"],
  ["kRukam", "lawoss.datove_schranky.to_hands"],
] as const;

export function DataBoxComposer(props: Scope) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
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
          if (!busy) setOpen(value);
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
  const [sender, setSender] = useState("");
  const [recipient, setRecipient] = useState("");
  const [subject, setSubject] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [refs, setRefs] = useState<Partial<Record<(typeof optionalFields)[number][0], string>>>({});
  const [personal, setPersonal] = useState(false);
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
  const ready =
    boxes?.some((box) => box.id === sender) &&
    /^[a-z0-9]{7}$/.test(recipient.trim()) &&
    subject.trim() &&
    files.length > 0;
  async function submit() {
    if (!ready || running.current) return;
    running.current = true;
    setBusy(true);
    setResult(null);
    const message: DataBoxMessage = {
      spis: matterPath,
      prijemce: recipient.trim(),
      vec: subject.trim(),
      prilohy: [...files],
      doVlastnichRukou: personal,
    };
    for (const [field] of optionalFields) if (refs[field]?.trim()) message[field] = refs[field]?.trim();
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
  return (
    <div className="grid gap-4 text-sm">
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
        <label className="grid gap-1">
          {t("lawoss.datove_schranky.subject", locale)}
          <Input value={subject} maxLength={255} onChange={(event) => setSubject(event.target.value)} />
        </label>
        <section className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">{t("lawoss.datove_schranky.attachments", locale)}</h3>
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
          {files.length > 0 && (
            <ul>
              {files.map((file) => (
                <li key={file} className="flex items-center justify-between gap-2">
                  <span className="break-all">{file}</span>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("lawoss.datove_schranky.remove_file", locale, { name: file })}
                    onClick={() => setFiles((current) => current.filter((path) => path !== file))}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {picking && (
            <CaseFiles
              workspaceId={workspaceId}
              matterPath={matterPath}
              client={client}
              selected={files}
              toggle={(path) =>
                setFiles((current) =>
                  current.includes(path)
                    ? current.filter((item) => item !== path)
                    : current.length < 50
                      ? [...current, path]
                      : current,
                )
              }
            />
          )}
        </section>
        <details>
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
  );
}

function CaseFiles({
  client,
  workspaceId,
  matterPath,
  selected,
  toggle,
}: Pick<Scope, "client" | "workspaceId" | "matterPath"> & {
  selected: string[];
  toggle: (path: string) => void;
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
                  onChange={() => toggle(entry.path)}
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
