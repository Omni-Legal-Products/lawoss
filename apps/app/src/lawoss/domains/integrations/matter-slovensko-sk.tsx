/** @jsxImportSource react */
/**
 * LAWOSS: schránka slovensko.sk pri spise (lawoss #722). Advokát otvorí doručené správy pripojenej schránky a vlastným
 * klikom importuje vybranú správu do tohto spisu. Nič sa v schránke nemení; doručenky sa nepreberajú. Súbory stiahnuté zo
 * slovensko.sk v Safari (passkey) uloží do spisu tiež vlastným klikom, bez brány (lawoss #729).
 */
import { useState } from "react";
import { isRetiredRemoteWorkspace } from "@legalwork/types/workspace";

import { Button } from "@/components/ui/button";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";

import type { OkfConnection } from "../../okf/connection";
import type { localMatter, OkfScope } from "../../okf/read-model";
import { revalidateScopeTarget } from "../../okf/scope-target";
import { inboxOf, mailboxApi, mailboxErrorKey, type DownloadRow, type DownloadsView, type MailboxErrorKey, type MailboxRequest, type MailboxView, type MessageRow } from "./slovensko-sk";

type Target = NonNullable<ReturnType<typeof localMatter>>;
type Outcome = { messageId: number; text: string };
type DownloadOutcome = { name: string; text: string };
type Failure = MailboxErrorKey | "lawoss.slovensko_sk.case_changed";

export function MatterSlovenskoSk({ connection, scope, target }: { connection: OkfConnection; scope: OkfScope; target: Target }) {
  const client = connection.client;
  if (!client?.hasSlovenskoSkHostAccess || isRetiredRemoteWorkspace(target.workspace)) return null;
  const { workspace, selected } = target;
  const revalidate = async () => {
    const current = await revalidateScopeTarget(scope, connection, workspace.id);
    if (current.workspace.path !== workspace.path || !current.read.matters.some(matter => matter.path === selected.path)) throw new Error("case_folder_changed");
  };
  return <MatterSlovenskoSkPanel key={JSON.stringify([connection.baseUrl, connection.authGeneration, workspace.id, workspace.path, selected.path])}
    request={client.lawossSlovenskoSkRequest} workspaceId={workspace.id} matterPath={selected.path} revalidate={revalidate} />;
}

