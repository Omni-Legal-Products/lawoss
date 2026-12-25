/**
 * Detaily klienta v Prehľade (skúška 30. 11. 2026): panel „Detaily klienta“ ukazoval polia prípadu a kartu klienta
 * nečítal. Tu sú čisté funkcie nad hlavičkou `client.md`: čo sa ukáže, čo sa dá ručne doplniť a ako sa zmena zapíše
 * bez prepísania ostatných polí. Overenie v registri robí asistent v chate; karta nesie jeho výsledok.
 */
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import { parseFrontmatter } from "../../../../../lawoss/okf/src/frontmatter";

/**
 * Polia, ktoré advokát vidí a môže doplniť ručne. `legal_name` je obchodné meno alebo meno podľa registra (test 16. 12. 2026:
 * vizitka ukazovala len IČO a meno priečinka); `title` karty ostáva menom priečinka. `ico` je pri právnickej osobe IČO,
 * inak iný identifikátor.
 */
export const IDENTITY_FIELDS = ["legal_name", "ico", "address", "acts_by", "contact"] as const;
export type IdentityField = (typeof IDENTITY_FIELDS)[number];
export const CLIENT_TYPES = ["po", "fo", "fo-podnikatel", "iny"] as const;
export type ClientType = (typeof CLIENT_TYPES)[number];

export type ClientIdentity = {
  type?: ClientType;
  /** Krajina registrácie alebo identifikátora (`country`), veľkými písmenami; určuje, ktorý register sa použije. */
  country?: string;
  values: Readonly<Partial<Record<IdentityField, string>>>;
  /** `verified` len s uvedeným zdrojom; všetko ostatné je neoverené. */
  registry: { verified: boolean; source?: string; retrievedAt?: string; note?: string };
};

const clean = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};

export function clientIdentity(fields: Readonly<Record<string, string>>): ClientIdentity {
  const type = CLIENT_TYPES.find((candidate) => candidate === clean(fields.client_type));
  const source = clean(fields.registry_source);
  const values: Partial<Record<IdentityField, string>> = {};
  // Starší tvar karty: IČO v `ico`, iný identifikátor (rodné číslo sa sem nepíše) v `identifier`.
  const ico = clean(fields.ico) ?? clean(fields.identifier);
  if (ico) values.ico = ico;
  for (const field of ["legal_name", "address", "acts_by", "contact"] as const) {
    const value = clean(fields[field]);
    if (value) values[field] = value;
  }
  const country = clean(fields.country)?.toUpperCase();
  return {
    ...(type ? { type } : {}), ...(country ? { country } : {}), values,
    registry: {
      verified: clean(fields.registry_status) === "verified" && Boolean(source),
      ...(source ? { source } : {}),
      ...(clean(fields.registry_retrieved_at) ? { retrievedAt: clean(fields.registry_retrieved_at) } : {}),
      ...(clean(fields.registry_note) ? { note: clean(fields.registry_note) } : {}),
    },
  };
}

/** Jeden riadok bez riadiacich znakov; prázdna hodnota pole vyprázdni. */
export function validIdentityValue(value: string): boolean {
  return value.trim().length <= 300 && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value);
}

type Client = Pick<LegalworkServerClient, "readWorkspaceFile" | "writeWorkspaceFile">;

/**
 * Zapíše ručne zadané polia do hlavičky karty klienta. Ostatné polia, telo, BOM aj konce riadkov ostanú bajt po bajte;
 * ak sa karta medzitým zmenila, server zápis odmietne (`expectedContent`). Ručná zmena identifikačného údaja zruší
 * príznak overenia: register potvrdil pôvodnú hodnotu, nie novú.
 */
