import type { DiagnosticFields } from "./diagnostics";
import { isManagedDeadline, managedDeadlineTrusted, type DeadlineWorkflowEvidence } from "./deadline-workflow.ts";
/**
 * Read-only cockpit jednej veci — čistá logika nad prehľadom pamäte spisov
 * (`read.ts`). Nesiaha na disk, nič nepočíta z predpisov a nič nezapisuje.
 *
 * Berie iba to, čo v záznamoch skutočne je: fakt je záznam s prameňom, lehota
 * je dátum v poli `deadlines`, úloha je záznam typu `task`, udalosť je riadok
 * v `## History`. Čo sa nedalo prečítať, skončí v `unreadable` — nikdy ticho
 * nezmizne.
 */
import type { OkfRecord } from "../okf-pamat/src/record.ts";
import { isRecordType, valueLabel, type KnownRecordType, type RecordType } from "../okf-pamat/src/schema.ts";
import { pendingInputs } from "./inputs.ts";
import { deadlineBasis, deadlineIsConfirmed, deadlineLabel, deadlineTier, type DeadlineBasis, isOpenTask, isRetired, recordDeadlines, taskDue, validVerificationTime, type MatterInput, type MatterOverview } from "./read.ts";

/** Odkiaľ údaj pochádza. Slovo, nie farba — stav musí byť čitateľný aj bez nej. */
type Provenance = "overené" | "AI návrh" | "zapísané" | "overenie neurčené" | "strojovo overené";

/** Prečo riadok čaká na advokáta. Opäť slovo, nie farba. */
type AttentionState = "po termíne" | "blíži sa" | "neparsovateľné" | "chýba údaj" | "bez prameňa" | "nespracované";

type MatterProblem = DiagnosticFields & { path: string; message: string; kind?: "validation"; scope?: "matter" | "client" | "office" };

export type CockpitInput = {
  matters: readonly MatterOverview[];
  /** Záznamy tej istej veci, ako ich prečítal read-model. */
  inputs: readonly MatterInput[];
  problems: readonly MatterProblem[];
};

type CockpitField = { label: string; value: string; missing: boolean };
export type CockpitFact = {
  id: string;
  title: string;
  kind: string;
  source?: string;
  locator?: string;
  date?: string;
  provenance: Provenance;
  file: string;
};
/** `invalid`: `due` nie je dátum RRRR-MM-DD - ostáva pôvodný text na overenie, nikdy „po termíne“. */
type CockpitTask = { id: string; title: string; assignee?: string; due?: string; invalid?: true; overdue: boolean; file: string };
export type CockpitDeadline = {
  date: string;
  title: string;
  /** Text lehoty za dátumom, ak ho zápis má; inak sa ukazuje názov záznamu. */
  label?: string;
  recordId: string;
  provenance: Provenance;
  source?: string;
  file: string;
  overdue: boolean;
  confirmed: boolean;
  /** Datum nemá tvar RRRR-MM-DD - ukázat k ověření. */
  invalid?: true;
  /** Lehota z pokynu advokáta v chate, neoverená z listiny (`deadline_basis: lawyer_instruction`). */
  basis?: DeadlineBasis;
  /** Kto a kedy lehotu potvrdil (pole `verified` záznamu), len pri platnom ľudskom potvrdení tejto lehoty. */
  verifiedBy?: string;
  verifiedAt?: string;
};
/**
 * Preverenie subjektu (záznam `screening`) tak, ako ho zapísal advokát alebo agent: riziko a záver sú kanonické
 * hodnoty schémy, registre doslovné reťazce. Nič sa z textu nečíta ani neodvodzuje.
 */
export type CockpitScreening = {
  id: string;
  title: string;
  /** Názov subjektu z `subject_ref`, ak taký záznam v spise je. */
  subject?: string;
  risk?: string;
  conclusion?: string;
  registries: readonly string[];
  date?: string;
  provenance: Provenance;
  file: string;
};
export type AttentionRow = {
  id: string;
  kind: "lehota" | "úloha" | "nález" | "záznam";
  state: AttentionState;
  title: string;
  detail: string;
  date?: string;
  provenance?: Provenance;
  /** Zdrojový súbor, z ktorého riadok pochádza. */
  file: string;
  /** Rozsah zdrojového súboru, ak sa líši od otvorenej veci. */
  scope?: "client" | "office";
};
/** Zapojený subjekt: záznam `subject` alebo položka `participants`. Rola ostáva v jazyku záznamu. */
export type CockpitParty = { name: string; role?: string; contact?: string; recordId: string; file: string };
export type CockpitEvent = { date: string; text: string; kind?: string; recordId: string; file: string };

