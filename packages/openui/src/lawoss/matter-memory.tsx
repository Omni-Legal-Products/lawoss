import type { ReactNode } from "react";
import { LawossSeal } from "./legal-comparison";
import { MatterMemoryOverviewSchema, type MatterMemoryOverview, type MatterMemoryRecord } from "./matter-memory-schema";

const LABELS = {
  sk: {
    kicker: "Pamäť spisu", asOf: "Stav pamäte k", complete: "Prečítaná celá", incomplete: "Neúplné čítanie",
    problems: "Časť pamäte sa nepodarilo prečítať. Prehľad nie je úplný.", truncated: "Zobrazená je len časť záznamov alebo lehôt.",
    kpiRecords: "Záznamy spisu", kpiTasks: "Otvorené úlohy", kpiQuestions: "Otvorené otázky", kpiDeadline: "Najbližšia lehota", kpiInputs: "Nespracované vstupy",
    none: "žiadna", now: "Kde sme teraz", nowSource: "Ručný stav zo _STATUS.md", statusStale: "Starší než pamäť, skontrolujte", statusUnknown: "Dátum aktualizácie neznámy", statusDated: "Aktualizované",
    noStatus: "_STATUS.md nemá ručný stav.", deadlines: "Lehoty v pamäti", noDeadlines: "V pamäti nie je zapísaná žiadna lehota.", overdue: "po lehote", invalid: "nečitateľný dátum", managed: "riadená lehota, overte v Lehotách",
    recent: "Posledné zmeny", noRecent: "Záznamy zatiaľ nemajú históriu.", inputs: "Nespracované vstupy (VSTUPY.md)", received: "Prijaté", source: "Zdroj", original: "Originál", clientScope: "klient",
    clientMemory: "Pamäť klienta", clientNote: "Platí pre všetky veci tohto klienta.", officeMemory: "Pamäť kancelárie", officeNote: "Pravidlá a poučenia celej kancelárie. Nie sú obsahom tohto spisu.",
    brain: "Protokol pamäte (BRAIN.md)", noBrain: "Spis nemá BRAIN.md. Agent pamäť číta bez protokolu spisu.", empty: "Pamäť spisu je zatiaľ prázdna.",
    updated: "Aktualizované", verifiedHuman: "Overené človekom", verifiedMachine: "Overené strojovo", proposal: "Návrh AI, neoverený", history: "História zmien", fullTruth: "Celý stav",
    status: { superseded: "nahradené", void: "zrušené", banned: "necitovať", deprecated: "zastarané" } as Record<string, string>,
    states: { pending: "čaká", in_progress: "rozpracované", blocked: "blokované", done: "hotové" } as Record<string, string>,
    groups: { matter: "Stav veci", decision: "Rozhodnutia", question: "Otvorené otázky", task: "Úlohy", parties: "Strany a subjekty", evidence: "Tvrdenia a dôkazy", documents: "Listiny a požiadavky", authority: "Pramene", rules: "Pravidlá a poučenia", other: "Ďalšie záznamy" } as Record<string, string>,
    footer: "Len na čítanie. Zmenu pamäte navrhne agent v chate a uloží sa až po vašom schválení.", invalidData: "Prehľad pamäte nemá úplné údaje. Požiadajte agenta, aby pamäť spisu načítal znova.",
  },
  cz: {
    kicker: "Paměť spisu", asOf: "Stav paměti k", complete: "Přečtena celá", incomplete: "Neúplné čtení",
    problems: "Část paměti se nepodařilo přečíst. Přehled není úplný.", truncated: "Zobrazena je jen část záznamů nebo lhůt.",
    kpiRecords: "Záznamy spisu", kpiTasks: "Otevřené úkoly", kpiQuestions: "Otevřené otázky", kpiDeadline: "Nejbližší lhůta", kpiInputs: "Nezpracované vstupy",
    none: "žádná", now: "Kde jsme teď", nowSource: "Ruční stav ze _STATUS.md", statusStale: "Starší než paměť, zkontrolujte", statusUnknown: "Datum aktualizace neznámé", statusDated: "Aktualizováno",
    noStatus: "_STATUS.md nemá ruční stav.", deadlines: "Lhůty v paměti", noDeadlines: "V paměti není zapsána žádná lhůta.", overdue: "po lhůtě", invalid: "nečitelné datum", managed: "řízená lhůta, ověřte v Lhůtách",
    recent: "Poslední změny", noRecent: "Záznamy zatím nemají historii.", inputs: "Nezpracované vstupy (VSTUPY.md)", received: "Přijato", source: "Zdroj", original: "Originál", clientScope: "klient",
    clientMemory: "Paměť klienta", clientNote: "Platí pro všechny věci tohoto klienta.", officeMemory: "Paměť kanceláře", officeNote: "Pravidla a poučení celé kanceláře. Nejsou obsahem tohoto spisu.",
    brain: "Protokol paměti (BRAIN.md)", noBrain: "Spis nemá BRAIN.md. Agent paměť čte bez protokolu spisu.", empty: "Paměť spisu je zatím prázdná.",
    updated: "Aktualizováno", verifiedHuman: "Ověřeno člověkem", verifiedMachine: "Ověřeno strojově", proposal: "Návrh AI, neověřený", history: "Historie změn", fullTruth: "Celý stav",
    status: { superseded: "nahrazeno", void: "zrušeno", banned: "necitovat", deprecated: "zastaralé" } as Record<string, string>,
    states: { pending: "čeká", in_progress: "rozpracováno", blocked: "blokováno", done: "hotovo" } as Record<string, string>,
    groups: { matter: "Stav věci", decision: "Rozhodnutí", question: "Otevřené otázky", task: "Úkoly", parties: "Strany a subjekty", evidence: "Tvrzení a důkazy", documents: "Listiny a požadavky", authority: "Prameny", rules: "Pravidla a poučení", other: "Další záznamy" } as Record<string, string>,
    footer: "Pouze ke čtení. Změnu paměti navrhne agent v chatu a uloží se až po vašem schválení.", invalidData: "Přehled paměti nemá úplné údaje. Požádejte agenta, aby paměť spisu načetl znovu.",
  },
};
type Labels = (typeof LABELS)["sk"];

