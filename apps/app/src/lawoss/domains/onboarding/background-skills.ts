/**
 * Skilly OKF ostatným klientom dávky po dokončení onboardingu. Beží na pozadí: dokončenie čaká len na otvoreného
 * klienta (pri 24 klientoch inak 14,5 s). Klienta, ktorého medzitým advokát otvoril, dopĺňa `OkfWorkspaceSkillSync`
 * aj s obnovou enginu, preto sa tu preskočí; čo sa zatvorením appky nestihne, doplní sa pri otvorení klienta.
 */
import type { Language } from "@/i18n";
import { okfSkillSyncStarted } from "../../okf/workspace-skill-sync";
import { installMissingOnboardingSkills } from "./install-pack";

/** Jeden klient po druhom, aby zápisy nebrzdili práve otvorenú stránku; zlyhanie jedného nezastaví ďalších. */
export async function installSkillsInBackground(client: Parameters<typeof installMissingOnboardingSkills>[0], workspaceIds: readonly string[], locale: Language, opened: (workspaceId: string) => boolean = okfSkillSyncStarted): Promise<void> {
  for (const id of workspaceIds) {
    if (opened(id)) continue;
    try { await installMissingOnboardingSkills(client, id, locale, "background"); }
    catch (reason) { console.warn("[lawoss] OKF skills for another practice client", reason); }
  }
}
