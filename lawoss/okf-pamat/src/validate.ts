/**
 * Deterministická validácia pamäte.
 *
 * Najdôležitejšia kontrola je únik z L2 do L3: spec 0002 hovorí, že právna
 * vrstva nesmie obsahovať klientsky identifikujúce údaje prenesené zo spisu.
 * Tu sa to z vety mení na bránu.
 *
 * Kontrola rozlišuje silu zhody, lebo falošný poplach a únik nemajú rovnakú
 * cenu. Únik je porušenie mlčanlivosti; falošný poplach iba zdržuje:
 *
 *   hard   — IČO, dátum narodenia. Presný identifikátor, blokuje vždy.
 *   strong — celé meno alebo obchodná firma. Blokuje.
 *   weak   — samotné krátke priezvisko. Iba varovanie na revíziu.
 *
 * Prahy sú vedomé rozhodnutie, nie technická konštanta — meniť ich znamená
 * posúvať hranicu medzi „otravuje" a „pustí von klientsky údaj".
 */

import type { OkfRecord } from "./record.ts";
import {
  AML_REQUIRED, SCREENING_PROVISION, PERSON_KINDS, SENSITIVE_FIELDS, EVIDENCE_KINDS,
  fieldLabel, needleFields, truthDigest, FIELDS, EVENT_KINDS, canonicalEventKind, isRecordType, isoDay,
  type FieldDef, type Jurisdiction,
} from "./schema.ts";

export type Severity = "error" | "warning";

export interface Finding {
  readonly severity: Severity;
  readonly code: string;
  readonly recordId: string;
  readonly message: string;
}

/** Meno kratšie než toto sa nehľadá vôbec — spôsobilo by falošné nálezy. */
const MIN_NAME_LENGTH = 4;

/** Jednoslovné meno od tejto dĺžky sa považuje za dosť určité na blokovanie. */
const STRONG_SINGLE_TOKEN_LENGTH = 8;

type Strength = "hard" | "strong" | "weak";

interface Needle {
  readonly pattern: RegExp;
  readonly label: string;
  readonly source: string;
  readonly strength: Strength;
  /** Zhoda na kmeň mena v inom páde, nie na presný tvar. */
  readonly inflected?: true;
}

/**
 * Cyrilské a grécke znaky, ktoré vyzerajú ako latinka (koord. #116). „Nоvák"
 * s cyrilským „о" je pre človeka to isté meno; pre bránu nesmie byť iné.
 */
const CONFUSABLES: Readonly<Record<string, string>> = {
  "а": "a", "в": "b", "е": "e", "ё": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c",
  "т": "t", "у": "y", "х": "x", "і": "i", "ї": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ӏ": "l", "ԛ": "q", "ԝ": "w",
  "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t",
  "υ": "u", "χ": "x", "ω": "w", "ı": "i",
};
const CONFUSABLE_PATTERN = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "gu");

/**
 * Diakritika, veľkosť písmen, neviditeľné znaky (zero-width, soft hyphen,
 * smerové značky), široké tvary ani latinke podobné písmená iných abecied
 * nesmú byť spôsob, ako údaj prepašovať von (koord. #116).
 */
function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(CONFUSABLE_PATTERN, (c) => CONFUSABLES[c] ?? c)
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Zhoda musí sedieť na hranicu slova — „Rada" nesmie chytiť „porada". */
function atWordBoundary(body: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "u");
}

/**
 * Právne formy sa odstraňujú, aby „Gh Real Estate" chytilo aj bez „s.r.o.".
 * Najprv SK a CZ skratky, potom slovné a zahraničné formy. Tie musí od názvu
 * oddeľovať medzera alebo čiarka, inak by „ag" či „se" odsekli koniec slova.
 */
const LEGAL_FORM =
  /(?:[\s,]*(?:spol\.?\s*s\s*r\.?\s*o\.?|s\.?\s*r\.?\s*o\.?|j\.\s*s\.\s*a\.?|a\.\s*s\.?|v\.\s*o\.\s*s\.?|o\.\s*p\.\s*s\.?|z\.\s*s\.?|z\.\s*u\.?|k\.\s*s\.?|s\.\s*p\.?|n\.\s*o\.?)|[\s,]+(?:akciova spolocnost|akciova spolecnost|jednoducha spolocnost na akcie|gmbh(?:\s*&\s*co\.?\s*kg)?|ag|kg|se|ltd\.?|limited|llc|plc|inc\.?|corp\.?|kft\.?|zrt\.?|nyrt\.?|sp\.\s*z\s*o\.\s*o\.?|s\.\s*a\.?|s\.\s*p\.\s*a\.?|s\.\s*r\.\s*l\.?|b\.\s*v\.?|n\.\s*v\.?))\s*$/;

/**
 * Presný identifikátor (IČO, rodné číslo, číslo dokladu). Hľadá sa aj keď
 * je rozdelený oddeľovačmi — „291 396 43" a „750101/1234" sú tie isté údaje
 * ako bez medzery a lomítka.
 */
function exactNeedle(value: string, source: string, label: string): Needle | undefined {
  const chars = normalize(value).replace(/[^0-9a-z]/g, "");
  if (chars.length < 3) return undefined;
  const body = chars.split("").map(escapeRegex).join("[ \\u00a0/.\\-]?");
  return { pattern: atWordBoundary(body), label, source, strength: "hard" };
}

/** Dátum narodenia hľadáme v ISO aj v českom a slovenskom zápise. */
function birthDateNeedle(value: string, source: string): Needle | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!iso) return exactNeedle(value, source, value);
  const [, y, mm, dd] = iso;
  if (!y || !mm || !dd) return undefined;
  const d = String(Number(dd));
  const m = String(Number(mm));
  const local = `0?${d}\\.\\s*0?${m}\\.\\s*${y}`;
  return {
    pattern: atWordBoundary(`${escapeRegex(value.trim())}|${local}`),
    label: value,
    source,
    strength: "hard",
  };
}

