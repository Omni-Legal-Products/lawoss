/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { Laptop } from "lucide-react";
import { triageLocalCancel, triageLocalModels, triageLocalStart, triageLocalStatus, type LocalModel, type LocalTriageJob, type TriageClient, type TriagePreview } from "./api";

type Text = (key: string, params?: Record<string, string | number>) => string;
const POLL_MS = 2_000;
const gigabytes = (size: number) => Math.max(1, Math.round(size / 1e9));

/**
 * Prototyp: zaradenie modelom v Ollame na tomto počítači. Panel sa ukáže, len keď Ollama beží a má stiahnutý model.
 * Hotový návrh ide do rovnakého náhľadu ako návrh cez rozhovor; presun potvrdzuje advokát.
 */
export function LocalModelPanel({ client, root, preview, busy, text, onReady, onError }: { client: TriageClient; root: string; preview: TriagePreview; busy: boolean; text: Text; onReady: () => void; onError: (error: unknown) => void }) {
  const [models, setModels] = useState<LocalModel[]>([]);
  const [model, setModel] = useState("");
  const [job, setJob] = useState<LocalTriageJob | null>(null);
  const [pending, setPending] = useState(false);
  const ready = useRef(onReady);
  ready.current = onReady;
  useEffect(() => {
    let alive = true;
    triageLocalModels(client, root).then((found) => {
      if (!alive) return;
      setModels(found.models); setModel((current) => current || (found.models[0]?.name ?? "")); setJob(found.job);
    }, () => {});
    return () => { alive = false; };
  }, [client, root]);
  const running = job?.state === "running";
  useEffect(() => {
    if (!running) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const next = await triageLocalStatus(client, root).catch(() => null);
      if (!alive) return;
      if (next) setJob(next.job);
      if (next?.job?.state === "done") ready.current();
      else if (!next || next.job?.state === "running") timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [running, client, root]);
  async function act(action: () => Promise<{ job: LocalTriageJob | null }>) {
    setPending(true);
    try { setJob((await action()).job); } catch (error) { onError(error); } finally { setPending(false); }
  }
  if (!models.length && !job) return null;
  return <LocalModelView models={models} model={model} job={job} documents={preview.documents} busy={busy || pending} text={text} onModel={setModel}
    onStart={() => void act(() => triageLocalStart(client, root, model, preview.leaveInPlace ?? []))} onCancel={() => void act(() => triageLocalCancel(client, root))} />;
}

export function LocalModelView({ models, model, job, documents, busy, text, onModel, onStart, onCancel }: { models: readonly LocalModel[]; model: string; job: LocalTriageJob | null; documents: number; busy: boolean; text: Text; onModel: (name: string) => void; onStart: () => void; onCancel: () => void }) {
  return (
    <section className="lw-triage-panel lw-triage-model lw-triage-local" data-lawoss-triage-local={job?.state ?? "idle"}>
      <header><Laptop aria-hidden size={18} /><h2>{text("local_title")}</h2><span className="lw-triage-chip">{text("local_badge")}</span></header>
      <p className="lw-triage-muted">{text("local_lead")}</p>
      {job?.state === "running" ? (
        <div className="lw-triage-local-row">
          <progress max={Math.max(1, job.total)} value={job.done} aria-label={text("local_title")} />
          <span role="status">{text("local_progress", { done: job.done, total: job.total })}</span>
          <button type="button" className="lw-triage-ghost" disabled={busy} onClick={onCancel}>{text("cancel")}</button>
        </div>
      ) : (
        <>
          {job?.state === "done" ? <p role="status">{text("local_done", { classified: job.classified, total: documents })}</p> : null}
          {job?.state === "cancelled" ? <p className="lw-triage-note" role="status">{text("local_cancelled")}</p> : null}
          {job?.state === "failed" ? <p className="lw-triage-note" role="alert">{text("local_failed")}</p> : null}
          {models.length ? (
            <div className="lw-triage-local-row">
              <label>{text("local_model")} <select value={model} disabled={busy} onChange={(event) => onModel(event.target.value)}>
                {models.map(({ name, size }) => <option key={name} value={name}>{name} ({gigabytes(size)} GB)</option>)}
              </select></label>
              <button type="button" className="lw-triage-ghost" disabled={busy || !model} onClick={onStart}>{text("local_start")}</button>
              <small className="lw-triage-muted">{text("local_time")}</small>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
