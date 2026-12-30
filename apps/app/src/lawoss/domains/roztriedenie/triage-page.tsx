/** @jsxImportSource react */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, CheckCircle2, FolderTree, Inbox, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { normalizeDirectoryPath } from "@/app/utils";
import { LawossLayout } from "../../shell/layout";
import { activeWorkspace, useOkfConnection } from "../../okf/read-model";
import { startSessionWithCommand, type OkfConnection } from "../../okf/connection";
import { AI_SETTINGS_PATH, useMatterModel } from "../../lite/matter-model";
import { LITE_CLIENTS_PATH, NEW_CLIENT_PATH, organizeFolderLink } from "../../lite/links";
import { installMissingOnboardingSkills } from "../onboarding/install-pack";
import { ensureSkillAvailable, workspaceSkillEngine } from "../../okf/skill-availability";

const ROZTRIED_SPIS_SKILL = "roztried-spis";
import { plansPreview, statusAfterFailedApply, toggledLeave, undoableRun, triageApply, triagePlan, triageReplan, triageStatus, triageTargetRoot, triageUndo, type TriageClient, type TriageMoveView, type TriagePreview, type TriageRun, type TriageStatus, type TriageUndoResult } from "./api";
import { LocalModelPanel } from "./local-model-panel";
import { OFFICE_CONFIG_ENCODING_CODE } from "../../../../../../lawoss/okf/src/profile";
import { MAX_TRIAGE_MATTERS, TOO_MANY_MATTERS_CODE } from "../../../../../../lawoss/okf/src/triage/types";
import "../../lite/pages/okf-glass.css";
import "./triage.css";

type Text = (key: string, params?: Record<string, string | number>) => string;
/** Stabilná funkcia pre daný jazyk; nová funkcia pri každom vykreslení by znova spúšťala načítanie náhľadu. */
export const useTriageText = (locale: Language): Text => useMemo(() => (key, params) => t(`lawoss.triage.${key}`, locale, params), [locale]);
const reveal = (index: number): CSSProperties & Record<"--lw-i", number> => ({ "--lw-i": index });
const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** Kód chyby servera → veta pre advokáta. Surové hlášky (cesty, interné názvy) idú len do konzoly. */
export function friendlyError(error: unknown, text: Text): string {
  console.warn("LAWOSS triage:", error);
  if (error instanceof LegalworkServerError) {
    if (error.code === "not_trial_clone") return text("not_client_folder");
    if (error.code === "triage_too_large") return text("error_too_large");
    if (error.code === OFFICE_CONFIG_ENCODING_CODE) return text("error_office_config");
    if (error.code === TOO_MANY_MATTERS_CODE) return text("error_too_many_matters", { max: MAX_TRIAGE_MATTERS });
    if (error.code === "stale_preview" || (error.code === "triage_conflict" && /zmenil/.test(error.message))) return text("error_changed");
    // Word drží dokument: jadro zastaví pred zápisom (`triage_locked`), zámok uprostred behu príde ako surové EBUSY.
    if (error.code === "triage_locked" || error.code === "EBUSY") return text("error_locked");
    if (error.code === "triage_conflict" && error.message.includes(": ")) return text("error_undo", { paths: error.message.slice(error.message.indexOf(": ") + 2) });
  }
  return text("error_generic");
}

/** Klon z parametra stránky, inak aktívny skúšobný klon z onboardingu, inak aktívny klient (usporiadanie na mieste). */
function useTrialRoot(connection: OkfConnection | null): { root: string | null; loading: boolean } {
  const [params] = useSearchParams();
  const fromParams = params.get("klon");
  const [fromProfile, setFromProfile] = useState<string | null | undefined>(fromParams ? null : undefined);
  useEffect(() => {
    if (fromParams || !connection?.client) return;
    let alive = true;
    connection.client.onboardingStatus().then(
      (status) => { if (alive) setFromProfile(status.profile?.trial && status.profile.clientRoot ? status.profile.clientRoot : null); },
      () => { if (alive) setFromProfile(null); },
    );
    return () => { alive = false; };
  }, [connection, fromParams]);
  return { root: triageTargetRoot({ param: fromParams, trialRoot: fromProfile, activeRoot: activeWorkspace(connection)?.path }), loading: !fromParams && fromProfile === undefined };
}

