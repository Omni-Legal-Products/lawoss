/** @jsxImportSource react */
/**
 * Stránka „Pamäť“ (nápad #68, rozhodnutie MČ 11. 12. 2026): čo LAWOSS vie o praxi a z čoho vychádza.
 * Tri vrstvy pamäte ako sklenené tabule nad sebou, rytmus zápisov, kto za záznamami stojí, os posledných zápisov,
 * pamäť kancelárie a klientov. Dáta sú z toho istého prehľadu ako Dnes (`memory-model.ts`), nič nezapisuje.
 * Lehoty, úlohy a stav veci tu nie sú; tie má Dnes a Prípad. Pohyb je dekoratívny, raz pri zobrazení,
 * a pri `prefers-reduced-motion` sa stránka ukáže hneď v konečnom stave.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AnimatePresence, animate, motion, useInView, useReducedMotion } from "motion/react";
import { BookOpen, Building2, ChevronDown, FolderOpen, GraduationCap, Lightbulb, ScrollText, ShieldBan, Users } from "lucide-react";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { OkfPage } from "../../domains/okf-page";
import { today } from "../../okf/read-model";
import { buildMemoryModel, type MemoryEvent, type MemoryItem, type MemoryLayer, type MemoryModel, type OfficeGroup, type Verified } from "../memory-model";
import { clientOverviewLink } from "../links";
import { litePageProps } from "../state-text";
import "./okf-glass.css";
import "./memory.css";

type Text = (key: string, params?: Record<string, string | number>) => string;
const memoryText = (locale: Language): Text => (key, params) => t(`lawoss.memory.${key}`, locale, params);
const EASE = [0.22, 1, 0.36, 1] as const;
const INTL: Record<Language, string> = { sk: "sk-SK", cs: "cs-CZ", en: "en-GB", de: "de-DE" };

export function MemoryPage() {
  const locale = useLocale();
  return <OkfPage {...litePageProps(locale)} hasContent={() => true}>
    {(data) => <MemoryView model={buildMemoryModel(data)} locale={locale} todayIso={today()} />}
  </OkfPage>;
}

export function MemoryView({ model, locale, todayIso }: { model: MemoryModel; locale: Language; todayIso: string }) {
  const text = memoryText(locale);
  const still = useReducedMotion() ?? false;
  const rules = model.office.rules.length + model.office.lessons.length;
  const live = model.verification.human + model.verification.machine + model.verification.proposal + model.verification.none;
  const human = live ? Math.round((model.verification.human / live) * 100) : 0;
  return <div className="lw-memory" data-lawoss-lite="memory" data-still={still || undefined}>
    <header className="lw-mem-hero">
      <motion.div className="lw-mem-hero-text" initial={still ? false : { opacity: 0, y: 14, filter: "blur(6px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} transition={{ duration: 0.8, ease: EASE }}>
        <p className="lw-mem-eyebrow">{text("eyebrow")}</p>
        <h1>{text("title")}</h1>
        <p className="lw-mem-lead">{text("lead")}</p>
        <dl className="lw-mem-kpis">
          <Kpi label={text("kpi_rules")} value={rules} still={still} index={0} />
          <Kpi label={text("kpi_sources")} value={model.office.sources.length} still={still} index={1} />
          <Kpi label={text("kpi_clients")} value={model.clients.filter((c) => c.records + c.matterRecords > 0).length} still={still} index={2} />
          <Kpi label={text("kpi_verified")} value={human} suffix="%" still={still} index={3} gold />
        </dl>
      </motion.div>
      <LayerStack model={model} text={text} still={still} locale={locale} />
    </header>

    {model.total === 0 ? <p className="lw-mem-panel lw-mem-empty">{text("empty")}</p> : <>
      <div className="lw-mem-duo">
        <Panel title={text("rhythm_title")} still={still} index={0}>
          <Rhythm activity={model.activity} todayIso={todayIso} locale={locale} text={text} still={still} />
        </Panel>
        <Panel title={text("trust_title")} still={still} index={1}>
          <Trust counts={model.verification} text={text} still={still} />
        </Panel>
      </div>
      <Panel title={text("timeline_title")} still={still} index={2}>
        <Timeline events={model.events} locale={locale} text={text} still={still} todayIso={todayIso} />
      </Panel>
      <Panel title={text("office_title")} note={text("office_note")} still={still} index={3} className="lw-mem-office">
        <OfficeMemory model={model} text={text} still={still} locale={locale} />
      </Panel>
      {model.clients.length > 0 && <Panel title={text("clients_title")} note={text("clients_note")} still={still} index={4}>
        <Clients clients={model.clients} text={text} still={still} locale={locale} />
      </Panel>}
    </>}
    <footer className="lw-mem-footer">{text("footer")}</footer>
  </div>;
}

function Panel({ title, note, children, still, index, className }: { title: string; note?: string; children: ReactNode; still: boolean; index: number; className?: string }) {
  return <motion.section className={`lw-mem-panel${className ? ` ${className}` : ""}`}
    initial={still ? false : { opacity: 0, y: 24 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: "-40px" }}
    transition={{ duration: 0.7, ease: EASE, delay: 0.05 * index }}>
    <h2>{title}</h2>
    {note && <p className="lw-mem-note">{note}</p>}
    {children}
  </motion.section>;
}

/**
 * Číslo, ktoré pri prvom zobrazení dobehne od nuly. Snímky píšu priamo do textu prvku, nie cez stav Reactu:
 * sedem počítadiel naraz inak prekresľovali stránku v každom snímku počas vjazdu (trhanie, MČ 15. 12. 2026).
 */
