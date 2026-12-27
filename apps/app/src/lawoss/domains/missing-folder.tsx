/** @jsxImportSource react */
/**
 * Chýbajúci priečinok pracovného priestoru na stránkach LAWOSS (Dnes, Klienti a veci, detail veci).
 * Prepnutie ide cez ten istý `activateLocalWorkspace` ako rozsah kancelárie (lite/office-scope).
 * „Nájsť presunutý priečinok“ (N-A7-1) prepojí existujúcich klientov na nové miesto namiesto ich nového pridania.
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { PROJECT_FOLDER_RECONNECTED_EVENT } from "@/react-app/domains/workspace/project-folder-recovery";
import { ADD_FOLDER_PATH } from "../lite/links";
import type { OkfConnection } from "../okf/connection";
import { activateLocalWorkspace } from "../okf/matter-session";
import { missingFolderAlternatives, switchToWorkspace } from "../okf/missing-folder";
import { recoverFolder, watchFolderReturn } from "../shell/workspace-folder";
import { lastSegment, previewMovedFolder, reconnectMovedFolder, withReconnectedPaths, type MovedFolderPreview } from "../okf/moved-folder";

type Choice = { id: string; name: string };
type Workspace = OkfConnection["workspaces"][number];
/** Najviac toľko priečinkov na prepnutie; ostatné sú v bočnom paneli. */
const MAX_ALTERNATIVES = 3;

const nameOf = (workspace: Workspace): string => workspace.displayNameResolved || workspace.name || workspace.path;

/** Náhľad prepojenia pre advokáta: kam, koho prepojí a koho nenašiel. */
export type MovedFolderReview = { folder: string; names: readonly string[]; notFound: readonly string[]; /** Spoznaní len podľa mena (bez značky LAWOSS). */ nameOnly?: readonly string[] };

type ViewProps = {
  locale: Language; name: string; alternatives: readonly Choice[]; busy: boolean; failed?: boolean; onSwitch: (id: string) => void;
  /** Bez `onFind` (napr. bez spojenia so serverom) sa ponuka hľadania neukáže. */
  onFind?: () => void; review?: MovedFolderReview | null; notice?: string | null; onConfirm?: () => void; onCancel?: () => void;
  /** #494: priečinok je možno späť – overí ho a klienta obnoví bez obnovenia okna. */
  onRetry?: () => void;
};