export function TriagePage() {
  const locale = useLocale();
  const { connection } = useOkfConnection();
  const { root, loading } = useTrialRoot(connection);
  const text = useTriageText(locale);
  return (
    <LawossLayout>
      <div className="lw-triage" data-lawoss="triage">
        {!connection || loading ? <p className="lw-triage-quiet">{text("loading")}</p>
          : !root ? <TriageEmpty text={text} message={text("no_root")} create />
          : <TriageFlow key={root} root={root} connection={connection} locale={locale} />}
      </div>
    </LawossLayout>
  );
}

function TriageEmpty({ text, message, create = false, organizeRoot }: { text: Text; message: string; create?: boolean; organizeRoot?: string }) {
  return (
    <section className="lw-triage-panel lw-triage-empty" style={reveal(1)}>
      <FolderTree aria-hidden size={28} />
      <p>{message}</p>
      <div className="lw-triage-row">
        {create ? <Link className="lw-today-primary" to={NEW_CLIENT_PATH}>{text("create_trial")}</Link> : null}
        {organizeRoot ? <Link className="lw-btn gold" to={organizeFolderLink(organizeRoot)}>{text("organize_okf")}</Link> : null}
        <Link className="lw-triage-ghost" to={LITE_CLIENTS_PATH}>{text("back")}</Link>
      </div>
    </section>
  );
}

/** Súhrn vrátenia: koľko sa vrátilo a ktoré dokumenty ostali, lebo ich advokát medzitým zmenil (spec). */
export function TriageUndoSummary({ text, result }: { text: Text; result: TriageUndoResult }) {
  return (
    <div className="grid gap-1" role="status">
      <p>{text("undo_restored", { count: result.restored })}</p>
      {result.kept.length ? (
        <>
          <p>{text("undo_kept")}</p>
          <ul className="list-disc pl-5">{result.kept.map((path) => <li key={path}>{path}</li>)}</ul>
        </>
      ) : null}
    </div>
  );
}

type Phase = { kind: "idle" } | { kind: "busy"; label: string } | { kind: "applied"; runId: string; moved: number } | { kind: "undone"; result: TriageUndoResult };

/** Štítok a meno priečinka: skúšobný klon, alebo priečinok klienta pri usporiadaní na mieste (D1 9. 10.). */
export function TriageTopline({ text, root, inPlace }: { text: Text; root: string; inPlace: boolean }) {
  return <p className="lw-triage-topline"><span className="lw-triage-chip">{text(inPlace ? "folder_in_place" : "folder")}</span> {lastSegment(root)}</p>;
}