/** Viacslovný údaj — adresa. Hľadá sa celý, preto je zhoda dosť určitá. */
function phraseNeedle(value: string, source: string): Needle | undefined {
  const tokens = normalize(value).split(" ").filter((t) => t.length > 0);
  if (tokens.length === 0) return undefined;
  const body = tokens.map(escapeRegex).join("\\s+");
  return { pattern: atWordBoundary(body), label: value, source, strength: "strong" };
}

function nameTokens(title: string): { all: string[]; tokens: string[]; legalForm: boolean } {
  const n = normalize(title);
  const stripped = n.replace(LEGAL_FORM, "").trim();
  const all = stripped.split(" ").filter((t) => t.length > 0);
  return { all, tokens: all.filter((t) => t.length >= 2), legalForm: stripped !== n };
}

/**
 * Meno osoby sa píše aj priezviskom napred: „Novák Ján" na karte a „Ján Novák"
 * v rozsudku je tá istá osoba. Obchodná firma poradie slov nemení.
 */
function nameOrders(all: readonly string[], person: boolean): string[][] {
  if (!person || all.length < 2 || all.length > 4) return [[...all]];
  return [[...all], [...all.slice(1), ...all.slice(0, 1)], [...all.slice(-1), ...all.slice(0, -1)]];
}

function nameNeedle(title: string, source: string): Needle | undefined {
  const { all, tokens, legalForm } = nameTokens(title);
  if (tokens.length === 0) return undefined;

  let strength: Strength;
  if (tokens.length >= 2) strength = "strong";
  else if ((tokens[0] ?? "").length >= STRONG_SINGLE_TOKEN_LENGTH) strength = "strong";
  else if ((tokens[0] ?? "").length >= MIN_NAME_LENGTH) strength = "weak";
  else return undefined;

  // Vzor sa stavia zo všetkých slov vrátane jednopísmenových — „Kolář a Klaudy"
  // by inak hľadalo „kolar\s+klaudy" a v texte, kde spojka je, nikdy nesadlo.
  // Sila sa posudzuje bez nich, aby samotné „a" nerobilo z názvu silnú jehlu.
  const body = nameOrders(all, !legalForm && all.length === tokens.length)
    .map((order) => order.map(escapeRegex).join("\\s+")).join("|");
  return { pattern: atWordBoundary(body), label: title, source, strength };
}

/**
 * Skrátené meno fyzickej osoby: „J. Novák", „J Novák" (koord. #116). Iniciála
 * s priezviskom je to isté meno, nie náhodná zhoda — blokuje ako celé meno.
 * Pri obchodnej firme (má právnu formu) sa netvorí: „G. R. Estate" nikto nepíše.
 */
function initialsNeedle(title: string, source: string): Needle | undefined {
  const { all, tokens, legalForm } = nameTokens(title);
  if (legalForm || tokens.length < 2 || tokens.length > 4 || all.length !== tokens.length) return undefined;
  const surname = tokens.at(-1) ?? "";
  if (surname.length < MIN_NAME_LENGTH) return undefined;
  const initials = tokens.slice(0, -1).map((t) => `${escapeRegex(t[0] ?? "")}\\.?`).join("\\s*");
  return { pattern: atWordBoundary(`${initials}\\s*${escapeRegex(surname)}`), label: title, source, strength: "strong" };
}

/**
 * Samotné priezvisko viacslovného mena. Samo je iba varovanie — „Novák" je
 * aj autor komentára. Keď ale v tom istom prameni sedí aj iná časť
 * identifikácie tej istej osoby (miesto narodenia, PEP funkcia…), brána
 * sa zatvorí (`escalateCombined`).
 */
function surnameNeedle(title: string, source: string): Needle | undefined {
  const { tokens, legalForm } = nameTokens(title);
  if (legalForm || tokens.length < 2) return undefined;
  const surname = tokens.at(-1) ?? "";
  if (surname.length < MIN_NAME_LENGTH) return undefined;
  return { pattern: atWordBoundary(escapeRegex(surname)), label: surname, source, strength: "weak" };
}

/**
 * Vzor slova v ktoromkoľvek páde: kmeň bez koncovej samohlásky a najviac štyri
 * písmená koncovky. „Peter" → „Petra" a „Hudec" → „Hudca" strácajú pohyblivé
 * „e", „Procházka" → „Procházce" mení k na c.
 */
function inflectedToken(token: string): string | undefined {
  const stem = token.replace(/[aeiouy]+$/, "");
  if (stem.length < 2) return undefined;
  const mobile = /^(.+[^aeiouy])[eo]([rlkc])$/.exec(stem);
  const last = (c: string): string => (c === "k" ? "[kc]" : escapeRegex(c));
  const body = mobile
    ? `${escapeRegex(mobile[1] ?? "")}[eo]?${last(mobile[2] ?? "")}`
    : `${escapeRegex(stem.slice(0, -1))}${last(stem.slice(-1))}`;
  return `${body}\\p{L}{0,4}`;
}

/**
 * Skloňované celé meno: „žaloba Jána Nováka". Zhoda na kmeň je neistá („Jana
 * Nováková" je iná osoba než „Ján Novák"), preto iba varuje a neblokuje.
 */
