/**
 * LAWOSS: súbory, na ktoré odkazuje chat prípadu.
 *
 * Chat prípadu beží v priečinku prípadu, preto asistent píše cesty od neho (`03_Drafty/vyzva.docx`). Server ich hľadá
 * od priečinka klienta, takže odkaz hlásil chýbajúci súbor a nový dokument nemal pod odpoveďou kartu. Relatívna cesta
 * sa preto najprv hľadá v priečinku chatu (`_STATUS.md` je ten z prípadu) a až potom u klienta ako doteraz.
 */
import type { LegalworkServerClient } from "@/app/lib/legalwork-server";
import type { OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { comparable } from "../shell/session-directory";

type Chat = { client: Pick<LegalworkServerClient, "resolveArtifacts">; workspaceId: string; workspaceRoot: string; clientRoot?: string };

const isRelativeFile = (target: OpenTarget) => target.kind === "file" && !/^(?:[/\\~]|[a-z][a-z0-9+.-]*:)/i.test(target.value);

const runsInSubfolder = ({ clientRoot, workspaceRoot }: Chat) => Boolean(clientRoot && workspaceRoot) && comparable(clientRoot ?? "") !== comparable(workspaceRoot);

async function resolve({ client, workspaceId }: Chat, targets: OpenTarget[]): Promise<OpenTarget[]> {
  return targets.length ? (await client.resolveArtifacts(workspaceId, targets)).items as OpenTarget[] : [];
}

/** Overené súbory chatu s cestou od priečinka klienta. Chat mimo prípadu pošle ten istý jeden dopyt ako predtým. */
export async function resolveChatTargets(chat: Chat, targets: OpenTarget[]): Promise<OpenTarget[]> {
  if (!runsInSubfolder(chat)) return resolve(chat, targets);
  const own = (await resolve(chat, targets.filter(isRelativeFile).map((target) => ({ ...target, value: `${chat.workspaceRoot}/${target.value}` }))))
    .filter((file) => file.exists);
  const isOwn = (target: OpenTarget) => isRelativeFile(target) && own.some((file) => file.value.toLowerCase().endsWith(`/${target.value.toLowerCase()}`));
  const rest = await resolve(chat, targets.filter((target) => !isOwn(target)));
  return [...new Map([...rest, ...own].map((target) => [target.id, target])).values()];
}

/** Súbor po kliknutí: odkaz, ktorý chat ešte neoveril (napríklad meno s medzerou), sa pred otvorením nájde rovnako. */
export async function clickedChatTarget(chat: Chat, verified: OpenTarget[], target: OpenTarget): Promise<OpenTarget> {
  if (!runsInSubfolder(chat) || !isRelativeFile(target) || verified.some((file) => file.id === target.id && file.exists)) return target;
  const [found] = await resolveChatTargets(chat, [target]).catch(() => []);
  return found?.exists ? { ...target, ...found, name: target.name } : target;
}
