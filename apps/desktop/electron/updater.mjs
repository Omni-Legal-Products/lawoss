import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveGitHubAppFeed } from "./update-feed.mjs";
import { alphaReleaseDownloadUrl } from "./lawoss-branding.mjs";

/** @typedef {{ bytesPerSecond?: number, percent?: number, transferred?: number, total?: number, delta?: number }} UpdaterEvent */
/** @typedef {{
 * autoDownload?: boolean,
 * autoInstallOnAppQuit?: boolean,
 * disableDifferentialDownload?: boolean,
 * allowPrerelease?: boolean,
 * allowDowngrade?: boolean,
 * on(event: string, listener: (info: UpdaterEvent) => void): void,
 * setFeedURL(input: { provider: "generic", url: string, channel?: string }): void,
 * checkForUpdates(): Promise<object | null>,
 * downloadUpdate(): Promise<unknown>,
 * quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void,
 * }} AutoUpdaterLike */
/** @typedef {() => Promise<{ autoUpdater?: AutoUpdaterLike, default?: { autoUpdater?: AutoUpdaterLike } }>} ElectronUpdaterLoader */
/** @typedef {(options: object) => Promise<{ feedUrl: string }>} GitHubFeedResolver */

/** @type {ElectronUpdaterLoader} */
const defaultLoadElectronUpdater = () => import("electron-updater");
/** @type {GitHubFeedResolver} */
const defaultResolveGitHubFeed = resolveGitHubAppFeed;

import { createUpdaterPreferences } from "./updater-preferences.mjs";

const ELECTRON_UPDATER_CHANNEL_FILENAME = "electron-updater-channel.v1.json";
const MISSING_UPDATER_CONFIG_MESSAGE =
  "This local LAWOSS build cannot update itself because it has no updater configuration. Install a versioned LAWOSS release instead.";

export function formatUpdaterErrorReason(error) {
  const message = error instanceof Error
    ? error.message
    : String(error?.message ?? error);
  return /app-update\.yml/i.test(message) ? MISSING_UPDATER_CONFIG_MESSAGE : message;
}