function inflectedNeedle(title: string, source: string): Needle | undefined {
  const { all, tokens, legalForm } = nameTokens(title);
  if (legalForm || tokens.length < 2 || tokens.length > 4 || all.length !== tokens.length) return undefined;
  const parts = tokens.map(inflectedToken).filter((p): p is string => p !== undefined);
  if (parts.length !== tokens.length) return undefined;
  const body = nameOrders(parts, true).map((order) => order.join("\\s+")).join("|");
  return { pattern: atWordBoundary(body), label: title, source, strength: "weak", inflected: true };
}

/** Všetky jehly mena osoby: celé meno, iniciála s priezviskom, samotné priezvisko, skloňované meno. */
function personNeedles(name: string, source: string): Needle[] {
  // „Mária Tajná, nar. 1970" alebo „Peter Konateľ (konateľ)" — meno je pred čiarkou či zátvorkou.
  const clean = name.split(/[,;(]/)[0] ?? name;
  return [nameNeedle(clean, source), initialsNeedle(clean, source), surnameNeedle(clean, source), inflectedNeedle(clean, source)]
    .filter((n): n is Needle => n !== undefined);
}

/** Hodnoty PEP, ktoré sú len áno/nie — nie sú identifikátorom. */
const PEP_FLAG = /^(?:ano|nie|ne|yes|no|true|false|nie je|neni|je|n\/a|-|—)$/;

function needleForField(f: FieldDef, value: string, source: string): Needle | undefined {
  if (f.canonical === "birth_date") return birthDateNeedle(value, source);
  if (f.needle === "strong") return phraseNeedle(value, source);
  return exactNeedle(value, source, value);
}

/**
 * Jehly sa berú z tabuľky polí, nie z ručného zoznamu. Nové citlivé pole je
 * tým pádom automaticky strážené — pridanie AML údaja nemôže ticho oslabiť
 * bránu tým, že sa niekto zabudne vrátiť sem.
 */
function clientNeedles(records: readonly OkfRecord[]): Needle[] {
  const out: Needle[] = [];
  for (const r of records) {
    // Identifikátory sa berú z každého záznamu spisu, nie len zo `subject` —
    // vlastný typ agenta (`person`) by inak IČO a rodné číslo prepašoval do L3.
    if (r.layer !== "L2") continue;
    const raw = r as unknown as Record<string, unknown>;
    for (const f of needleFields()) {
      const v = raw[f.canonical];
      if (typeof v !== "string" || v.trim() === "") continue;
      const n = needleForField(f, v, r.id);
      if (n) out.push(n);
    }
    if (r.type === "subject" && r.title) out.push(...personNeedles(r.title, r.id));
    // Konečný užívateľ výhod a konajúce osoby sú klientske údaje rovnako ako
    // subjekt sám (koord. #116) — prameň, ktorý menuje iba UBO, je únik.
    for (const key of ["ubo", "representatives"] as const) {
      const v = raw[key];
      const list = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
      for (const name of list) if (typeof name === "string" && name.trim()) out.push(...personNeedles(name, r.id));
    }
    // Miesto narodenia samo osobe nikoho neidentifikuje (Košice), ale spolu
    // s priezviskom áno — preto slabá jehla, ktorú zatvára `escalateCombined`.
    if (typeof raw.birth_place === "string" && raw.birth_place.trim()) {
      const n = phraseNeedle(raw.birth_place, r.id);
      if (n) out.push({ ...n, strength: "weak" });
    }
    // PEP funkcia („starosta obce Hrnčiarovce") je identifikátor; „áno/nie" nie.
    if (typeof raw.pep === "string" && !PEP_FLAG.test(normalize(raw.pep))) {
      const n = phraseNeedle(raw.pep, r.id);
      if (n) out.push(normalize(raw.pep).split(" ").length >= 2 ? n : { ...n, strength: "weak" });
    }
    // Zapojené subjekty sú údaje klientskej veci rovnako ako subjekty. Súd,
    // úrad či polícia sú ale verejné inštitúcie — ako jehla by zablokovali
    // každý L3 prameň, ktorý ich cituje.
    for (const p of r.participants ?? []) {
      if (p.name && !PUBLIC_BODY.test(normalize(p.name))) out.push(...personNeedles(p.name, r.id));
    }
    // Rodné číslo vo voľnom texte. Polia sú strážené z tabuľky, ale výrok
    // opísaný do Pravdy otázky nesie rodné číslo tretej osoby a pole preň
    // niet. Sumy ani IČO sa takto nehľadajú: osem číslic je v spise všade.
    for (const m of bodyText(r).matchAll(BIRTH_NUMBER_PATTERN_G)) {
      const n = exactNeedle(m[0], r.id, "rodné číslo v texte záznamu");
      if (n) out.push(n);
    }
  }
  return out;
}

/**
 * Názov verejnej inštitúcie (normalizovaný, bez diakritiky).
 * ponytail: slovník slov, nie register orgánov — orgán mimo zoznamu ostane
 * jehlou (prísnejšie, nie únik); doplniť slovo, ak blokuje bežný prameň.
 */
const PUBLIC_BODY =
  /(?<![\p{L}\p{N}])(?:soud|sud|urad|policie|policia|prokuratura|zastupitelstvi|ministerstvo|magistrat|sprava)(?![\p{L}\p{N}])/u;

/** Voľný text tela: Truth, História a vlastné sekcie — tie nesmú byť slepou škvrnou brány. */
function bodyText(r: OkfRecord): string {
  return [r.truth, ...r.timeline.map((e) => e.text), ...(r.sections ?? []).map((s) => `${s.heading}\n${s.body}`)].join("\n");
}

/**
 * Všetky reťazce záznamu — telo aj frontmatter (`participants`, vlastné polia,
 * `extra`). Brána úniku nesmie mať slepú škvrnu v poli, ktoré nikto nečakal.
 */
function leakText(r: OkfRecord): string {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "object" && v !== null) Object.values(v).forEach(walk);
  };
  walk(r);
  return out.join("\n");
}