function TriageFlow({ root, connection, locale }: { root: string; connection: OkfConnection; locale: Language }) {
  const text = useTriageText(locale);
  const navigate = useNavigate();
  const client: TriageClient | null = connection.client;
  const [status, setStatus] = useState<TriageStatus | null>(null);
  const [preview, setPreview] = useState<TriagePreview | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [askUndo, setAskUndo] = useState<string | null>(null);
  const alive = useRef(true);
  // StrictMode efekt odpojí a znova pripojí; príznak sa musí pri pripojení obnoviť.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const run = useCallback(async <T,>(label: string, action: () => Promise<T>): Promise<T | undefined> => {
    setPhase({ kind: "busy", label }); setError(null);
    try { return await action(); }
    catch (failure) { if (alive.current) setError(friendlyError(failure, text)); return undefined; }
    finally { if (alive.current) setPhase((current) => current.kind === "busy" ? { kind: "idle" } : current); }
  }, [text]);

  // `leaveInPlace`: odškrtnuté priečinky prenesie návrat k pravidlám; zapnutie modelu prevezme jeho verdikty o priečinkoch (MČ 15. 12. 2026).
  const load = useCallback(async (useModel = false, leaveInPlace?: readonly string[]) => {
    if (!client) return;
    const next = await run(text("loading"), async () => {
      const state = await triageStatus(client, root);
      if (alive.current) setStatus(state);
      return state.trial && plansPreview(state) ? triagePlan(client, root, useModel, leaveInPlace) : null;
    });
    if (alive.current && next !== undefined) setPreview(next);
  }, [client, root, run, text]);
  useEffect(() => { void load(); }, [load]);

  const lastApplied: TriageRun | undefined = undoableRun(status);
  const busy = phase.kind === "busy";

  async function toggleKeep(id: string, keep: boolean) {
    if (!client || !preview) return;
    const ids = new Set(preview.keepInInbox);
    if (keep) ids.add(id); else ids.delete(id);
    const next = await run(text("updating"), () => triageReplan(client, preview.id, [...ids]));
    if (next && alive.current) setPreview(next);
  }
  async function toggleLeave(key: string, leave: boolean) {
    if (!client || !preview) return;
    const next = await run(text("updating"), () => triageReplan(client, preview.id, preview.keepInInbox, toggledLeave(preview, key, leave)));
    if (next && alive.current) setPreview(next);
  }
  async function confirm() {
    if (!client || !preview) return;
    const result = await run(text("applying"), () => triageApply(client, preview));
    if (!alive.current) return;
    if (result) { setPhase({ kind: "applied", runId: result.runId, moved: result.moved }); setPreview(null); setStatus(await triageStatus(client, root).catch(() => status)); return; }
    // Zápis zlyhal: pri prerušenom behu na mieste zmizne náhľad a „Vrátiť“ sa ukáže hneď, nie až po obnovení stránky.
    const next = await statusAfterFailedApply(client, root);
    if (next && alive.current) { setStatus(next.status); if (!next.keepPreview) setPreview(null); }
  }
  async function undo(runId: string) {
    if (!client) return;
    setAskUndo(null);
    const result = await run(text("undoing"), () => triageUndo(client, root, runId));
    if (result && alive.current) { setPhase({ kind: "undone", result }); await load(); setPhase({ kind: "undone", result }); }
  }

  if (status && !status.trial) {
    // Po vrátení na mieste súhlas zanikne: súhrn ostane viditeľný a ďalšie usporiadanie ide cez nové potvrdenie.
    if (phase.kind === "undone") return (
      <>
        <section className="lw-triage-panel lw-triage-done" style={reveal(0)} role="status"><CheckCircle2 aria-hidden size={22} /><TriageUndoSummary text={text} result={phase.result} /></section>
        <TriageEmpty text={text} message={text("in_place_again")} organizeRoot={root} />
      </>
    );
    return <TriageEmpty text={text} message={text("not_reorganizable")} organizeRoot={root} />;
  }
  const inPlace = status?.trial === true && status.mode === "in_place";
  return (
    <>
      <header className="lw-triage-hero" style={reveal(0)}>
        <TriageTopline text={text} root={root} inPlace={inPlace} />
        <h1 className="lw-h1">{text(inPlace ? "in_place_title" : "title")}</h1>
        {inPlace ? null : <p className="lw-triage-lead">{text("lead")}</p>}
      </header>

      {error ? <div className="lw-status warn lw-triage-alert" role="alert"><TriangleAlert aria-hidden size={18} /><span>{error}</span><button type="button" className="lw-triage-ghost" onClick={() => void load()}>{text("refresh")}</button></div> : null}

      {phase.kind === "applied" || phase.kind === "undone" ? (
        <section className="lw-triage-panel lw-triage-done" style={reveal(1)} role="status">
          <CheckCircle2 aria-hidden size={22} />
          {phase.kind === "applied" ? <p>{text("done", { count: phase.moved })}</p> : inPlace ? <TriageUndoSummary text={text} result={phase.result} /> : <p>{text("undone")}</p>}
          {phase.kind === "applied" ? <Link className="lw-triage-ghost" to={LITE_CLIENTS_PATH}>{text("open_clients")}</Link> : null}
          {phase.kind === "applied" ? <button type="button" className="lw-triage-ghost" onClick={() => setAskUndo(phase.runId)}><RotateCcw aria-hidden size={15} /> {text("undo")}</button> : null}
        </section>
      ) : null}
      {phase.kind !== "applied" && lastApplied ? (
        <section className="lw-triage-panel lw-triage-last" style={reveal(1)}>
          <span>{text("last_run", { date: new Date(lastApplied.createdAt).toLocaleString(locale) })}</span>
          <button type="button" className="lw-triage-ghost" disabled={busy} onClick={() => setAskUndo(lastApplied.runId)}><RotateCcw aria-hidden size={15} /> {text("undo")}</button>
        </section>
      ) : null}
      {status?.trial && !plansPreview(status) && phase.kind !== "applied" ? (
        <section className="lw-triage-panel lw-triage-empty" style={reveal(2)}>
          <p>{text("in_place_used")}</p>
          <div className="lw-triage-row"><Link className="lw-btn gold" to={organizeFolderLink(root)}>{text("organize_okf")}</Link></div>
        </section>
      ) : null}
      {askUndo ? (
        <section className="lw-triage-panel lw-triage-ask" role="alertdialog" aria-label={text("undo")}>
          <p>{text(inPlace ? "undo_question_in_place" : "undo_question")}</p>
          <div className="lw-triage-row">
            <button type="button" className="lw-today-primary" disabled={busy} onClick={() => void undo(askUndo)}>{text("undo_yes")}</button>
            <button type="button" className="lw-triage-ghost" onClick={() => setAskUndo(null)}>{text("cancel")}</button>
          </div>
        </section>
      ) : null}

      {busy ? <p className="lw-triage-quiet" aria-live="polite">{phase.label}</p> : null}
      {phase.kind !== "applied" && !askUndo && preview ? <TriagePreviewView preview={preview} text={text} busy={busy} inPlace={inPlace} onKeep={toggleKeep} onLeave={toggleLeave} onConfirm={confirm} onModel={(useModel) => void load(useModel, useModel ? undefined : preview.leaveInPlace)}
        model={<>
          {client ? <LocalModelPanel client={client} root={root} preview={preview} busy={busy} text={text} onReady={() => void load(true)} onError={(failure) => setError(friendlyError(failure, text))} /> : null}
          <ModelPanel root={root} connection={connection} locale={locale} preview={preview} busy={busy} inPlace={inPlace} onOpen={(path) => navigate(path)} onError={(message) => setError(message)} />
        </>} /> : null}
    </>
  );
}

