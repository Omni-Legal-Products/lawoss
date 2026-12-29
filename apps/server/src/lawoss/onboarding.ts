import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { realpath } from "./canonical-path.js";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { ApiError } from "../errors.js";
import { runtimeStorageDir, writeRuntimeOpencodeConfig } from "../runtime-opencode-config-store.js";
import { registerLocalProject } from "../routes/workspaces.js";
import { noteProjectRenamed } from "../project-sync.js";
import { engineAgent } from "./file-operations.js";
import { addRoute, type RequestContext, type Route } from "../routes/registry.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { externalAppFilesRoot } from "./workspace-app-files.js";
import { registrationName, withClientCardTitles } from "./client-card-title.js";
import { registerTriageRoutes } from "./triage.js";
import { readOfficeMemory } from "./office-memory.js";
import { assertClientFolderNotNested } from "./nested-client.js";
import { practiceRootOf, unadoptedClientFolders } from "./unadopted-clients.js";
import { refreshAllOfficeFacts } from "./office-facts.js";
import { folderGone, inferPracticeMove, movedClientOf, previewMovedFolder, rebaseOfficeGrants, syncOfficeGrant } from "./moved-practice.js";
import { executeOnboarding, inspectCardLevel, inspectOnboardingRoot, newClientFolder, previewOnboarding, recoverOnboardingOperation, suggestOnboardingLevel, type OnboardingPreview, type OnboardingResult } from "./onboarding-runtime.js";

