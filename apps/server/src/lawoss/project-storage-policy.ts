/**
 * 🟡 LAWOSS (upstream sync v0.3.26): upstream LegalWork moves every project's app files
 * (`.opencode`, `.legalwork`) into local app storage and keeps the user's folder as
 * `contentPath`; it signals that mode with `config.projectsDirectory`. LAWOSS keeps its
 * own placement (client folder = `workspace.path`, app files outside it via
 * `appFiles`/`appFilesStorageKey`) until the team decides on that migration, so the
 * upstream mode stays off and `projectsDirectory` stays unset.
 *
 * The folder where new client folders are created by default is kept separately in
 * `config.lawossProjectsRoot` (the meaning `projectsDirectory` had before v0.3.26).
 */
export const LAWOSS_LOCAL_PROJECT_STORAGE = false;
