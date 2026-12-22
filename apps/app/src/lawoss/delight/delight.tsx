/** @jsxImportSource react */
/**
 * Malé animované detaily appky (MČ 22. 12. 2026). Spoločné pre Dnes, Nastavenia a ďalšie prehľady.
 * Pravidlá: konečný stav je už v prvom HTML (SSR, testy, čítačky), pohyb beží raz a krátko, nič sa neopakuje
 * v pokoji a pri „obmedziť pohyb“ sa ukáže rovno výsledok. Štýly: lawoss/theme/lawoss-delight.css.
 */
import { useLayoutEffect, useRef } from "react";

const COUNT_MS = 650;
/** Posledná ukázaná hodnota počítadla: návrat na stránku nepočíta znova od nuly, zmena prejde zo starej na novú. */
const shown = new Map<string, number>();

const reducedMotion = (): boolean => typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Hodnota počítadla v čase `progress` (0 až 1) s dobehom; koniec je vždy presná hodnota. */
export function countAt(from: number, to: number, progress: number): number {
  if (progress >= 1) return to;
  return Math.round(from + (to - from) * (1 - (1 - Math.max(0, progress)) ** 3));
}

/**
 * Číslo, ktoré raz dobehne na svoju hodnotu. Snímky píšu priamo do prvku, nie cez stav Reactu (trhanie, MČ 15. 12. 2026).
 * `id` je stále meno počítadla (nie obsah spisu): pri návrate na stránku nepočíta znova. Bez neho počíta pri každom otvorení.
 */
export function CountUp({ id, value, suffix = "", ms = COUNT_MS }: { id?: string; value: number; suffix?: string; ms?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(0);
  useLayoutEffect(() => {
    const node = ref.current;
    const from = id === undefined ? last.current : shown.get(id) ?? 0;
    last.current = value;
    if (id !== undefined) shown.set(id, value);
    if (!node || from === value || reducedMotion()) return;
    let frame = 0;
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const progress = (now - start) / ms;
      node.textContent = `${countAt(from, value, progress)}${suffix}`;
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    node.textContent = `${from}${suffix}`;
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); node.textContent = `${value}${suffix}`; };
  }, [id, value, suffix, ms]);
  return <span ref={ref} className="lw-count-up">{`${value}${suffix}`}</span>;
}

/** Fajka, ktorá sa raz dokreslí v krúžku: „hotovo“, „nič nečaká“. */
export function DrawnCheck({ size = 28, className }: { size?: number; className?: string }) {
  return <svg className={className ? `lw-drawn-check ${className}` : "lw-drawn-check"} width={size} height={size} viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="14" cy="14" r="12" pathLength={1} />
    <path d="m8.8 14.4 3.7 3.7 7-7.6" pathLength={1} />
  </svg>;
}

export type DayPart = "morning" | "day" | "evening" | "night";
export function dayPart(hour: number): DayPart {
  if (hour < 5 || hour >= 22) return "night";
  if (hour < 10) return "morning";
  return hour < 18 ? "day" : "evening";
}

/** Slnko alebo mesiac pri pozdrave podľa hodiny; pri otvorení raz vyjde nad obzor. */
export function DaySky({ hour }: { hour: number }) {
  const part = dayPart(hour);
  return <svg className="lw-day-sky" data-part={part} width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden>
    {part === "night" || part === "evening" ? <>
      <path className="lw-day-sky-body" d="M26.5 23.6A10 10 0 0 1 15.2 10.4a10.4 10.4 0 1 0 11.3 13.2Z" />
      <path className="lw-day-sky-star" d="M28 8.5v4M26 10.5h4" />
      <path className="lw-day-sky-star" d="M33 16.5v2.6M31.7 17.8h2.6" />
    </> : <>
      <g className="lw-day-sky-rays">{Array.from({ length: 8 }, (_, i) => <path key={i} d="M20 5.5v3.4" transform={`rotate(${i * 45} 20 20)`} />)}</g>
      <circle className="lw-day-sky-body" cx="20" cy="20" r="6.6" />
    </>}
    {part === "morning" ? <path className="lw-day-sky-horizon" d="M5 34.5h30" /> : null}
  </svg>;
}