function recordText(r: OkfRecord): string {
  return [r.title, r.description, r.truth, ...r.timeline.map((e) => `${e.date} ${e.text}`),
    ...(r.sections ?? []).map((s) => `${s.heading}\n${s.body}`)].join("\n");
}

/**
 * Tvar českej alebo slovenskej spisovej značky. Zámerne zhovievavý — chytá
 * preklep a iný údaj v poli (interné číslo spisu, dátum), nie každú odchýlku:
 *   CZ  `22 Cdo 2886/2023`, `91 INS 5855/2024`, `MSPH 91 INS 5855/2024-C1`,
 *       `KSBR 39 INS 1234/2020-B-5`, `I. ÚS 1234/20`, `Pl. ÚS 5/20`
 *   SK  `1Cdo/12/2024`, `8Co/123/2019`, `31K/12/2019`
 * Voliteľná skratka súdu veľkými písmenami vpredu, voliteľné `-C1` vzadu.
 */
const CASE_NUMBER_PATTERN =
  /^(?:\p{Lu}{2,6}\s+)?(?:\d{1,3}\s*\p{L}{1,6}\s*\d{1,6}\s*\/\s*\d{2,4}|\d{1,3}\s*\p{L}{1,6}\s*\/\s*\d{1,6}\s*\/\s*\d{4}|(?:Pl|IV|I{1,3})\.\s*ÚS\s*\d{1,5}\s*\/\s*\d{2,4})(?:\s*-\s*[\p{L}\d]+)*$/u;

function linkTargets(r: OkfRecord): string[] {
  const out = [
    ...(r.related ?? []),
    ...(r.supporting_evidence ?? []),
    ...(r.contradicting_evidence ?? []),
    ...(r.proves ?? []),
  ];
  if (r.subject_ref) out.push(r.subject_ref);
  if (r.claimed_by) out.push(r.claimed_by);
  for (const m of recordText(r).matchAll(/\[\[([^\]]+)\]\]/g)) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

function leakFinding(r: OkfRecord, n: Needle, nameSeverity: "error" | "warning" = "error"): Finding {
  if (n.strength === "strong" && nameSeverity === "warning") {
    return {
      severity: "warning",
      code: "L3_LEAK_NAME",
      recordId: r.id,
      message:
        `Právny prameň ${r.id} obsahuje meno „${n.label}" subjektu ${n.source}. ` +
        `Kancelária to podľa okf.config pripúšťa ako varovanie — posúď, či ho preformulovať.`,
    };
  }
  if (n.strength === "weak") {
    return {
      severity: "warning",
      code: "L3_LEAK_SUSPECT",
      recordId: r.id,
      message:
        `Právny prameň ${r.id} obsahuje „${n.label}" — zhoda so subjektom ${n.source}, ` +
        `${n.inflected ? "v inom páde alebo pri inej osobe s podobným menom" : "ale meno je krátke a môže ísť o zhodu náhodou"}. ` +
        `Posúď a buď ho prepíš, alebo nechaj.`,
    };
  }
  return {
    severity: "error",
    code: "L3_LEAK",
    recordId: r.id,
    message:
      `Právny prameň ${r.id} obsahuje identifikátor klienta „${n.label}" ` +
      `zo záznamu ${n.source}. Vrstva L3 je zdieľateľná — klientske údaje do nej nesmú.`,
  };
}

/**
 * Čiastočné meno spolu so zvyškom identifikácie (koord. #116): dve rôzne slabé
 * zhody z toho istého záznamu spisu — priezvisko a miesto narodenia, priezvisko
 * a PEP funkcia — už nie sú náhoda. Brána sa zatvára, nie varuje.
 */
function escalateCombined(r: OkfRecord, hits: readonly Needle[]): Finding | undefined {
  const bySource = new Map<string, Set<string>>();
  for (const n of hits) {
    // Skloňované meno a jeho vlastné priezvisko sú tá istá časť identifikácie, nie dve.
    if (n.strength !== "weak" || (n.inflected && hits.some((h) => h !== n && h.strength === "weak" && h.source === n.source && normalize(n.label).split(" ").includes(normalize(h.label))))) continue;
    const labels = bySource.get(n.source) ?? new Set<string>();
    labels.add(normalize(n.label));
    bySource.set(n.source, labels);
  }
  for (const [source, labels] of bySource) {
    if (labels.size < 2) continue;
    return {
      severity: "error",
      code: "L3_LEAK",
      recordId: r.id,
      message:
        `Právny prameň ${r.id} spája viac častí identifikácie osoby zo záznamu ${source} ` +
        `(${[...labels].join(", ")}). Spolu identifikujú klienta — vrstva L3 je zdieľateľná.`,
    };
  }
  return undefined;
}

export interface ValidateOptions {
  /** Dnešný dátum pre kontrolu lehôt. Vstupuje zvonka, aby boli testy deterministické. */
  readonly today?: string;
  /**
   * Závažnosť zhody celého mena v L3 podľa politiky kancelárie. Predvolene
   * chyba. Zhody identifikátorov (`hard`) sa týmto nemenia nikdy.
   */
  readonly nameLeakSeverity?: "error" | "warning";
}

/** Roly, pri ktorých vzniká identifikačná povinnosť. */
const IDENTIFIED_ROLES = ["client", "representative", "ubo"] as const;

/** Vzor českého a slovenského rodného čísla — šesť číslic, voliteľné lomítko, koncovka. */
const BIRTH_NUMBER_PATTERN = /\b\d{6}\s?\/\s?\d{3,4}\b/;
const BIRTH_NUMBER_PATTERN_G = new RegExp(BIRTH_NUMBER_PATTERN.source, "g");