function CountUp({ value, still, suffix = "" }: { value: number; still: boolean; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true });
  useEffect(() => {
    // Jediný textový uzol, ktorý vykreslil React: meníme jeho hodnotu, uzol ostáva Reactu.
    const node = ref.current?.firstChild;
    if (!node) return;
    if (still || !seen) { if (still) node.nodeValue = `${value}${suffix}`; return; }
    let last = -1;
    const control = animate(0, value, { duration: 1.4, ease: EASE, onUpdate: (v) => {
      const next = Math.round(v);
      if (next !== last) { last = next; node.nodeValue = `${next}${suffix}`; }
    } });
    return () => control.stop();
  }, [value, still, seen, suffix]);
  return <span ref={ref}>{`${still ? value : 0}${suffix}`}</span>;
}

function Kpi({ label, value, suffix, still, index, gold }: { label: string; value: number; suffix?: string; still: boolean; index: number; gold?: boolean }) {
  return <motion.div className="lw-mem-kpi" data-gold={gold || undefined} initial={still ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease: EASE, delay: 0.25 + index * 0.08 }}>
    <dt>{label}</dt>
    <dd><CountUp value={value} still={still} suffix={suffix} /></dd>
  </motion.div>;
}

const LAYERS: readonly MemoryLayer[] = ["office", "client", "matter"];
const LAYER_ICON: Record<MemoryLayer, ReactNode> = { office: <Building2 strokeWidth={1.5} />, client: <Users strokeWidth={1.5} />, matter: <FolderOpen strokeWidth={1.5} /> };
const DOTS = 48;

/** Tri sklenené tabule nad sebou (kancelária hore): každý záznam je bod na svojej tabuli. */
function LayerStack({ model, text, still, locale }: { model: MemoryModel; text: Text; still: boolean; locale: Language }) {
  const [open, setOpen] = useState(false);
  const counts: Record<MemoryLayer, number> = { office: model.layers.office.records, client: model.layers.client.records, matter: model.layers.matter.records };
  const subtitle: Record<MemoryLayer, string> = { office: text("layer_office_note"), client: text("layer_client_note"), matter: text("layer_matter_note") };
  return <figure className="lw-mem-layers" aria-label={text("layers_title")}>
    <div className="lw-mem-stage" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} aria-hidden="true">
      <div className="lw-mem-stack">
        {LAYERS.map((layer, i) => {
          const z = (2 - i) * (open ? 84 : 62);
          return <motion.div key={layer} className="lw-mem-pane" data-layer={layer}
            initial={still ? false : { opacity: 0, z: z + 160 }} animate={{ opacity: 1, z }}
            transition={{ duration: still ? 0 : 1.1, ease: EASE, delay: still ? 0 : 0.2 + (2 - i) * 0.16 }}>
            <span className="lw-mem-pane-name">{text(`layer_${layer}`)}</span>
            <span className="lw-mem-dots">{Array.from({ length: Math.min(DOTS, counts[layer]) }, (_, d) =>
              <i key={d} />)}</span>
          </motion.div>;
        })}
      </div>
    </div>
    <figcaption>
      <p className="lw-mem-layers-title">{text("layers_title")}</p>
      <ol>{LAYERS.map((layer, i) => <motion.li key={layer} data-layer={layer}
        initial={still ? false : { opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.6, ease: EASE, delay: 0.6 + i * 0.12 }}>
        <span className="lw-mem-layer-icon">{LAYER_ICON[layer]}</span>
        <span className="lw-mem-layer-text">
          <b>{text(`layer_${layer}`)} <em><CountUp value={counts[layer]} still={still} /></em></b>
          <span>{subtitle[layer]}</span>
          {model.layers[layer].updated && <small>{text("updated", { date: formatDate(model.layers[layer].updated, locale) })}</small>}
        </span>
      </motion.li>)}</ol>
      <p className="lw-mem-note">{text("layers_note")}</p>
    </figcaption>
  </figure>;
}