/**
 * Spustí návrh prípadov modelom: doinštaluje skill, otvorí rozhovor v priečinku klienta a rovno pošle /roztried-spis
 * (MČ 16. 12. 2026: kliknutie má návrh spustiť, nie predvyplniť správu). Volá sa až po súhlase advokáta s odoslaním obsahu.
 * Vráti trasu rozhovoru; chybu ako vetu pre advokáta hodí výnimkou.
 */
export async function startModelProposal(connection: OkfConnection, root: string, locale: Language, mode: "clone" | "in_place" | "read", model?: { providerID: string; modelID: string } | null): Promise<string> {
  const text = (key: string, params?: Record<string, string | number>) => t(`lawoss.triage.${key}`, locale, params);
  const workspace = connection.workspaces.find((item) => normalizeDirectoryPath(item.path) === normalizeDirectoryPath(root));
  if (!workspace || !connection.client) throw new Error(text("model_no_workspace"));
  await installMissingOnboardingSkills(connection.client, workspace.id, locale);
  // Engine musí skill vidieť skôr, než príde príkaz; inak skončí „Command not found“.
  const engine = workspaceSkillEngine(connection, workspace);
  const availability = engine ? await ensureSkillAvailable(engine, ROZTRIED_SPIS_SKILL).catch(() => "missing" as const) : "missing";
  // Engine skill nevidí (zdedený z kancelárie, alebo beží iná úloha a obnova by ju prerušila): úloha ide ako
  // obyčajná správa a model si skill načíta sám, ak ho má (skúška 16. 12. 2026: „Asistent triedenia ešte nie je pripravený“).
  const command = availability === "ready" || availability === "reloaded" ? ROZTRIED_SPIS_SKILL : null;
  const key = mode === "in_place" ? "model_prompt_in_place" : mode === "clone" ? "model_prompt" : "model_prompt_cases";
  const prompt = text(key, { client: lastSegment(root) }).replace(/^\/roztried-spis\s+/u, "");
  return startSessionWithCommand(connection, workspace, command, command ? prompt : `${text("model_skill_hint")} ${prompt}`, model);
}