export function MissingFolderView({ locale, name, alternatives, busy, failed = false, onSwitch, onFind, review, notice, onConfirm, onCancel, onRetry }: ViewProps) {
  // Otázka „Prepojiť?“ prichádza po zatvorení systémového okna: musí byť vidno aj v nízkom okne (test alfy 27. 12.).
  const card = useRef<HTMLDivElement>(null);
  const asking = Boolean(review);
  useEffect(() => { if (asking) card.current?.scrollIntoView({ block: "nearest" }); }, [asking]);
  return (
    // „help“ = karta sama nestačila (nič nenašla, nepodarilo sa); vtedy ostane vidno aj natívne „Znova pripojiť priečinok klienta“.
    <div ref={card} className="lw-status warn grid gap-2" role="alert" data-lawoss-missing-folder={notice || failed ? "help" : ""}>
      <p>{t("lawoss.lite.folder_missing", locale, { name })}</p>
      {review ? (
        <div className="grid gap-2" data-lawoss-moved-folder-review>
          <p>{t("lawoss.lite.folder_missing_review", locale, { folder: review.folder, names: review.names.join(", ") })}</p>
          {review.nameOnly?.length ? <p data-lawoss-moved-name-only>{t("lawoss.lite.folder_missing_review_name", locale, { names: review.nameOnly.join(", ") })}</p> : null}
          {review.notFound.length ? <p>{t("lawoss.lite.folder_missing_review_missing", locale, { names: review.notFound.join(", ") })}</p> : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="lw-btn gold" disabled={busy} onClick={onConfirm}>{t("lawoss.lite.folder_missing_connect", locale)}</button>
            <button type="button" className="lw-btn" disabled={busy} onClick={onCancel}>{t("lawoss.lite.folder_missing_cancel", locale)}</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {onFind ? <button type="button" className="lw-btn gold" disabled={busy} onClick={onFind}>{t("lawoss.lite.folder_missing_find", locale)}</button> : null}
          {onRetry ? <button type="button" className="lw-btn" disabled={busy} onClick={onRetry}>{t("lawoss.lite.folder_missing_retry", locale)}</button> : null}
          <Link className={onFind ? "lw-btn" : "lw-btn gold"} to={ADD_FOLDER_PATH}>{t("lawoss.lite.folder_missing_choose", locale)}</Link>
          {alternatives.map(choice => (
            <button key={choice.id} type="button" className="lw-btn" disabled={busy} onClick={() => onSwitch(choice.id)}>{t("lawoss.lite.folder_missing_switch", locale, { name: choice.name })}</button>
          ))}
        </div>
      )}
      {notice ? <p>{notice}</p> : null}
      {failed ? <p>{t("lawoss.lite.folder_missing_switch_failed", locale)}</p> : null}
    </div>
  );
}

/** Veta k zlyhanému náhľadu: iný priečinok než prax, pôvodný sa medzitým našiel, inak všeobecná. */
export function movedFolderErrorText(error: unknown, locale: Language): string {
  if (error instanceof LegalworkServerError && error.code === "moved_folder_not_practice") return t("lawoss.lite.folder_missing_not_practice", locale);
  return t("lawoss.lite.folder_missing_find_failed", locale);
}

export function MissingFolder({ connection, missing, unavailable }: { connection: OkfConnection; missing: Workspace; unavailable?: ReadonlySet<string> }) {
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<MovedFolderPreview | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const alternatives = missingFolderAlternatives(connection.workspaces, missing, connection.activeWorkspaceId, unavailable).slice(0, MAX_ALTERNATIVES);
  const activate = (workspaces: Workspace[]) => async (target: Workspace) => {
    if (!connection.client) throw new Error("No server connection.");
    return activateLocalWorkspace({ ...connection, client: connection.client }, target, workspaces);
  };
  const onSwitch = async (id: string) => {
    const target = alternatives.find(workspace => workspace.id === id);
    if (!target || !connection.client) return;
    setBusy(true); setFailed(false);
    // Stránky načítajú spojenie a pamäť znova, už pre nový priečinok.
    const switched = await switchToWorkspace(activate(connection.workspaces), target);
    setFailed(!switched);
    setBusy(false);
  };
  const client = connection.client;
  // #494: kým je karta na obrazovke, priečinok sa overuje každých 5 s; keď je späť, klient sa obnoví sám.
  const queries = useQueryClient();
  const probe = client ? () => client.listWorkspaceDirectory(missing.id, "") : undefined;
  const latestProbe = useRef(probe); latestProbe.current = probe;
  // Revízia #500: po návrate priečinka sa overovanie zastaví a dopyty sa obnovia len raz.
  const stopWatch = useRef<() => void>(() => {});
  useEffect(() => {
    if (!client) return;
    const stop = watchFolderReturn(() => latestProbe.current, queries, { hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden" });
    stopWatch.current = stop;
    return stop;
  }, [client, missing.id, queries]);
  const onRetry = probe ? async () => {
    setBusy(true); setNotice(null);
    const back = await recoverFolder(probe, queries);
    if (back) stopWatch.current();
    else setNotice(t("lawoss.lite.folder_missing_still", locale));
    setBusy(false);
  } : undefined;
  const onFind = client ? async () => {
    setBusy(true); setFailed(false); setNotice(null);
    try {
      const picked = await client.pickWorkspaceFolder({ title: t("lawoss.lite.folder_missing_find_title", locale), defaultPath: missing.path, existingOnly: true });
      if (!picked.path) return;
      const found = await previewMovedFolder(client, missing.id, picked.path);
      // Nič na prepojenie: povie to a nič nemení (žiadne nové pridanie klientov ako pri „Vybrať iný priečinok“).
      if (!found.matches.length) setNotice(t("lawoss.lite.folder_missing_none", locale));
      else setPreview(found);
    } catch (error) {
      console.warn("LAWOSS: hľadanie presunutého priečinka", error);
      setNotice(movedFolderErrorText(error, locale));
    } finally { setBusy(false); }
  } : undefined;
  const onConfirm = async () => {
    if (!preview || !client) return;
    setBusy(true); setNotice(null);
    const outcome = await reconnectMovedFolder(client, preview);
    setPreview(null);
    if (outcome.failed.length) setNotice(t("lawoss.lite.folder_missing_connect_failed", locale, { names: outcome.failed.map(item => item.name).join(", ") }));
    const target = connection.workspaces.find(workspace => workspace.id === (outcome.reconnected.find(item => item.workspaceId === missing.id) ?? outcome.reconnected[0])?.workspaceId);
    if (target) {
      const workspaces = withReconnectedPaths(connection.workspaces, outcome.reconnected);
      window.dispatchEvent(new Event(PROJECT_FOLDER_RECONNECTED_EVENT));
      const switched = await switchToWorkspace(activate(workspaces), workspaces.find(workspace => workspace.id === target.id) ?? target);
      setFailed(!switched);
    }
    setBusy(false);
  };
  const review = preview ? { folder: lastSegment(preview.folderPath), names: preview.matches.map(item => item.name), notFound: preview.notFound.map(item => item.name), nameOnly: preview.matches.filter(item => item.evidence === "name").map(item => item.name) } : null;
  return <MissingFolderView locale={locale} name={nameOf(missing)} alternatives={alternatives.map(workspace => ({ id: workspace.id, name: nameOf(workspace) }))} busy={busy} failed={failed} onSwitch={(id) => void onSwitch(id)}
    onFind={onFind ? () => void onFind() : undefined} onRetry={onRetry ? () => void onRetry() : undefined} review={review} notice={notice} onConfirm={() => void onConfirm()} onCancel={() => setPreview(null)} />;
}
