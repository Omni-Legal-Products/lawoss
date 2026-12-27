/**
 * Mapa priečinka klienta: čisté odvodenia nad tým, čo už prečítalo lokálne spracovanie priečinka (`IntakeFile`).
 * Nič sa nečíta navyše a nič neposudzuje model. Druh dokumentu je len podľa názvu a prípony súboru, preto ho
 * obrazovka tak aj pomenuje; čo názov nepovie, je „ostatné“, nie odhad.
 */
import type { IntakeFile } from "@legalwork/types/folder-intake";
import { isCalendarDay } from "../okf/view-rules";

export const DOC_KINDS = ["contract", "filing", "decision", "authority", "finance", "mail", "note", "image", "other"] as const;
export type DocKind = (typeof DOC_KINDS)[number];
export type FolderDoc = { path: string; name: string; kind: DocKind; day?: string;
  /** Deň je z názvu súboru; inak z poslednej zmeny na disku. */
  named: boolean };

const fold = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_-]+/gu, " ");
/** Slovenské aj české názvy (a bežné anglické); rozhoduje druh, ktorého slovo je v názve skôr („Odvolanie proti rozsudku“). */
const WORDS: readonly (readonly [DocKind, RegExp])[] = [
  ["contract", /(?:navrh\w* (?=zml|sml|doh|dod))|zmluv|smlouv|smluv|dohod|dodat(?:ok|ek|k)|\bnda\b|contract|agreement|\bvop\b/u],
  ["authority", /pln(?:a|e|ou|ych) moc|plnomocenst|splnomocn|zmocnen/u],
  ["decision", /rozsud|uznesen|usnesen|rozhodnut|platobn\w* rozkaz|platebn\w* rozkaz|\bnalez\b|\bprikaz/u],
  ["filing", /zalob|\bnavrh|vyjadren|odvolan|\bpodani|namiet|namit|staznost|stiznost|dovolan|\b(?:re|du|tri)plika|\bvyzv|oznameni/u],
  ["finance", /faktur|invoice|\bvypis|\buhrad|\bplatb|vypocet|rozpocet|uctovn|ucetni/u],
  ["mail", /\be ?mail|korespond|\bsprav[ay]\b|\bzprav[ay]\b/u],
  ["note", /\bzapis|\bpoznam|stanovisk|analyz|\breser|\bmemo/u],
  ["image", /\bscan|\bsken|\bskeny|fotograf|\bfoto|\bphoto|\bimg/u],
];
const EXTENSIONS: Readonly<Record<string, DocKind>> = { eml: "mail", msg: "mail", xlsx: "finance", xls: "finance", ods: "finance", png: "image", jpg: "image", jpeg: "image", webp: "image", tif: "image", tiff: "image", heic: "image" };

export function docKind(name: string): DocKind {
  const extension = /\.([^.]+)$/u.exec(name)?.[1]?.toLowerCase() ?? "";
  // Správa je správou, aj keď má v predmete zmluvu.
  if (EXTENSIONS[extension] === "mail") return "mail";
  const text = fold(name.replace(/\.[^.]+$/u, ""));
  const hits = WORDS.flatMap(([kind, pattern]) => { const at = text.search(pattern); return at < 0 ? [] : [{ kind, at }]; });
  return hits.sort((a, b) => a.at - b.at)[0]?.kind ?? EXTENSIONS[extension] ?? "other";
}

/** Deň z názvu súboru: `2026-03-05`, `20260305` alebo `5. 3. 2026`. */
export function namedDay(name: string): string | undefined {
  const iso = /(?<!\d)((?:19|20)\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?!\d)/u.exec(name);
  const local = iso ? null : /(?<!\d)(0?[1-9]|[12]\d|3[01])[._ ]{1,2}(0?[1-9]|1[0-2])[._ ]{1,2}((?:19|20)\d{2})(?!\d)/u.exec(name);
  const day = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : local ? `${local[3]}-${local[2]!.padStart(2, "0")}-${local[1]!.padStart(2, "0")}` : undefined;
  return day && isCalendarDay(day) ? day : undefined;
}

const localDay = (ms: number) => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

