/**
 * LAWOSS: cesty nástroja `lawoss_files` (N-A2-1, 23. 10. 2026). Relatívna cesta platí od priečinka chatu;
 * chat prípadu beží v podpriečinku prípadu (`…/Spisy/M001`). Model však často opíše cestu od koreňa
 * klienta, ktorú vidí v pamäti a zoznamoch („Spisy/M001/01_Podklady/…“), a zložená s priečinkom chatu
 * by sa zdvojila („Spisy/M001/Spisy/M001/…“). Cesta, ktorá začína priečinkom chatu voči koreňu klienta,
 * sa preto berie od koreňa klienta. Hranicu (koreň klienta, pripojené priečinky) overuje ďalej server.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { canonicalProjectPath, findProjectForDirectory } from "../workspace-path-match.js";

const inside = (root: string, directory: string): boolean => {
  const path = relative(resolve(root), resolve(directory));
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
};

/**
 * Najbližší registrovaný priečinok klienta, v ktorom chat beží (to isté pravidlo ako `resolveWorkspaceId`: pripojený
 * disk a jeho sieťová cesta či odkaz na priečinok sú ten istý klient). `directory` je priečinok chatu zapísaný pod
 * cestou klienta, aby sa cesty nástrojov skladali voči nej.
 */
export async function chatWorkspace(workspaces: readonly { id: string; path: string }[], directory: string): Promise<{ id: string; path: string; directory: string } | undefined> {
  const own = await findProjectForDirectory([...workspaces], directory);
  if (!own) return undefined;
  if (inside(own.path, directory)) return { id: own.id, path: own.path, directory };
  const [root, chat] = await Promise.all([canonicalProjectPath(own.path), canonicalProjectPath(directory)]);
  return { id: own.id, path: own.path, directory: resolve(own.path, relative(root, chat)) };
}

/** NFC a bez ohľadu na veľkosť písmen: model opíše „spisy/m001“ alebo NFD z macOS a myslí ten istý priečinok (#223). */
const folded = (path: string) => path.normalize("NFC").toLowerCase();

/**
 * Absolútna cesta pre server: od priečinka chatu, alebo — ak už začína priečinkom chatu voči koreňu klienta —
 * zvyšok od skutočného priečinka chatu. Predpona sa nahradí jeho presným zápisom, takže iná veľkosť písmen
 * alebo NFD nevedie na súrodenca s podobným menom (na Linuxe iný priečinok).
 */
export function chatFilePath(value: string, directory: string, clientRoot: string): string {
  if (isAbsolute(value)) return value;
  const chat = relative(resolve(clientRoot), resolve(directory)).split(sep);
  const written = value.split(/[\\/]+/).filter((part) => part && part !== ".");
  const prefix = written.slice(0, chat.length);
  if (chat[0] && chat[0] !== ".." && prefix.length === chat.length && folded(prefix.join("/")) === folded(chat.join("/"))) {
    return resolve(directory, ...written.slice(chat.length));
  }
  return resolve(directory, value);
}