const DAY_MS = 86_400_000;
const dayNumber = (iso: string): number => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY_MS);
const isoOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
const weekday = (n: number): number => (new Date(n * DAY_MS).getUTCDay() + 6) % 7;
function formatDate(iso: string, locale: Language, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" }): string {
  const time = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(time) ? new Intl.DateTimeFormat(INTL[locale], { ...options, timeZone: "UTC" }).format(time) : iso;
}

const WEEKS = 26;
/** Kalendárová heatmapa: týždne v stĺpcoch, dni v riadkoch, jedna stupnica zlatej. Bunky sa rozsvietia vlnou. */
function Rhythm({ activity, todayIso, locale, text, still }: { activity: Map<string, number>; todayIso: string; locale: Language; text: Text; still: boolean }) {
  const now = dayNumber(todayIso);
  const end = now + (6 - weekday(now)), start = end - WEEKS * 7 + 1;
  const inRange = [...activity.entries()].filter(([iso]) => { const n = dayNumber(iso); return n >= start && n <= now; });
  const max = Math.max(1, ...inRange.map(([, v]) => v));
  const total = inRange.reduce((sum, [, v]) => sum + v, 0);
  const months: { week: number; label: string }[] = [];
  let last = "";
  for (let w = 0; w < WEEKS; w++) {
    const label = formatDate(isoOf(start + w * 7), locale, { month: "short" });
    if (label !== last) { months.push({ week: w, label }); last = label; }
  }
  const days = [0, 2, 4].map((d) => ({ d, label: formatDate(isoOf(start + d), locale, { weekday: "short" }) }));
  return <figure className="lw-mem-rhythm" data-still={still || undefined}>
    <div className="lw-mem-rhythm-scroll">
      <div className="lw-mem-rhythm-grid" role="img" aria-label={text("rhythm_note", { count: total })} style={{ "--weeks": WEEKS } as CSSProperties}>
        {months.map((m) => <span key={m.week} className="lw-mem-rhythm-m" style={{ gridColumn: m.week + 2 }}>{m.label}</span>)}
        {days.map(({ d, label }) => <span key={d} className="lw-mem-rhythm-d" style={{ gridRow: d + 2 }}>{label}</span>)}
        {Array.from({ length: WEEKS * 7 }, (_, i) => {
          const w = Math.floor(i / 7), d = i % 7, n = start + w * 7 + d, v = activity.get(isoOf(n)) ?? 0;
          return <i key={i} title={`${formatDate(isoOf(n), locale)}: ${v}`} data-future={n > now || undefined} data-today={n === now || undefined} data-on={v ? "" : undefined}
            style={{ gridColumn: w + 2, gridRow: d + 2, "--v": v ? (0.35 + 0.65 * (v / max)).toFixed(2) : "0" } as CSSProperties} />;
        })}
      </div>
    </div>
    <figcaption><span>{text("rhythm_note", { count: total })}</span>
      <span className="lw-mem-legend">{text("less")}{["0", "0.45", "0.65", "0.85", "1"].map((v) => <i key={v} data-on={v === "0" ? undefined : ""} style={{ "--v": v } as CSSProperties} />)}{text("more")}</span>
    </figcaption>
  </figure>;
}

