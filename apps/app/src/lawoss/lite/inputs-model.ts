/**
 * „Na zaradenie“ (rozhodnutie MČ 23. 10. 2026, N-A3-2): na Dnes len počet s odkazom na podrobný zoznam a v ňom len
 * dokumenty, ktoré ešte neležia v žiadnom prípade (alebo len v jeho priečinku na nezaradené). Riadok `VSTUPY.md`
 * so stavom `pending`, ktorého súbor už je v prípade (`Spisy/M001…/01_Podklady/IN-001/…`), čaká na vecnú kontrolu.
 * Bunka Originál je často odkaz v Markdowne (`[01-zmluva.docx](./01_Podklady/IN-001/01-zmluva%20v2.docx)`);
 * advokát vidí jeho text, nie surový Markdown. Bez Reactu, aby sa pravidlá dali otestovať.
 */
import type { MatterInput, MatterOverview } from "../../../../../lawoss/okf/read";
import { inputOriginal, pendingInputs, type PendingInput } from "../../../../../lawoss/okf/inputs";
import { INBOX_FOLDERS, type OkfClient, type OkfReadResult } from "../okf/read-model";
import { clientOverviewLink, liteMatterLink } from "./links";
import { groupByClient } from "./today-model";

export { inputOriginal };

const lastSegment = (path: string): string => path.split(/[\\/]+/).filter(Boolean).pop() ?? path;

/**
 * Cesta súboru vstupu v súradniciach prehľadu (ako `VSTUPY.md` a cesty prípadov): cieľ voči priečinku `VSTUPY.md`.
 * Absolútna cesta, adresa (`https://`, `file:`, `mailto:`) alebo cesta nad koreň prehľadu = `null`.
 */
export function inputFilePath(input: Pick<PendingInput, "original" | "file">): string | null {
  const { target } = inputOriginal(input.original);
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|(?:file|mailto):|[a-z]:[\\/]|[\\/])/i.test(target)) return null;
  const parts = input.file.split("/").slice(0, -1);
  for (const part of target.split(/[\\/]+/)) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!parts.length) return null; parts.pop(); } else parts.push(part);
  }
  return parts.join("/").normalize("NFC");
}

/** Cesta priečinka v porovnateľnom tvare: NFC, „/“, bez „./“ a koncových lomiek, bez ohľadu na veľkosť písmen. */
const folderKey = (path: string): string => path.normalize("NFC").replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "").toLowerCase();

/**
 * Súbor vstupu už leží v prípade: v priečinku prípadu, ale nie v jeho priečinku na nezaradené. Ten je rola `inbox`
 * pracovného profilu prípadu (`inboxes`, aj viacúrovňová, napr. `Posta/Nezaradene`, #241), vždy aj predvolené
 * `00_Na_zatriedenie`, `00_K_zarazeni` a `00_Inbox`. Riadok prípadu s adresou alebo absolútnou cestou patrí svojmu prípadu.
 */
export function isFiled(input: Pick<PendingInput, "original" | "file" | "matterPath" | "scope">, matterPaths: readonly string[], inboxes: ReadonlyMap<string, string> = new Map()): boolean {
  const path = inputFilePath(input);
  if (path === null) return input.scope !== "client" && matterPaths.includes(input.matterPath);
  return matterPaths.some((matter) => {
    const root = matter.normalize("NFC");
    if (!(root === "" || path === root || path.startsWith(`${root}/`))) return false;
    const rest = root ? path.slice(root.length + 1) : path;
    const inside = rest.split("/");
    if (inside.length > 1 && INBOX_FOLDERS.has(inside[0]!.toLowerCase())) return false;
    const inbox = inboxes.get(matter);
    return !(inbox && folderKey(inbox) && folderKey(rest).startsWith(`${folderKey(inbox)}/`));
  });
}

type FolderSources = { inputs: readonly MatterInput[]; clients?: readonly Pick<OkfClient, "path" | "intake" | "inboxFiles">[] };
const intakeFile = (path: string) => path ? `${path}/VSTUPY.md` : "VSTUPY.md";

/** Skip unchanged inherited registers only within this projection. A/B/A must replay A for last-row precedence. */
export function overviewPendingInputs(inputs: readonly MatterInput[]): PendingInput[] {
  const latest = new Map<string, NonNullable<MatterInput["inheritedIntakes"]>[number]>();
  return inputs.flatMap((input) => {
    // A matter's own rows can override inherited IDs at the same path.
    if (input.intake !== undefined) latest.delete(intakeFile(input.path));
    const inheritedIntakes = input.inheritedIntakes?.filter((source) => {
      const previous = latest.get(source.path);
      if (previous && previous.scope === source.scope && previous.content === source.content) return false;
      latest.set(source.path, source);
      return true;
    });
    if (!inheritedIntakes?.length && input.intake === undefined) return [];
    return pendingInputs(inheritedIntakes ? { ...input, inheritedIntakes } : input);
  });
}

/** Every row's file in the given `VSTUPY.md` registers (processed too): a file with a row is not a second input. */
function registeredFiles({ inputs, clients = [] }: FolderSources): Set<string> {
  const registers = [
    ...inputs.flatMap((input) => [
      ...(input.intake !== undefined ? [{ content: input.intake, file: intakeFile(input.path) }] : []),
      ...(input.inheritedIntakes ?? []).map((intake) => ({ content: intake.content, file: intake.path })),
    ]),
    ...clients.flatMap((client) => client.intake ? [{ content: client.intake.content, file: client.intake.path }] : []),
  ];
  const files = new Set<string>();
  const latest = new Map<string, string>();
  for (const register of registers) {
    if (latest.get(register.file) === register.content) continue;
    latest.set(register.file, register.content);
    for (const line of register.content.split("\n")) {
      const original = line.trim().split("|").slice(1, -1).map((cell) => cell.trim())[3];
      const path = original ? inputFilePath({ original, file: register.file }) : null;
      if (path) files.add(folderKey(path));
    }
  }
  return files;
}

