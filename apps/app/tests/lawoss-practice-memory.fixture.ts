/**
 * Syntetická prax pre stránku „Pamäť“: kancelária (pravidlá, poučenie, pramene, jeden „necitovať“), dvaja klienti
 * a tri prípady. Ilustračné údaje, nie skutočné osoby ani pramene. Kancelária a klient sú zdieľané viacerými
 * prípadmi, aby test overil, že sa ten istý súbor započíta raz.
 */
import { newRecord } from "../../../lawoss/okf-pamat/src/index.ts";
import type { OkfRecord } from "../../../lawoss/okf-pamat/src/record.ts";
import type { MatterInput } from "../../../lawoss/okf/read";

type Init = { id: string; type: string; title: string; truth: string; created: string; updated: string; history: [string, string][]; status?: string; human?: string; proposal?: true };
const record = (i: Init): OkfRecord => {
  const r = newRecord({ id: i.id, type: i.type, jurisdiction: "sk", title: i.title, description: i.title, created: i.created, updated: i.updated, truth: i.truth,
    timeline: i.history.map(([date, text]) => ({ date, text })), ...(i.status ? { status: i.status } : {}),
    ...(i.human ? { verified: [{ by: "JUDr. Eva Testová", at: `${i.human}T09:00:00Z`, type: "human" as const }] } : {}) });
  if (i.proposal) r.extra = { generated: "assistant" };
  return r;
};