/** Popis sa dostáva do INDEX.md aj do projekcie v _STATUS.md — citlivý údaj tam nepatrí. */
function sensitiveInSummary(r: OkfRecord): Finding | undefined {
  const raw = r as unknown as Record<string, unknown>;
  if (BIRTH_NUMBER_PATTERN.test(r.description)) {
    return {
      severity: "error",
      code: "SENSITIVE_IN_SUMMARY",
      recordId: r.id,
      message:
        `Popis záznamu ${r.id} obsahuje rodné číslo. Popis sa renderuje do INDEX.md ` +
        `a do _STATUS.md — citlivý údaj patrí do poľa frontmatteru, nie do popisu.`,
    };
  }
  for (const key of SENSITIVE_FIELDS) {
    const v = raw[key];
    if (typeof v === "string" && v.trim().length >= 4 && r.description.includes(v)) {
      return {
        severity: "error",
        code: "SENSITIVE_IN_SUMMARY",
        recordId: r.id,
        message:
          `Popis záznamu ${r.id} opakuje citlivý údaj z poľa ` +
          `${fieldLabel(key, r.jurisdiction)}. Popis sa renderuje do INDEX.md a do _STATUS.md.`,
      };
    }
  }
  return undefined;
}
/** Je údaj v zázname vyplnený? Prázdny reťazec ani prázdny zoznam sa nepočíta. */
function filled(raw: Record<string, unknown>, canonical: string): boolean {
  const v = raw[canonical];
  if (v === undefined) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/**
 * Kontrola úplnosti identifikácie podľa AML predpisu jurisdikcie.
 *
 * Rieši aj zákonné alternatívy — „rodné číslo, a nebylo-li přiděleno, datum
 * narození a pohlaví" nie sú deväť povinných polí, ale osem a vetva.
 */
function amlCompleteness(r: OkfRecord): Finding | undefined {
  // Identifikačná povinnosť mieri na klienta, jeho zástupcu a konečného
  // užívateľa výhod — nie na protistranu. Hlásiť pri protistrane chýbajúce
  // rodné číslo je šum, ktorý celú kontrolu znehodnotí.
  if (!IDENTIFIED_ROLES.some((role) => role === r.role)) return undefined;
  const ruleset = AML_REQUIRED[r.jurisdiction as Jurisdiction];
  if (!ruleset) return undefined;
  const kind = PERSON_KINDS.find((k) => k === r.person_type);
  if (!kind) return undefined;

  const raw = r as unknown as Record<string, unknown>;
  const missing: string[] = [];
  for (const req of ruleset[kind]) {
    if (typeof req === "string") {
      if (!filled(raw, req)) missing.push(req);
      continue;
    }
    if (filled(raw, req.primary)) continue;
    const chybaju = req.fallback.filter((c) => !filled(raw, c));
    if (chybaju.length === 0) continue;
    missing.push(req.primary, ...chybaju);
  }
  if (missing.length === 0) return undefined;

  const keys = [...new Set(missing)].map((c) => fieldLabel(c, r.jurisdiction)).join(", ");
  const predpis =
    r.jurisdiction === "sk"
      ? "§ 7 ods. 1 zák. č. 297/2008 Z. z."
      : "§ 5 ods. 1 zák. č. 253/2008 Sb.";
  return {
    severity: "warning",
    code: "AML_INCOMPLETE",
    recordId: r.id,
    message: `Identifikácia subjektu ${r.id} nie je úplná podľa ${predpis} — chýba: ${keys}`,
  };
}

/**
 * N5 — do L3 sa nezapisuje bez overeného prameňa.
 *
 * `authority` bez `source` / `verified_via` / `verified_at` nie je prameň,
 * je to navigačný nález (napr. z komentárového korpusu) — a ten sa musí
 * najprv doveriť v primárnom prameni, inak sa v podaní citovala domnienka.
 * Chyba, nie varovanie: `write` túto istú kontrolu používa ako bránu.
 *
 * `subject` bez `source` je iba varovanie — protistrany a klienti sa
 * zakladajú aj z ústneho podania a domýšľať im zdroj by bol šum.
 */
const L3_SOURCE_FIELDS = ["source", "verified_via", "verified_at"] as const;

export function checkL3Sources(records: readonly OkfRecord[]): Finding[] {
  const out: Finding[] = [];
  for (const r of records) {
    if (r.type === "authority") {
      const missing = L3_SOURCE_FIELDS.filter(
        (f) => !String(r[f] ?? "").trim(),
      );
      if (missing.length) {
        out.push({
          severity: "error",
          code: "L3_SOURCE_MISSING",
          recordId: r.id,
          message:
            `authority ${r.id}: chýba ${missing.join(", ")} — do L3 sa nezapisuje ` +
            `bez overeného prameňa (navigácia → dooverenie v primárnom prameni)`,
        });
      }
    }
    if (r.type === "subject" && !String(r.source ?? "").trim()) {
      out.push({
        severity: "warning",
        code: "SUBJECT_SOURCE_MISSING",
        recordId: r.id,
        message: `subject ${r.id}: bez zdroja overenia (OR/ARES/register) — údaje môžu byť zastarané`,
      });
    }
  }
  return out;
}

export function validateStore(
  records: readonly OkfRecord[],
  opts: ValidateOptions = {},
): Finding[] {
  const findings: Finding[] = [];
  const ids = new Set(records.map((r) => r.id));

  const seen = new Set<string>();
  for (const r of records) {
    if (seen.has(r.id)) {
      findings.push({
        severity: "error",
        code: "DUPLICATE_ID",
        recordId: r.id,
        message: `Identifikátor ${r.id} nesie viac než jeden záznam`,
      });
    }
    seen.add(r.id);
  }

  const needles = clientNeedles(records);
  for (const r of records) {
    if (r.layer !== "L3") continue;
    const haystack = normalize(leakText(r));
    const hits = needles.filter((n) => n.pattern.test(haystack));
    // Priezvisko z mena, ktoré už sedí celé, je ten istý nález — druhé varovanie je šum.
    const decided = new Set(hits.filter((n) => n.strength !== "weak").map((n) => n.source));
    for (const n of hits) {
      if (n.strength === "weak" && decided.has(n.source)) continue;
      findings.push(leakFinding(r, n, opts.nameLeakSeverity));
    }
    const combined = escalateCombined(r, hits);
    if (combined) findings.push(combined);
  }

  for (const r of records) {
    for (const target of linkTargets(r)) {
      if (!ids.has(target)) {
        findings.push({
          severity: "error",
          code: "BROKEN_LINK",
          recordId: r.id,
          message: `Záznam ${r.id} odkazuje na neexistujúci záznam ${target}`,
        });
      }
    }
  }

  for (const r of records) {
    const last = r.timeline.at(-1);
    if (last && last.date > r.updated) {
      findings.push({
        severity: "warning",
        code: "STALE_UPDATED",
        recordId: r.id,
        message: `Záznam ${r.id} má zmena: ${r.updated}, ale história siaha do ${last.date}`,
      });
    }
  }

  for (const r of records) {
    const f = sensitiveInSummary(r);
    if (f) findings.push(f);
  }

  // Vlastný typ agenta je legitímny, ale kontroly viazané na známe typy
  // (AML, matica dôkazov, ban-list) ho obídu. Preklep `subjekt` by inak
  // ticho vypol AML kontrolu — preto varovanie, nie mlčanie.
  for (const r of records) {
    if (isRecordType(r.type)) continue;
    findings.push({
      severity: "warning",
      code: "AGENT_TYPE",
      recordId: r.id,
      message: `Záznam ${r.id} má vlastný typ „${r.type}" (vrstva L2). Kontroly známych typov sa naň nevzťahujú — ak ide o preklep, oprav typ.`,
    });
  }

  for (const r of records) {
    (r.participants ?? []).forEach((p, i) => {
      if (p.name?.trim()) return;
      findings.push({
        severity: "error",
        code: "PARTICIPANT_NAME_MISSING",
        recordId: r.id,
        message: `Zapojený subjekt č. ${i + 1} záznamu ${r.id} nemá meno (name).`,
      });
    });
  }

  // Kritické údaje sú deterministické: lehota a termín sú dátum, nie text.
  for (const r of records) {
    const dates = [...(r.deadlines ?? []).map((d) => ["deadlines", d] as const), ...(r.due !== undefined ? [["due", r.due] as const] : [])];
    for (const [field, value] of dates) {
      if (isoDay(value)) continue;
      findings.push({
        severity: "error",
        code: "DATE_INVALID",
        recordId: r.id,
        message: `Pole ${field} záznamu ${r.id} má hodnotu „${value}", ktorá nie je platný dátum RRRR-MM-DD. Lehota sa bez neho nevyhodnotí.`,
      });
    }
    if (r.matter_ref?.trim() && !CASE_NUMBER_PATTERN.test(r.matter_ref.trim())) {
      findings.push({
        severity: "warning",
        code: "CASE_NUMBER_FORMAT",
        recordId: r.id,
        message: `Spisová značka „${r.matter_ref}" záznamu ${r.id} nemá tvar spisovej značky súdu (napr. 22 Cdo 2886/2023, 1Cdo/12/2024). Over ju.`,
      });
    }
  }

  // Hodnoty mimo výpočet. Varovanie, nie chyba — OKF žiada dokument s neznámou
  // hodnotou neodmietať. Ticho sa ale stratiť nesmie: neplatný `person_type`
  // by inak bez slova vypol AML kontrolu pre ten subjekt. Našlo sa na dátach
  // z ISIR — „natural" namiesto „natural_person" a nikto si nič nevšimol.
  const povolene = (values: readonly string[]) => values.join(", ");
  for (const r of records) {
    const raw = r as unknown as Record<string, unknown>;
    for (const f of FIELDS) {
      const v = raw[f.canonical];
      if (!f.values || typeof v !== "string" || v === "" || f.values.includes(v)) continue;
      findings.push({
        severity: "warning",
        code: "UNKNOWN_VALUE",
        recordId: r.id,
        message:
          `Pole ${f.canonical} záznamu ${r.id} má hodnotu „${v}", ktorú schéma nepozná. ` +
          `Kontroly viazané na toto pole sa nevykonajú. Povolené: ${povolene(f.values)}.`,
      });
    }
    for (const e of r.timeline) {
      if (!e.kind || (EVENT_KINDS as readonly string[]).includes(canonicalEventKind(e.kind))) continue;
      findings.push({
        severity: "warning",
        code: "UNKNOWN_VALUE",
        recordId: r.id,
        message:
          `História záznamu ${r.id} má druh udalosti „${e.kind}", ktorý schéma nepozná. ` +
          `Povolené: ${povolene(EVENT_KINDS)}.`,
      });
    }
  }

  // Väzba tvrdenie ↔ dôkaz musí sedieť z oboch strán. Jednosmerne vedená
  // väzba sa po pár mesiacoch rozíde a matica potom ukáže dôkaz, ktorý
  // k tvrdeniu nevedie — alebo tvrdenie bez opory, ktorá v spise je.
  const dokazy = new Map(records.filter((r) => r.type === "evidence").map((r) => [r.id, r]));
  const tvrdenia = new Map(records.filter((r) => r.type === "claim").map((r) => [r.id, r]));

  for (const [id, claim] of tvrdenia) {
    const uvedene = [...(claim.supporting_evidence ?? []), ...(claim.contradicting_evidence ?? [])];
    for (const eId of uvedene) {
      const e = dokazy.get(eId);
      if (!e) continue; // rozbitý odkaz rieši BROKEN_LINK
      if ((e.proves ?? []).includes(id)) continue;
      findings.push({
        severity: "warning",
        code: "LINK_ASYMMETRY",
        recordId: id,
        message: `Tvrdenie ${id} sa opiera o dôkaz ${eId}, ale ${eId} tvrdenie ${id} neuvádza v poli k preukázaniu.`,
      });
    }
  }

  for (const [id, e] of dokazy) {
    for (const cId of e.proves ?? []) {
      const claim = tvrdenia.get(cId);
      if (!claim) continue;
      const uvedene = [...(claim.supporting_evidence ?? []), ...(claim.contradicting_evidence ?? [])];
      if (uvedene.includes(id)) continue;
      findings.push({
        severity: "warning",
        code: "LINK_ASYMMETRY",
        recordId: id,
        message: `Dôkaz ${id} má preukazovať tvrdenie ${cId}, ale ${cId} ho medzi dôkazmi neuvádza.`,
      });
    }
  }

  const today = opts.today ?? new Date().toISOString().slice(0, 10);

  const ulohy = new Map(records.filter((r) => r.type === "task").map((r) => [r.id, r]));

  // Zacyklený plán si nikto nevšimne — úlohy sa navzájom čakajú donekonečna.
  const stav = new Map<string, "open" | "done">();
  const vCykle = new Set<string>();
  const navstiv = (id: string, cesta: string[]): void => {
    if (stav.get(id) === "done") return;
    if (stav.get(id) === "open") {
      for (const x of cesta.slice(cesta.indexOf(id))) vCykle.add(x);
      return;
    }
    stav.set(id, "open");
    for (const d of ulohy.get(id)?.depends_on ?? []) {
      if (ulohy.has(d)) navstiv(d, [...cesta, id]);
    }
    stav.set(id, "done");
  };
  for (const id of ulohy.keys()) navstiv(id, []);
  for (const id of [...vCykle].sort()) {
    findings.push({
      severity: "error",
      code: "TASK_CYCLE",
      recordId: id,
      message: `Úloha ${id} je súčasťou cyklu závislostí — plán sa nedá dokončiť.`,
    });
  }

  for (const [id, t] of ulohy) {
    if (t.state === "blocked") {
      const blokuje = (t.depends_on ?? []).some((d) => ulohy.get(d)?.state !== "done");
      if (!blokuje) {
        findings.push({
          severity: "warning",
          code: "TASK_BLOCKED_WITHOUT_BLOCKER",
          recordId: id,
          message: `Úloha ${id} je blokovaná, ale žiadna jej závislosť nie je otvorená — blokovaná úloha bez blokátora je zabudnutá úloha.`,
        });
      }
    }
    const due = t.due ? isoDay(t.due) : undefined;
    if (due && due < today && t.state !== "done") {
      findings.push({
        severity: "warning",
        code: "TASK_OVERDUE",
        recordId: id,
        message: `Úloha ${id} mala byť hotová do ${t.due}.`,
      });
    }
  }

  // Spec 0002 žiada, aby L3 niesla jurisdikciu a časovú platnosť. Jurisdikcia
  // tam bola od začiatku, platnosť nie — bez nej systém nerozozná zastaranú
  // citáciu a to je chyba, ktorá sa v podaní pozná neskoro.
  for (const r of records) {
    if (r.type !== "authority") continue;

    if (r.effective_to && r.effective_to < today) {
      findings.push({
        severity: "warning",
        code: "AUTHORITY_STALE",
        recordId: r.id,
        message: `Prameň ${r.id} platil do ${r.effective_to} — citácia môže mieriť na zrušené znenie.`,
      });
    }

    if (!r.verified_at && !r.verified_against && (r.verified ?? []).length === 0) {
      findings.push({
        severity: "warning",
        code: "AUTHORITY_UNVERIFIED",
        recordId: r.id,
        message:
          `Prameň ${r.id} nenesie stopu overenia (overené dňa / proti čomu). ` +
          `Prameň bez stopy overenia je dohad, nie prameň.`,
      });
    }

    for (const zdroj of r.sources ?? []) {
      const text = zdroj.title ?? "";
      if (!/\bSb\.|\bZ\.\s?z\./.test(text)) continue; // judikát sa ako predpis nekontroluje
      if (/č\.\s?\d+\s?\/\s?\d{4}/.test(text)) continue;
      findings.push({
        severity: "warning",
        code: "CITATION_INCOMPLETE",
        recordId: r.id,
        message: `Prameň ${r.id}: citácia „${text}" odkazuje na predpis, ale neuvádza jeho číslo a rok.`,
      });
    }
  }

  findings.push(...checkL3Sources(records));

  const screenings = records.filter((r) => r.type === "screening");

  // Priebežná kontrola. Preverenie s uplynutou platnosťou treba zopakovať.
  for (const r of screenings) {
    if (r.valid_until && r.valid_until < today) {
      findings.push({
        severity: "warning",
        code: "AML_EXPIRED",
        recordId: r.id,
        message:
          `Preverenie ${r.id} platilo do ${r.valid_until} a je po lehote. ` +
          `AML predpis${SCREENING_PROVISION[r.jurisdiction as Jurisdiction] ? ` (${SCREENING_PROVISION[r.jurisdiction as Jurisdiction]})` : ""} ` +
          `vyžaduje priebežnú kontrolu — zopakuj a založ nový záznam.`,
      });
    }
  }

  // Atribúcia tvrdenia podľa OKF: `[^id]` v texte je kľúč do `sources[].id`.
  // Poznámka bez prameňa je presne tá chyba, kvôli ktorej vznikol zákaz
  // neoverených prameňov — veta vyzerá podložene a nie je. Preto chyba.
  for (const r of records) {
    const ids = new Set((r.sources ?? []).map((z) => z.id).filter((x): x is string => !!x));
    const text = bodyText(r);
    const pouzite = new Set([...text.matchAll(/\[\^([^\]\s]+)\]/g)].map((m) => m[1] ?? ""));
    for (const label of pouzite) {
      if (ids.has(label)) continue;
      findings.push({
        severity: "error",
        code: "CITATION_UNRESOLVED",
        recordId: r.id,
        message:
          `Záznam ${r.id} sa odvoláva na prameň [^${label}], ktorý v \`sources\` nemá ` +
          `položku s týmto id. Tvrdenie vyzerá podložene a nie je.`,
      });
    }
    // Duplicitné id by tichým výberom prvého prepísalo atribúciu.
    const vsetky = (r.sources ?? []).map((z) => z.id).filter((x): x is string => !!x);
    for (const dup of vsetky.filter((x, i) => vsetky.indexOf(x) !== i)) {
      findings.push({
        severity: "error",
        code: "SOURCE_ID_DUPLICATE",
        recordId: r.id,
        message: `Záznam ${r.id} má v \`sources\` id „${dup}" viackrát — poznámka pod čiarou by nevedela, na ktorý mieri.`,
      });
    }
  }

  // Uplynutá lehota. Tabuľka lehôt ju inak ukazuje medzi budúcimi a nikto sa
  // nedozvie, či bola splnená alebo zmeškaná. Úloha po termíne sa hlásila,
  // lehota nie — pritom zmeškaná procesná lehota sa dohnať nedá.
  for (const r of records) {
    if (r.status !== "active") continue;
    for (const d of r.deadlines ?? []) {
      const day = isoDay(d);
      if (!day || day >= today) continue; // neplatný dátum hlási DATE_INVALID
      findings.push({
        severity: "warning",
        code: "DEADLINE_PASSED",
        recordId: r.id,
        message:
          `Lehota ${d} záznamu ${r.id} uplynula. Ak bola splnená, zapíš to do histórie ` +
          `a lehotu odstráň; ak nie, rieš ju hneď.`,
      });
    }
  }

  // Pravda zmenená mimo nástroja. Brána atomicity beží v ceste zápisu, takže
  // ručnú úpravu v Obsidiane nemá ako zachytiť — odtlačok je jediné miesto,
  // kde sa to dá dodatočne všimnúť. Varovanie, nie chyba: úprava rukou je
  // legitímna, chýba jej len riadok Histórie.
  for (const r of records) {
    if (!r.truth_digest) continue;
    if (r.truth_digest === truthDigest(r.truth)) continue;
    findings.push({
      severity: "warning",
      code: "TRUTH_EDITED_OUTSIDE",
      recordId: r.id,
      message:
        `Pravda záznamu ${r.id} sa zmenila mimo nástroja — v Histórii k tomu ` +
        `nemusí byť riadok. Doplň ho, alebo zápis zopakuj cez okf-memory write.`,
    });
  }

  // Preverenie (kontrola) klienta — v ČR § 9 zák. č. 253/2008 Sb.; § 8 upravuje
  // vykonanie identifikácie, nie kontrolu. Protistrana pod povinnosť nespadá.
  for (const r of records) {
    if (r.type !== "subject" || r.role !== "client") continue;
    if (!screenings.some((p) => p.subject_ref === r.id)) {
      findings.push({
        severity: "warning",
        code: "AML_MISSING",
        recordId: r.id,
        message: `Klient ${r.id} nemá žiadny záznam o preverení (typ screening).`,
      });
    }
  }

  // Varovanie patrí tam, kde by kontrola úplnosti reálne bežala — teda kde
  // niekto AML identifikáciu naozaj vedie (`typ_osoby`). Subjekt bez nej je
  // len údaj o tom, kto je protistrana, nie AML záznam.
  // Insolvencia klienta je dôvod pozrieť sa na konflikt záujmov — nie zákaz,
  // ale vec, ktorú si advokát má všimnúť skôr než protistrana.
  for (const r of records) {
    if (r.type !== "subject" || r.role !== "client") continue;
    if (!/insolven|konkurz|konkurs|likvid/i.test(r.capacity_notes ?? "")) continue;
    findings.push({
      severity: "warning",
      code: "CAPACITY_CONFLICT_CHECK",
      recordId: r.id,
      message:
        `Klient ${r.id} má v poznámkach k spôsobilosti „${r.capacity_notes}". ` +
        `Over konflikt záujmov skôr, než ho nájde protistrana.`,
    });
  }

  const unverified = records.find(
    (r) =>
      r.type === "subject" &&
      PERSON_KINDS.some((k) => k === r.person_type) &&
      IDENTIFIED_ROLES.some((role) => role === r.role) &&
      AML_REQUIRED[r.jurisdiction as Jurisdiction] === undefined,
  );
  if (unverified) {
    findings.push({
      severity: "warning",
      code: "AML_RULESET_UNVERIFIED",
      recordId: unverified.id,
      message:
        `Pre jurisdikciu ${unverified.jurisdiction} nie je overená povinná identifikačná sada, ` +
        `takže sa úplnosť nekontroluje. Doplní advokát danej jurisdikcie.`,
    });
  } else {
    for (const r of records) {
      if (r.type !== "subject") continue;
      const f = amlCompleteness(r);
      if (f) findings.push(f);
    }
  }

  return findings;
}