/** OKF is opt-in; enabling it requires a dated acknowledgement of a versioned notice. */
const okfChoiceSchema = z.strictObject({
  enabled: z.boolean(), acknowledgedAt: z.iso.datetime().optional(), noticeVersion: z.string().trim().min(1).max(64).optional(),
}).superRefine((value, ctx) => {
  if (value.enabled && (!value.acknowledgedAt || !value.noticeVersion)) ctx.addIssue({ code: "custom", message: "Enabling OKF requires an acknowledged notice version." });
  if (!value.enabled && (value.acknowledgedAt || value.noticeVersion)) ctx.addIssue({ code: "custom", message: "A declined OKF choice stores no acknowledgement." });
});
const profileSchema = z.strictObject({
  version: z.literal(1), lawyerName: z.string().trim().min(1).max(200),
  jurisdiction: z.enum(["sk", "cz"]), language: z.enum(["sk", "cs", "en", "de"]),
  officeRoot: z.string().min(1).max(4096).optional(), clientRoot: z.string().min(1).max(4096).optional(),
  subjectRoot: z.string().min(1).max(4096).optional(),
  matterRoot: z.string().min(1).max(4096).optional(),
  // Priečinok vybraný v kroku „Toto som našiel“ pre obnovu po prerušení (M1, 22. 10. 2026); len údaj appky, nie oprávnenie.
  foundRoot: z.string().min(1).max(4096).optional(),
  trial: z.boolean().optional(),
  okf: okfChoiceSchema.optional(),
  // Sprievodca alfa 2 (C1, 22. 10. 2026): identity → folder → found → ai → approvals → ready. Staré hodnoty
  // ostávajú pre uložené profily alfa testerov; `done` ostáva pre formuláre klienta a veci z bočného panela.
  step: z.enum(["identity", "ai", "folder", "found", "approvals", "ready", "okf", "office", "packs", "client", "matter", "done"]).optional(),
  // Dokončenie nastavenia praxe (#96): trvalá značka, `step` sa po dokončení ďalej mení (napr. „+ Nová vec“).
  completedAt: z.iso.datetime().optional(),
});
type Profile = z.infer<typeof profileSchema>;
const previewSchema = z.looseObject({
  action: z.enum(["office", "practice", "client", "subject", "matter", "existing"]),
  mode: z.enum(["new", "map", "trial_clone"]), appFiles: z.enum(["inside", "outside"]),
  root: z.string().min(1).optional(), target: z.string().min(1).optional(),
  clientRoot: z.string().min(1).optional(), officeMemoryRoot: z.string().min(1).optional(),
  source: z.string().min(1).optional(),
  plan: z.looseObject({ root: z.string().min(1), operations: z.array(z.looseObject({
    path: z.string().min(1), kind: z.enum(["file", "directory"]), content: z.string().optional(),
  })) }).optional(),
}).superRefine((value, ctx) => {
  if (value.mode === "new" && (!value.plan || !value.target || value.appFiles !== "inside")) ctx.addIssue({ code: "custom", message: "Invalid create preview." });
  if (value.mode === "map" && (!value.root || value.appFiles !== "outside" || typeof value.sourceDigest !== "string" || !value.externalProfile || typeof value.externalProfile !== "object")) ctx.addIssue({ code: "custom", message: "Invalid map preview." });
  if (value.mode === "trial_clone" && (!value.source || !value.target || value.appFiles !== "inside" || typeof value.sourceDigest !== "string" || value.trial !== true)) ctx.addIssue({ code: "custom", message: "Invalid trial preview." });
});
// `confirmedNewClient`: advokát na otázku „Je to ten istý klient?“ zvolil „Pridať ako nového“ (N-A7-1).
const ticketSchema = z.strictObject({ version: z.literal(1), id: z.uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), preview: previewSchema, name: z.string(), officeMemoryRoot: z.string().min(1).optional(), confirmedNewClient: z.literal(true).optional() });
type Ticket = z.infer<typeof ticketSchema>;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const inside = (root: string, path: string) => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`); };
/**
 * Priečinky, ktoré sa po vykonaní stanú klientom (ako `apply` určí `clientRoot`), a pri skúšobnej kópii aj originál.
 * Kancelária a prax nie sú klient. Klient vnútri iného klienta ani priečinok s klientmi sa nezaregistruje (N-A3-1).
 */
function clientFoldersOf(preview: { action: string; mode: string; root?: string; target?: string; clientRoot?: string; source?: string }): { folder: string; use: "in_place" | "copy" }[] {
  if (preview.action === "office" || preview.action === "practice") return [];
  const registered = preview.clientRoot ?? (preview.mode === "map" ? preview.root : preview.target);
  const source = preview.mode === "trial_clone" ? preview.source : undefined;
  return [...(registered ? [{ folder: registered, use: "in_place" as const }] : []), ...(source ? [{ folder: source, use: "copy" as const }] : [])];
}
/** Akcie, pri ktorých sa registruje klient; vec a subjekt patria existujúcemu klientovi (`clientRoot`). */
const CREATES_CLIENT = new Set(["client", "existing"]);
const assertClientFolders = async (config: ServerConfig, preview: Parameters<typeof clientFoldersOf>[0], confirmedNewClient = false) => {
  for (const { folder, use } of clientFoldersOf(preview)) {
    await assertClientFolderNotNested(config, folder, use);
    // N-A7-1: priečinok môže byť zaregistrovaný klient, ktorému len chýba priečinok. Appka sa opýta (Prepojiť /
    // Pridať ako nového); meno ani značka nie sú dôkaz, preto rozhoduje advokát. Len keď vzniká nový priestor.
    if (use !== "in_place" || !CREATES_CLIENT.has(preview.action) || confirmedNewClient) continue;
    const moved = await movedClientOf(config, folder);
    if (moved) throw new ApiError(409, "onboarding_client_moved", "This folder may belong to a registered client whose folder was not found. Choose whether to reconnect it or add it as a new client. Nothing was changed.", { ...moved, folderPath: folder });
  }
};
/**
 * #433: v kancelárii s kódovanými priečinkami ten istý klient znova (rovnaký slug za kódom alebo meno z karty) nie je
 * nový klient. OKF to hlási `ClientExistsError` (`code: "client_exists"`, meno priečinka); ako kolízia mena bez kódu.
 */
const clientExists = (error: unknown, parent: string): unknown => {
  if (!(error instanceof Error) || Reflect.get(error, "code") !== "client_exists") return error;
  const folder: unknown = Reflect.get(error, "folder");
  if (typeof folder !== "string") return error;
  const target = join(parent, folder);
  return new ApiError(409, "new_client_exists", `A client with this name already exists (${target}). Nothing was created or overwritten.`, { target });
};
/** Miestny deň advokáta (ako karta z obrazovky „Toto som našiel“), nie UTC. */
const localDay = () => { const now = new Date(); return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part, index) => String(part).padStart(index ? 2 : 4, "0")).join("-"); };
const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";

async function canonicalDirectory(path: string): Promise<string> {
  if (!isAbsolute(path) || await realpath(path) !== resolve(path) || !(await lstat(path)).isDirectory()) throw new ApiError(400, "invalid_path", "Choose an existing canonical directory.");
  return resolve(path);
}

/** Priečinok neexistuje (ani cesta k nemu); iná chyba (odkaz, prístup) sa rieši pri overení cesty. */
async function missingDirectory(path: string): Promise<boolean> {
  try { await lstat(path); return false; }
  catch (error) { return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"); }
}

async function readJson(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error("Invalid onboarding state file.");
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 1);
    let size = 0;
    while (size < bytes.length) { const part = await file.read(bytes, size, bytes.length - size, null); if (!part.bytesRead) break; size += part.bytesRead; }
    if (size === bytes.length) throw new Error("Onboarding state is too large.");
    return JSON.parse(bytes.subarray(0, size).toString("utf8"));
  } finally { await file.close(); }
}

async function readTicket(path: string): Promise<Ticket> {
  const raw = await readJson(path);
  ticketSchema.parse(raw);
  return raw as Ticket;
}

async function writeJson(path: string, value: unknown, replace = false): Promise<void> {
  const target = replace ? `${path}.${randomUUID()}.tmp` : path;
  const file = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(JSON.stringify(value, null, 2) + "\n"); await file.sync(); } finally { await file.close(); }
  if (replace) { try { await rename(target, path); } catch (error) { await unlink(target); throw error; } }
}

export type OnboardingApplyCheckpoint =
  | "ticket-enter" | "ticket-done" | "directories-enter" | "directories-done"
  | "execute-enter" | "execute-done" | "receipt-enter" | "receipt-done"
  | "register-enter" | "register-done" | "office-grant-enter" | "office-grant-done"
  | "watchers-enter" | "watchers-done" | "profile-enter" | "profile-done";

/** Host-only durable previews. The client confirms an immutable ticket, never supplies operations. */
export function registerOnboardingRoutes(options: {
  routes: Route[]; config: ServerConfig;
  jsonResponse: (data: unknown, status?: number) => Response;
  readJsonBodyLimited: (request: Request, maxBytes: number) => Promise<Record<string, unknown>>;
  ensureWritable: (config: ServerConfig) => void;
  onWorkspacesChanged: () => void;
  serializeWorkspace: (workspace: WorkspaceInfo) => unknown;
  applyCheckpoint?: (checkpoint: OnboardingApplyCheckpoint) => void;
  readDocumentText: Parameters<typeof registerTriageRoutes>[0]["readDocumentText"];
}): void {
  const { config } = options;
  // Trusted embedding observation only: never supplied by HTTP/configuration and
  // never allowed to change the operation, its durability or its error identity.
  const checkpoint = (value: OnboardingApplyCheckpoint) => { try { options.applyCheckpoint?.(value); } catch { /* Observation is inert. */ } };
  const storage = join(runtimeStorageDir(config), "lawoss-onboarding");
  const profilePath = join(storage, "profile.json");
  const busy = new Set<string>();
  let profileQueue: Promise<unknown> = Promise.resolve();
  // #415: `.office.json` vedľa okf.js klientov beží na vlastnom reťazci na pozadí, nikdy v `profileQueue`: zaseknutý
  // sieťový disk tak nezdrží uloženie profilu ani ďalšie zmeny. Každé prechádzanie číta profil až pri svojom štarte,
  // takže posledné vždy zodpovedá poslednému uloženému profilu (aj po presune praxe); čakajúce sa zlúčia do jedného.
  let factsQueue: Promise<void> = Promise.resolve();
  let factsPending = false;
  const scheduleOfficeFacts = () => {
    if (factsPending) return;
    factsPending = true;
    factsQueue = factsQueue.then(() => { factsPending = false; return refreshAllOfficeFacts(config); })
      .catch((error: unknown) => { console.warn("[lawoss] .office.json", error instanceof Error ? error.message : String(error)); });
  };
  // Klienti zavedení skôr ho dostanú pri štarte servera.
  scheduleOfficeFacts();
  const ensureStorage = async () => { await mkdir(storage, { recursive: true, mode: 0o700 }); await canonicalDirectory(storage); };
  const readProfile = async (): Promise<Profile | null> => { try { return profileSchema.parse(await readJson(profilePath)); } catch (error) { if (missing(error)) return null; throw error; } };
  const body = (ctx: RequestContext) => options.readJsonBodyLimited(ctx.request, 64 * 1024);
  const route = (method: string, path: string, handler: (ctx: RequestContext) => Promise<unknown>) => addRoute(options.routes, method, `/lawoss/onboarding/${path}`, "host", async ctx => {
    if (method !== "GET") options.ensureWritable(config);
    try { return options.jsonResponse(await handler(ctx)); }
    catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, "onboarding_failed", error instanceof Error ? error.message : "Onboarding failed.");
    }
  });
  route("GET", "status", async () => {
    const profile = await readProfile();
    // Obnova po prerušení (M1): zmiznutý priečinok kroku „Toto som našiel“ appka ohlási a vráti výber priečinka.
    const foundRootMissing = profile?.foundRoot ? await missingDirectory(profile.foundRoot) : false;
    // N-A7-1: klienti presunutej praxe sú prepojení, ale presun praxe sa nedokončil: appka ponúkne jeho dokončenie.
    const practiceMove = await inferPracticeMove(config, profile?.officeRoot).catch(() => null);
    return { profile, capabilities: { map: true, trialClone: true }, ...(foundRootMissing ? { foundRootMissing: true } : {}), ...(practiceMove ? { practiceMove } : {}) };
  });
  // Prehľad praxe (N1, MČ 16. 10. 2026): pamäť kancelárie v koreni praxe číta len hostiteľ, agent ju má cez grant.
  route("GET", "office-memory", async ctx => {
    const expected = new URL(ctx.request.url).searchParams.get("expectedPracticeRoot");
    const officeRoot = (await readProfile())?.officeRoot;
    const currentRoot = officeRoot ? await canonicalDirectory(officeRoot) : null;
    const expectedRoot = expected ? await canonicalDirectory(expected).catch(() => null) : null;
    if (!currentRoot || currentRoot !== expectedRoot) throw new ApiError(409, "practice_scope_changed", "The selected practice changed. Refresh the overview.");
    const read = await readOfficeMemory(currentRoot, { signal: ctx.request.signal });
    if ((await readProfile())?.officeRoot !== officeRoot) throw new ApiError(409, "practice_scope_changed", "The selected practice changed. Refresh the overview.");
    return read;
  });
  route("POST", "profile", async ctx => {
    const rawPatch = profileSchema.partial().extend({ subjectRoot: z.string().min(1).max(4096).nullable().optional(), foundRoot: z.string().min(1).max(4096).nullable().optional() }).parse(await body(ctx));
    const patch = { ...rawPatch, ...(rawPatch.subjectRoot === null ? { subjectRoot: undefined, matterRoot: undefined } : {}), ...(rawPatch.foundRoot === null ? { foundRoot: undefined } : {}) };
    const change = async () => {
      const previous = await readProfile();
      const changesClient = patch.clientRoot !== undefined && patch.clientRoot !== previous?.clientRoot;
      const profile = profileSchema.parse({ ...previous, ...(changesClient ? { subjectRoot: undefined, matterRoot: undefined, trial: false } : {}), ...patch, version: 1 });
      for (const [key, level] of [["officeRoot", "office"], ["clientRoot", "client"], ["subjectRoot", "subject"], ["matterRoot", "matter"]] as const) {
        const path = profile[key]; if (!path) continue;
        // Uložený priečinok, ktorý medzitým zmizol (zmazaná kancelária), neblokuje inú zmenu profilu; inak by zlyhal
        // každý ďalší zápis vrátane výberu klienta pri „Nový prípad“ (test 19. 10. 2026). Vybraný priečinok sa overí vždy.
        const chosen = patch[key] !== undefined;
        if (!chosen && await missingDirectory(path)) continue;
        if (chosen && await missingDirectory(path)) throw new ApiError(400, "folder_missing", `Selected ${key} folder does not exist.`, { key, name: basename(path) });
        await canonicalDirectory(path);
        // N-A3-1: vybraný klient vnútri iného klienta by vonkajšiemu klientovi zablokoval nástroje agenta.
        if (chosen && key === "clientRoot") await assertClientFolderNotNested(config, path);
        // LAWOSS: identita z kariet v koreni (plytko). Plná inšpekcia celého stromu tu odmietala
        // skutočných klientov (veľký strom, symlink, zamknutý dokument), chyba z callu 8. 10. 2026.
        const identity = await inspectCardLevel(path);
        const mappedClient = key === "clientRoot" && config.workspaces.some(workspace => workspace.path === path && workspace.appFiles === "outside");
        if (!mappedClient && identity.level !== level) throw new ApiError(400, "invalid_scope", `Selected ${key} does not identify a ${level}.`);
      }
      // Vybraný priečinok obnovy sa overí len pri zápise (existujúci kanonický priečinok, úroveň nie); uložený,
      // ktorý medzitým zmizol, inú zmenu profilu neblokuje a obrazovka ho pri obnove ohlási.
      if (patch.foundRoot) {
        if (await missingDirectory(patch.foundRoot)) throw new ApiError(400, "folder_missing", "Selected foundRoot folder does not exist.", { key: "foundRoot", name: basename(patch.foundRoot) });
        await canonicalDirectory(patch.foundRoot);
      }
      if (profile.matterRoot && (!profile.clientRoot || !inside(profile.clientRoot, profile.matterRoot))) throw new ApiError(400, "invalid_scope", "Matter must be within the selected client.");
      if (profile.subjectRoot && (!profile.clientRoot || !inside(profile.clientRoot, profile.subjectRoot))) throw new ApiError(400, "invalid_scope", "Subject must be within the selected client.");
      if (profile.clientRoot) {
        try { const marker = z.object({ version: z.literal(1), trial: z.literal(true) }).parse(await readJson(join(profile.clientRoot, ".lawoss-trial.json"))); profile.trial = marker.trial; }
        catch (error) { if (!missing(error)) throw error; profile.trial = false; }
      }
      await ensureStorage(); await writeJson(profilePath, profile, true);
      scheduleOfficeFacts(); // #415: jurisdikcia kancelárie vedľa okf.js klientov, po uložení a bez čakania.
      return profile;
    };
    const pending = profileQueue.then(change); profileQueue = pending.catch(() => undefined); return pending;
  });
  // N-A7-1: presunutá prax alebo klient. Náhľad nič nezapisuje; klientov prepojí `POST /workspace/:id/reconnect`
  // (stabilné id, chaty a nastavenia ostanú) a pri praxi potom `moved-practice` presunie profil a povolenie kancelárie.
  route("POST", "moved-folder", async ctx => {
    const input = z.strictObject({ workspaceId: z.string().min(1).max(200), folderPath: z.string().min(1).max(4096) }).parse(await body(ctx));
    return await previewMovedFolder(config, (await readProfile())?.officeRoot, input);
  });
  route("POST", "moved-practice", async ctx => {
    const input = z.strictObject({ previousRoot: z.string().min(1).max(4096), folderPath: z.string().min(1).max(4096) }).parse(await body(ctx));
    const change = async () => {
      const previous = await readProfile();
      const folder = await canonicalDirectory(input.folderPath);
      // Opakovanie po čiastočnom zlyhaní: profil už ukazuje na nový koreň, dobehnú len povolenia.
      const repeated = previous?.officeRoot === folder;
      if (!previous || (!repeated && previous.officeRoot !== input.previousRoot)) throw new ApiError(409, "practice_scope_changed", "The selected practice changed. Refresh the overview.");
      if (!(await folderGone(input.previousRoot))) throw new ApiError(409, "project_folder_available", "The original practice folder is still present");
      if ((await inspectCardLevel(folder)).level !== "office") throw new ApiError(409, "moved_folder_not_practice", "The chosen folder is not the moved practice. Nothing was changed.");
      if (repeated) return { profile: previous, grants: await rebaseOfficeGrants(config, resolve(input.previousRoot), folder) };
      // Uložené priečinky praxe (klient, vec, obnova) sa posunú s praxou; mimo praxe ostanú, ako sú.
      const moved = (path: string | undefined) => path && inside(input.previousRoot, path) ? join(folder, relative(input.previousRoot, path)) : path;
      const profile = profileSchema.parse({ ...previous, officeRoot: folder, clientRoot: moved(previous.clientRoot), subjectRoot: moved(previous.subjectRoot), matterRoot: moved(previous.matterRoot), foundRoot: moved(previous.foundRoot) });
      await ensureStorage(); await writeJson(profilePath, profile, true);
      scheduleOfficeFacts();
      return { profile, grants: await rebaseOfficeGrants(config, resolve(input.previousRoot), folder) };
    };
    const pending = profileQueue.then(change); profileQueue = pending.catch(() => undefined); return pending;
  });
  // Po každom prepojení klienta (aj samostatnom): stará pamäť kancelárie prestane byť povolená, aktuálna podľa profilu áno.
  route("POST", "reconnected", async ctx => {
    const input = z.strictObject({ workspaceId: z.string().min(1).max(200) }).parse(await body(ctx));
    return { changed: await syncOfficeGrant(config, input.workspaceId, (await readProfile())?.officeRoot) };
  });
  route("POST", "classify", async ctx => {
    const input = z.strictObject({ root: z.string().min(1).max(4096) }).parse(await body(ctx));
    const inspection = await inspectOnboardingRoot(input.root);
    return { ...inspection, memoryCandidates: inspection.memorySources };
  });
  // Návrh úrovne (prax, klient, vec) z mien priečinkov; nič nezapisuje (spec P4). Z obsahu číta len názov z karty
  // klienta, aby sa klient volal rovnako ako v bočnom paneli (N-A4-2); dokumenty nečíta.
  route("POST", "suggest", async ctx => {
    const input = z.strictObject({ root: z.string().min(1).max(4096) }).parse(await body(ctx));
    await canonicalDirectory(input.root);
    return await withClientCardTitles(await suggestOnboardingLevel(input.root));
  });
  // #425: priečinky v `Klienti/` kancelárie, ktoré nie sú registrovaným klientom (Dnes ich ponúkne na zavedenie). Len zoznam priečinkov.
  route("GET", "unadopted-clients", async () => {
    const officeRoot = (await readProfile())?.officeRoot;
    if (!officeRoot || await missingDirectory(officeRoot)) return { folders: [] };
    return { officeRoot, folders: await unadoptedClientFolders(officeRoot, config.workspaces.map(workspace => workspace.path)) };
  });
  const plan = async (input: Record<string, unknown>) => {
    // Vybraný existujúci priečinok sa overí ešte pred prehliadkou: odmietnutie má prednosť pred inou chybou plánu.
    if (input.action === "existing" && typeof input.root === "string" && isAbsolute(input.root)) await assertClientFolderNotNested(config, input.root, input.mode === "trial_clone" ? "copy" : "in_place");
    const preview = await previewOnboarding(input).catch(error => { throw clientExists(error, typeof input.parent === "string" ? input.parent : ""); });
    // The state/journal must never live inside an inspected client or parent.
    const original = preview.mode === "map" ? preview.root : preview.mode === "trial_clone" ? preview.source : preview.plan?.root;
    if (!original || inside(original, storage)) throw new ApiError(400, "invalid_storage", "Application state must be outside the selected source directory.");
    const confirmedNewClient = input.confirmNewClient === true;
    await assertClientFolders(config, preview, confirmedNewClient);
    await ensureStorage();
    const id = randomUUID();
    const name = typeof input.title === "string" ? input.title : basename(preview.target ?? preview.root ?? original);
    let officeMemoryRoot: string | undefined;
    const profile = await readProfile();
    if (profile?.officeRoot && (preview.action === "client" || preview.action === "existing")) {
      for (const candidate of [profile.officeRoot, join(profile.officeRoot, "Office"), join(profile.officeRoot, "_kancelaria")]) {
        try {
          if (!["Office", "_kancelaria"].includes(basename(candidate))) continue;
          await canonicalDirectory(candidate);
          if ((await inspectOnboardingRoot(candidate)).level === "office") { officeMemoryRoot = candidate; break; }
        } catch { /* Only a validated office folder can be proposed as an explicit grant. */ }
      }
    }
    const confirmedPreview = { ...preview, ...(officeMemoryRoot ? { officeMemoryRoot } : {}) };
    const fingerprint = digest(confirmedPreview);
    const ticket: Ticket = { version: 1, id, fingerprint, preview: confirmedPreview, name, ...(officeMemoryRoot ? { officeMemoryRoot } : {}), ...(confirmedNewClient ? { confirmedNewClient } : {}) };
    await writeJson(join(storage, `${id}.json`), ticket);
    return { id, fingerprint, preview: { ...preview, operations: preview.plan?.operations.map(operation => operation.path) ?? [], warnings: preview.mode === "trial_clone" ? ["trial_clone"] : [], label: preview.target ?? preview.root, officeMemoryRoot } };
  };
  route("POST", "plan", async ctx => plan(await body(ctx)));
  const applyTicketSchema = z.strictObject({ id: z.uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), confirm: z.literal(true),
    // Hromadné pridanie: nasleduje ďalší klient, nastavenia enginu sa zverejnia raz až po poslednom.
    moreFollow: z.literal(true).optional() });
  const apply = async (input: z.output<typeof applyTicketSchema>) => {
    if (busy.has(input.id)) throw new ApiError(409, "onboarding_busy", "This onboarding operation is already running.");
    busy.add(input.id);
    try {
      checkpoint("ticket-enter");
      const ticket = await readTicket(join(storage, `${input.id}.json`));
      if (ticket.version !== 1 || ticket.id !== input.id || ticket.fingerprint !== input.fingerprint || digest(ticket.preview) !== input.fingerprint || ticket.officeMemoryRoot !== ticket.preview.officeMemoryRoot) throw new ApiError(409, "stale_preview", "Preview fingerprint does not match. Create a new preview.");
      checkpoint("ticket-done");
      // Register klientov sa mohol od náhľadu zmeniť: overí sa znova pred prvým zápisom (N-A3-1).
      await assertClientFolders(config, ticket.preview, ticket.confirmedNewClient === true);
      const receiptPath = join(storage, `${input.id}.result.json`);
      let result: OnboardingResult;
      let repeated = false;
      try { const receipt = z.object({ fingerprint: z.literal(input.fingerprint), result: z.object({ root: z.string(), clientRoot: z.string().optional(), matterRoot: z.string().optional(), appFiles: z.enum(["inside", "outside"]), trial: z.literal(true).optional(), status: z.enum(["applied", "already_applied", "rolled_back"]).optional() }) }).parse(await readJson(receiptPath)); result = receipt.result; repeated = true; }
      catch (error) {
        if (!missing(error)) throw error;
        const workspaceRoot = ticket.preview.root ?? ticket.preview.target;
        if (!workspaceRoot) throw new Error("Onboarding preview has no target.");
        const externalProfileDirectory = join(externalAppFilesRoot(config, { path: workspaceRoot }), ".opencode");
        const journalDirectory = join(storage, "journal");
        checkpoint("directories-enter");
        await mkdir(journalDirectory, { recursive: true, mode: 0o700 });
        await mkdir(externalProfileDirectory, { recursive: true, mode: 0o700 });
        checkpoint("directories-done");
        checkpoint("execute-enter");
        result = await executeOnboarding(ticket.preview, { journalDirectory, externalProfileDirectory });
        checkpoint("execute-done");
        checkpoint("receipt-enter");
        await writeJson(receiptPath, { fingerprint: input.fingerprint, result });
        checkpoint("receipt-done");
      }
      if (result.status === "rolled_back") throw new ApiError(409, "onboarding_rolled_back", "This plan was rolled back. Create a new preview.");
      // Kancelária a prax nemajú pracovný priestor klienta; registrácia klientov praxe patrí do plánu C.
      if (ticket.preview.action === "office" || ticket.preview.action === "practice") return { result: repeated ? "already_applied" : "applied", ...result };
      const clientRoot = result.clientRoot ?? (ticket.preview.action === "existing" || ticket.preview.action === "client" ? result.root : undefined);
      if (!clientRoot) throw new Error("Onboarding did not return a client workspace.");
      checkpoint("register-enter");
      await canonicalDirectory(clientRoot);
      const prior = config.workspaces.find(workspace => workspace.path === clientRoot);
      const appFiles = ticket.preview.action === "matter" || ticket.preview.action === "subject" ? prior?.appFiles ?? result.appFiles : result.appFiles;
      const { workspace } = await registerLocalProject(config, { folderPath: clientRoot, name: prior?.name ?? await registrationName(clientRoot, ticket.name), preset: "starter", registerExisting: true, appFiles, deferPublication: input.moreFollow });
      checkpoint("register-done");
      if (ticket.officeMemoryRoot && !(await lstat(join(storage, `${input.id}.office-grant.json`)).then(() => true).catch(error => { if (missing(error)) return false; throw error; }))) {
        checkpoint("office-grant-enter");
        const office = await canonicalDirectory(ticket.officeMemoryRoot);
        // Engine v2: an ordered native rule; the grant follows the client's own folder rules.
        await writeRuntimeOpencodeConfig(config, workspace.id, current => ({ ...current,
          permissions: [...(current.permissions ?? []).filter(rule => !(rule.action === "external_directory" && rule.resource === `${office}/*`)),
            { action: "external_directory", resource: `${office}/*`, effect: "allow" }] }));
        await writeJson(join(storage, `${input.id}.office-grant.json`), { fingerprint: input.fingerprint, office });
        checkpoint("office-grant-done");
      }
      checkpoint("watchers-enter");
      options.onWorkspacesChanged();
      checkpoint("watchers-done");
      if (result.matterRoot) checkpoint("profile-enter");
      const currentProfile = result.matterRoot ? await readProfile() : null;
      if (result.matterRoot) checkpoint("profile-done");
      const subjectRoot = currentProfile?.subjectRoot && result.matterRoot && inside(clientRoot, currentProfile.subjectRoot) && inside(currentProfile.subjectRoot, result.matterRoot) ? currentProfile.subjectRoot : null;
      return { ...(result.matterRoot ? { subjectRoot } : {}), result: repeated || result.status === "already_applied" ? "already_applied" : "applied", ...result, appFiles, workspace: options.serializeWorkspace(workspace), activeId: workspace.id, workspaces: config.workspaces.map(options.serializeWorkspace) };
    } finally { busy.delete(input.id); }
  };
  route("POST", "apply", async ctx => apply(applyTicketSchema.parse(await body(ctx))));
  // #423: `lawoss_new_client` (opencode-plugins/lawoss-new-client.ts) zakladá klienta vetou v chate tou istou cestou ako
  // formulár klienta (`plan` a `apply` vyššie). Len poverenie chatu, zápis až po jeho karte. Kanceláriu, priečinok Klienti,
  // jurisdikciu a jazyk berie server z profilu, cestu agent nezadáva; existujúci priečinok sa neprepíše (kolízia mena).
  const agentRoute = (path: string, handler: (input: Record<string, unknown>) => Promise<unknown>) => addRoute(options.routes, "POST", `/workspace/:id/lawoss/new-client/${path}`, "client", async ctx => {
    if (!["collaborator", "owner"].includes(ctx.actor?.scope ?? "") || !await engineAgent(config, ctx.actor)) throw new ApiError(403, "new_client_agent_only", "Only a chat's new-client tool, after the user's approval, can use this route.");
    options.ensureWritable(config);
    try { return options.jsonResponse(await handler(await body(ctx))); }
    catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(400, "new_client_failed", error instanceof Error ? error.message : "Creating the client failed."); }
  });
  const newClientSchema = z.object({ name: z.string().trim().min(1).max(120), clientType: z.enum(["fo", "fo-podnikatel", "po", "iny"]),
    ico: z.string().regex(/^\d{6,8}$/).optional(), note: z.string().trim().min(1).max(1000).optional() });
  agentRoute("plan", async raw => {
    const input = newClientSchema.parse(raw), profile = await readProfile();
    if (!profile?.officeRoot || await missingDirectory(profile.officeRoot)) throw new ApiError(409, "new_client_no_office", "No office is connected in LAWOSS, so a client cannot be created. Nothing was created.");
    // Ako `clientsFolderOf` formulára: `Klienti` vedľa priečinka kancelárie (Office, _kancelaria), inak v koreni praxe.
    const office = resolve(profile.officeRoot), parent = join(practiceRootOf(office), "Klienti");
    if (await missingDirectory(parent)) throw new ApiError(409, "new_client_no_clients_folder", `The office has no clients folder (${parent}). Nothing was created.`, { parent });
    // Meno priečinka ako `safeSegment` plánovača: bez medzier a bodiek na konci, nie prázdne ani s bodkou na začiatku
    // (`.`, `..` by inak boli priečinok Klienti alebo kancelária sama a hlásili by sa ako existujúci klient).
    const plain = input.name.trim().replace(/[. ]+$/, "");
    if (/[\\/]/.test(input.name) || !plain || plain.startsWith(".")) throw new ApiError(400, "new_client_name", "A client name cannot contain / or \\, start with a dot or consist only of dots. Nothing was created.");
    // #433: priečinok podľa zvyklosti kancelárie (ďalší kód `C025-slug`, ak ho priečinky klientov nesú), tou istou funkciou ako plán.
    const target = join(parent, await newClientFolder(parent, input.name).catch(error => { throw clientExists(error, parent); }));
    if (!await missingDirectory(target)) throw new ApiError(409, "new_client_exists", `A folder with this name already exists (${target}). Nothing was created or overwritten.`, { target });
    // Typ klienta sa nedopĺňa: agent ho musí zadať (pri nejasnosti sa spýta), karta ukáže všetko, čo sa zapíše.
    const note = input.note?.replace(/\s+/g, " ");
    const planned = await plan({ action: "client", parent, name: input.name, title: input.name, clientType: input.clientType, jurisdiction: profile.jurisdiction,
      date: localDay(), language: profile.language === "de" ? "en" : profile.language, ...(input.ico ? { ico: input.ico } : {}), ...(note ? { description: note } : {}) });
    return { id: planned.id, fingerprint: planned.fingerprint, office, parent, target: planned.preview.target ?? target, name: input.name, clientType: input.clientType,
      ...(input.ico ? { ico: input.ico } : {}), ...(note ? { note } : {}) };
  });
  agentRoute("apply", async raw => {
    const input = z.object({ id: z.uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).parse(raw);
    const ticket = await readTicket(join(storage, `${input.id}.json`));
    if (ticket.preview.action !== "client" || ticket.preview.mode !== "new") throw new ApiError(403, "new_client_agent_only", "This tool can only create a new client.");
    const applied = await apply({ ...input, confirm: true });
    const clientRoot = applied.clientRoot ?? applied.root;
    const workspace = config.workspaces.find(item => item.path === clientRoot);
    // Bočný panel si zoznam klientov prečíta znova (revízia zoznamu); nový klient nemá väzbu na firmu, nič sa nesynchronizuje.
    if (workspace) await noteProjectRenamed(config, workspace.id, workspace.name);
    return { created: true, path: clientRoot, name: workspace?.name ?? ticket.name };
  });
  route("POST", "recover", async ctx => {
    const input = z.strictObject({ id: z.uuid(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), confirm: z.literal(true), action: z.enum(["finish", "rollback"]) }).parse(await body(ctx));
    if (busy.has(input.id)) throw new ApiError(409, "onboarding_busy", "This onboarding operation is already running.");
    busy.add(input.id);
    try {
      const ticket = await readTicket(join(storage, `${input.id}.json`));
      if (ticket.version !== 1 || ticket.id !== input.id || ticket.fingerprint !== input.fingerprint || digest(ticket.preview) !== input.fingerprint) throw new ApiError(409, "stale_preview", "Preview fingerprint does not match.");
      // Registered workspaces may have active sessions and later edits. Recovery is for interrupted apply only.
      try { await readJson(join(storage, `${input.id}.result.json`)); throw new ApiError(409, "onboarding_completed", "Completed onboarding cannot be rolled back through interrupted-operation recovery."); }
      catch (error) { if (!missing(error)) throw error; }
      const target = ticket.preview.root ?? ticket.preview.target;
      if (!target) throw new Error("Onboarding preview has no target.");
      const result = await recoverOnboardingOperation(ticket.preview, { journalDirectory: join(storage, "journal"), externalProfileDirectory: join(externalAppFilesRoot(config, { path: target }), ".opencode") }, input.action);
      // A finished transaction is subsequently registered by the ordinary idempotent apply path.
      return result;
    } finally { busy.delete(input.id); }
  });
  // Roztriedenie dokumentov v skúšobnom klone overuje klon záznamom tohto onboardingu.
  registerTriageRoutes({ ...options, storage, jurisdiction: async () => (await readProfile())?.jurisdiction });
}