// In dev mode, app.getVersion() returns the Electron framework version
// (e.g. "35.7.5") instead of the LegalWork app version. Read from
// package.json so the UI always shows the correct version.
const __updater_dirname = path.dirname(fileURLToPath(import.meta.url));
let _cachedAppVersion = null;
function resolveAppVersion(app) {
  if (app.isPackaged) return app.getVersion();
  if (_cachedAppVersion) return _cachedAppVersion;
  const electronVersion = app.getVersion();
  // If packaged, app.getVersion() is correct (set by electron-builder).
  if (app.isPackaged) {
    _cachedAppVersion = electronVersion;
    return electronVersion;
  }
  // In dev, read from package.json.
  try {
    const pkgPath = path.resolve(__updater_dirname, "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    _cachedAppVersion = pkg.version || electronVersion;
  } catch {
    _cachedAppVersion = electronVersion;
  }
  return _cachedAppVersion;
}
const LAWOSS_STABLE_FEED = "https://lawoss.app/update";

// Upstream v0.2.15: an Intel Mac never receives the ARM-only macOS alpha; it
// stays on the stable feed. 🟡 LAWOSS: fork feeds instead of upstream URLs.
export function alphaFeedUrl(platform = process.platform, arch = process.arch) {
  if (platform === "win32") return alphaReleaseDownloadUrl("windows");
  if (platform === "darwin" && arch === "arm64") return alphaReleaseDownloadUrl("macos");
  return LAWOSS_STABLE_FEED;
}

// Exported so main.mjs's arch-mismatch download flow resolves against the same
// tracked feed. Stable GitHub fallback is selected dynamically in update-feed.mjs.
export const ELECTRON_UPDATER_FEEDS = Object.freeze({
  // Stable is served via our domain; the route (eigenwelt-website
  // app/legalwork/update/[file]/route.ts) redirects every file to the same
  // GitHub release assets this URL used to point at:
  //   https://github.com/Omni-Legal-Products/lawoss/releases/latest/download
  // 🟡 LAWOSS: feed forku — upstream feed by ponúkal LegalWork a prepísal by
  // fork (rovnaké appId). Tracked feed ostáva na vlastnej doméne (rovnaký
  // vzor ako upstream), GitHub je fallback. Kým fork nemá releasy, oba feedy
  // zlyhajú a updater nič neponúkne.
  stable: "https://lawoss.app/update",
  // Alpha is a per-platform rolling release: each platform's alpha workflow
  // (alpha-macos-aarch64.yml / alpha-windows-x64.yml) refreshes its own
  // updater manifest on its own tag.
  alpha: alphaFeedUrl(),
});

// 🟡 LAWOSS: lokálny build bez stampnutej verzie (package.json = 0.0.0) by
// videl každý release ako novší. Taký build sa neaktualizuje.
export function isUnstampedLocalBuild(app) {
  // Zabalený build má verziu od electron-buildera priamo v app.getVersion();
  // resolveAppVersion() si výsledok cachuje pre celý proces, čo tu nechceme.
  const version = app?.isPackaged ? app.getVersion?.() : resolveAppVersion(app);
  return version === "0.0.0";
}

const ALPHA_CHANNEL_PLATFORMS = new Set(["darwin", "win32"]);

function normalizeElectronUpdaterChannel(value) {
  if (value === "alpha" && ALPHA_CHANNEL_PLATFORMS.has(process.platform)) return "alpha";
  return "stable";
}

// 🟡 LAWOSS: build z alfa workflowu (verzia `X.Y.Z-alpha.N.g<sha>`) ostáva na
// kanáli alfa. Tester si kanál v Nastaveniach neprepína a stable feed
// (`lawoss.app/update`, zatiaľ 404) ani GitHub fallback (prijíma len
// `vX.Y.Z[-lawoss.N]`) by mu ďalší build alfy nikdy neponúkli. Renderer
// prevezme kanál, ktorý mu vráti main, takže sa prepínač zosúladí sám.
const ALPHA_BUILD_VERSION = /^\d+\.\d+\.\d+-alpha\./;

export function isAlphaBuild(app) {
  const version = app?.isPackaged ? app.getVersion?.() : app?.getVersion ? resolveAppVersion(app) : null;
  return ALPHA_BUILD_VERSION.test(String(version ?? ""));
}

function effectiveElectronUpdaterChannel(app, value) {
  if (isAlphaBuild(app) && ALPHA_CHANNEL_PLATFORMS.has(process.platform)) return "alpha";
  return normalizeElectronUpdaterChannel(value);
}

function electronUpdaterChannelPath(app) {
  return path.join(app.getPath("userData"), ELECTRON_UPDATER_CHANNEL_FILENAME);
}

async function readElectronUpdaterChannel(app) {
  try {
    const raw = await readFile(electronUpdaterChannelPath(app), "utf8");
    const parsed = JSON.parse(raw);
    return effectiveElectronUpdaterChannel(app, parsed?.channel);
  } catch {
    return effectiveElectronUpdaterChannel(app, undefined);
  }
}

async function writeElectronUpdaterChannel(app, channel) {
  const normalized = normalizeElectronUpdaterChannel(channel);
  const outputPath = electronUpdaterChannelPath(app);
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(
    outputPath,
    `${JSON.stringify({ channel: normalized, writtenAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  return normalized;
}

// NSIS chooses the first .exe in a manifest. Keep legacy x64 clients on
// latest.yml and native ARM64 clients on latest-arm64.yml, including fallback.
// Windows downloads only the changed blocks of the installer, one byte range
// per request: GitHub's release storage answers a multi-range request with
// 501, which would turn every differential download into a full one.
export function electronUpdaterFeedConfig(url, platform = process.platform, arch = process.arch) {
  return {
    provider: "generic",
    url,
    ...(platform === "win32" ? { useMultipleRangeRequest: false } : {}),
    ...(platform === "win32" && arch === "arm64" ? { channel: "latest-arm64" } : {}),
  };
}

// Windows: the NSIS installer keeps a copy of itself in the updater cache, so
// an update needs only the blocks of the published .blockmap that changed.
// The assembled installer is checked against the manifest's SHA-512 and then
// against the Authenticode publisher exactly like a full download; any
// failure falls back to the full installer.
// macOS keeps full downloads: a reconstructed zip feeds Squirrel's fragile
// move-based install and is a common trigger for the "Failed to copy bundle
// … no such file" abort. Linux keeps today's full downloads.
export function applyDifferentialDownloadPolicy(updater, platform = process.platform) {
  updater.disableDifferentialDownload = platform !== "win32";
}

function electronUpdaterFeedUrl(channel) {
  return ELECTRON_UPDATER_FEEDS[normalizeElectronUpdaterChannel(channel)];
}

function parseComparableVersion(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/^v/i, "");
  if (!normalized) return null;

  const [versionCore] = normalized.split("+", 1);
  if (!versionCore) return null;

  const [releasePart, prereleasePart = ""] = versionCore.split("-", 2);
  const release = releasePart.split(".").map((segment) => Number(segment));
  if (!release.length || release.some((segment) => !Number.isInteger(segment) || segment < 0)) {
    return null;
  }

  const prerelease = prereleasePart
    .split(".")
    .map((segment) => segment.trim())
    .filter(Boolean);

  return { release, prerelease };
}

function comparePrereleaseIdentifiers(left, right) {
  if (!left.length && !right.length) return 0;
  if (!left.length) return 1;
  if (!right.length) return -1;

  const count = Math.max(left.length, right.length);
  for (let index = 0; index < count; index += 1) {
    const leftPart = left[index];
    const rightPart = right[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;

    const leftNumeric = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumeric = /^\d+$/.test(rightPart) ? Number(rightPart) : null;

    if (leftNumeric !== null && rightNumeric !== null) {
      if (leftNumeric !== rightNumeric) return leftNumeric < rightNumeric ? -1 : 1;
      continue;
    }

    if (leftNumeric !== null) return -1;
    if (rightNumeric !== null) return 1;

    const comparison = leftPart.localeCompare(rightPart);
    if (comparison !== 0) return comparison < 0 ? -1 : 1;
  }

  return 0;
}

function compareVersions(left, right) {
  const parsedLeft = parseComparableVersion(left);
  const parsedRight = parseComparableVersion(right);
  if (!parsedLeft || !parsedRight) return null;

  const count = Math.max(parsedLeft.release.length, parsedRight.release.length);
  for (let index = 0; index < count; index += 1) {
    const leftPart = parsedLeft.release[index] ?? 0;
    const rightPart = parsedRight.release[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }

  return comparePrereleaseIdentifiers(parsedLeft.prerelease, parsedRight.prerelease);
}

function isVersionNewer(candidate, current) {
  const comparison = compareVersions(candidate, current);
  return comparison === null ? candidate !== current : comparison > 0;
}

function updaterChannelState(app, channel) {
  const normalized = effectiveElectronUpdaterChannel(app, channel);
  return {
    channel: normalized,
    feedUrl: electronUpdaterFeedUrl(normalized),
    currentVersion: resolveAppVersion(app),
  };
}

async function applyElectronUpdaterFeed(app, updater) {
  const channel = await readElectronUpdaterChannel(app);
  const state = updaterChannelState(app, channel);
  updater.allowPrerelease = state.channel === "alpha";
  // Moving from alpha back to stable can be a semver downgrade; still show
  // the latest stable so users can return to the stable channel deliberately.
  updater.allowDowngrade = state.channel === "stable";
  if (updater?.setFeedURL) {
    updater.setFeedURL(electronUpdaterFeedConfig(state.feedUrl));
  }
  return state;
}

/* Check against the channel's primary feed first; if that errors, retry the
   same check against the GitHub fallback feed. A success-shaped answer that
   reports "no update" is additionally cross-checked against GitHub: a tracked
   feed serving valid-but-STALE data never errors, and without the cross-check
   it would silently pin every install on its current version. Leaves the feed
   that answered applied on the updater instance, so a subsequent
   downloadUpdate() resolves installer files against the feed the update info
   actually came from.
   Exported for tests — a broken update path is the app's worst failure mode. */
export async function checkForUpdatesWithFeedFallback(app, updater, options = {}) {
  const channelState = await applyElectronUpdaterFeed(app, updater);
  if (isUnstampedLocalBuild(app)) {
    console.warn("[updater] lokálny build 0.0.0 — kontrola aktualizácií preskočená");
    return { channelState: { ...channelState, feedFallback: false }, result: null };
  }
  const canUseGitHubFallback = channelState.channel === "stable" && updater?.setFeedURL;
  const resolveFallback = () => (options.resolveGitHubFeed ?? resolveGitHubAppFeed)({
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
    currentVersion: resolveAppVersion(app),
    channel: channelState.channel,
    fetch: options.fetch ?? globalThis.fetch,
  });
  let result;
  try {
    result = await updater.checkForUpdates();
  } catch (error) {
    if (!canUseGitHubFallback) throw error;
    console.warn("[updater] feed check failed, retrying via GitHub", error?.message ?? error);
    try {
      const fallback = await resolveFallback();
      updater.setFeedURL(electronUpdaterFeedConfig(fallback.feedUrl));
      const result = await updater.checkForUpdates();
      return {
        channelState: { ...channelState, feedUrl: fallback.feedUrl, feedFallback: true },
        result,
      };
    } catch (fallbackError) {
      // Mark that GitHub itself was just tried, so the last-ditch recovery in
      // the IPC handlers doesn't burn another timeout on an identical request.
      if (fallbackError && typeof fallbackError === "object") {
        fallbackError.githubFallbackAttempted = true;
      }
      throw fallbackError;
    }
  }

  const version = result?.updateInfo?.version;
  if (
    canUseGitHubFallback &&
    !(version && isVersionNewer(version, resolveAppVersion(app)))
  ) {
    // "No update" from the tracked feed: confirm against GitHub and prefer
    // whichever feed advertises the newer version. Costs one API request plus
    // one manifest check; a failure never discards the valid primary result.
    let fallbackApplied = false;
    try {
      const fallback = await resolveFallback();
      updater.setFeedURL(electronUpdaterFeedConfig(fallback.feedUrl));
      fallbackApplied = true;
      const crossResult = await updater.checkForUpdates();
      const crossVersion = crossResult?.updateInfo?.version;
      if (crossVersion && isVersionNewer(crossVersion, resolveAppVersion(app))) {
        console.warn("[updater] tracked feed is stale, using GitHub", { version, crossVersion });
        return {
          channelState: { ...channelState, feedUrl: fallback.feedUrl, feedFallback: true },
          result: crossResult,
        };
      }
    } catch {
      // Best-effort freshness check; the tracked feed already answered.
    }
    if (fallbackApplied) {
      try {
        updater.setFeedURL(electronUpdaterFeedConfig(channelState.feedUrl));
      } catch (restoreError) {
        console.warn("[updater] failed to restore tracked feed after cross-check", restoreError?.message ?? restoreError);
      }
    }
  }
  return { channelState: { ...channelState, feedFallback: false }, result };
}

function runDefaults(args) {
  return new Promise((resolve) => {
    execFile("/usr/bin/defaults", args, (error) => {
      // Best-effort: a failure here just means we fall back to Squirrel's
      // default move-based install. Never block the update on it.
      if (error) console.warn("[updater] defaults write failed", error?.message ?? error);
      resolve(undefined);
    });
  });
}

// Squirrel.Mac's `ShipIt` helper (which swaps the .app on macOS) reads its
// options from this NSUserDefaults domain: `mac.appId` from electron-builder.yml plus `.ShipIt`.
const SHIP_IT_DEFAULTS_DOMAIN = "app.lawoss.desktop.ShipIt";

// Squirrel.Mac defaults to moving the *entire* app bundle through a temp
// directory. On repeat installs that move can leave the staged bundle missing,
// producing:
//   "Failed to copy bundle … no such file or directory"
//   "Too many attempts to install, aborting update"
// and silently relaunching the OLD app (so the in-app version looks updated
// while the on-disk renderer stays stale). Enabling DirectContentsWrite makes
// ShipIt write file contents in place instead of moving whole bundles, which
// avoids the ENOENT abort.
async function enableSquirrelDirectContentsWrite() {
  if (process.platform !== "darwin") return;
  await runDefaults(["write", SHIP_IT_DEFAULTS_DOMAIN, "SquirrelMacEnableDirectContentsWrite", "-bool", "YES"]);
}

// Path of the ShipIt cache that, when stuck, keeps aborting future installs.
// Exported for tests.
export function staleUpdaterStatePaths(app) {
  if (process.platform !== "darwin") return [];
  const home = app.getPath("home");
  return [path.join(home, "Library", "Caches", SHIP_IT_DEFAULTS_DOMAIN)];
}

// Remove a previously-failed, half-applied update so the next attempt starts
// from a clean slate. A stuck `ShipIt` state (after "Too many attempts to
// install, aborting update") can otherwise keep aborting future installs.
async function cleanStaleUpdaterState(app) {
  for (const target of staleUpdaterStatePaths(app)) {
    try {
      await rm(target, { recursive: true, force: true });
    } catch (error) {
      console.warn("[updater] failed to clean stale state", target, error?.message ?? error);
    }
  }
}

// With auto-install disabled, MacUpdater only starts its local ZIP server.
// Explicitly start Squirrel preparation, then wait for native validation.
export async function downloadUpdateReady(updater, nativeUpdater, timeoutMs = 300_000) {
  if (!nativeUpdater) {
    await updater.downloadUpdate();
    return;
  }
  let onReady, onError, timer;
  const ready = new Promise((resolve, reject) => {
    onReady = resolve;
    onError = reject;
    nativeUpdater.once("update-downloaded", onReady);
    nativeUpdater.once("error", onError);
    timer = setTimeout(() => reject(new Error("The update could not finish preparing for installation. Please try downloading it again.")), timeoutMs);
  });
  try {
    await Promise.all([ready, Promise.resolve().then(async () => {
      await updater.downloadUpdate();
      // MacUpdater starts this itself only when autoInstallOnAppQuit is true.
      // Keep that flag disabled until preparation succeeds, including retries
      // after a channel change, instead of allowing an unready update on quit.
      if (!updater.autoInstallOnAppQuit) nativeUpdater.checkForUpdates();
    })]);
  } finally {
    clearTimeout(timer);
    nativeUpdater.removeListener("update-downloaded", onReady);
    nativeUpdater.removeListener("error", onError);
  }
}

// Channel changes, checks, downloads and installation share one queue so a
// late check/download cannot restore a feed or installer from the old channel.
export function serializeUpdaterTasks() {
  let pending = Promise.resolve();
  return (task) => {
    const result = pending.then(task);
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
}

// electron-updater wiring. Packaged-only; dev builds skip this so the
// updater doesn't try to probe a non-existent release channel.
export function registerUpdaterIpc({
  app,
  ipcMain,
  getMainWindow,
  loadElectronUpdater = defaultLoadElectronUpdater,
  prepareUpdaterInstall = enableSquirrelDirectContentsWrite,
  resolveGitHubFeed = defaultResolveGitHubFeed,
  // Upstream v0.3.9 (#369): unsaved documents are saved or discarded before the restart.
  beforeRestart = async () => true,
  onBeforeQuitForUpdate = () => undefined,
}) {
  const preferences = createUpdaterPreferences(app);
  ipcMain.handle("legalwork:updater:getPreferences", (_event, legacy) => preferences.read(legacy));
  ipcMain.handle("legalwork:updater:setPreferences", (_event, patch) => preferences.write(patch));
  let autoUpdaterInstance = null;
  let autoUpdaterLoaded = false;
  let checkedUpdateVersion = null;
  let checkedUpdateSource = null;

  function clearCheckedUpdate() {
    checkedUpdateVersion = null;
    checkedUpdateSource = null;
  }

  function rememberCheckedUpdate(info, channelState) {
    const version = info?.version;
    const available = Boolean(version && isVersionNewer(version, resolveAppVersion(app)));
    checkedUpdateVersion = available ? version : null;
    checkedUpdateSource = available
      ? (channelState?.feedFallback ? "github-fallback" : "primary")
      : null;
    return available;
  }

  async function checkStableGitHubFallback(updater) {
    const fallback = await resolveGitHubFeed({
      platform: process.platform,
      arch: process.arch,
      currentVersion: resolveAppVersion(app),
      channel: "stable",
    });
    updater.setFeedURL(electronUpdaterFeedConfig(fallback.feedUrl));
    const result = await updater.checkForUpdates();
    return { fallback, result };
  }
  let nativeMacUpdater = null;
  let updateReady = false;
  const runTask = serializeUpdaterTasks();
  const handleUpdater = (name, handler) => ipcMain.handle(name, (...args) => runTask(() => handler(...args)));
  async function changeChannel(rawChannel) {
    const previous = await readElectronUpdaterChannel(app);
    const channel = await writeElectronUpdaterChannel(app, rawChannel);
    if (channel !== previous) {
      clearCheckedUpdate();
      updateReady = false;
      if (autoUpdaterInstance) autoUpdaterInstance.autoInstallOnAppQuit = false;
    }
    return channel;
  }

  function sendToRenderer(channel, data) {
    try {
      const win = typeof getMainWindow === "function" ? getMainWindow() : null;
      if (win?.webContents && !win.isDestroyed()) {
        win.webContents.send(channel, data);
      }
    } catch {
      // Window may be closed; swallow send failures.
    }
  }

  async function ensureAutoUpdater() {
    if (!app.isPackaged) return null;
    if (autoUpdaterLoaded) return autoUpdaterInstance;
    autoUpdaterLoaded = true;
    try {
      const mod = await loadElectronUpdater();
      autoUpdaterInstance = mod.autoUpdater ?? mod.default?.autoUpdater ?? null;
      if (autoUpdaterInstance) {
        if (process.platform === "darwin") nativeMacUpdater = (await import("electron")).autoUpdater;
        autoUpdaterInstance.autoDownload = false;
        // Upstream v0.2.15/v0.2.17: install on quit only after native preparation succeeded.
        autoUpdaterInstance.autoInstallOnAppQuit = false;
        applyDifferentialDownloadPolicy(autoUpdaterInstance);
        // Make Squirrel.Mac write contents in place rather than moving whole
        // bundles (see enableSquirrelDirectContentsWrite for why).
        await prepareUpdaterInstall();
        autoUpdaterInstance.on("error", (err) => {
          updateReady = false;
          console.warn("[updater] error", err);
        });
        autoUpdaterInstance.on("before-quit-for-update", () => {
          onBeforeQuitForUpdate();
        });
        // Forward download progress to the renderer so the UI can show
        // incremental bytes instead of staying stuck at 0.
        autoUpdaterInstance.on("download-progress", (info) => {
          sendToRenderer("legalwork:updater:download-progress", {
            bytesPerSecond: info.bytesPerSecond ?? 0,
            percent: info.percent ?? 0,
            transferred: info.transferred ?? 0,
            total: info.total ?? 0,
            delta: info.delta ?? 0,
          });
        });
        await applyElectronUpdaterFeed(app, autoUpdaterInstance);
      }
    } catch (error) {
      console.warn("[updater] electron-updater not available", error);
      autoUpdaterInstance = null;
    }
    return autoUpdaterInstance;
  }

  ipcMain.handle("legalwork:updater:getChannel", async () => {
    const channel = await readElectronUpdaterChannel(app);
    return updaterChannelState(app, channel);
  });

  handleUpdater("legalwork:updater:setChannel", async (_event, rawChannel) => {
    const channel = await changeChannel(rawChannel);
    clearCheckedUpdate();
    updateReady = false;
    const updater = await ensureAutoUpdater();
    if (updater) {
      updater.autoInstallOnAppQuit = false;
      return applyElectronUpdaterFeed(app, updater);
    }
    return updaterChannelState(app, channel);
  });

  handleUpdater("legalwork:updater:check", async (_event, rawChannel) => {
    if (rawChannel !== undefined) {
      await changeChannel(rawChannel);
      clearCheckedUpdate();
    }
    const updater = await ensureAutoUpdater();
    if (!updater) {
      clearCheckedUpdate();
      const channelState = updaterChannelState(app, await readElectronUpdaterChannel(app));
      return { available: false, reason: "unavailable", ...channelState };
    }
    const shapeCheckResult = (info, channelState) => {
      const currentVersion = resolveAppVersion(app);
      const available = rememberCheckedUpdate(info, channelState);
      return {
        available,
        currentVersion,
        latestVersion: info?.version ?? null,
        releaseDate: info?.releaseDate ?? null,
        releaseNotes: info?.releaseNotes ?? null,
        ...channelState,
      };
    };
    try {
      const { channelState, result } = await checkForUpdatesWithFeedFallback(app, updater, { resolveGitHubFeed });
      return shapeCheckResult(result?.updateInfo ?? null, channelState);
    } catch (error) {
      /* Last-ditch recovery, deliberately dumb: if anything above threw before
         GitHub could be tried — e.g. a bug in our own feed/channel plumbing —
         try one raw check straight against GitHub with no helpers in the way.
         The less code on this path, the less of it can be broken; self-updating
         must outlive every other failure in this file. Two guards: never for
         the alpha channel (reporting channel "stable" here would be persisted
         by the renderer, silently migrating the user off alpha), and never when
         the fallback chain already reached GitHub (an identical retry can only
         burn another network timeout). */
      const channel = await readElectronUpdaterChannel(app);
      if (channel === "stable" && !error?.githubFallbackAttempted) {
        try {
          const { fallback, result } = await checkStableGitHubFallback(updater);
          return shapeCheckResult(result?.updateInfo ?? null, {
            channel: "stable",
            feedUrl: fallback.feedUrl,
            currentVersion: resolveAppVersion(app),
            feedFallback: true,
          });
        } catch {
          // Fall through to the error result below.
        }
      }
      clearCheckedUpdate();
      return { available: false, reason: formatUpdaterErrorReason(error), ...updaterChannelState(app, channel) };
    }
  });

  handleUpdater("legalwork:updater:download", async () => {
    const updater = await ensureAutoUpdater();
    if (!updater) return { ok: false, reason: "unavailable" };
    updateReady = false;
    try {
      // No unconditional feed re-apply here: the feed left active by the last
      // successful check (primary or GitHub fallback) is the one the cached
      // update info came from, and channel switches clear the cache below.
      const currentVersion = resolveAppVersion(app);
      if (!checkedUpdateVersion || !isVersionNewer(checkedUpdateVersion, currentVersion)) {
        const { channelState, result } = await checkForUpdatesWithFeedFallback(app, updater, { resolveGitHubFeed });
        const info = result?.updateInfo ?? null;
        rememberCheckedUpdate(info, channelState);
      }
      if (!checkedUpdateVersion) {
        clearCheckedUpdate();
        return { ok: false, reason: "No update available." };
      }
      // Clear any stuck ShipIt state from a prior aborted install so this
      // download applies cleanly on quit.
      await cleanStaleUpdaterState(app);
      await downloadUpdateReady(updater, nativeMacUpdater);
      updateReady = true;
      updater.autoInstallOnAppQuit = true;
      return { ok: true };
    } catch (error) {
      if (checkedUpdateSource === "github-fallback") {
        return { ok: false, reason: formatUpdaterErrorReason(error) };
      }
      /* Last-ditch mirror of the check path: one raw GitHub check + download
         with no helpers, so a bug in our plumbing can't block updates. Same
         guards as the check path: stable channel only (a transient alpha
         download failure must not silently install a stable build), and
         skipped when the fallback chain already failed against GitHub. */
      try {
        const channel = await readElectronUpdaterChannel(app);
        if (channel !== "stable" || error?.githubFallbackAttempted) {
          return { ok: false, reason: formatUpdaterErrorReason(error) };
        }
        const { result } = await checkStableGitHubFallback(updater);
        const info = result?.updateInfo ?? null;
        if (!info?.version || !isVersionNewer(info.version, resolveAppVersion(app))) {
          return { ok: false, reason: formatUpdaterErrorReason(error) };
        }
        rememberCheckedUpdate(info, { feedFallback: true });
        // Same stuck-ShipIt hygiene as the happy path — the throw above may
        // have happened before that cleanStaleUpdaterState() ran.
        await cleanStaleUpdaterState(app);
        await downloadUpdateReady(updater, nativeMacUpdater);
        updateReady = true;
        updater.autoInstallOnAppQuit = true;
        return { ok: true };
      } catch {
        return { ok: false, reason: formatUpdaterErrorReason(error) };
      }
    }
  });

  handleUpdater("legalwork:updater:installAndRestart", async () => {
    const updater = await ensureAutoUpdater();
    if (!updater) return { ok: false, reason: "unavailable" };
    if (!updateReady) return { ok: false, reason: "No update is ready to install. Please download the update again." };
    if (!await beforeRestart()) return { ok: true, cancelled: true };
    try {
      // Re-assert the in-place-write default right before the swap; the ShipIt
      // defaults domain may have been wiped when stale state was cleaned.
      await prepareUpdaterInstall();
      if (typeof onBeforeQuitForUpdate === "function") onBeforeQuitForUpdate();
      updater.quitAndInstall(false, true);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: formatUpdaterErrorReason(error) };
    }
  });

  return { ensureAutoUpdater };
}
