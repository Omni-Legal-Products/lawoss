/**
 * N-A7-14 (test E2, 28. 10. 2026): v chate klienta C001 agent žiadal `external_directory` s rozsahom `…/Klienti/C002*` (vzor s lomkou a hviezdičkou na konci)
 * a karta „Pristúpiť k externému priečinku?“ nepovedala, že ide o priečinok iného klienta tej istej praxe.
 *
 * Rozhodnutie MČ 31. 10. 2026: priečinok iného klienta ani priečinok s priečinkami iných klientov sa neodmieta. Plugin
 * enginu `lawoss-linked-folders` (`externalDirectoryOtherClient` na serveri) ho nechá na karte, aj v režime YOLO, a karta
 * výrazne varuje: povie kód a meno klienta z prehľadu, pri viacerých klientoch najviac tri a počet ďalších.
 * Iba zobrazenie, o prístupe rozhoduje advokát.
 */
import { t } from "@/i18n";
import type { PendingPermission } from "@/app/types";
import { overviewFolder } from "./client-projects";
import { cleanTitle } from "./client-titles";
import { useClientNav } from "./client-nav";
import { comparable, within } from "./matter-conversations";
import { clientCode } from "./client-row";
import { nestedClientCardFolder } from "./nested-client-card";

/** Klient z prehľadu OKF: priečinok s kartou klienta (`client.md`/`klient.md`), absolútne, a jeho meno. */
export type CardClient = { folder: string; name: string };
export type OtherClientFolder = { kind: "inside"; name: string } | { kind: "several"; names: string[] } | { kind: "contains"; names: string[] } | { kind: "uncertain" };