export const REGISTER_ORDER = ["obal", "fakty", "ulohy", "lehoty"] as const;
export type RegisterId = (typeof REGISTER_ORDER)[number];
type CockpitRegister = { id: RegisterId; label: string; note: string; count: number };

export type Cockpit = {
  matter: MatterOverview;
  /** Meno klienta z cesty `AK/<písmeno>/<klient>/Spisy/<vec>`, ak ju cesta má. */
  client?: string;
  jurisdiction?: string;
  registers: readonly CockpitRegister[];
  obal: readonly CockpitField[];
  facts: readonly CockpitFact[];
  tasks: readonly CockpitTask[];
  deadlines: { confirmed: readonly CockpitDeadline[]; candidates: readonly CockpitDeadline[] };
  attention: readonly AttentionRow[];
  parties: readonly CockpitParty[];
  /** Preverenia subjektov veci (riziko, záver, registre), najnovšie prvé. */
  screenings: readonly CockpitScreening[];
  events: readonly CockpitEvent[];
  unreadable: readonly MatterProblem[];
  /** Nálezy kanonického validátora, oddelené od súborov, ktoré sa nedali načítať. */
  diagnostics: readonly MatterProblem[];
  /** Žiaden nález validácie — hlavička ukáže „OKF validné". */
  okfValid: boolean;
};

// Kľúč je známy typ — nový známy typ bez popisky je chyba kompilácie.
const KIND_LABEL: Record<KnownRecordType, string> = {
  matter: "spis",
  decision: "rozhodnutie",
  subject: "subjekt",
  question: "otázka",
  screening: "preverenie",
  claim: "tvrdenie",
  evidence: "dôkaz",
  task: "úloha",
  rule: "pravidlo",
  lesson: "poučenie",
  authority: "prameň",
  requirement: "požiadavka",
  instrument: "listina",
  relation: "vzťah",
};

/** Vlastný typ agenta nemá popisku — ukáže sa jeho názov. */
const kindLabel = (t: RecordType): string => (isRecordType(t) ? KIND_LABEL[t] : t);

/** Do registra FAKTY patrí všetko okrem obalu (spis) a úloh — aj nové a vlastné typy agenta. */
const isFact = (t: RecordType): boolean => t !== "matter" && t !== "task";

/** Fakt bez prameňa je nález validácie; pri týchto typoch prameň chýbať nesmie. */
const NEEDS_SOURCE = new Set<RecordType>(["claim", "evidence", "decision"]);

/** Legacy verification without actor type never implies human approval. */
export function provenance(record: OkfRecord, evidence?: DeadlineWorkflowEvidence): Provenance {
  if (isManagedDeadline(record)) return managedDeadlineTrusted(record,evidence) ? "overené" : "overenie neurčené";
  if (record.verified?.some((v) => v.type === "human" && typeof v.by === "string" && v.by.trim() && validVerificationTime(v.at) && v.truth === record.truth)) return "overené";
  if (record.verified?.some((v) => v.type === "machine")) return "strojovo overené";
  if ((record.verified?.length ?? 0) > 0) return "overenie neurčené";
  if (record.extra && "generated" in record.extra) return "AI návrh";
  return "zapísané";
}

const MEMORY_DIR = "memory";

function fileOf(input: MatterInput, record: OkfRecord): string {
  return input.recordFiles?.[record.id] ?? `${input.path}/${MEMORY_DIR}/`;
}

const firstSource = (record: OkfRecord): { title?: string; resource?: string } | undefined => record.sources?.[0];

/** Dátum faktu tak, ako ho záznam nesie; nič sa nedopočítava. */
function factDate(record: OkfRecord): string | undefined {
  return record.origin_date ?? record.claimed_at ?? record.check_date ?? record.verified_at ?? record.updated;
}

/** `AK/N/Novák Jan/Spisy/vec` → `Novák Jan`. Iná cesta klienta nenesie. */
export function clientFromPath(path: string): string | undefined {
  const parts = path.split("/");
  return parts[0] === "AK" && parts.length >= 3 ? parts[2] : undefined;
}