const OFFICE = "Office";
const office: [Init, string][] = [
  [{ id: "R-101", type: "rule", title: "Podania podpisuje len partner", truth: "Každé podanie na súd schvaľuje a podpisuje partner kancelárie.", created: "2026-06-02", updated: "2026-11-20", human: "2026-11-20",
    history: [["2026-11-20", "Doplnené aj elektronické podania cez schránku."], ["2026-06-02", "Pravidlo prijaté na porade kancelárie."]] }, "R-101-podania.md"],
  [{ id: "R-102", type: "rule", title: "Lehoty zapisovať do kalendára do 24 hodín", truth: "Každú lehotu z doručenej písomnosti treba do 24 hodín zapísať do spoločného kalendára.", created: "2026-07-15", updated: "2026-12-03", human: "2026-12-03",
    history: [["2026-12-03", "Sprísnené zo 48 na 24 hodín."], ["2026-07-15", "Pravidlo prijaté."]] }, "R-102-lehoty.md"],
  [{ id: "L-004", type: "lesson", title: "Pri stavebných veciach vyžiadať preberací protokol", truth: "Bez protokolu sa ťažko preukazuje prevzatie diela bez výhrad.", created: "2026-09-12", updated: "2026-09-12",
    history: [["2026-09-12", "Poučenie z veci 2026-007."]] }, "L-004-protokol.md"],
  [{ id: "L-005", type: "lesson", title: "Predžalobnú výzvu posielať aj e-mailom", truth: "Doporučená zásielka sa vrátila neprevzatá; e-mail pomohol preukázať vedomosť dlžníka.", created: "2026-10-21", updated: "2026-12-09", human: "2026-12-09",
    history: [["2026-12-09", "Doplnená druhá vec, kde to pomohlo."], ["2026-10-21", "Poučenie z veci 2026-009."]] }, "L-005-vyzva.md"],
  [{ id: "A-001", type: "authority", title: "Interný výťah k vadám diela", truth: "Výťah, ktorý kancelária používa pri sporoch o vady diela.", created: "2026-05-10", updated: "2026-11-28", human: "2026-11-28",
    history: [["2026-11-28", "Aktualizované na nové vydanie."], ["2026-05-10", "Prameň zaradený."]] }, "A-001-vady.md"],
  [{ id: "A-002", type: "authority", title: "Starší rozsudok o reklamačnej lehote", truth: "Prekonaný novším rozhodnutím; necitovať.", created: "2026-04-01", updated: "2026-11-14", status: "banned", human: "2026-11-14",
    history: [["2026-11-14", "Označené necitovať."]] }, "A-002-starsi.md"],
];
const clients = {
  "Klienti/Novák": { title: "Ján Novák", records: [[{ id: "K-001", type: "rule", title: "Komunikovať len e-mailom", truth: "Klient si neželá telefonáty.", created: "2026-10-01", updated: "2026-10-01", history: [["2026-10-01", "Dohodnuté pri prevzatí veci."]] }, "K-001-email.md"],
    [{ id: "K-002", type: "decision", title: "Klient chce zmier pred súdom", truth: "Uprednostní dohodu, ak protistrana uhradí istinu.", created: "2026-11-25", updated: "2026-12-10", human: "2026-12-10",
      history: [["2026-12-10", "Klient potvrdil hranicu na stretnutí."], ["2026-11-25", "Prvá konzultácia."]] }, "K-002-zmier.md"]] as [Init, string][] },
  "Klienti/Horec": { title: "Stavby Horec s.r.o.", records: [] as [Init, string][] },
};
const matters: { path: string; client: keyof typeof clients; title: string; records: Init[] }[] = [
  { path: "Klienti/Novák/2026-014 Novák proti Stavby", client: "Klienti/Novák", title: "2026-014 Novák proti Stavby", records: [
    { id: "M-001", type: "matter", title: "Vady strechy", truth: "Spor o vady diela.", created: "2026-11-10", updated: "2026-12-08", history: [["2026-12-08", "Doplnená výška nároku."], ["2026-11-18", "Prvé posúdenie."], ["2026-11-10", "Vec prevzatá."]] },
    { id: "R-001", type: "decision", title: "Najprv predžalobná výzva", truth: "Pred žalobou výzva s lehotou 15 dní.", created: "2026-12-05", updated: "2026-12-05", human: "2026-12-05", history: [["2026-12-05", "Schválené s klientom."]] },
    { id: "Q-001", type: "question", title: "Bola reklamácia včas?", truth: "Treba overiť dátum oznámenia vád.", created: "2026-12-08", updated: "2026-12-08", proposal: true, history: [["2026-12-08", "Otázka z porady."]] },
  ] },
  { path: "Klienti/Novák/2026-019 Novák nájom", client: "Klienti/Novák", title: "2026-019 Novák nájom", records: [
    { id: "M-001", type: "matter", title: "Nájom bytu", truth: "Výpoveď z nájmu.", created: "2026-12-01", updated: "2026-12-11", history: [["2026-12-11", "Doručená výpoveď."], ["2026-12-01", "Vec prevzatá."]] },
  ] },
  { path: "Klienti/Horec/2026-021 Horec pohľadávka", client: "Klienti/Horec", title: "2026-021 Horec pohľadávka", records: [
    { id: "M-001", type: "matter", title: "Neuhradená faktúra", truth: "Pohľadávka z faktúry.", created: "2026-10-05", updated: "2026-11-30", history: [["2026-11-30", "Odoslaná výzva."], ["2026-10-05", "Vec prevzatá."]] },
    { id: "S-001", type: "subject", title: "Dlžník", truth: "Obchodná spoločnosť.", created: "2026-10-05", updated: "2026-10-05", history: [] },
  ] },
];

export function practiceMemoryInputs(): MatterInput[] {
  return matters.map((matter) => {
    const client = clients[matter.client];
    const recordFiles: Record<string, string> = {};
    const records: OkfRecord[] = [];
    for (const init of matter.records) { records.push(record(init)); recordFiles[init.id] = `${matter.path}/memory/${init.id}.md`; }
    for (const [init, file] of client.records) { records.push(record(init)); recordFiles[init.id] = `${matter.client}/memory/${file}`; }
    for (const [init, file] of office) { records.push(record(init)); recordFiles[init.id] = `${OFFICE}/memory/${file}`; }
    return { path: matter.path, cardFrontmatter: { title: matter.title }, clientTitle: client.title, records, recordFiles, scopePaths: [matter.path, matter.client, OFFICE] };
  });
}