/** Dokumenty klienta (bez súborov, ktoré si píše LAWOSS sám), najnovšie prvé. Budúci dátum v názve nie je dňom vzniku. */
export function folderDocs(sources: readonly IntakeFile[], todayIso: string): FolderDoc[] {
  return sources.filter((file) => !file.helper).map((file): FolderDoc => {
    const name = file.path.slice(file.path.lastIndexOf("/") + 1);
    const named = namedDay(name);
    const day = named && named <= todayIso ? named : file.modified ? localDay(file.modified) : undefined;
    return { path: file.path, name, kind: docKind(name), named: Boolean(named && named === day), ...(day ? { day } : {}) };
  }).sort((a, b) => (b.day ?? "").localeCompare(a.day ?? "") || Number(b.named) - Number(a.named) || a.name.localeCompare(b.name, "sk"));
}

export type KindCount = { kind: DocKind; count: number };
export function kindCounts(docs: readonly Pick<FolderDoc, "kind">[]): KindCount[] {
  const counts = new Map<DocKind, number>();
  for (const doc of docs) counts.set(doc.kind, (counts.get(doc.kind) ?? 0) + 1);
  const rank = (kind: DocKind) => kind === "other" ? 1 : 0;
  return [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => rank(a.kind) - rank(b.kind) || b.count - a.count || DOC_KINDS.indexOf(a.kind) - DOC_KINDS.indexOf(b.kind));
}

/** Zberné priečinky samy nič nehovoria: mapa ukáže to, čo je v nich. */
const CONTAINER = /^(?:spisy|pripady|veci|vecy|matters|cases|projekty|projects)$/u;
export type FolderArea = { key: string; name: string; count: number; kinds: KindCount[] };