export async function writeClientIdentity(client: Client, workspace: string, path: string, changes: Readonly<Partial<Record<IdentityField | "client_type" | "country", string>>>) {
  const entries = Object.entries(changes).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  if (!entries.length) return;
  if (entries.some(([, value]) => !validIdentityValue(value))) throw new Error("invalid_value");
  const { content } = await client.readWorkspaceFile(workspace, path);
  const before = parseFrontmatter(content);
  if (!before) throw new Error("invalid_card");
  const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = lines[0]?.endsWith("\r\n") ? "\r\n" : "\n";
  let end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---" && line.startsWith("---"));
  if (end < 1) throw new Error("invalid_card");
  const set = (key: string, value: string) => {
    const line = `${key}: ${JSON.stringify(value.trim())}${eol}`;
    const indexes = lines.slice(1, end).flatMap((field, index) => new RegExp(`^${key}[ \\t]*:`).test(field) ? [index + 1] : []);
    if (indexes.length > 1) throw new Error("invalid_card");
    const index = indexes[0];
    if (index === undefined) { lines.splice(end, 0, line); end += 1; return; }
    // Viacriadková hodnota YAML (odsadený riadok pod poľom) sa neprepisuje naslepo.
    const next = lines[index + 1];
    if (index + 1 < end && next !== undefined && /^\s+\S/.test(next)) throw new Error("invalid_card");
    lines[index] = line;
  };
  let identifying = false;
  for (const [field, value] of entries) {
    // Identifikátor fyzickej osoby alebo zahraničného klienta žije v `identifier`; `ico` ostáva prázdne a neprepisuje sa ním.
    const key = field === "ico" && !before.ico?.trim() && before.identifier?.trim() ? "identifier" : field;
    const stored = before[key]?.trim() ?? "";
    if (stored === value.trim()) continue;
    set(key, value);
    if (field === "legal_name" || field === "ico" || field === "address" || field === "acts_by" || field === "client_type" || field === "country") identifying = true;
  }
  if (identifying && before.registry_status?.trim() === "verified") set("registry_status", "unverified");
  const next = lines.join("");
  if (next === content) return;
  await client.writeWorkspaceFile(workspace, { path, content: next, expectedContent: content });
}

/** Register podľa krajiny klienta; bez krajiny rozhoduje právny poriadok kancelárie (asistent sa pri nejasnosti spýta). */
export function registryHint(identity: ClientIdentity): "sk" | "cz" | "other" | "unknown" {
  if (identity.country === "SK") return "sk";
  if (identity.country === "CZ") return "cz";
  return identity.country ? "other" : "unknown";
}

/** Odkaz na register v zdroji overenia (`registry_source`), napr. „ORSR: https://…“. */
export type RegistryLink = { name: string; url: string };

const URL_RE = /https?:\/\/[^\s;,()<>"']+/gu;

/**
 * Zdroj overenia ako krátky štítok (test 15. 12. 2026: „Overené: ORSR; RPO (ORSR: https://…; RPO: https://…)“ bol
 * stena textu): mená registrov bez adries a odkazy zvlášť, aby ich prehľad schoval do malých štítkov.
 */
export function registrySummary(source: string | undefined): { names: string[]; links: RegistryLink[] } {
  if (!source?.trim()) return { names: [], links: [] };
  const links: RegistryLink[] = [];
  for (const match of source.matchAll(URL_RE)) {
    const url = match[0].replace(/[.)]+$/u, "");
    const before = source.slice(0, match.index).match(/([\p{L}\p{N}][\p{L}\p{N} .-]{0,40}?)\s*:\s*$/u)?.[1]?.trim();
    let host = url;
    try { host = new URL(url).hostname.replace(/^www\./u, ""); } catch { /* ponechá adresu */ }
    if (!links.some((link) => link.url === url)) links.push({ name: before || host, url });
  }
  const bare = source.replace(/\([^)]*\)/gu, " ").replace(URL_RE, " ").replace(/[\p{L}\p{N} .-]{1,40}:\s*(?=[;,]|$)/gu, " ");
  const names = bare.split(/[;,/&+]|\s+(?:a|and|und)\s+/u).map((name) => name.trim().replace(/[.:]+$/u, "")).filter((name) => name && name.length <= 40);
  const unique = [...new Set(names.length ? names : links.map((link) => link.name))];
  return { names: unique, links };
}

/** Adresa: obec ako hlavný riadok (za PSČ), celá adresa pod ňou; bez PSČ celá adresa. */
export function addressParts(address: string): { primary: string; secondary?: string } {
  const city = address.match(/\b\d{3}\s?\d{2}\s+([^,–\-\d][^,–]*?)(?:\s+[–-]\s+|,|$)/u)?.[1]?.trim();
  return city ? { primary: city, secondary: address } : { primary: address };
}

/** Kto koná: meno ako hlavný riadok, funkcia a spôsob konania pod ním; iniciály bez titulov. */
export function personParts(actsBy: string): { name: string; role?: string; initials: string; more: number } {
  const [first = "", ...others] = actsBy.split(";").map((part) => part.trim()).filter(Boolean);
  const split = first.match(/^(.+?)\s+[–-]\s+(.+)$/u) ?? first.match(/^([^,]+),\s*(.+)$/u);
  const name = (split?.[1] ?? first).trim();
  const role = split?.[2]?.trim();
  const words = name.split(/\s+/u).filter((word) => !/\.$/u.test(word) && /^\p{Lu}/u.test(word));
  const initials = (words.length > 1 ? words[0]![0]! + words.at(-1)![0]! : (words[0] ?? name).slice(0, 2)).toUpperCase();
  return { name, ...(role ? { role } : {}), initials, more: others.length };
}
