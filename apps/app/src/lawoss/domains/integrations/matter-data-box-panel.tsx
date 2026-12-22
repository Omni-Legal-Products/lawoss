/** @jsxImportSource react */
/**
 * LAWOSS: obousměrný panel datové schránky v kartě spisu (vedle slovensko.sk).
 * Čte výhradně šifrovanou lokální cache (`GET /posta/cache`) a nikdy se sám nepřihlašuje do ISDS.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FolderInput, Inbox } from "lucide-react";
import { isRetiredRemoteWorkspace } from "@legalwork/types/workspace";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { DATA_BOX_MAIL_PATH } from "../../lite/links";
import { useClientNav } from "../../lite/client-nav";
import type { OkfConnection } from "../../okf/connection";
import { locateInScope, revalidateOkfOverview, type localMatter, type OkfScope } from "../../okf/read-model";
import { revalidateScopeTarget } from "../../okf/scope-target";
import { dataBoxDraftApi } from "./data-box-drafts";
import { dataBoxApi, type DataBoxView } from "./datove-schranky";
import { formatTime, mailPaths, parseCachedMailPage, type MailRow } from "./data-box-mail";
import { candidatesFromOverview, isPossibleMatch, messagesForMatter, prefillFromMatterAndMessages } from "./data-box-matcher";
import { MatterDataBoxComposer } from "./matter-data-box-composer";

type Target = NonNullable<ReturnType<typeof localMatter>>;

export function MatterDataBoxPanel({ connection, scope, target }: {
  connection: OkfConnection;
  scope: OkfScope;
  target: Target;
}) {
  const locale = useLocale();
  const nav = useClientNav();
  const queries = useQueryClient();
  const client = connection.client;
  const [open, setOpen] = useState(false);
  const [boxes, setBoxes] = useState<DataBoxView[] | null>(null);
  const [cached, setCached] = useState<Array<{ boxId: string; row: MailRow }>>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [hasDraft, setHasDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { workspace, selected } = target;
  const disabled = !client?.hasDataBoxHostAccess || isRetiredRemoteWorkspace(workspace);

  const refreshDraftFlag = useCallback(() => {
    if (disabled || !client) return;
    void dataBoxDraftApi(client.lawossDataBoxRequest)
      .list({ workspaceId: workspace.id, matterPath: selected.path })
      .then((drafts) => setHasDraft(drafts.length > 0))
      .catch(() => setHasDraft(false));
  }, [client, disabled, workspace.id, selected.path]);

  useEffect(() => {
    refreshDraftFlag();
  }, [refreshDraftFlag]);

  useEffect(() => {
    if (disabled || !client) return;
    let current = true;
    void dataBoxApi(client.lawossDataBoxRequest).list().then(async (list) => {
      if (!current) return;
      setBoxes(list);
      const mailbox = client.lawossDataBoxMailbox;
      if (!mailbox || list.length === 0) return;
      const loaded = await Promise.all(
        list.map(async (b) => {
          try {
            const page = parseCachedMailPage(await mailbox("GET", mailPaths(b.id).cache({ smer: "prijate", limit: 200 })));
            return page.messages.map((row) => ({ boxId: b.id, row }));
          } catch {
            return [];
          }
        }),
      );
      if (current) setCached(loaded.flat());
    }, () => { if (current) setBoxes([]); });
    return () => { current = false; };
  }, [client, disabled]);

  const matterCandidate = useMemo(() => {
    const fullMatter = nav?.data?.matters.find((m) => {
      const loc = locateInScope(scope, m.path);
      return loc ? loc.workspace.id === workspace.id && loc.path === selected.path : m.path === selected.path;
    });
    const base = fullMatter ?? selected;
    const all = candidatesFromOverview([base], nav?.data?.inputs ?? [], scope);
    return {
      ...(all[0] ?? { path: base.path, title: base.title, matterRef: base.matterRef, court: base.court }),
      workspaceId: workspace.id,
      localPath: selected.path,
    };
  }, [selected, workspace.id, nav?.data?.matters, nav?.data?.inputs, scope]);

  const matched = useMemo(() => {
    const rows = cached.map((item) => item.row);
    const matches = messagesForMatter(rows, matterCandidate);
    const boxMap = new Map(cached.map((item) => [item.row.id, item.boxId]));
    return matches.map((m) => ({ ...m, boxId: boxMap.get(m.row.id) ?? boxes?.[0]?.id ?? "" }));
  }, [cached, matterCandidate, boxes]);

  // Možná související zpráva nesmí předvyplnit adresáta ani zvýšit počet zpráv k případu.
  const certain = useMemo(() => matched.filter((item) => !isPossibleMatch(item.match)), [matched]);
  const prefill = useMemo(() => prefillFromMatterAndMessages(matterCandidate, certain), [matterCandidate, certain]);
  const defaultSender = boxes?.find((b) => b.allowSend && b.credentialState === "ok")?.id;
  const composerInitial = useMemo(() => ({
    ...(defaultSender ? { sender: defaultSender } : {}),
    ...(prefill.recipient ? { recipient: prefill.recipient } : {}),
    refs: prefill.refs,
  }), [defaultSender, prefill]);

  if (disabled || !client) return null;

  const importHere = async (boxId: string, row: MailRow) => {
    setBusyId(row.id); setError(null);
    try {
      const current = await revalidateScopeTarget(scope, connection, workspace.id);
      if (current.workspace.path !== workspace.path || !current.read.matters.some((m) => m.path === selected.path)) {
        throw new Error("case_folder_changed");
      }
      const answer = await client.lawossDataBoxMailbox("POST", mailPaths(boxId).import(row.id, "prijate"), {
        workspaceId: workspace.id,
        spis: selected.path,
        smer: "prijate",
      });
      const inputId = answer && typeof answer === "object" && "inputId" in answer && typeof answer.inputId === "string" ? answer.inputId : "";
      if (inputId) {
        setCached((prev) => prev.map((item) => (
          item.row.id === row.id ? { ...item, row: { ...item.row, imported: { workspaceId: workspace.id, matterPath: selected.path, inputId } } } : item
        )));
      }
      revalidateOkfOverview(queries);
    } catch {
      setError(t("lawoss.datove_schranky.mail_failed", locale));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2" data-lawoss-matter-data-box>
      <MatterDataBoxComposer
        connection={connection}
        scope={scope}
        target={target}
        initial={composerInitial}
        hasDraft={hasDraft}
        onDraftChange={refreshDraftFlag}
      />
      {boxes && boxes.length > 0 && (
        <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Inbox aria-hidden />
          {t("lawoss.datove_schranky.matter_messages", locale, { count: certain.length })}
        </Button>
      )}
      {open && (
        <section className="mt-2 basis-full space-y-2 rounded-[var(--lw-radius-xl)] border border-dls-border p-3" aria-label={t("lawoss.datove_schranky.matter_messages", locale, { count: certain.length })}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold">{t("lawoss.datove_schranky.matter_messages", locale, { count: certain.length })}</h4>
            <Link to={DATA_BOX_MAIL_PATH} className="text-xs underline-offset-2 hover:underline">
              {t("lawoss.datove_schranky.matter_messages_open_mail", locale)}
            </Link>
          </div>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          {matched.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("lawoss.datove_schranky.matter_messages_empty", locale)}</p>
          ) : (
            <ul className="grid gap-1.5">
              {matched.map(({ row, match, boxId }) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{row.annotation ?? "—"}</p>
                    <p className="truncate text-muted-foreground">
                      {row.senderName ?? row.senderBoxId ?? "—"} · {formatTime(row.deliveryTime, locale)}
                      {row.senderRefNumber ? ` · ${row.senderRefNumber}` : ""}
                      {isPossibleMatch(match) ? ` · ${t("lawoss.datove_schranky.match_possible", locale)}` : ""}
                    </p>
                  </div>
                  {match.reason === "imported" && match.inputId ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="size-3" />
                      {match.inputId}
                    </span>
                  ) : row.hasZfo && !isPossibleMatch(match) ? (
                    <Button type="button" size="xs" variant="outline" disabled={busyId === row.id} onClick={() => void importHere(boxId, row)}>
                      <FolderInput aria-hidden />
                      {t("lawoss.datove_schranky.mail_save_here", locale)}
                    </Button>
                  ) : (
                    <Link to={DATA_BOX_MAIL_PATH} className="text-muted-foreground underline-offset-2 hover:underline">
                      {t("lawoss.datove_schranky.matter_messages_open_mail", locale)}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