/** Oblasti mapy podľa priečinkov (v zbernom priečinku podľa jeho podpriečinkov); nad `limit` sa najmenšie zlúčia. */
export function folderAreas(docs: readonly FolderDoc[], limit = 9): FolderArea[] {
  const groups = new Map<string, FolderDoc[]>();
  for (const doc of docs) { const key = areaOf(doc.path); const list = groups.get(key); if (list) list.push(doc); else groups.set(key, [doc]); }
  const areas = [...groups].map(([key, list]): FolderArea => ({ key, name: readable(key.slice(key.lastIndexOf("/") + 1)), count: list.length, kinds: kindCounts(list) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "sk", { numeric: true }));
  return areas.length > limit ? areas.slice(0, limit - 1) : areas;
}
/** Priečinok, ktorý založil LAWOSS (`M001-uhrada-dodavok`, `01_Podklady`), sa číta ako slová; názov od advokáta ostáva, ako je. */
const readable = (name: string) => /^\d{2}_\p{L}/u.test(name) ? name.slice(3).replaceAll("_", " ") : /^[^\s]+(?:-[^\s-]+){2,}$/u.test(name) && !/^\d{4}-\d{2}/u.test(name) ? name.replaceAll("-", " ") : name;
export function areaOf(path: string): string {
  const parts = path.split("/").slice(0, -1);
  if (!parts.length) return "";
  return parts.length > 1 && CONTAINER.test(fold(parts[0]!)) ? `${parts[0]}/${parts[1]}` : parts[0]!;
}

export type AreaRect = { x: number; y: number; w: number; h: number };
/** Rozloženie mapy v percentách: delí plochu na dve časti s podobným súčtom, vždy po dlhšej strane (`ratio` = šírka : výška). */
export function areaLayout(weights: readonly number[], ratio = 3.4): AreaRect[] {
  const out: AreaRect[] = Array.from({ length: weights.length }, () => ({ x: 0, y: 0, w: 0, h: 0 }));
  const total = weights.reduce((sum, value) => sum + value, 0);
  // Malý priečinok má byť čitateľný a klikateľný; počet na dlaždici ostáva presný.
  const floor = total * 0.11;
  const size = weights.map((value) => Math.max(value, floor));
  const place = (from: number, to: number, box: AreaRect) => {
    if (to - from <= 0) return;
    if (to - from === 1) { out[from] = box; return; }
    const sum = size.slice(from, to).reduce((a, b) => a + b, 0);
    let cut = from + 1, left = size[from]!;
    while (cut < to - 1 && Math.abs(sum / 2 - (left + size[cut]!)) < Math.abs(sum / 2 - left)) left += size[cut++]!;
    const share = left / sum;
    if (box.w * ratio >= box.h) {
      place(from, cut, { ...box, w: box.w * share });
      place(cut, to, { ...box, x: box.x + box.w * share, w: box.w * (1 - share) });
    } else {
      place(from, cut, { ...box, h: box.h * share });
      place(cut, to, { ...box, y: box.y + box.h * share, h: box.h * (1 - share) });
    }
  };
  place(0, weights.length, { x: 0, y: 0, w: 100, h: 100 });
  return out;
}

export type MonthCount = { month: string; count: number };
/**
 * Koľko dokumentov pribudlo po mesiacoch, najviac `months` posledných do najnovšieho dokumentu. `null`, keď by graf
 * klamal alebo nič nepovedal: menej než dva mesiace (napr. všetko skopírované v jeden deň).
 */
export function monthlyRhythm(docs: readonly FolderDoc[], months = 18): MonthCount[] | null {
  const counts = new Map<string, number>();
  for (const doc of docs) if (doc.day) counts.set(doc.day.slice(0, 7), (counts.get(doc.day.slice(0, 7)) ?? 0) + 1);
  const known = [...counts.keys()].sort();
  const last = known.at(-1), first = known[0];
  if (!last || !first || first === last) return null;
  const [year, month] = last.split("-").map(Number) as [number, number];
  const all = Array.from({ length: months }, (_, back) => {
    const date = new Date(Date.UTC(year, month - 1 - (months - 1 - back), 1));
    const key = date.toISOString().slice(0, 7);
    return { month: key, count: counts.get(key) ?? 0 };
  });
  const from = all.findIndex((entry) => entry.count > 0);
  return all.length - from < 2 ? null : all.slice(Math.min(from, Math.max(0, all.length - 6)));
}

/** Dokumenty jedného prípadu pre jeho kartu. */
export type CaseDocuments = { count: number; kinds: KindCount[]; latest?: FolderDoc };
export function caseDocuments(docs: readonly FolderDoc[], folder: string): CaseDocuments | undefined {
  if (!folder) return undefined;
  const root = `${folder.normalize("NFC")}/`;
  return summarizeDocuments(docs.filter((doc) => doc.path.normalize("NFC").startsWith(root)));
}

function summarizeDocuments(own: readonly FolderDoc[]): CaseDocuments | undefined {
  if (!own.length) return undefined;
  const latest = own.find((doc) => doc.day);
  return { count: own.length, kinds: kindCounts(own), ...(latest ? { latest } : {}) };
}

export function caseDocumentsByPath(docs: readonly FolderDoc[], folders: readonly { path: string; folder: string }[]): Record<string, CaseDocuments> {
  if (!folders.length || !docs.length) return {};
  if (folders.length === 1) {
    const { path, folder } = folders[0]!;
    const own = caseDocuments(docs, folder);
    return own ? { [path]: own } : {};
  }
  const groups = new Map<string, FolderDoc[]>();
  for (const { folder } of folders) if (folder) groups.set(folder.normalize("NFC"), []);
  // Visit every matching ancestor in document order, including nested cases.
  for (const doc of docs) {
    const path = doc.path.normalize("NFC");
    for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", end + 1)) {
      groups.get(path.slice(0, end))?.push(doc);
    }
  }
  return Object.fromEntries(folders.flatMap(({ path, folder }) => {
    const own = summarizeDocuments(groups.get(folder.normalize("NFC")) ?? []);
    return own ? [[path, own]] : [];
  }));
}

/** Cesta od priečinka k prehľadu: čo je hotové a čo je ďalší krok. Bez údaja o priečinku ostane prvý krok neznámy. */
export type JourneyState = "scanning" | "failed" | "ready" | "unknown";
export type Journey = { folder: JourneyState; files: number; cases: number; processed: number; current: "folder" | "cases" | "process" | "done" };
export function clientJourney(folder: { state: "scanning" | "failed" | "ready"; files: number } | undefined, matters: readonly { counts: { records: number } }[]): Journey {
  const processed = matters.filter((matter) => matter.counts.records > 0).length;
  const state: JourneyState = folder?.state ?? "unknown";
  // Rozbehnutý klient (spracovaná aspoň polovica prípadov) už sprievodcu nepotrebuje; zvyšok pripomenú karty prípadov.
  const current = matters.length === 0 ? (state === "ready" ? "cases" : "folder") : processed * 2 < matters.length ? "process" : "done";
  return { folder: state, files: folder?.files ?? 0, cases: matters.length, processed, current };
}
