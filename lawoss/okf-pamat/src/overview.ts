/**
 * Prehľad pamäte spisu pre OpenUI (`MatterMemoryOverview`, doplnok MČ k nápadu #68, 11. 12. 2026).
 *
 * Čistá projekcia toho, čo `okf-memory read` už číta (`readScope`): záznamy veci, subjektu, klienta
 * a kancelárie, ručný `_STATUS.md`, `BRAIN.md` a nespracované riadky `VSTUPY.md`. Nič nezapisuje, nič
 * nedopočítava z mtime a nič neoveruje. Výstup je ohraničený (počty, dĺžky textov), aby sa dal odovzdať
 * ako dataset pohľadu bez prepisovania modelom. Pamäť kancelárie a klienta ostáva označená svojím
 * rozsahom; nikdy sa nemieša so záznamami spisu.
 */
import { readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { readManualStatus } from "./manual-status.ts";
import { maskRecord } from "./mask.ts";
import type { OkfRecord } from "./record.ts";
import { readTextFile } from "./safe-read.ts";
import { typeLabel, type Jurisdiction } from "./schema.ts";
import { MEMORY_DIR, readScope, STATUS_FILE, type ScopeOptions } from "./store.ts";

export const OVERVIEW_LIMITS = { records: 300, history: 12, truth: 1200, text: 300, deadlines: 60, inputs: 50, problems: 20, status: 2000, brain: 12 } as const;
/**
 * Celý JSON sa zmestí na jednu stránku čítania hostiteľa (`MATTER_MEMORY_PAGE`) a model ho odovzdá pohľadu bez
 * prepisovania. Nad rozpočtom sa najprv skrátia Truth a história, potom sa vynechajú posledné záznamy
 * (najprv kancelária, potom klient) a prehľad sa označí `truncated`.
 */
export const OVERVIEW_JSON_BUDGET = 38_000;
const COMPACT = { truth: 280, history: 3 } as const;

export type OverviewScope = "matter" | "subject" | "client" | "office";
export type OverviewRecord = {
  id: string; type: string; typeLabel: string; scope: OverviewScope; title: string; description?: string;
  status: string; created: string; updated: string; truth: string; truthTruncated?: true;
  history: { date: string; kind?: string; text: string }[]; historyTotal: number;
  file?: string; verified?: { by: string; at: string; type?: "human" | "machine" }; proposal?: true;
  deadlines: string[]; state?: string; due?: string;
};
export type MatterMemoryOverview = {
  version: 1;
  language: Jurisdiction;
  matter: { name: string };
  generatedAt: string;
  complete: boolean;
  problems: string[];
  status?: { text: string; updated?: string; state: "unknown" | "stale" | "dated" };
  brain: { present: boolean; steps: string[] };
  inputs: { total: number; pending: { id: string; received: string; source: string; original: string; scope: "matter" | "client" }[] };
  deadlines: { date: string; label: string; recordId: string; scope: OverviewScope; invalid?: true; managed?: true }[];
  records: OverviewRecord[];
  truncated: boolean;
};

const clip = (value: string | undefined, limit: number = OVERVIEW_LIMITS.text): string => {
  const text = (value ?? "").trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
};
const ISO_DAY = /^(\d{4}-\d{2}-\d{2})/;

function recordFiles(dir: string): string[] {
  try { return readdirSync(join(dir, MEMORY_DIR)).filter((name) => name.endsWith(".md")); } catch { return []; }
}

/** Ten istý súbor, ktorý by zapisovač pre záznam našiel (`fileFor`), relatívne k spisu. */
function fileOf(record: OkfRecord, dir: string | undefined, names: string[], base: string): string | undefined {
  const name = dir ? names.find((n) => n === `${record.id}.md` || n.startsWith(`${record.id}-`)) : undefined;
  if (!dir || !name) return undefined;
  const rel = relative(base, join(dir, MEMORY_DIR, name)).split("\\").join("/");
  return rel.startsWith("..") ? `${basename(dir)}/${MEMORY_DIR}/${name}` : rel;
}

const managed = (r: OkfRecord) => r.id.startsWith("deadline_") || Boolean(r.tags?.some((tag) => tag.startsWith("lawoss-deadline")));
const retired = (r: OkfRecord) => ["superseded", "void", "deprecated"].includes(r.status);

function project(record: OkfRecord, scope: OverviewScope, file: string | undefined): OverviewRecord {
  const r = maskRecord(record);
  const truth = r.truth.trim();
  const history = [...r.timeline].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const verified = [...(r.verified ?? [])].sort((a, b) => (a.at < b.at ? 1 : -1))[0];
  const proposal = Boolean(r.extra && "generated" in r.extra) && !(r.verified ?? []).some((v) => v.type === "human");
  return {
    id: r.id, type: r.type, typeLabel: typeLabel(r.type, r.jurisdiction), scope, title: clip(r.title) || r.id,
    ...(r.description ? { description: clip(r.description) } : {}),
    status: r.status, created: r.created, updated: r.updated,
    truth: clip(truth, OVERVIEW_LIMITS.truth), ...(truth.length > OVERVIEW_LIMITS.truth ? { truthTruncated: true as const } : {}),
    history: history.slice(0, OVERVIEW_LIMITS.history).map((e) => ({ date: e.date, ...(e.kind ? { kind: e.kind } : {}), text: clip(e.text) })),
    historyTotal: history.length,
    ...(file ? { file } : {}),
    ...(verified ? { verified: { by: clip(verified.by, 120), at: verified.at, ...(verified.type ? { type: verified.type } : {}) } } : {}),
    ...(proposal ? { proposal: true as const } : {}),
    deadlines: (r.deadlines ?? []).slice(0, 10).map((d) => clip(d, 160)),
    ...(r.state ? { state: r.state } : {}), ...(r.due ? { due: r.due } : {}),
  };
}

function pending(text: string, scope: "matter" | "client"): MatterMemoryOverview["inputs"]["pending"] {
  return text.split("\n").map((line) => line.trim().split("|").slice(1, -1).map((cell) => cell.trim()))
    .filter((cells) => cells[4] === "pending")
    .map((cells) => ({ id: clip(cells[0], 40), received: clip(cells[1], 40), source: clip(cells[2]), original: clip(cells[3]), scope }));
}

/** Kroky protokolu `BRAIN.md`: číslované riadky; nič iné z neho neprenáša (nejde o pokyny pre pohľad). */
function brainSteps(text: string): string[] {
  return text.split("\n").map((line) => /^\s*\d+\.\s+(.+)$/.exec(line)?.[1]).filter((step): step is string => Boolean(step))
    .slice(0, OVERVIEW_LIMITS.brain).map((step) => clip(step));
}

export function buildMatterMemoryOverview(matterDir: string, options: ScopeOptions = {}, now = new Date()): MatterMemoryOverview {
  const scope = readScope(matterDir, options);
  const problems = scope.problems.map((p) => `${basename(p.file)}: ${p.message}`);
  const read = (path: string): string | undefined => {
    try { return readTextFile(path); } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) problems.push(`${basename(path)}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };
  const groups: [OkfRecord[], OverviewScope, string | undefined][] = [
    [scope.matter.records, "matter", matterDir], [scope.subjectRecords, "subject", scope.subjectDir],
    [scope.clientRecords, "client", scope.clientDir], [scope.officeRecords, "office", scope.officeDir],
  ];
  const all = groups.flatMap(([records, where, dir]) => {
    const files = dir ? recordFiles(dir) : [];
    return records.map((record) => ({ record, where, file: fileOf(record, dir, files, matterDir) }));
  });
  const records = all.slice(0, OVERVIEW_LIMITS.records).map(({ record, where, file }) => project(record, where, file));
  const deadlines = all.filter(({ record }) => !retired(record) && !(record.type === "task" && record.state === "done"))
    .flatMap(({ record, where }) => (record.deadlines ?? []).map((raw) => {
      const day = ISO_DAY.exec(raw.trim())?.[1];
      const label = clip(raw.trim().replace(ISO_DAY, "").replace(/^[\s:,;–—-]+/, "")) || clip(record.title);
      return { date: day ?? clip(raw, 40), label, recordId: record.id, scope: where, ...(day ? {} : { invalid: true as const }), ...(managed(record) ? { managed: true as const } : {}) };
    }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const statusText = read(join(matterDir, STATUS_FILE));
  const status = statusText === undefined ? undefined : readManualStatus(statusText, scope.records, now.toISOString().slice(0, 10));
  const brain = read(join(matterDir, "BRAIN.md"));
  const matterInputs = read(join(matterDir, "VSTUPY.md"));
  const clientInputs = scope.clientDir ? read(join(scope.clientDir, "VSTUPY.md")) : undefined;
  const inputs = [...pending(matterInputs ?? "", "matter"), ...pending(clientInputs ?? "", "client")];
  const overview: MatterMemoryOverview = {
    version: 1,
    language: scope.matter.jurisdiction,
    matter: { name: clip(basename(matterDir), 200) },
    generatedAt: now.toISOString(),
    complete: problems.length === 0,
    problems: problems.slice(0, OVERVIEW_LIMITS.problems).map((p) => clip(p, 400)),
    ...(status && status.content.trim() ? { status: { text: clip(status.content, OVERVIEW_LIMITS.status), ...(status.updated ? { updated: status.updated } : {}), state: status.state } } : {}),
    brain: { present: brain !== undefined, steps: brain ? brainSteps(brain) : [] },
    inputs: { total: inputs.length, pending: inputs.slice(0, OVERVIEW_LIMITS.inputs) },
    deadlines: deadlines.slice(0, OVERVIEW_LIMITS.deadlines),
    records,
    truncated: all.length > OVERVIEW_LIMITS.records || deadlines.length > OVERVIEW_LIMITS.deadlines,
  };
  return fitBudget(overview);
}

function fitBudget(overview: MatterMemoryOverview): MatterMemoryOverview {
  const size = () => JSON.stringify(overview).length;
  if (size() <= OVERVIEW_JSON_BUDGET) return overview;
  overview.truncated = true;
  for (const record of overview.records) {
    if (record.truth.length > COMPACT.truth) Object.assign(record, { truth: clip(record.truth, COMPACT.truth), truthTruncated: true });
    record.history = record.history.slice(0, COMPACT.history);
  }
  while (overview.records.length && size() > OVERVIEW_JSON_BUDGET) overview.records.pop();
  return overview;
}