export function MatterSlovenskoSkPanel({ request, workspaceId, matterPath, revalidate }: {
  request: MailboxRequest; workspaceId: string; matterPath: string; revalidate: () => Promise<void>;
}) {
  const locale = useLocale();
  const api = mailboxApi(request);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mailboxes, setMailboxes] = useState<MailboxView[] | null>(null);
  const [mailboxId, setMailboxId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageRow[] | null>(null);
  const [noInbox, setNoInbox] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [downloads, setDownloads] = useState<DownloadsView | null>(null);
  const [downloadOutcome, setDownloadOutcome] = useState<DownloadOutcome | null>(null);

  const guarded = async (work: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await work(); } catch (failure) { setError(failure instanceof Error && failure.message === "case_folder_changed" ? "lawoss.slovensko_sk.case_changed" : mailboxErrorKey(failure)); }
    finally { setBusy(false); }
  };
  const loadMailbox = (id: string) => guarded(async () => {
    setMailboxId(id); setMessages(null); setNoInbox(false); setOutcome(null);
    const inbox = inboxOf(await api.folders(id));
    if (!inbox) { setNoInbox(true); return; }
    setMessages(await api.messages(id, inbox.id));
  });
  const openPanel = () => { setOpen(true); void guarded(async () => {
    const [mailboxAnswer, downloaded] = await Promise.all([api.load(), api.downloads().catch(() => null)]);
    setDownloads(downloaded);
    const loaded = mailboxAnswer.mailboxes;
    setMailboxes(loaded);
    const first = loaded[0];
    if (loaded.length === 1 && first) await loadMailbox(first.id);
  }); };
  const importMessage = (message: MessageRow) => { if (mailboxId) void guarded(async () => {
    await revalidate();
    const result = await api.importMessage(mailboxId, message.id, workspaceId, matterPath);
    setOutcome({ messageId: message.id, text: t(result.status === "imported" ? "lawoss.slovensko_sk.imported" : "lawoss.slovensko_sk.already_imported", { lng: locale, id: result.inputId }) });
  }); };

  const saveDownload = (file: DownloadRow) => void guarded(async () => {
    await revalidate();
    const result = await api.importDownload(file.name, workspaceId, matterPath);
    setDownloadOutcome({ name: file.name, text: t(result.status === "imported" ? "lawoss.slovensko_sk.imported" : "lawoss.slovensko_sk.already_imported", { lng: locale, id: result.inputId }) });
  });

  if (!open) return <Button variant="outline" size="sm" data-lawoss-slovensko-sk="open" onClick={openPanel}>{t("lawoss.slovensko_sk.open", locale)}</Button>;
  return (
    <section className="mt-3 space-y-3 rounded-[var(--lw-radius-xl)] border border-dls-border p-4" aria-label={t("lawoss.slovensko_sk.title", locale)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-dls-text">{t("lawoss.slovensko_sk.title", locale)}</h4>
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>{t("lawoss.slovensko_sk.close", locale)}</Button>
      </div>
      <p className="text-xs text-dls-secondary">{t("lawoss.slovensko_sk.delivery_hint", locale)}</p>
      {error && <p role="alert" className="text-sm text-[var(--dls-danger,#b42318)]">{t(error, locale)}</p>}
      {busy && <p role="status" className="text-sm text-dls-secondary">{t("lawoss.slovensko_sk.loading", locale)}</p>}
      {mailboxes?.length === 0 && <p className="text-sm text-dls-secondary">{t("lawoss.slovensko_sk.no_mailbox", locale)}</p>}
      {mailboxes && mailboxes.length > 1 && <div className="flex flex-wrap gap-2" role="group" aria-label={t("lawoss.slovensko_sk.choose_mailbox", locale)}>
        {mailboxes.map(mailbox => <Button key={mailbox.id} size="sm" variant={mailbox.id === mailboxId ? "default" : "outline"} aria-pressed={mailbox.id === mailboxId}
          disabled={busy} onClick={() => void loadMailbox(mailbox.id)}>{mailbox.label}</Button>)}
      </div>}
      {noInbox && <p className="text-sm text-dls-secondary">{t("lawoss.slovensko_sk.no_inbox", locale)}</p>}
      {messages?.length === 0 && <p className="text-sm text-dls-secondary">{t("lawoss.slovensko_sk.inbox_empty", locale)}</p>}
      {messages && messages.length > 0 && <MessageList locale={locale} messages={messages} busy={busy} outcome={outcome} onImport={importMessage} />}
      {downloads?.supported && <DownloadList locale={locale} files={downloads.downloads} busy={busy} outcome={downloadOutcome} onSave={saveDownload} />}
    </section>
  );
}

function MessageList({ locale, messages, busy, outcome, onImport }: { locale: Language; messages: readonly MessageRow[]; busy: boolean; outcome: Outcome | null; onImport: (message: MessageRow) => void }) {
  return (
    <ul className="divide-y divide-dls-border">
      {messages.map(message => (
        <li key={message.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-lawoss-upvs-message={message.id}>
          <div className="min-w-0">
            <p className="break-words text-sm text-dls-text">{message.subject}</p>
            <p className="text-xs text-dls-secondary">{new Date(message.deliveredAt).toLocaleString(locale)}</p>
            {outcome?.messageId === message.id && <p role="status" className="text-xs text-dls-secondary">{outcome.text}</p>}
          </div>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onImport(message)}>{t("lawoss.slovensko_sk.import", locale)}</Button>
        </li>
      ))}
    </ul>
  );
}

function DownloadList({ locale, files, busy, outcome, onSave }: { locale: Language; files: readonly DownloadRow[]; busy: boolean; outcome: DownloadOutcome | null; onSave: (file: DownloadRow) => void }) {
  return (
    <div className="space-y-2 border-t border-dls-border pt-3" data-lawoss-slovensko-sk="downloads">
      <h5 className="text-sm font-semibold text-dls-text">{t("lawoss.slovensko_sk.downloads_title", locale)}</h5>
      <p className="text-xs text-dls-secondary">{t("lawoss.slovensko_sk.downloads_hint", locale)}</p>
      {files.length === 0 && <p className="text-sm text-dls-secondary">{t("lawoss.slovensko_sk.downloads_empty", locale)}</p>}
      {files.length > 0 && <ul className="divide-y divide-dls-border">
        {files.map(file => (
          <li key={file.name} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="break-words text-sm text-dls-text">{file.name}</p>
              <p className="text-xs text-dls-secondary">{new Date(file.modifiedAt).toLocaleString(locale)} · {Math.max(1, Math.round(file.size / 1024))} kB</p>
              {outcome?.name === file.name && <p role="status" className="text-xs text-dls-secondary">{outcome.text}</p>}
            </div>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onSave(file)}>{t("lawoss.slovensko_sk.download_save", locale)}</Button>
          </li>
        ))}
      </ul>}
    </div>
  );
}