/** Súbor v priečinku na nezaradené bez riadku vo `VSTUPY.md`; `name` je jeho meno pre zoznam. */
export type FolderInput = PendingInput & { name: string };

/**
 * One input for a file that lies in an inbox folder. `original` is a link with a percent-encoded target (any name,
 * also with brackets or `%`, resolves to the file's path); the list shows `name`, never the Markdown.
 */
function folderInput(path: string, owner: string, scope?: "client"): FolderInput {
  const relative = owner && path.startsWith(`${owner}/`) ? path.slice(owner.length + 1) : path;
  // encodeURIComponent nechá zátvorky; nespárovaná zátvorka by odkaz v Markdowne ukončila.
  const target = relative.split("/").map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
  return { id: "", received: "", source: "", original: `[-](./${target})`, matterPath: owner, name: lastSegment(path),
    file: intakeFile(owner), ...(scope ? { scope } : {}) };
}

const isFolderInput = (input: PendingInput): input is FolderInput => "name" in input && typeof input.name === "string";

/**
 * N-A5-3 (test 25. 10. 2026): súbory, ktoré advokát vložil do priečinka na nezaradené (prípadu alebo klienta) a ktoré
 * nemajú riadok vo `VSTUPY.md`. Súbor s riadkom (aj spracovaným) sa ráta podľa riadku, nie druhýkrát.
 */
export function folderInputs(sources: FolderSources): PendingInput[] {
  if (!sources.inputs.some((input) => input.inboxFiles?.length) && !sources.clients?.some((client) => client.inboxFiles?.length)) return [];
  const registered = [...registeredFiles(sources)];
  const items = new Map<string, PendingInput>();
  const add = (path: string, owner: string, scope?: "client") => {
    const key = folderKey(path);
    // Appka ukladá dokument do `<inbox>/IN-001/<súbor>` s riadkom na súbor: podpriečinok s registrovaným súborom je ten vstup.
    if (registered.some((file) => file === key || file.startsWith(`${key}/`))) return;
    const exact = path.normalize("NFC");
    if (!items.has(exact)) items.set(exact, folderInput(path, owner, scope));
  };
  for (const input of sources.inputs) for (const path of input.inboxFiles ?? []) add(path, input.path);
  for (const client of sources.clients ?? []) for (const path of client.inboxFiles ?? []) add(path, client.path, "client");
  return [...items.values()];
}

/**
 * Nezaradené vstupy celého prehľadu: `pending` riadky bez opakovaní, ktorých súbor ešte nie je v žiadnom prípade,
 * a súbory v priečinkoch na nezaradené bez riadku (N-A5-3).
 */
export function unfiledInputs(result: Pick<OkfReadResult, "inputs" | "matters"> & Partial<Pick<OkfReadResult, "clients">>): PendingInput[] {
  const matterPaths = result.matters.map((matter) => matter.path);
  const inboxes = new Map(result.inputs.flatMap((input) => input.inbox ? [[input.path, input.inbox] as const] : []));
  const unique = new Map(overviewPendingInputs(result.inputs).map((entry) => [
    entry.scope === "client" ? `${entry.scope}\u0000${entry.file}\u0000${entry.id}` : `${entry.matterPath}\u0000${entry.file}\u0000${entry.id}`,
    entry,
  ]));
  const rows = [...unique.values()].filter((entry) => !isFiled(entry, matterPaths, inboxes));
  return [...rows, ...folderInputs({ inputs: result.inputs, ...(result.clients ? { clients: result.clients } : {}) }).filter((entry) => !isFiled(entry, matterPaths, inboxes))];
}

export type InputRow = { input: PendingInput; label: string; matter?: Pick<MatterOverview, "path" | "title">; link: string };
export type InputGroup = { key: string; client: string; link: string; rows: InputRow[] };

/**
 * Podrobný zoznam podľa klienta a prípadu (nie podľa stĺpca Zdroj): klientsky vstup patrí klientovi svojho
 * `VSTUPY.md`, vstup prípadu klientovi prípadu (`groupByClient`, rovnaké pravidlo ako Klienti).
 */
export function inputGroups(result: Pick<OkfReadResult, "inputs" | "matters" | "clients">, inputs: readonly PendingInput[] = unfiledInputs(result)): InputGroup[] {
  const groups = groupByClient(result.matters, result.inputs, result.clients ?? []);
  const groupOfMatter = new Map(groups.flatMap((group) => group.matters.map((matter) => [matter.path, group] as const)));
  const byKey = new Map<string, InputGroup>();
  for (const input of inputs) {
    const matter = input.scope === "client" ? undefined : result.matters.find((m) => m.path === input.matterPath);
    const owner = matter ? groupOfMatter.get(matter.path) : groups.find((group) => group.key === `client:${input.matterPath}`);
    const key = owner?.key ?? `client:${input.matterPath}`;
    const client = owner?.client || lastSegment(input.matterPath) || "";
    const group = byKey.get(key) ?? { key, client, link: clientOverviewLink(key), rows: [] };
    group.rows.push({
      input,
      label: isFolderInput(input) ? input.name : inputOriginal(input.original).label || input.id || "-",
      ...(matter ? { matter: { path: matter.path, title: matter.title } } : {}),
      link: matter ? liteMatterLink(matter.path) : group.link,
    });
    byKey.set(key, group);
  }
  return [...byKey.values()].sort((a, b) => a.client.localeCompare(b.client, "cs") || a.key.localeCompare(b.key));
}