const GROUP_OF: Record<string, string> = {
  matter: "matter", decision: "decision", question: "question", task: "task",
  subject: "parties", screening: "parties", relation: "parties", claim: "evidence", evidence: "evidence",
  requirement: "documents", instrument: "documents", authority: "authority", rule: "rules", lesson: "rules",
};
const GROUP_ORDER = ["matter", "decision", "question", "task", "parties", "evidence", "documents", "authority", "rules", "other"];
const RETIRED = new Set(["superseded", "void", "deprecated"]);
const isOpenTask = (r: MatterMemoryRecord) => r.type === "task" && r.state !== "done" && !RETIRED.has(r.status);
const isOpenQuestion = (r: MatterMemoryRecord) => r.type === "question" && !RETIRED.has(r.status);

function grouped(records: MatterMemoryRecord[]): [string, MatterMemoryRecord[]][] {
  const map = new Map<string, MatterMemoryRecord[]>();
  for (const record of records) {
    const key = GROUP_OF[record.type] ?? "other";
    map.set(key, [...(map.get(key) ?? []), record]);
  }
  return GROUP_ORDER.filter(key => map.has(key)).map(key => [key, map.get(key) ?? []]);
}

function RecordCard({ record, t }: { record: MatterMemoryRecord; t: Labels }) {
  const long = record.truth.length > 360;
  const retired = t.status[record.status];
  return <article className="lw-mem-rec" data-retired={RETIRED.has(record.status) || undefined}>
    <header>
      <span className="lw-mem-type">{record.typeLabel}</span>
      <code>{record.id}</code>
      {record.state && record.type === "task" && <span className="lw-mem-badge" data-tone={record.state === "done" ? "success" : record.state === "blocked" ? "danger" : "info"}>{t.states[record.state] ?? record.state}</span>}
      {retired && <span className="lw-mem-badge" data-tone={record.status === "banned" ? "danger" : "neutral"}>{retired}</span>}
      {record.proposal && <span className="lw-mem-badge" data-tone="warning">{t.proposal}</span>}
    </header>
    <h4>{record.title}</h4>
    {record.description && <p className="lw-mem-desc">{record.description}</p>}
    {record.truth && (long
      ? <details className="lw-mem-truth"><summary><span className="lw-mem-clamp">{record.truth}</span><span className="lw-mem-more">{t.fullTruth}</span></summary><p>{record.truth}</p></details>
      : <p className="lw-mem-truth">{record.truth}</p>)}
    <p className="lw-mem-meta">
      <span>{t.updated} {record.updated}</span>
      {record.verified && <span data-tone={record.verified.type === "human" ? "success" : undefined}>{record.verified.type === "human" ? t.verifiedHuman : t.verifiedMachine} {record.verified.at.slice(0, 10)}</span>}
      {record.file && <span className="lw-mem-file" title={record.file}>{record.file}</span>}
    </p>
    {record.history.length > 0 && <details className="lw-mem-history">
      <summary>{t.history} ({record.historyTotal})</summary>
      <ol>{record.history.map((entry, index) => <li key={index}><time>{entry.date}</time><span>{entry.text}</span></li>)}</ol>
    </details>}
  </article>;
}

