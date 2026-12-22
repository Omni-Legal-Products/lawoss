/** @jsxImportSource react */
/**
 * Od priečinka k prehľadu: tri kroky klienta, ktorý ešte nemá spracované prípady (priečinok prečítaný, prípady
 * v evidencii, prípady spracované). Pás ukazuje, kde klient stojí, a dáva jedinú hlavnú akciu ďalšieho kroku.
 * Keď je všetko hotové, nezobrazí sa. Stav je len z údajov (`clientJourney`), nič si nepamätá.
 */
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, FolderSearch, Layers, Sparkles } from "lucide-react";
import type { Language } from "@/i18n";
import { counted, folderMapCopy } from "./folder-map-copy";
import type { Journey } from "./folder-map-model";
import "./pages/folder-map.css";

const EASE = [0.22, 1, 0.36, 1] as const;

export function ClientJourney({ journey, reading, locale, propose, nextCase }: {
  journey: Journey;
  /** Priečinok, ktorý sa práve číta. */
  reading?: string;
  locale: Language;
  /** Akcia návrhu prípadov (`CaseProposal`), keď klient prípady ešte nemá. */
  propose?: ReactNode;
  /** Prvý nespracovaný prípad. */
  nextCase?: { to: string; title: string };
}) {
  const copy = folderMapCopy[locale];
  const still = useReducedMotion() ?? false;
  if (journey.current === "done") return null;
  const share = journey.cases ? journey.processed / journey.cases : 0;
  const order = { folder: 0, cases: 1, process: 2 } as const;
  const at = order[journey.current];
  // Priečinok sa môže čítať znova, aj keď prípady už sú: krok to ukáže a cesta sa nevráti na začiatok.
  const folderDone = journey.folder === "ready";
  const steps = [
    { key: "folder", icon: <FolderSearch size={18} />, title: copy.stepFolder, done: folderDone, busy: journey.folder === "scanning",
      note: journey.folder === "scanning" ? <Reading reading={reading} files={journey.files} locale={locale} still={still} />
        : journey.folder === "ready" ? `${copy.folderReady} · ${counted(copy.documents, journey.files, locale)}` : journey.folder === "failed" ? copy.folderFailed : copy.folderUnknown },
    { key: "cases", icon: <Layers size={18} />, title: copy.stepCases, done: journey.cases > 0, busy: false,
      note: journey.cases > 0 ? `${copy.casesReview} · ${counted(copy.cases, journey.cases, locale)}` : copy.casesNone },
    { key: "process", icon: <Sparkles size={18} />, title: copy.stepProcess, done: false, busy: false,
      note: journey.cases > 0 ? copy.processLeft.replace("{done}", String(journey.processed)).replace("{total}", String(journey.cases)) : copy.processWait },
  ];
  return <section className="lw-journey" aria-label={copy.journey} data-lawoss-journey={journey.current}>
    <ol>
      {steps.map((step, index) => <motion.li key={step.key} data-done={step.done || undefined} data-current={index === at || undefined} data-busy={step.busy || undefined} aria-current={index === at ? "step" : undefined}
        initial={still ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE, delay: 0.08 * index }}>
        {index < 2 ? <span className="lw-journey-line" aria-hidden><motion.i initial={still ? false : { scaleX: 0 }} animate={{ scaleX: step.done ? 1 : 0 }} transition={{ duration: 0.7, ease: EASE, delay: 0.25 + 0.2 * index }} /></span> : null}
        <span className="lw-journey-mark" aria-hidden>
          {step.key === "process" && share > 0 ? <svg className="lw-journey-share" viewBox="0 0 44 44"><circle cx="22" cy="22" r="20.5" pathLength={1} strokeDasharray={`${share} 1`} transform="rotate(-90 22 22)" /></svg> : null}
          {step.done ? <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <motion.path d="M5 12.5l4.5 4.5L19 7.5" initial={still ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, ease: "easeOut", delay: 0.35 + 0.2 * index }} />
          </svg> : step.icon}
        </span>
        <span className="lw-journey-text"><b>{step.title}</b><span>{step.note}</span></span>
      </motion.li>)}
    </ol>
    {journey.current === "cases" && propose ? <div className="lw-journey-action">{propose}</div>
      : journey.current === "process" && nextCase ? <div className="lw-journey-action"><Link className="lw-today-primary lw-journey-go" to={nextCase.to} title={nextCase.title}>{copy.processGo}<ArrowRight aria-hidden size={15} /></Link>
        <span className="lw-journey-next">{nextCase.title}</span></div> : null}
  </section>;
}

function Reading({ reading, files, locale, still }: { reading?: string; files: number; locale: Language; still: boolean }) {
  const copy = folderMapCopy[locale];
  const name = reading?.split("/").at(-1);
  return <span role="status" className="lw-journey-reading">
    <span className="sr-only">{copy.reading}</span>
    <span aria-hidden>{files > 0 ? <b>{counted(copy.documents, files, locale)}</b> : null}
      <motion.span key={name ?? ""} initial={still ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>{name ? copy.readingIn.replace("{name}", name) : copy.reading}</motion.span>
    </span>
  </span>;
}
