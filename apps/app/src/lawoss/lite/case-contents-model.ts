/**
 * Obsah spisu podľa dátumu listiny (návrh MF č. 91): čisté odvodenia nad prečítaným priečinkom klienta a záznamami prípadu.
 * Dátum je zo záznamu, z e-mailu, z textu alebo z názvu súboru. Zmena súboru na disku dátumom listiny nie je a nikdy ho nenahradí.
 */
import type { IntakeFile } from "@legalwork/types/folder-intake";
import type { RecordDocument } from "../../../../../lawoss/okf/cockpit";
import { isCalendarDay } from "../okf/view-rules";
import { docKind, namedDay, type DocKind } from "./folder-map-model";

export type DayBasis = "verified" | "record" | "mail" | "text" | "name";
export type ContentsDoc = {
  path: string; name: string; kind: DocKind; day?: string; basis?: DayBasis;
  /** Rôzne dátumy z rôznych zdrojov; prázdne, keď sedia alebo dátum overil človek. */
  conflict: string[];
  /** Strany, na ktoré odkazujú záznamy prípadu. */
  pages: { page: number; title: string }[];
  titles: string[];
};

const same = (path: string) => path.normalize("NFC").toLowerCase();

/** `records` majú cesty v priečinku klienta, rovnako ako `sources`. `folder` „“ = celý priečinok je prípad. */
export function caseContents(sources: readonly IntakeFile[], folder: string, records: readonly RecordDocument[], todayIso: string): ContentsDoc[] {
  const root = folder ? `${same(folder)}/` : "";
  const linked = new Map<string, RecordDocument[]>();
  for (const record of records) linked.set(same(record.document), [...linked.get(same(record.document)) ?? [], record]);
  return sources.filter((file) => !file.helper && same(file.path).startsWith(root)).map((file) => {
    const name = file.path.slice(file.path.lastIndexOf("/") + 1);
    const own = linked.get(same(file.path)) ?? [];
    const past = (day: string | undefined) => isCalendarDay(day) && day <= todayIso ? [day] : [];
    const recorded = (verified: boolean, basis: DayBasis) => own.flatMap((r) => r.verified === verified && isCalendarDay(r.day) ? [{ day: r.day, basis }] : []);
    const verified = recorded(true, "verified");
    const found: { day: string; basis: DayBasis }[] = verified.length ? verified : [
      ...recorded(false, "record"),
      ...past(file.written).map((day) => ({ day, basis: /\.eml$/iu.test(name) ? "mail" as const : "text" as const })),
      ...past(namedDay(name)).map((day) => ({ day, basis: "name" as const })),
    ];
    const days = [...new Set(found.map((entry) => entry.day))].sort();
    const pages = new Map<number, string>();
    for (const record of own) if (record.page && !pages.has(record.page)) pages.set(record.page, record.title);
    return { path: file.path, name, kind: docKind(name), ...found[0], conflict: days.length > 1 ? days : [],
      pages: [...pages].sort((a, b) => a[0] - b[0]).map(([page, title]) => ({ page, title })), titles: own.map((record) => record.title) };
  });
}

export type ContentsDay = { day?: string; docs: ContentsDoc[] };
/** Dni v poradí; dokumenty bez dátumu sú vždy posledné, aj pri obrátenom poradí. V jednom dni podľa názvu. */
export function contentsDays(docs: readonly ContentsDoc[], newestFirst: boolean): ContentsDay[] {
  const groups = new Map<string, ContentsDoc[]>();
  for (const doc of docs) {
    const key = doc.day ?? "";
    const group = groups.get(key);
    if (group) group.push(doc);
    else groups.set(key, [doc]);
  }
  // Only compare names within a day. Empty and single-document groups need no collator.
  let collator: Intl.Collator | undefined;
  const compareDocuments = (a: ContentsDoc, b: ContentsDoc) => {
    collator ??= new Intl.Collator("sk", { numeric: true });
    return collator.compare(a.name, b.name) || a.path.localeCompare(b.path);
  };
  for (const group of groups.values()) group.sort(compareDocuments);
  return [...groups]
    .sort(([a], [b]) => !a ? 1 : !b ? -1 : newestFirst ? b.localeCompare(a) : a.localeCompare(b))
    .map(([day, list]) => ({ ...(day ? { day } : {}), docs: list }));
}

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Všetky slová hľadania v názve, ceste, druhu, zázname alebo dátume (aj „3. 3. 2026“). */
export function searchContents(docs: readonly ContentsDoc[], query: string, words: (doc: ContentsDoc) => string): ContentsDoc[] {
  const terms = fold(query).split(/\s+/u).filter(Boolean);
  return terms.length ? docs.filter((doc) => { const text = fold([doc.path, doc.day ?? "", ...doc.titles, words(doc)].join(" ")); return terms.every((term) => text.includes(term)); }) : [...docs];
}