/** _STATUS.md is Markdown; the overview shows its text without frontmatter, quote marks or bold markers (display only). */
function statusLines(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").split("\n")
    .map(line => line.replace(/^\s*>\s?/, "").replace(/^#{1,6}\s+/, "").replace(/\*\*([^*]+)\*\*/g, "$1"))
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function Section({ title, note, children, count }: { title: string; note?: string; count?: number; children: ReactNode }) {
  return <section className="lw-mem-section">
    <h2>{title}{count !== undefined && <span className="lw-mem-count">{count}</span>}</h2>
    {note && <p className="lw-mem-note">{note}</p>}
    {children}
  </section>;
}

export function MatterMemory({ rows }: { rows: unknown }) {
  const result = Array.isArray(rows) && rows.length === 1 ? MatterMemoryOverviewSchema.safeParse(rows[0]) : null;
  if (!result?.success) return <p className="lw-mem-invalid" role="alert">{LABELS.sk.invalidData}</p>;
  const data: MatterMemoryOverview = result.data;
  const t = LABELS[data.language];
  const today = data.generatedAt.slice(0, 10);
  const caseRecords = data.records.filter(r => r.scope === "matter" || r.scope === "subject");
  const clientRecords = data.records.filter(r => r.scope === "client");
  const officeRecords = data.records.filter(r => r.scope === "office");
  const titles = new Map(data.records.map(r => [r.id, r.title]));
  const upcoming = data.deadlines.find(d => !d.invalid && d.date >= today);
  const recent = [...caseRecords, ...clientRecords]
    .flatMap(r => r.history.map(entry => ({ ...entry, id: r.id, title: r.title })))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, 8);
  const kpis: [string, string, string?][] = [
    [t.kpiRecords, String(caseRecords.length)],
    [t.kpiTasks, String(caseRecords.filter(isOpenTask).length)],
    [t.kpiQuestions, String(caseRecords.filter(isOpenQuestion).length)],
    [t.kpiDeadline, upcoming ? upcoming.date : t.none, upcoming?.label],
    [t.kpiInputs, String(data.inputs.total)],
  ];
  const statusNote = data.status ? data.status.state === "stale" ? t.statusStale : data.status.state === "unknown" ? t.statusUnknown : `${t.statusDated} ${data.status.updated ?? ""}` : undefined;
  return <article className="lw-mem" data-complete={data.complete}>
    <header className="lw-mem-header">
      <div className="lw-mem-brand"><LawossSeal /><div><p className="lw-mem-kicker">{t.kicker}</p><h1>{data.matter.name}</h1></div></div>
      <div className="lw-mem-asof"><span className="lw-mem-pill" data-tone={data.complete ? "success" : "warning"}>{data.complete ? t.complete : t.incomplete}</span><p>{t.asOf} <strong>{data.generatedAt.slice(0, 16).replace("T", " ")}</strong></p></div>
    </header>
    {!data.complete && <div className="lw-mem-alert" role="alert"><strong>{t.problems}</strong><ul>{data.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul></div>}
    {data.truncated && <p className="lw-mem-alert" data-tone="info">{t.truncated}</p>}
    <dl className="lw-mem-kpis">
      {kpis.map(([label, value, detail], index) => <div key={label} data-tone={index === 4 && data.inputs.total ? "warning" : undefined}><dt>{label}</dt><dd>{value}</dd>{detail && <p>{detail}</p>}</div>)}
    </dl>
    <div className="lw-mem-two">
      <Section title={t.now} note={data.status ? `${t.nowSource} · ${statusNote}` : undefined}>
        {data.status ? <pre className="lw-mem-status" data-state={data.status.state}>{statusLines(data.status.text)}</pre> : <p className="lw-mem-empty">{t.noStatus}</p>}
      </Section>
      <Section title={t.deadlines} count={data.deadlines.length}>
        {data.deadlines.length ? <ol className="lw-mem-deadlines">{data.deadlines.map((deadline, index) => {
          const overdue = !deadline.invalid && deadline.date < today;
          return <li key={index} data-overdue={overdue || undefined} data-invalid={deadline.invalid || undefined}>
            <time>{deadline.date}</time>
            <div><strong>{deadline.label}</strong><span>{deadline.recordId}{titles.get(deadline.recordId) && titles.get(deadline.recordId) !== deadline.label ? ` · ${titles.get(deadline.recordId)}` : ""}{deadline.scope === "client" ? ` · ${t.clientScope}` : ""}</span>
              {(overdue || deadline.invalid || deadline.managed) && <em>{[overdue && t.overdue, deadline.invalid && t.invalid, deadline.managed && t.managed].filter(Boolean).join(" · ")}</em>}</div>
          </li>;
        })}</ol> : <p className="lw-mem-empty">{t.noDeadlines}</p>}
      </Section>
    </div>
    <Section title={t.recent}>
      {recent.length ? <ol className="lw-mem-feed">{recent.map((entry, index) => <li key={index}><time>{entry.date}</time><code>{entry.id}</code><span><strong>{entry.title}</strong> · {entry.text}</span></li>)}</ol> : <p className="lw-mem-empty">{t.noRecent}</p>}
    </Section>
    {caseRecords.length === 0 && <p className="lw-mem-empty lw-mem-section">{t.empty}</p>}
    {grouped(caseRecords).map(([key, records]) => <Section key={key} title={t.groups[key]} count={records.length}>
      <div className="lw-mem-grid">{records.map(record => <RecordCard key={`${record.scope}-${record.id}`} record={record} t={t} />)}</div>
    </Section>)}
    {data.inputs.total > 0 && <Section title={t.inputs} count={data.inputs.total}>
      <div className="lw-mem-table"><table><thead><tr><th>ID</th><th>{t.received}</th><th>{t.source}</th><th>{t.original}</th></tr></thead>
        <tbody>{data.inputs.pending.map((input, index) => <tr key={index}><td><code>{input.id}</code>{input.scope === "client" && <span className="lw-mem-type">{t.clientScope}</span>}</td><td>{input.received.slice(0, 16).replace("T", " ")}</td><td>{input.source}</td><td>{input.original}</td></tr>)}</tbody></table></div>
    </Section>}
    {clientRecords.length > 0 && <Section title={t.clientMemory} note={t.clientNote} count={clientRecords.length}>
      <div className="lw-mem-grid" data-scope="client">{clientRecords.map(record => <RecordCard key={record.id} record={record} t={t} />)}</div>
    </Section>}
    {officeRecords.length > 0 && <details className="lw-mem-section lw-mem-office">
      <summary><h2>{t.officeMemory}<span className="lw-mem-count">{officeRecords.length}</span></h2><p className="lw-mem-note">{t.officeNote}</p></summary>
      <div className="lw-mem-grid" data-scope="office">{officeRecords.map(record => <RecordCard key={record.id} record={record} t={t} />)}</div>
    </details>}
    <details className="lw-mem-section lw-mem-brain">
      <summary><h2>{t.brain}</h2></summary>
      {data.brain.present ? <ol>{data.brain.steps.map((step, index) => <li key={index}>{step}</li>)}</ol> : <p className="lw-mem-empty">{t.noBrain}</p>}
    </details>
    <footer>{t.footer}</footer>
  </article>;
}
