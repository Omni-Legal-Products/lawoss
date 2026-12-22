/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import { animate, useInView } from "motion/react";

/**
 * Číslo, ktoré pri prvom zobrazení dobehne od nuly. Snímky píšu priamo do textu prvku, nie cez stav Reactu:
 * sedem počítadiel naraz inak prekresľovali stránku v každom snímku počas vjazdu (trhanie, MČ 15. 12. 2026).
 */
export function CountUp({ value, still, suffix = "" }: { value: number; still: boolean; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true });
  useEffect(() => {
    // Jediný textový uzol, ktorý vykreslil React: meníme jeho hodnotu, uzol ostáva Reactu.
    const node = ref.current?.firstChild;
    if (!node) return;
    if (still || !seen) { if (still) node.nodeValue = `${value}${suffix}`; return; }
    let last = -1;
    const control = animate(0, value, { duration: 1.4, ease: [0.22, 1, 0.36, 1], onUpdate: (v) => {
      const next = Math.round(v);
      if (next !== last) { last = next; node.nodeValue = `${next}${suffix}`; }
    } });
    return () => control.stop();
  }, [value, still, seen, suffix]);
  return <span ref={ref}>{`${still ? value : 0}${suffix}`}</span>;
}
