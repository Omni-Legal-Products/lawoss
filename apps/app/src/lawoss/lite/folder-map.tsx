/** @jsxImportSource react */
/**
 * Mapa priečinka klienta: z akých priečinkov a dokumentov sa skladá, ako pribúdali a čo je najnovšie. Klik na priečinok
 * zúži celý prehľad na jeho dokumenty. Odvodenia sú v `folder-map-model.ts`, dáta sú z lokálneho spracovania priečinka.
 * Pohyb je dekoratívny (raz pri zobrazení a pri zúžení); pri `prefers-reduced-motion` je všetko hneď na mieste.
 */
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { FolderOpen, X } from "lucide-react";
import type { Language } from "@/i18n";
import { formatDay } from "../okf/read-model";
import { CountUp } from "./count-up";
import { counted, folderMapCopy } from "./folder-map-copy";
import { areaLayout, areaOf, folderAreas, kindCounts, monthlyRhythm, type FolderDoc, type KindCount, type MonthCount } from "./folder-map-model";
import "./pages/folder-map.css";

const EASE = [0.22, 1, 0.36, 1] as const;
const LATEST = 4;

export type FolderCoverage = { indexed: number; partial: number; skipped: number };

export function FolderMap({ docs, coverage, coverageLabels, locale, onOpen, actions }: {
  docs: readonly FolderDoc[]; coverage: FolderCoverage;
  coverageLabels: Record<keyof FolderCoverage, string>;
  locale: Language; onOpen: (doc: FolderDoc) => void;
  /** Akcie priečinka vpravo hore. */
  actions?: ReactNode;
}) {
  const copy = folderMapCopy[locale];
  const still = useReducedMotion() ?? false;
  const [selected, setSelected] = useState<string | null>(null);
  const areas = useMemo(() => folderAreas(docs), [docs]);
  const boxes = useMemo(() => areaLayout(areas.map((area) => area.count), areas.length > 4 ? 5 : 40), [areas]);
  // Po obnovení priečinka vybraný priečinok nemusí existovať.
  const active = selected !== null && areas.some((area) => area.key === selected) ? selected : null;
  const shown = useMemo(() => active === null ? docs : docs.filter((doc) => areaOf(doc.path) === active), [docs, active]);
  const kinds = useMemo(() => kindCounts(shown), [shown]);
  const rhythm = useMemo(() => monthlyRhythm(shown), [shown]);
  const areaName = (key: string, name: string) => key === "" ? copy.root : name;
  const more = docs.length - areas.reduce((sum, area) => sum + area.count, 0);
  const read = coverage.indexed + coverage.partial + coverage.skipped;

  return <div className="lw-fmap" data-lawoss-folder-map={docs.length} data-filtered={active !== null || undefined}>
    <header className="lw-fmap-head">
      <h2><FolderOpen aria-hidden size={17} />{copy.title}</h2>
      <p className="lw-fmap-total"><b><CountUp value={shown.length} still={still} /></b> {counted(copy.documents, shown.length, locale).replace(/^\d+ /u, "")}</p>
      <AnimatePresence initial={false}>{active !== null ? <motion.button key={active} type="button" className="lw-fmap-chip" onClick={() => setSelected(null)}
        initial={still ? false : { opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={still ? undefined : { opacity: 0, scale: 0.9 }} transition={{ duration: 0.2 }}
        aria-label={copy.all} title={copy.all}>
        <span>{areaName(active, areas.find((area) => area.key === active)?.name ?? "")}</span><X aria-hidden size={13} />
      </motion.button> : null}</AnimatePresence>
      <span className="lw-fmap-actions">{actions}</span>
    </header>

    {docs.length === 0 ? <p className="lw-fmap-empty">{copy.noDocs}</p> : <>
      {areas.length > 1 ? <div className="lw-fmap-areas" data-row={areas.length <= 4 || undefined} role="group" aria-label={`${copy.map}. ${copy.mapHint}`}>
        {areas.map((area, index) => {
          const box = boxes[index]!;
          const on = active === area.key;
          return <motion.button key={area.key || "/"} type="button" className="lw-fmap-area" aria-pressed={on} data-dim={active !== null && !on || undefined}
            title={`${areaName(area.key, area.name)} · ${counted(copy.documents, area.count, locale)}`}
            style={{ left: `${box.x}%`, top: `${box.y}%`, width: `${box.w}%`, height: `${box.h}%`, ["--lead" as string]: `var(--fm-${area.kinds[0]?.kind ?? "other"})` }}
            initial={still ? false : { opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.5, ease: EASE, delay: 0.05 * index }}
            onClick={() => setSelected(on ? null : area.key)}>
            <span className="lw-fmap-area-in">
              <span className="lw-fmap-area-name">{areaName(area.key, area.name)}</span>
              <span className="lw-fmap-area-count">{area.count}</span>
              <KindBar kinds={area.kinds} />
            </span>
          </motion.button>;
        })}
      </div> : null}
      {more > 0 ? <p className="lw-fmap-more">{copy.rest}: {counted(copy.documents, more, locale)}</p> : null}

      <div className="lw-fmap-cols" data-rhythm={rhythm ? "" : undefined}>
        <section>
          <h3 title={copy.kindsNote}>{copy.kindsTitle}<small>{copy.kindsNote}</small></h3>
          <KindBar kinds={kinds} large />
          <ul className="lw-fmap-legend">{kinds.map(({ kind, count }) => <li key={kind} style={{ ["--kind" as string]: `var(--fm-${kind})` }}>
            <i aria-hidden /><span>{copy.kinds[kind]}</span><b>{count}</b>
          </li>)}</ul>
        </section>
        {rhythm ? <section>
          <h3 title={copy.rhythmNote}>{copy.rhythm}<small>{copy.rhythmNote}</small></h3>
          <Rhythm months={rhythm} locale={locale} still={still} />
        </section> : null}
      </div>

      <section>
        <h3>{copy.latest}</h3>
        <ul className="lw-fmap-latest">
          <AnimatePresence initial={false} mode="popLayout">{shown.slice(0, LATEST).map((doc, index) => <motion.li key={doc.path} layout={!still}
            initial={still ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={still ? undefined : { opacity: 0 }} transition={{ duration: 0.3, ease: EASE, delay: still ? 0 : index * 0.04 }}>
            <button type="button" onClick={() => onOpen(doc)} aria-label={copy.open.replace("{name}", doc.name)} title={doc.path} style={{ ["--kind" as string]: `var(--fm-${doc.kind})` }}>
              <DayLeaf day={doc.day} locale={locale} />
              <span className="lw-fmap-doc"><b>{doc.name}</b><small><i aria-hidden />{copy.kinds[doc.kind]}</small></span>
            </button>
          </motion.li>)}</AnimatePresence>
        </ul>
      </section>

      {read > 0 ? <footer className="lw-fmap-coverage">
        <span>{copy.coverage}</span>
        <span className="lw-fmap-coverage-bar" aria-hidden>{(["indexed", "partial", "skipped"] as const).map((key) => coverage[key] > 0 ? <i key={key} data-part={key} style={{ flexGrow: coverage[key] }} /> : null)}</span>
        {(["indexed", "partial", "skipped"] as const).map((key) => coverage[key] > 0 ? <span key={key} className="lw-fmap-coverage-part" data-part={key}><i aria-hidden /><b>{coverage[key]}</b> {coverageLabels[key].toLocaleLowerCase(locale)}</span> : null)}
      </footer> : null}
    </>}
  </div>;
}

/** Pomer druhov dokumentov ako jeden pás; legenda (alebo `title` dlaždice) nesie čísla, pás je len obrazom. */
export function KindBar({ kinds, large = false }: { kinds: readonly KindCount[]; large?: boolean }) {
  return <span className="lw-fmap-bar" data-large={large || undefined} aria-hidden>
    {kinds.map(({ kind, count }) => <i key={kind} style={{ flexGrow: count, background: `var(--fm-${kind})` }} />)}
  </span>;
}

function Rhythm({ months, locale, still }: { months: readonly MonthCount[]; locale: Language; still: boolean }) {
  const copy = folderMapCopy[locale];
  const max = Math.max(...months.map((entry) => entry.count));
  const at = (month: string) => new Date(`${month}-01T00:00:00Z`);
  const short = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }), full = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });
  return <ol className="lw-fmap-rhythm" style={{ "--n": months.length } as CSSProperties}>
    {months.map((entry, index) => {
      const year = entry.month.slice(0, 4);
      return <li key={entry.month} data-peak={entry.count === max || undefined} data-empty={entry.count === 0 || undefined}>
        <span className="lw-fmap-rhythm-tip" aria-hidden>{entry.count}</span>
        <motion.i aria-hidden initial={still ? false : { scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.6, ease: EASE, delay: 0.02 * index }} style={{ height: `${entry.count ? Math.max(8, (entry.count / max) * 100) : 3}%` }} />
        <span className="lw-fmap-rhythm-label" aria-hidden>{index === 0 || entry.month.endsWith("-01") ? year : months.length <= 9 || index === months.length - 1 ? short.format(at(entry.month)) : ""}</span>
        <span className="sr-only">{full.format(at(entry.month))}: {counted(copy.documents, entry.count, locale)}</span>
      </li>;
    })}
  </ol>;
}

/** List kalendára: mesiac, deň a pri staršom dokumente rok. */
export function DayLeaf({ day, locale }: { day?: string; locale: Language }) {
  if (!day) return <span className="lw-fmap-leaf" data-none="" aria-hidden><b>·</b></span>;
  const date = new Date(`${day}T00:00:00Z`);
  return <span className="lw-fmap-leaf" title={formatDay(day, locale)}>
    <small>{new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(date)}</small>
    <b>{date.getUTCDate()}</b>
    <em>{day.slice(0, 4)}</em>
  </span>;
}