/** Spresnenie modelom: jasná informácia o odoslaní obsahu, súhlas, potom rozhovor so skillom /roztried-spis. */
function ModelPanel({ root, connection, locale, preview, busy, inPlace, onOpen, onError }: { root: string; connection: OkfConnection; locale: Language; preview: TriagePreview; busy: boolean; inPlace: boolean; onOpen: (path: string) => void; onError: (message: string) => void }) {
  const text = useTriageText(locale);
  const { gap, model } = useMatterModel(connection);
  const [consent, setConsent] = useState(false);
  const [opening, setOpening] = useState(false);
  async function open() {
    setOpening(true);
    try { onOpen(await startModelProposal(connection, root, locale, inPlace ? "in_place" : "clone", model)); }
    catch (failure) { onError(failure instanceof Error && !(failure instanceof LegalworkServerError) ? failure.message : friendlyError(failure, text)); }
    finally { setOpening(false); }
  }
  return (
    <section className="lw-triage-panel lw-triage-model" style={reveal(2)}>
      <header><Sparkles aria-hidden size={18} /><h2>{text("model_title")}</h2></header>
      <p className="lw-triage-muted">{text("model_lead")}</p>
      {preview.proposal?.state === "stale" ? <p className="lw-triage-note">{text("model_stale")}</p> : null}
      {preview.proposal?.state === "invalid" ? <p className="lw-triage-note">{text("model_invalid")}</p> : null}
      {gap ? (
        <p className="lw-triage-note">{text("model_missing")} <Link to={AI_SETTINGS_PATH}>{text("model_connect")}</Link></p>
      ) : (
        <>
          <p className="lw-triage-privacy" role="note"><TriangleAlert aria-hidden size={16} /> {text(inPlace ? "model_privacy_in_place" : "model_privacy")}</p>
          <label className="lw-triage-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} /> {text("model_consent")}</label>
          <button type="button" className="lw-triage-ghost" disabled={!consent || opening || busy} onClick={() => void open()}>{text("model_open")} <ArrowRight aria-hidden size={15} /></button>
        </>
      )}
    </section>
  );
}

const ROLE_KEYS = ["inbox", "client_documents", "research", "drafts", "outputs", "correspondence", "important_mail"] as const;
/** Pôvod veci v náhľade; `folder` je existujúci priečinok veci, ktorý dostane len kartu. */
const MATTER_SOURCE_KEYS = { rules: "matter_from_rules", model: "matter_from_model", folder: "matter_from_folder" } as const;
const RULE_KEYS = new Set(["email_file", "data_box", "power_of_attorney", "court_decision", "demand_letter", "draft_marker", "filing_final", "filing_draft", "contract", "invoice", "registry_extract", "research", "final_output", "folder_hint", "unknown"]);

function reasonOf(move: TriageMoveView, text: Text): string {
  if (move.source === "user") return text("reason_user");
  if (move.leftFolder) return text("reason_left_folder", { name: move.leftFolder });
  if (move.source === "fallback") return text("reason_fallback");
  if (move.source === "model") return move.reason || text("source_model");
  return move.rule && RULE_KEYS.has(move.rule) ? text(`reason_${move.rule}`, { matched: move.matched ?? "" }) : "";
}

/** `badge`: nový prípad (pravidlá, model), existujúci priečinok advokáta, alebo nič (priečinky klienta). */
type MoveGroup = { key: string; title: string; badge?: "new_matter_badge" | "existing_folder_badge"; moves: TriageMoveView[] };
/**
 * Riadky zoskupené podľa cieľového prípadu (test 19. 10. 2026): najprv hlavný priečinok klienta, potom prípady
 * podľa názvu. V skupine najprv zaradené podľa roly, nakoniec to, čo čaká na zatriedenie.
 */
export function groupMoves(moves: readonly TriageMoveView[], matters: ReadonlyMap<string, TriagePreview["matters"][number]>): MoveGroup[] {
  const order = (move: TriageMoveView) => move.role === "inbox" ? ROLE_KEYS.length : ROLE_KEYS.indexOf(move.role);
  const byKey = new Map<string, MoveGroup>();
  for (const move of moves) {
    const key = move.matter ?? "";
    const matter = move.matter ? matters.get(move.matter) : undefined;
    // Existujúci prípad mimo náhľadu nesie meno svojho priečinka (`<prípad>/<rola>/dokument`).
    const badge = !matter ? undefined : matter.source === "folder" ? "existing_folder_badge" as const : "new_matter_badge" as const;
    const group = byKey.get(key) ?? { key, title: matter?.title ?? (move.matter ? lastSegment(folderOf(folderOf(move.to))) : ""), badge, moves: [] };
    group.moves.push(move);
    byKey.set(key, group);
  }
  for (const group of byKey.values()) group.moves.sort((a, b) => order(a) - order(b) || a.from.localeCompare(b.from));
  return [...byKey.values()].sort((a, b) => Number(a.key !== "") - Number(b.key !== "") || a.title.localeCompare(b.title));
}