const GLOB = /[*?]/;
/** Ako `UNCERTAIN_CHARS` na serveri: pri týchto znakoch sa nedá povedať, kam rozsah siaha. */
const UNCERTAIN = /[[\]{}$`]/;
const segments = (path: string): string[] => path.split("/").filter(Boolean);
const segmentPattern = (segment: string): RegExp =>
  new RegExp(`^${segment.replace(/[.+^$|()[\]{}\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "isu");

/** Priečinok vzoru otázky (`<priečinok>/*`, ako `patternDirectory` na serveri); iný tvar `null`. */
function patternFolder(pattern: string): string | null {
  if (!/[\\/]\*$/.test(pattern)) return null;
  return comparable(pattern.slice(0, -2).replace(/\\/g, "/") || "/");
}

/**
 * Ako `patternRelation` na serveri: `inside` = priečinok (aj vzor s `*`, `?`, `**`) je `root` alebo leží v ňom,
 * `contains` = je jeho predkom (`…/Klienti`, `…/Prax/K*`), inak `null`. Po segmentoch, bez ohľadu na veľkosť písmen.
 */
function relation(folder: string, root: string): "inside" | "contains" | null {
  const wanted = segments(folder), parts = segments(root);
  for (let index = 0; index < parts.length; index++) {
    const segment = wanted[index];
    if (segment === undefined) return "contains";
    if (segment === "**") return "inside";
    if (GLOB.test(segment) ? !segmentPattern(segment).test(parts[index]!) : segment.toLowerCase() !== parts[index]!.toLowerCase()) return null;
  }
  return "inside";
}

/**
 * Patrí rozsah otázky inému klientovi ako klient chatu? Klient = priečinok s kartou (spisy klienta sú ten istý klient).
 * `inside`: cieľ leží v inom klientovi alebo sa vzor rozvinie len naň; `several`: otázka má priečinky viacerých iných klientov; `contains`: cieľ alebo vzor siaha aj na iných
 * klientov (`…/Klienti`, `…/Klienti/*`, `…/Prax/K*`); `uncertain`: rozsah so znakmi `[ ] { } $ \``. Chat mimo známeho
 * klienta sa nerieši.
 */
export function otherClientFolder(patterns: readonly string[], chatDirectory: string | null | undefined, clients: readonly CardClient[]): OtherClientFolder | null {
  if (!chatDirectory?.trim()) return null;
  const chat = comparable(chatDirectory);
  // Porovnáva sa zjednotene (`comparable`: NFC, na macOS a Windows bez veľkosti písmen), ako priečinok chatu.
  const byDepth = clients.map((client) => ({ ...client, folder: comparable(client.folder) })).sort((a, b) => b.folder.length - a.folder.length);
  const own = byDepth.find((client) => within(client.folder, chat));
  if (!own) return null;
  const contained = new Set<string>();
  // Jedna otázka môže mať viac priečinkov; karta musí pomenovať klienta každého z nich, nie len prvého.
  const inside = new Set<string>();
  let uncertain = false;
  for (const pattern of patterns) {
    const folder = patternFolder(pattern);
    if (!folder) continue;
    if (UNCERTAIN.test(folder)) { uncertain = true; continue; }
    const others = byDepth.filter((client) => client !== own);
    const reached = others.filter((client) => relation(folder, client.folder) === "inside");
    const holds = others.filter((client) => relation(folder, client.folder) === "contains");
    const ownTouched = relation(folder, own.folder) !== null;
    if (GLOB.test(folder)) {
      if (!ownTouched && reached.length === 1 && !holds.length) { inside.add(reached[0]!.name); continue; }
    } else {
      // Cesta bez `*` patrí najhlbšiemu klientovi (klient vnútri klienta je iný klient).
      const deepest = byDepth.find((client) => relation(folder, client.folder) === "inside");
      if (deepest && deepest !== own) { inside.add(deepest.name); continue; }
    }
    for (const client of GLOB.test(folder) ? [...reached, ...holds] : holds) contained.add(client.name);
  }
  if (contained.size) return { kind: "contains", names: [...new Set([...inside, ...contained])] };
  const [only, ...rest] = inside;
  if (only !== undefined) return rest.length ? { kind: "several", names: [only, ...rest] } : { kind: "inside", name: only };
  return uncertain ? { kind: "uncertain" } : null;
}

/** Koľko klientov varovanie vymenuje; ostatní sú „a ďalší N“. */
const NAMED_CLIENTS = 3;

/** Varovanie karty: kód a meno iného klienta, najviac tri klienti, na ktorých priečinky rozsah siaha, alebo neistý rozsah. */
export function otherClientFolderText(found: OtherClientFolder | null): string | null {
  if (!found) return null;
  if (found.kind === "uncertain") return t("lawoss.permission_card.uncertain_scope");
  if (found.kind === "inside") return t("lawoss.permission_card.other_client", undefined, { name: found.name });
  const more = found.names.length - NAMED_CLIENTS;
  const names = found.names.slice(0, NAMED_CLIENTS).join(", ") + (more > 0 ? ` ${t("lawoss.permission_card.more_clients", undefined, { count: String(more) })}` : "");
  return t(found.kind === "several" ? "lawoss.permission_card.other_clients" : "lawoss.permission_card.other_clients_inside", undefined, { names });
}

const folderName = (folder: string): string => folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? folder;

/** Kód klienta z mena jeho priečinka (`C002-…`) pred menom z karty, ak ho meno ešte neobsahuje. */
export function clientDisplayName(folder: string, title: string | undefined): string {
  const name = title ?? folderName(folder);
  const code = clientCode(folderName(folder));
  return code && !name.normalize("NFC").toLocaleLowerCase().includes(code.toLocaleLowerCase()) ? `${code} ${name}` : name;
}

/** Meno klienta pre priečinok: z prehľadu (kód a meno z karty), z registrovaných priečinkov, inak názov priečinka. */
export function nestedClientName(folder: string, clients: readonly CardClient[], workspaces: readonly { path?: string | null; displayNameResolved?: string }[]): string {
  const wanted = comparable(folder);
  const card = clients.find((client) => comparable(client.folder) === wanted);
  if (card) return card.name;
  const workspace = workspaces.find((entry) => entry.path && comparable(entry.path) === wanted);
  return clientDisplayName(folder, workspace?.displayNameResolved?.trim() || undefined);
}

/** Pre kartu `external_directory` (a kartu vnoreného iného klienta): veta o inom klientovi podľa klientov s kartou z prehľadu; inak `null`. */
export function useOtherClientFolderText(permission: Pick<PendingPermission, "permission" | "patterns" | "message" | "host">, chatDirectory: string | null | undefined): string | null {
  const nav = useClientNav();
  const nested = nestedClientCardFolder(permission);
  if (permission.permission !== "external_directory" && !nested) return null;
  const scope = nav?.scope;
  const clients = scope ? (nav?.data?.clients ?? []).flatMap((client) => {
    const folder = overviewFolder(scope, client.path);
    // Meno a kód z cesty prehľadu (pôvodná veľkosť písmen), nie z porovnávacieho tvaru priečinka.
    return folder ? [{ folder, name: clientDisplayName(client.path, client.title ? cleanTitle(client.title) : undefined) }] : [];
  }) : [];
  if (nested) return otherClientFolderText({ kind: "inside", name: nestedClientName(nested, clients, nav?.connection?.workspaces ?? []) });
  return otherClientFolderText(otherClientFolder(permission.patterns, chatDirectory, clients));
}