const TRUST: readonly Verified[] = ["human", "machine", "proposal", "none"];
/** Prstenec: kto za živými záznamami stojí. Segmenty sa dokreslia pri zobrazení. */
function Trust({ counts, text, still }: { counts: Record<Verified, number>; text: Text; still: boolean }) {
  const total = TRUST.reduce((sum, key) => sum + counts[key], 0);
  const r = 64, c = 2 * Math.PI * r;
  let offset = 0;
  return <figure className="lw-mem-trust">
    <svg viewBox="0 0 168 168" role="img" aria-label={TRUST.map((k) => `${text(`trust_${k}`)} ${counts[k]}`).join(", ")}>
      <circle cx="84" cy="84" r={r} className="lw-mem-trust-track" />
      {TRUST.map((key, i) => {
        const share = total ? counts[key] / total : 0;
        const length = Math.max(0, share * c - (share > 0 && share < 1 ? 4 : 0));
        const node = share > 0 && <motion.circle key={key} cx="84" cy="84" r={r} data-trust={key} className="lw-mem-trust-seg"
          strokeDasharray={`${length} ${c}`} transform={`rotate(${-90 + (offset / c) * 360} 84 84)`}
          initial={still ? false : { strokeDasharray: `0 ${c}` }} whileInView={{ strokeDasharray: `${length} ${c}` }} viewport={{ once: true }}
          transition={{ duration: 1.1, ease: EASE, delay: 0.15 + i * 0.18 }} />;
        offset += share * c;
        return node;
      })}
      <text x="84" y="86" textAnchor="middle" className="lw-mem-trust-n">{total}</text>
      <text x="84" y="106" textAnchor="middle" className="lw-mem-trust-l">{text("in_memory")}</text>
    </svg>
    <figcaption><ul>{TRUST.map((key) => <li key={key} data-trust={key}><i />{text(`trust_${key}`)}<b>{counts[key]}</b></li>)}</ul></figcaption>
  </figure>;
}

const LAYER_LABEL: Record<MemoryLayer, string> = { office: "layer_office", client: "layer_client", matter: "layer_matter" };
/** Os posledných zápisov: kalendárové lístky dátumov na zlatej niti, ktorá sa pri zobrazení dotiahne. */
function Timeline({ events, locale, text, still, todayIso }: { events: readonly MemoryEvent[]; locale: Language; text: Text; still: boolean; todayIso: string }) {
  if (!events.length) return <p className="lw-mem-empty">{text("timeline_empty")}</p>;
  return <ol className="lw-mem-timeline">
    {events.map((event, i) => <motion.li key={`${event.item.key}-${i}`} data-layer={event.item.layer}
      initial={still ? false : { opacity: 0, x: -14 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true, margin: "-20px" }}
      transition={{ duration: 0.55, ease: EASE, delay: Math.min(i, 8) * 0.06 }}>
      <time className="lw-mem-leaf" dateTime={event.date} data-today={event.date === todayIso || undefined}>
        <span>{formatDate(event.date, locale, { month: "short" })}</span>
        <b>{formatDate(event.date, locale, { day: "numeric" })}</b>
        <small>{formatDate(event.date, locale, { weekday: "short" })}</small>
      </time>
      <div className="lw-mem-entry">
        <p className="lw-mem-entry-meta">
          <span className="lw-mem-layer-chip" data-layer={event.item.layer}>{text(LAYER_LABEL[event.item.layer])}</span>
          {event.item.owner && <span className="lw-mem-owner">{event.item.owner.title}</span>}
          <code>{event.item.id}</code>
        </p>
        <b>{event.item.title}</b>
        <span>{event.text}</span>
        {event.item.verified === "human" && event.item.verifiedBy && <small className="lw-mem-seal">{text("trust_human")} · {event.item.verifiedBy}</small>}
        {event.item.verified === "proposal" && <small className="lw-mem-seal" data-trust="proposal">{text("trust_proposal")}</small>}
      </div>
    </motion.li>)}
  </ol>;
}

const GROUPS: readonly OfficeGroup[] = ["rules", "lessons", "sources", "banned", "other"];
const GROUP_ICON: Record<OfficeGroup, ReactNode> = {
  rules: <ScrollText strokeWidth={1.5} />, lessons: <Lightbulb strokeWidth={1.5} />, sources: <BookOpen strokeWidth={1.5} />,
  banned: <ShieldBan strokeWidth={1.5} />, other: <GraduationCap strokeWidth={1.5} />,
};