function facts(input: MatterInput): CockpitFact[] {
  return input.records
    .filter((r) => isFact(r.type))
    .map((r) => {
      const src = firstSource(r);
      const fact: CockpitFact = {
        id: r.id,
        title: r.title,
        kind: kindLabel(r.type),
        provenance: provenance(r,input.deadlineWorkflowEvidence),
        file: fileOf(input, r),
      };
      if (src?.title) fact.source = src.title;
      if (src?.resource) fact.locator = src.resource;
      const date = factDate(r);
      if (date) fact.date = date;
      return fact;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function tasks(input: MatterInput, todayIso: string): CockpitTask[] {
  return input.records
    .filter(isOpenTask)
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((r) => {
      const due = taskDue(r.due);
      const task: CockpitTask = {
        id: r.id,
        title: r.title,
        overdue: due.day !== undefined && due.day < todayIso,
        file: fileOf(input, r),
      };
      if (r.assignee) task.assignee = r.assignee;
      if (r.due !== undefined) task.due = r.due;
      if (due.invalid) task.invalid = true;
      return task;
    });
}

function deadlines(input: MatterInput, todayIso: string): CockpitDeadline[] {
  const out: CockpitDeadline[] = [];
  for (const r of input.records) {
    for (const { date, raw, invalid } of recordDeadlines(r)) {
      const item: CockpitDeadline = {
        date,
        title: r.title,
        recordId: r.id,
        provenance: isManagedDeadline(r) ? managedDeadlineTrusted(r, input.deadlineWorkflowEvidence) ? "overené" : "overenie neurčené" : provenance(r),
        file: fileOf(input, r),
        overdue: !invalid && deadlineTier(date, todayIso) === "overdue",
        confirmed: deadlineIsConfirmed(r, raw, input.deadlineWorkflowEvidence),
      };
      const by = item.confirmed && !isManagedDeadline(r) ? r.verified?.find((v) => v.type === "human" && v.deadline === raw && typeof v.by === "string" && v.by.trim()) : undefined;
      if (by?.by) item.verifiedBy = by.by.trim();
      if (by && validVerificationTime(by.at)) item.verifiedAt = by.at.slice(0, 10);
      if (invalid) item.invalid = invalid;
      if (!item.confirmed && deadlineBasis(r, raw)) item.basis = "instruction";
      const label = invalid ? undefined : deadlineLabel(raw);
      if (label) item.label = label;
      const src = firstSource(r);
      if (src?.title) item.source = src.title;
      out.push(item);
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.title.localeCompare(b.title)));
}

/** Subjekty a `participants` zo živých záznamov; bez mena sa nič neukáže (validátor to hlási). */
function parties(input: MatterInput): CockpitParty[] {
  const out: CockpitParty[] = [];
  const ids = new Set(input.records.map((r) => r.id));
  const named = new Set(input.records.filter((r) => r.type === "subject" && !isRetired(r)).map((r) => r.title.trim().toLowerCase()));
  for (const r of input.records) {
    if (isRetired(r)) continue;
    const file = fileOf(input, r);
    if (r.type === "subject") out.push({ name: r.title, ...(r.role ? { role: valueLabel("role", r.role, r.jurisdiction) } : {}), recordId: r.id, file });
    // Strana uvedená v zázname spisu menom (nie odkazom na záznam subjektu) sa ukáže tiež; inak by spis so stranami
    // zapísanými len v obale vyzeral, akoby strany nemal.
    if (r.type === "matter") for (const party of r.parties ?? []) {
      const name = party.trim();
      if (name && !ids.has(name) && !named.has(name.toLowerCase())) out.push({ name, recordId: r.id, file });
    }
    for (const p of r.participants ?? []) {
      const name = p.name?.trim();
      if (name) out.push({ name, ...(p.role ? { role: p.role } : {}), ...(p.contact ? { contact: p.contact } : {}), recordId: r.id, file });
    }
  }
  return out;
}

/** Rizikové hodnoty, ktoré si pýtajú pozornosť advokáta: stredné a vysoké riziko, zosilnená kontrola, odmietnutie. */
const SCREENING_ALERT_RISK = new Set(["medium", "high"]);
const SCREENING_ALERT_CONCLUSION = new Set(["enhanced_diligence", "decline"]);
export const screeningNeedsAttention = (s: Pick<CockpitScreening, "risk" | "conclusion">): boolean =>
  (s.risk !== undefined && SCREENING_ALERT_RISK.has(s.risk)) || (s.conclusion !== undefined && SCREENING_ALERT_CONCLUSION.has(s.conclusion));

/** Živé preverenia veci (záznamy `screening`), najnovšie prvé. */
export function screenings(input: Pick<MatterInput, "records" | "recordFiles" | "path" | "deadlineWorkflowEvidence">): CockpitScreening[] {
  const titles = new Map(input.records.filter((r) => r.type === "subject").map((r) => [r.id, r.title]));
  return input.records
    .filter((r) => r.type === "screening" && !isRetired(r))
    .map((r) => {
      const out: CockpitScreening = { id: r.id, title: r.title, registries: (r.registries ?? []).filter((x) => typeof x === "string" && x.trim()), provenance: provenance(r, input.deadlineWorkflowEvidence), file: input.recordFiles?.[r.id] ?? `${input.path}/${MEMORY_DIR}/` };
      const subject = r.subject_ref ? titles.get(r.subject_ref) : undefined;
      if (subject) out.subject = subject;
      if (r.risk) out.risk = r.risk;
      if (r.conclusion) out.conclusion = r.conclusion;
      const date = r.check_date ?? r.updated;
      if (date) out.date = date;
      return out;
    })
    .sort((a, b) => ((a.date ?? "") > (b.date ?? "") ? -1 : (a.date ?? "") < (b.date ?? "") ? 1 : a.id.localeCompare(b.id)));
}

function events(input: MatterInput): CockpitEvent[] {
  const out: CockpitEvent[] = [];
  for (const r of input.records) {
    for (const e of r.timeline) {
      const event: CockpitEvent = { date: e.date, text: e.text, recordId: r.id, file: fileOf(input, r) };
      if (e.kind) event.kind = e.kind;
      out.push(event);
    }
  }
  return out.sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : 0));
}

function obal(matter: MatterOverview, jurisdiction: string | undefined): CockpitField[] {
  const field = (label: string, value: string | undefined, fallback: string): CockpitField =>
    value ? { label, value, missing: false } : { label, value: fallback, missing: true };
  return [
    ...(!matter.matterKind || matter.matterKind === "dispute" ? [
      field("Spisová značka", matter.matterRef, "nie je v karte ani v zázname"),
      field("Súd / orgán", matter.court, "nie je v karte ani v zázname"),
    ] : []),
    field("Jurisdikcia", jurisdiction, "záznam prípadu chýba"),
    field("Stav konania", matter.state, "nie je v karte ani v zázname"),
  ];
}

const STATE_RANK: Record<AttentionState, number> = {
  "nespracované": 2,
  "po termíne": 0,
  "blíži sa": 1,
  neparsovateľné: 2,
  "bez prameňa": 3,
  "chýba údaj": 4,
};

/**
 * Čo čaká na advokáta: uplynuté a blížiace sa lehoty, úlohy po termíne,
 * nálezy validácie a záznamy, ktoré sa nedali prečítať. Zoradené podľa
 * naliehavosti, v rámci nej podľa dátumu.
 */
export function attention(
  matter: MatterOverview,
  input: MatterInput,
  problems: readonly MatterProblem[],
  todayIso: string,
): AttentionRow[] {
  const rows: AttentionRow[] = [];
  if (input.manualStatus && input.manualStatus.state !== "dated") {
    rows.push({ id: "status:manual", kind: "nález", state: input.manualStatus.state === "stale" ? "nespracované" : "chýba údaj",
      title: "Ručný stav prípadu", detail: input.manualStatus.message,
      file: input.path ? `${input.path}/_STATUS.md` : "_STATUS.md" });
  }
  for (const row of pendingInputs(input)) {
    rows.push({ id: `vstup:${row.id}`, kind: "záznam", state: "nespracované",
      title: `Nespracovaný vstup ${row.id}`, detail: `${row.source} · ${row.original}`, file: row.file,
      ...(row.scope ? { scope: row.scope } : {}) });
  }


  for (const d of deadlines(input, todayIso)) {
    // Neplatné datum sa nedá porovnať s dneškom - ukázať ho na overenie, nikdy ho neradiť ani nezahodiť.
    const tier = d.invalid ? null : deadlineTier(d.date, todayIso);
    if (tier === "later") continue;
    rows.push({
      id: `lehota:${d.recordId}:${d.date}`,
      kind: "lehota",
      state: tier === null ? "neparsovateľné" : tier === "overdue" ? "po termíne" : "blíži sa",
      title: d.title,
      detail: d.source ?? `záznam ${d.recordId}`,
      date: d.date,
      provenance: d.provenance,
      file: d.file,
    });
  }

  for (const t of tasks(input, todayIso)) {
    // Neplatný termín úlohy ide na overenie so súborom, rovnako ako neplatná lehota.
    if (!t.overdue && !t.invalid) continue;
    rows.push({
      id: `uloha:${t.id}`,
      kind: "úloha",
      state: t.invalid ? "neparsovateľné" : "po termíne",
      title: t.title,
      detail: t.assignee ? `zodpovedá ${t.assignee}` : "bez zodpovednej osoby",
      ...(t.due ? { date: t.due } : {}),
      file: t.file,
    });
  }

  for (const p of problems) {
    rows.push({
      id: `zaznam:${p.path}`,
      kind: p.kind === "validation" ? "nález" : "záznam",
      state: p.kind === "validation" ? "chýba údaj" : "neparsovateľné",
      title: p.kind === "validation" ? "Kontrola pamäte" : p.path.split("/").pop() ?? p.path,
      detail: p.message,
      file: p.path,
      ...(p.scope === "client" || p.scope === "office" ? { scope: p.scope } : {}),
    });
  }

  for (const r of input.records) {
    if (!NEEDS_SOURCE.has(r.type) || firstSource(r)) continue;
    rows.push({
      id: `nalez:prameň:${r.id}`,
      kind: "nález",
      state: "bez prameňa",
      title: r.title,
      detail: `${kindLabel(r.type)} bez poľa sources — tvrdenie bez prameňa sa nedá overiť`,
      provenance: provenance(r),
      file: fileOf(input, r),
    });
  }

  for (const f of obal(matter, undefined).filter((f) => ["Spisová značka", "Súd / orgán"].includes(f.label))) {
    if (!f.missing) continue;
    rows.push({
      id: `nalez:obal:${f.label}`,
      kind: "nález",
      state: "chýba údaj",
      title: `Obal: ${f.label}`,
      detail: "doplní sa v karte spisu alebo v zázname typu matter",
      file: input.cardPath ?? (matter.path ? `${matter.path}/` : "./"),
    });
  }

  if (input.records.length === 0) {
    rows.push({
      id: "nalez:pamäť",
      kind: "nález",
      state: "chýba údaj",
      title: "Prípad nemá pamäť",
      detail: "priečinok memory/ je prázdny alebo chýba — cockpit nemá čo čítať",
      file: `${matter.path}/${MEMORY_DIR}/`,
    });
  }

  return rows.sort((a, b) => {
    const s = STATE_RANK[a.state] - STATE_RANK[b.state];
    if (s !== 0) return s;
    if (a.date && b.date && a.date !== b.date) return a.date < b.date ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
}

/** Vec podľa cesty; bez cesty prvá vec v prehľade. Neznáma cesta → `null`. */
export function selectMatter(matters: readonly MatterOverview[], path: string | null): MatterOverview | null {
  if (!path) return matters[0] ?? null;
  return matters.find((m) => m.path === path) ?? null;
}

export function buildCockpit(data: CockpitInput, path: string | null, todayIso: string): Cockpit | null {
  const matter = selectMatter(data.matters, path);
  if (!matter) return null;
  const input = data.inputs.find((i) => i.path === matter.path) ?? { path: matter.path, records: [] };
  const relevantProblems = data.problems.filter((p) => (input.scopePaths ?? [matter.path]).some((dir) => dir === "" || p.path === dir || p.path.startsWith(`${dir}/`)));
  const unreadable = relevantProblems.filter((p) => p.kind !== "validation");
  const diagnostics = relevantProblems.filter((p) => p.kind === "validation");
  const jurisdiction = input.records.find((r) => r.type === "matter")?.jurisdiction ?? input.cardFrontmatter?.jurisdiction;

  const all = deadlines(input, todayIso);
  const candidates = all.filter((d) => !d.confirmed);
  const confirmed = all.filter((d) => d.confirmed);
  const factRows = facts(input);
  const taskRows = tasks(input, todayIso);
  const attentionRows = attention(matter, input, relevantProblems, todayIso);
  const fields = obal(matter, jurisdiction);

  const cockpit: Cockpit = {
    matter,
    registers: [
      { id: "obal", label: "Obal", note: "spisová značka, súd, jurisdikcia, stav", count: fields.filter((f) => !f.missing).length },
      { id: "fakty", label: "Fakty", note: "zdroj a lokátor zo záznamu", count: factRows.length },
      { id: "ulohy", label: "Úlohy", note: "otvorené, kto, termín", count: taskRows.length },
      { id: "lehoty", label: "Lehoty", note: `${confirmed.length} potvrdených · ${candidates.length} kandidátov`, count: all.length },
    ],
    obal: fields,
    facts: factRows,
    tasks: taskRows,
    deadlines: { confirmed, candidates },
    attention: attentionRows,
    parties: parties(input),
    screenings: screenings(input),
    events: events(input),
    unreadable,
    diagnostics,
    okfValid: attentionRows.every((r) => r.kind !== "nález" && r.state !== "neparsovateľné"),
  };
  const client = clientFromPath(matter.path);
  if (client) cockpit.client = client;
  if (jurisdiction) cockpit.jurisdiction = jurisdiction;
  return cockpit;
}