export type TriageStep = "matters" | "layout";

/**
 * Prvý krok má zmysel, keď je o čom rozhodnúť (navrhnutý alebo odškrtnutý prípad), alebo keď je tu panel modelu, ktorý
 * prípady navrhne z obsahu (test 16. 12. 2026: bez prípadov z pravidiel sa náhľad otvoril v kroku priečinkov a model
 * nebolo kde spustiť). Bez modelu (vložené usporiadanie v onboardingu) sa začína priečinkami.
 */
export const firstTriageStep = (preview: Pick<TriagePreview, "matters">, withModel = false): TriageStep => preview.matters.length || withModel ? "matters" : "layout";

/** Rozloženie po priečinkoch najvyššej úrovne: „Spisy/2026-10 Spor“ → „Spisy“. Súbory v koreni sú pod prázdnym kľúčom. */
export function groupLayout(layout: readonly { path: string; kind: "file" | "directory" }[]): { top: string; folders: string[]; files: string[] }[] {
  const groups = new Map<string, { top: string; folders: string[]; files: string[] }>();
  for (const item of layout) {
    const parts = item.path.split("/");
    const top = parts.length > 1 || item.kind === "directory" ? parts[0]! : "";
    const group = groups.get(top) ?? { top, folders: [], files: [] };
    groups.set(top, group);
    const rest = top ? parts.slice(1).join("/") : item.path;
    if (!rest) continue;
    (item.kind === "directory" ? group.folders : group.files).push(rest);
  }
  return [...groups.values()].sort((a, b) => (a.top === "" ? -1 : b.top === "" ? 1 : a.top.localeCompare(b.top)));
}

/**
 * Náhľad usporiadania v dvoch krokoch (MČ 15. 12. 2026): najprv prípady (čo appka alebo model navrhuje ako prípad,
 * advokát odškrtne), potom rozloženie priečinkov, súborov OKF a presunov a až potom zápis.
 * `inPlace`: priečinok klienta na mieste (nie skúšobný klon), texty potom o klone nehovoria. Model sa ponúka aj tu
 *  (MČ 16. 12. 2026, mení spec #92): obsah dostane až po súhlase v jeho paneli, presúva stále len appka po potvrdení.
 * `initialStep`: krok pri prvom zobrazení (testy, návrat do náhľadu); inak podľa `firstTriageStep`.
 */