function OfficeMemory({ model, text, still, locale }: { model: MemoryModel; text: Text; still: boolean; locale: Language }) {
  const groups = GROUPS.filter((g) => model.office[g].length > 0);
  if (!groups.length) return <p className="lw-mem-empty">{text("office_empty")}</p>;
  return <div className="lw-mem-groups">{groups.map((group) => <section key={group} data-group={group}>
    <h3>{GROUP_ICON[group]}{text(`group_${group}`)}<span className="lw-mem-count">{model.office[group].length}</span></h3>
    <ul>{model.office[group].map((item, i) => <OfficeCard key={item.key} item={item} text={text} still={still} index={i} locale={locale} />)}</ul>
  </section>)}</div>;
}

function OfficeCard({ item, text, still, index, locale }: { item: MemoryItem; text: Text; still: boolean; index: number; locale: Language }) {
  const [open, setOpen] = useState(false);
  return <motion.li className="lw-mem-card" data-open={open || undefined} layout={!still}
    initial={still ? false : { opacity: 0, y: 12 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.5, ease: EASE, delay: Math.min(index, 6) * 0.05 }}>
    <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <span className="lw-mem-card-top"><code>{item.id}</code>
        {item.verified === "human" && <span className="lw-mem-badge" data-trust="human">{text("trust_human")}</span>}
        {item.verified === "proposal" && <span className="lw-mem-badge" data-trust="proposal">{text("trust_proposal")}</span>}
      </span>
      <b>{item.title}</b>
      {!open && item.truth && <span className="lw-mem-card-sub">{item.truth}</span>}
      <ChevronDown className="lw-mem-card-chev" strokeWidth={1.5} aria-hidden="true" />
    </button>
    <AnimatePresence initial={false}>
      {open && <motion.div className="lw-mem-card-body" initial={still ? false : { height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={still ? { opacity: 0 } : { height: 0, opacity: 0 }} transition={{ duration: 0.35, ease: EASE }}>
        {item.truth && <p className="lw-mem-truth">{item.truth}</p>}
        {item.history.length > 0 && <><p className="lw-mem-card-label">{text("history")}</p>
          <ol className="lw-mem-hist">{item.history.slice(0, 6).map((entry, i) => <li key={i}><time>{formatDate(entry.date, locale, { day: "numeric", month: "short", year: "numeric" })}</time><span>{entry.text}</span></li>)}</ol></>}
        {item.verified === "human" && item.verifiedBy && <p className="lw-mem-seal">{text("trust_human")} · {item.verifiedBy}{item.verifiedAt ? ` · ${formatDate(item.verifiedAt, locale)}` : ""}</p>}
        {item.file && <p className="lw-mem-file" title={item.file}>{item.file}</p>}
      </motion.div>}
    </AnimatePresence>
  </motion.li>;
}

/** Klienti ako pruhy: vlastná pamäť klienta (zlatá) a pamäť jeho prípadov; dĺžka voči najväčšiemu. */
function Clients({ clients, text, still, locale }: { clients: MemoryModel["clients"]; text: Text; still: boolean; locale: Language }) {
  const max = Math.max(1, ...clients.map((c) => c.records + c.matterRecords));
  const shown = useMemo(() => clients.slice(0, 12), [clients]);
  return <>
    <p className="lw-mem-legend lw-mem-clients-legend"><i data-on="" style={{ "--v": "1" } as CSSProperties} />{text("client_own")}<i data-kind="cases" />{text("client_cases")}</p>
    <ul className="lw-mem-clients">{shown.map((client, i) => <li key={client.path}>
      <Link to={clientOverviewLink(`client:${client.path}`)} className="lw-mem-client-name">{client.title}</Link>
      <span className="lw-mem-bar" aria-label={`${text("client_own")} ${client.records}, ${text("client_cases")} ${client.matterRecords}`}>
        <motion.i data-kind="own" initial={still ? false : { width: 0 }} whileInView={{ width: `${(client.records / max) * 100}%` }} viewport={{ once: true }} transition={{ duration: 0.9, ease: EASE, delay: i * 0.05 }} style={{ width: `${(client.records / max) * 100}%` }} />
        <motion.i data-kind="cases" initial={still ? false : { width: 0 }} whileInView={{ width: `${(client.matterRecords / max) * 100}%` }} viewport={{ once: true }} transition={{ duration: 0.9, ease: EASE, delay: 0.15 + i * 0.05 }} style={{ width: `${(client.matterRecords / max) * 100}%` }} />
      </span>
      <span className="lw-mem-client-n">{client.records + client.matterRecords}</span>
      {client.updated && <small>{formatDate(client.updated, locale, { day: "numeric", month: "short" })}</small>}
    </li>)}</ul>
  </>;
}