export function TriagePreviewView({ preview, text, busy, inPlace = false, onKeep, onLeave, onConfirm, onModel, model, initialStep }: { preview: TriagePreview; text: Text; busy: boolean; inPlace?: boolean; onKeep: (id: string, keep: boolean) => void; onLeave?: (key: string, leave: boolean) => void; onConfirm: () => void; onModel: (useModel: boolean) => void; model?: ReactNode; initialStep?: TriageStep }) {
  const [step, setStep] = useState<TriageStep>(initialStep ?? firstTriageStep(preview, Boolean(model)));
  const matters = new Map(preview.matters.map((matter) => [matter.key, matter]));
  const inbox = preview.moves.filter((move) => move.role === "inbox").length;
  const keep = new Set(preview.keepInInbox);
  const groups = groupMoves(preview.moves, matters);
  // Odškrtnutý existujúci priečinok ostane nedotknutý a medzi nové prípady sa nepočíta.
  const proposed = preview.matters.filter((matter) => !matter.left).length;
  const created = preview.matters.filter((matter) => !matter.left && matter.source !== "folder").length;
  // Nad limit sa zápis odmietne; advokát to vidí vopred a vie, že má odškrtnúť niektoré priečinky.
  const tooMany = proposed > MAX_TRIAGE_MATTERS;
  if (preview.documents === 0) return <p className="lw-triage-quiet">{text(inPlace ? "nothing_in_place" : "nothing")}</p>;
  const twoSteps = preview.matters.length > 0 || Boolean(model);
  const layout = groupLayout(preview.layout ?? []);
  const hiddenLayout = Math.max(0, (preview.layoutTotal ?? 0) - (preview.layout?.length ?? 0));
  return (
    <>
      <dl className="lw-triage-stats" style={reveal(1)}>
        <div><dd>{preview.documents}</dd><dt>{text("stat_documents")}</dt></div>
        <div><dd>{preview.moves.length - inbox}</dd><dt>{text("stat_sorted")}</dt></div>
        <div data-tone={inbox ? "calm" : undefined}><dd>{inbox}</dd><dt>{text("stat_inbox")}</dt></div>
        <div data-tone={proposed ? "gold" : undefined}><dd>{proposed}</dd><dt>{text("stat_matters")}<small>{text("stat_matters_new", { count: created })}</small></dt></div>
      </dl>

      {twoSteps ? (
        <ol className="lw-triage-steps" aria-label={text("steps_label")} style={reveal(2)} data-lawoss-triage-step={step}>
          <li aria-current={step === "matters" ? "step" : undefined}><span>1</span>{text("step_matters")}</li>
          <li aria-current={step === "layout" ? "step" : undefined}><span>2</span>{text("step_layout")}</li>
        </ol>
      ) : null}

      {step === "matters" ? (
        <>
          {model}
          {preview.proposal?.state === "ready" || preview.classification.used ? (
            <div className="lw-triage-switch" role="group" style={reveal(2)}>
              <span>{preview.classification.used ? text("model_used") : text("model_ready")}</span>
              <button type="button" className="lw-triage-ghost" disabled={busy} aria-pressed={!preview.classification.used} onClick={() => onModel(false)}>{text("model_rules_only")}</button>
              <button type="button" className="lw-triage-ghost" disabled={busy} aria-pressed={preview.classification.used} onClick={() => onModel(true)}>{text("model_use")}</button>
            </div>
          ) : null}

          {tooMany ? <div className="lw-status warn lw-triage-alert" role="alert"><TriangleAlert aria-hidden size={18} /><span>{text("error_too_many_matters", { max: MAX_TRIAGE_MATTERS })}</span></div> : null}
          <section className="lw-triage-matters" style={reveal(3)}>
            <h2>{text("matters_title")}</h2>
            <p className="lw-triage-muted">{text(preview.matters.length ? "matters_lead" : "matters_none")}</p>
            <ul>
              {preview.matters.map((matter) => (
                <li key={matter.key} className="lw-triage-panel lw-triage-matter" data-left={matter.left || undefined}>
                  <strong>{matter.title}</strong>
                  <small>{[matter.caseNumber ? text("matter_case", { case: matter.caseNumber }) : "", matter.counterparty ? text("matter_counterparty", { name: matter.counterparty }) : "", text("matter_documents", { count: matter.documents })].filter(Boolean).join(" · ")}</small>
                  <small className="lw-triage-muted">{matter.left ? text("matter_left") : `${text(MATTER_SOURCE_KEYS[matter.source])}${matter.dateSource === "today" ? ` · ${text("matter_date_today")}` : ""}`}</small>
                  {matter.reason ? <small className="lw-triage-matter-reason" data-lawoss-triage-reason=""><Sparkles aria-hidden size={12} /> {matter.reason}</small> : null}
                  {/* Existujúci priečinok advokáta je len návrh: odškrtnutý ostane presne tak, ako je (rozhodnutie 19. 10. 2026). */}
                  {matter.source === "folder" && onLeave ? (
                    <label className="lw-triage-leave">
                      <input type="checkbox" aria-label={`${text("matter_keep_folder")}: ${matter.title}`} checked={!matter.left} disabled={busy} onChange={(event) => onLeave(matter.key, !event.target.checked)} />
                      {text("matter_keep_folder")}
                    </label>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>

          <footer className="lw-triage-bar" style={reveal(4)}>
            <p>{text("matters_next_note", { count: proposed })}</p>
            <button type="button" className="lw-today-primary" disabled={busy || tooMany} onClick={() => setStep("layout")} data-lawoss-triage-next="">{text("step_next")} <ArrowRight aria-hidden size={15} /></button>
          </footer>
        </>
      ) : (
        <>
          {layout.length ? (
            <section className="lw-triage-panel lw-triage-layout" style={reveal(3)} data-lawoss-triage-layout="">
              <header><FolderTree aria-hidden size={18} /><h2>{text("layout_title")}</h2></header>
              <p className="lw-triage-muted">{text("layout_lead")}</p>
              <ul>
                {layout.map((group) => (
                  <li key={group.top || "."}>
                    <strong>{group.top || text("root_folder")}</strong>
                    {group.folders.length ? <small>{text("layout_folders", { count: group.folders.length })}: {group.folders.map(lastSegment).filter((name, index, all) => all.indexOf(name) === index).join(", ")}</small> : null}
                    {group.files.length ? <small>{text("layout_files", { count: group.files.length })}: {group.files.map(lastSegment).filter((name, index, all) => all.indexOf(name) === index).join(", ")}</small> : null}
                  </li>
                ))}
              </ul>
              {hiddenLayout ? <p className="lw-triage-muted">{text("layout_more", { count: hiddenLayout })}</p> : null}
            </section>
          ) : null}

          <section className="lw-triage-panel lw-triage-table-wrap" style={reveal(4)}>
            <table className="lw-triage-table">
              <thead><tr><th>{text("col_document")}</th><th>{text("col_from")}</th><th>{text("col_to")}</th><th>{text("col_reason")}</th><th>{text("col_confidence")}</th><th>{text("col_keep")}</th></tr></thead>
              <tbody>
                {groups.map((group) => (
                  <Fragment key={group.key}>
                    <tr className="lw-triage-group" data-lawoss-triage-group={group.key}>
                      <th colSpan={6} scope="colgroup">
                        <span>{group.title || text("root_folder")}</span>
                        {group.badge ? <em className="lw-triage-matter-chip">{text(group.badge)}</em> : null}
                      </th>
                    </tr>
                    {group.moves.map((move) => {
                      const from = folderOf(move.from);
                      const to = folderOf(move.to);
                      return (
                        <tr key={move.id} data-role={move.role}>
                          <td className="lw-triage-name" title={move.from}>{lastSegment(move.from)}</td>
                          <td className={from ? "lw-triage-from" : "lw-triage-from-root"} title={from || undefined}>{from ? lastSegment(from) : text("root_folder")}</td>
                          <td>
                            <span className="lw-triage-role">{move.role === "inbox" ? <Inbox aria-hidden size={13} /> : null}{text(`role_${move.role}`)}</span>
                            <small className="lw-triage-target" title={to}>{lastSegment(to)}{move.renamed ? ` · ${text("renamed")}` : ""}</small>
                          </td>
                          <td className="lw-triage-reason">{reasonOf(move, text)}{move.truncated ? <small> · {text("truncated")}</small> : null}</td>
                          <td><span className="lw-triage-confidence" data-level={move.confidence}>{text(`confidence_${move.confidence}`)}</span></td>
                          <td className="lw-triage-keep"><input type="checkbox" aria-label={`${text("col_keep")}: ${lastSegment(move.from)}`} checked={keep.has(move.id)} disabled={busy || (move.role === "inbox" && !keep.has(move.id) && !move.matter)} onChange={(event) => onKeep(move.id, event.target.checked)} /></td>
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </section>

          {preview.stays.length ? (
            <section className="lw-triage-stays" style={reveal(5)}>
              <h2>{text("stays_title")}</h2>
              <ul>{preview.stays.map((stay) => <li key={stay.id}><span>{stay.path}</span> <small>{text(`stay_${stay.why}`)}</small></li>)}</ul>
            </section>
          ) : null}

          <footer className="lw-triage-bar" style={reveal(6)}>
            {twoSteps ? <button type="button" className="lw-triage-ghost" disabled={busy} onClick={() => setStep("matters")} data-lawoss-triage-back="">{text("step_back")}</button> : null}
            <p>{inPlace ? text("confirm_note_in_place") : text("confirm_note", { count: preview.moves.length })}</p>
            <button type="button" className="lw-today-primary" disabled={busy || tooMany || preview.moves.length === 0} onClick={onConfirm}>{text("confirm")}</button>
          </footer>
        </>
      )}
    </>
  );
}
