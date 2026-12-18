import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

import {
  ELECTRON_UPDATER_FEEDS,
  checkForUpdatesWithFeedFallback,
  formatUpdaterErrorReason,
  registerUpdaterIpc,
  staleUpdaterStatePaths,
  electronUpdaterFeedConfig,
  downloadUpdateReady,
  alphaFeedUrl,
  serializeUpdaterTasks,
} from "./updater.mjs";

// 🟡 LAWOSS: testy čítajú tracked feed z modulu namiesto literálu, aby
// presmerovanie feedu vo forku (PATCHES.md) nerozbilo upstream testy.
const STABLE_FEED = ELECTRON_UPDATER_FEEDS.stable;
const STABLE_ORIGIN = new URL(STABLE_FEED).origin;
const GITHUB_TAG_FEED = "https://github.com/Omni-Legal-Products/lawoss/releases/download/v0.2.0";

const fakeApp = { getPath: (key) => (key === "home" ? "/Users/test" : `/Users/test/${key}`) };

// Exercise the dependency's real Squirrel proxy and autoInstallOnAppQuit branch.
// Only the native OS boundary is simulated: it must fetch the feed and ZIP
// before reporting validation success or failure. No installer is executed.
const { MacUpdater } = createRequire(import.meta.url)("electron-updater/out/MacUpdater.js");
for (const autoInstallOnAppQuit of [false, true]) {
  for (const preparationFails of [false, true]) {
    it(`prepares through the real MacUpdater handoff (auto install=${autoInstallOnAppQuit}, failure=${preparationFails})`, async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "legalwork-mac-updater-"));
      const downloadedFile = path.join(root, "update.zip");
      const payload = Buffer.from("downloaded update fixture");
      await writeFile(downloadedFile, payload);
      const native = Object.assign(new EventEmitter(), {
        feed: null,
        checks: 0,
        transferred: false,
        setFeedURL(feed) { this.feed = feed; },
        checkForUpdates() {
          this.checks++;
          void this.prepare().catch((error) => native.emit("error", error));
        },
        async prepare() {
          assert.ok(this.feed, "MacUpdater must configure its local feed first");
          const response = await fetch(this.feed.url, { headers: this.feed.headers, signal: AbortSignal.timeout(3_000) });
          assert.equal(response.status, 200);
          const { url } = await response.json();
          const zip = await fetch(url, { signal: AbortSignal.timeout(3_000) });
          assert.equal(zip.status, 200);
          assert.deepEqual(Buffer.from(await zip.arrayBuffer()), payload);
          this.transferred = true;
          // Native validation happens after the proxy has finished serving.
          await new Promise((resolve) => setImmediate(resolve));
          if (preparationFails) throw new Error("Native signature validation failed");
          native.emit("update-downloaded");
        },
      });
      // Bypass the constructor's Electron singleton, retaining the real
      // updateDownloaded, closeServerIfExists, and event dispatch methods.
      const updater = Object.assign(Object.create(MacUpdater.prototype), {
        nativeUpdater: native,
        autoInstallOnAppQuit,
        _logger: { info() {}, warn() {}, error() {} },
        downloadUpdate() {
          return MacUpdater.prototype.updateDownloaded.call(this, { url: new URL("https://example.test/update.zip"), info: { size: payload.length } }, { downloadedFile });
        },
      });
      EventEmitter.call(updater);
      try {
        const result = downloadUpdateReady(updater, native, 5_000);
        if (preparationFails) await assert.rejects(result, /Native signature validation failed/);
        else await result;
        assert.equal(native.checks, 1, "preparation must start exactly once");
        assert.equal(native.transferred, true);
        assert.equal(updater.autoInstallOnAppQuit, autoInstallOnAppQuit, "preparation must not enable automatic installation");
        assert.equal(native.listenerCount("update-downloaded"), 0);
        assert.equal(native.listenerCount("error"), 0);
      } finally {
        updater.closeServerIfExists();
        await rm(root, { recursive: true, force: true });
      }
    });
  }
}

describe("downloadUpdateReady", () => {
  it("waits for macOS to finish unpacking after the ZIP transfer", async () => {
    const native = new EventEmitter();
    let downloaded = false, ready = false;
    const result = downloadUpdateReady({ autoInstallOnAppQuit: true, async downloadUpdate() { downloaded = true; } }, native).then(() => { ready = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(downloaded, true);
    assert.equal(ready, false);
    native.emit("update-downloaded");
    await result;
    assert.equal(ready, true);
    assert.equal(native.listenerCount("error"), 0);
    assert.equal(native.listenerCount("update-downloaded"), 0);
  });

  it("reports an unpacking failure after downloadUpdate has already resolved", async () => {
    const native = new EventEmitter();
    const result = downloadUpdateReady({ autoInstallOnAppQuit: true, async downloadUpdate() {} }, native);
    const rejected = assert.rejects(result, /No space left on device/);
    await new Promise((resolve) => setImmediate(resolve));
    native.emit("error", new Error("ditto: No space left on device"));
    await rejected;
    assert.equal(native.listenerCount("update-downloaded"), 0);
  });

  it("subscribes before starting a cached download and still waits for its promise", async () => {
    const native = new EventEmitter();
    /** @type {() => void} */
    let finish = () => assert.fail("download must start first");
    let ready = false;
    const result = downloadUpdateReady({ autoInstallOnAppQuit: true, downloadUpdate() {
      native.emit("update-downloaded");
      return new Promise((resolve) => { finish = () => resolve(undefined); });
    } }, native).then(() => { ready = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ready, false);
    finish();
    await result;
    assert.equal(native.listenerCount("error"), 0);
  });

  it("cleans up native listeners when the download fails", async () => {
    const native = new EventEmitter();
    await assert.rejects(downloadUpdateReady({ autoInstallOnAppQuit: true, async downloadUpdate() { throw new Error("Download failed"); } }, native), /Download failed/);
    assert.equal(native.listenerCount("error"), 0);
    assert.equal(native.listenerCount("update-downloaded"), 0);
  });

  it("times out a missing native completion event so retry remains possible", async () => {
    const native = new EventEmitter();
    await assert.rejects(downloadUpdateReady({ autoInstallOnAppQuit: true, async downloadUpdate() {} }, native, 10), /could not finish preparing/);
    assert.equal(native.listenerCount("error"), 0);
    assert.equal(native.listenerCount("update-downloaded"), 0);
  });

  it("keeps the download promise as readiness off macOS", async () => {
    for (const autoInstallOnAppQuit of [false, true]) {
      let downloaded = false;
      await downloadUpdateReady({ autoInstallOnAppQuit, async downloadUpdate() { downloaded = true; } }, null);
      assert.equal(downloaded, true);
      await assert.rejects(downloadUpdateReady({ autoInstallOnAppQuit, async downloadUpdate() { throw new Error("Download failed"); } }, null), /Download failed/);
    }
  });
});

it("keeps Windows installer architectures separate on every update feed", () => {
  for (const url of [STABLE_FEED, GITHUB_TAG_FEED, "https://example.test/alpha"]) { // 🟡 LAWOSS: feedy forku
    assert.deepEqual(electronUpdaterFeedConfig(url, "win32", "arm64"), { provider: "generic", url, useMultipleRangeRequest: false, channel: "latest-arm64" });
    assert.deepEqual(electronUpdaterFeedConfig(url, "win32", "x64"), { provider: "generic", url, useMultipleRangeRequest: false });
    assert.deepEqual(electronUpdaterFeedConfig(url, "darwin", "arm64"), { provider: "generic", url });
  }
});

/* A shipped app that can no longer self-update is the worst failure mode, so
   the feed fallback chain gets exercised directly: primary feed -> GitHub. */
describe("checkForUpdatesWithFeedFallback", () => {
  // No channel file in this userData dir -> the stable channel is used.
  const feedApp = {
    isPackaged: true,
    getVersion: () => "0.1.0",
    getPath: () => path.join(os.tmpdir(), "legalwork-updater-test-userdata"),
  };

  // `versions` maps a feed-URL prefix to the version that feed advertises
  // (default "9.9.9", i.e. an available update).
  function fakeUpdater({ failFeeds, versions = {} }) {
    return {
      feedUrls: [],
      downloadFeedUrls: [],
      setFeedURL({ url }) {
        this.feedUrls.push(url);
      },
      async checkForUpdates() {
        const current = this.feedUrls[this.feedUrls.length - 1];
        if (failFeeds.some((feed) => current.startsWith(feed))) {
          throw new Error(`feed unreachable: ${current}`);
        }
        const match = Object.entries(versions).find(([feed]) => current.startsWith(feed));
        return { updateInfo: { version: match ? match[1] : "9.9.9" } };
      },
      async downloadUpdate() {
        this.downloadFeedUrls.push(this.feedUrls[this.feedUrls.length - 1]);
      },
    };
  }

  /** @param {{ status?: number, releases?: object[] }} [options] */
  function githubReleaseFetch({ status = 200, releases } = {}) {
    const requests = [];
    const body = releases ?? [
      {
        tag_name: "v0.2.0",
        draft: false,
        prerelease: false,
        assets: [
          { name: "latest-mac.yml" },
          { name: "lawoss-mac-arm64-0.2.0.dmg" },
        ],
      },
    ];
    return {
      requests,
      fetch: async (url) => {
        requests.push(url);
        return {
          ok: status >= 200 && status < 300,
          status,
          text: async () => JSON.stringify(body),
        };
      },
    };
  }

  function githubReleaseFixture(tag, options = {}) {
    const version = tag.slice(1);
    return {
      tag_name: tag,
      draft: options.draft ?? false,
      prerelease: options.prerelease ?? false,
      assets: [
        { name: "latest-mac.yml" },
        { name: `lawoss-mac-arm64-${version}.dmg` },
      ],
    };
  }

  const stableFallbackOptions = (feed) => ({
    fetch: feed.fetch,
    platform: "darwin",
    arch: "arm64",
  });

  it("uses the tracked feed when it answers", async () => {
    const updater = fakeUpdater({ failFeeds: [] });
    let apiRequests = 0;
    const { channelState, result } = await checkForUpdatesWithFeedFallback(feedApp, updater, {
      fetch: async () => {
        apiRequests += 1;
        throw new Error("GitHub API must not run for a newer primary result");
      },
    });
    assert.equal(channelState.feedUrl, STABLE_FEED);
    assert.equal(channelState.feedFallback, false);
    assert.equal(result.updateInfo.version, "9.9.9");
    assert.deepEqual(updater.feedUrls, [STABLE_FEED]);
    assert.equal(apiRequests, 0);
    assert.equal(updater.downloadFeedUrls.length, 0);
  });

  it("ponechá vybraný tagový provider pre následné explicitné stiahnutie", async () => {
    const updater = fakeUpdater({ failFeeds: [STABLE_ORIGIN] });
    const feed = githubReleaseFetch();
    await checkForUpdatesWithFeedFallback(feedApp, updater, stableFallbackOptions(feed));
    assert.equal(updater.downloadFeedUrls.length, 0);
    await updater.downloadUpdate();
    assert.deepEqual(updater.downloadFeedUrls, [GITHUB_TAG_FEED]);
  });

  it("falls back to GitHub when the tracked feed errors", async () => {
    const updater = fakeUpdater({ failFeeds: [STABLE_ORIGIN] });
    const feed = githubReleaseFetch({
      releases: [
          {
            tag_name: "legalwork-orchestrator-v9.9.9",
            draft: false,
            prerelease: false,
            assets: [{ name: "legalwork-orchestrator-darwin-arm64" }],
          },
          {
            tag_name: "v0.2.0",
            draft: false,
            prerelease: false,
            assets: [
              { name: "latest-mac.yml" },
              { name: "lawoss-mac-arm64-0.2.0.dmg" },
            ],
          },
      ],
    });
    const { channelState, result } = await checkForUpdatesWithFeedFallback(
      feedApp,
      updater,
      stableFallbackOptions(feed),
    );
    assert.equal(channelState.feedFallback, true);
    assert.equal(channelState.feedUrl, GITHUB_TAG_FEED);
    assert.equal(result.updateInfo.version, "9.9.9");
    assert.equal(feed.requests.length, 1);
    // The GitHub feed must stay applied so the follow-up download uses it too.
    assert.equal(
      updater.feedUrls[updater.feedUrls.length - 1],
      GITHUB_TAG_FEED,
    );
  });

  it("throws only when both feeds fail, tagging the error against redundant retries", async () => {
    const updater = fakeUpdater({ failFeeds: [STABLE_ORIGIN, "https://github.com"] });
    const feed = githubReleaseFetch();
    const error = await checkForUpdatesWithFeedFallback(feedApp, updater, stableFallbackOptions(feed)).then(
      () => assert.fail("expected rejection"),
      (rejection) => rejection,
    );
    assert.match(String(error?.message), /feed unreachable: https:\/\/github\.com/);
    // The tag tells the IPC handlers' last-ditch recovery that GitHub was
    // already tried, so they don't repeat the identical request.
    assert.equal(error.githubFallbackAttempted, true);
    assert.equal(feed.requests.length, 1);
  });

  it("po chybe primáru a API skončí po jednom API pokuse bez druhého fallbacku", async () => {
    const updater = fakeUpdater({ failFeeds: [STABLE_ORIGIN] });
    const feed = githubReleaseFetch({ status: 503 });
    const error = await checkForUpdatesWithFeedFallback(feedApp, updater, stableFallbackOptions(feed)).then(
      () => assert.fail("expected rejection"),
      (rejection) => rejection,
    );
    assert.match(String(error?.message), /HTTP 503/);
    assert.equal(error.githubFallbackAttempted, true);
    assert.equal(feed.requests.length, 1);
    assert.deepEqual(updater.feedUrls, [STABLE_FEED]);
  });

  it("prerelease release nie je dostupný pre stable kanál", async () => {
    const updater = fakeUpdater({ failFeeds: [STABLE_ORIGIN] });
    const feed = githubReleaseFetch({
      releases: [githubReleaseFixture("v0.1.14", { prerelease: true })],
    });
    const error = await checkForUpdatesWithFeedFallback(feedApp, updater, stableFallbackOptions(feed)).then(
      () => assert.fail("expected rejection"),
      (rejection) => rejection,
    );
    assert.match(String(error?.message), /No suitable published/);
    assert.equal(error.githubFallbackAttempted, true);
    assert.equal(feed.requests.length, 1);
  });

  /* A tracked feed that answers with valid-but-stale data never errors, so the
     error fallback alone would pin the fleet on the current version. The
     freshness cross-check is what heals that. */
  it("cross-checks GitHub on 'no update' and prefers the newer version", async () => {
    const updater = fakeUpdater({
      failFeeds: [],
      versions: { [STABLE_ORIGIN]: "0.1.0" }, // stale: equals current
    });
    const feed = githubReleaseFetch();
    const { channelState, result } = await checkForUpdatesWithFeedFallback(
      feedApp,
      updater,
      stableFallbackOptions(feed),
    );
    assert.equal(result.updateInfo.version, "9.9.9");
    assert.equal(channelState.feedFallback, true);
    assert.equal(channelState.feedUrl, GITHUB_TAG_FEED);
    // GitHub must stay applied so the follow-up download resolves against it.
    assert.equal(
      updater.feedUrls[updater.feedUrls.length - 1],
      GITHUB_TAG_FEED,
    );
  });

  it("keeps the tracked feed's answer when GitHub agrees there is no update", async () => {
    const updater = fakeUpdater({
      failFeeds: [],
      versions: { [STABLE_ORIGIN]: "0.1.0", [GITHUB_TAG_FEED]: "0.1.0" },
    });
    const feed = githubReleaseFetch();
    const { channelState, result } = await checkForUpdatesWithFeedFallback(
      feedApp,
      updater,
      stableFallbackOptions(feed),
    );
    assert.equal(result.updateInfo.version, "0.1.0");
    assert.equal(channelState.feedFallback, false);
    // The tracked feed is re-applied after the cross-check.
    assert.equal(
      updater.feedUrls[updater.feedUrls.length - 1],
      STABLE_FEED,
    );
  });

  it("ignores a failing GitHub cross-check when the tracked feed answered", async () => {
    const updater = fakeUpdater({
      failFeeds: ["https://github.com"],
      versions: { [STABLE_ORIGIN]: "0.1.0" },
    });
    const feed = githubReleaseFetch({ status: 503 });
    const { channelState, result } = await checkForUpdatesWithFeedFallback(
      feedApp,
      updater,
      stableFallbackOptions(feed),
    );
    assert.equal(result.updateInfo.version, "0.1.0");
    assert.equal(channelState.feedFallback, false);
    assert.equal(
      updater.feedUrls[updater.feedUrls.length - 1],
      STABLE_FEED,
    );
  });

  it("neopakuje API, keď po cross-checku zlyhá obnovenie primárneho provideru", async () => {
    const updater = fakeUpdater({
      failFeeds: [],
      versions: { [STABLE_ORIGIN]: "0.1.0", [GITHUB_TAG_FEED]: "0.1.0" },
    });
    const setFeedURL = updater.setFeedURL.bind(updater);
    let primaryApplications = 0;
    updater.setFeedURL = ({ url }) => {
      if (url === STABLE_FEED && ++primaryApplications === 2) {
        throw new Error("primary restore failed");
      }
      setFeedURL({ url });
    };
    const feed = githubReleaseFetch();
    const { channelState, result } = await checkForUpdatesWithFeedFallback(
      feedApp,
      updater,
      stableFallbackOptions(feed),
    );
    assert.equal(result.updateInfo.version, "0.1.0");
    assert.equal(channelState.feedFallback, false);
    assert.equal(feed.requests.length, 1);
  });

  it("skips the check entirely for an unstamped 0.0.0 local build (LAWOSS)", async () => {
    const updater = fakeUpdater({ failFeeds: [] });
    const localApp = { ...feedApp, getVersion: () => "0.0.0" };
    let apiRequests = 0;
    const { result } = await checkForUpdatesWithFeedFallback(localApp, updater, {
      fetch: async () => {
        apiRequests += 1;
        throw new Error("unexpected API request");
      },
    });
    assert.equal(result, null);
    // Feed gets applied (so a later manual check works) but nothing is fetched.
    assert.deepEqual(updater.feedUrls, [STABLE_FEED]);
    assert.equal(apiRequests, 0);
  });

  it("alpha kanál nemení a nikdy preň nevolá stable releases API", {
    skip: process.platform !== "darwin" && process.platform !== "win32",
  }, async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "lawoss-updater-alpha-"));
    try {
      await writeFile(
        path.join(userData, "electron-updater-channel.v1.json"),
        JSON.stringify({ channel: "alpha" }),
      );
      const app = { ...feedApp, getPath: () => userData };
      const updater = fakeUpdater({
        failFeeds: [],
        versions: { [ELECTRON_UPDATER_FEEDS.alpha]: "0.1.0" },
      });
      let apiRequests = 0;
      const { channelState, result } = await checkForUpdatesWithFeedFallback(app, updater, {
        fetch: async () => {
          apiRequests += 1;
          throw new Error("unexpected stable API request");
        },
      });
      assert.equal(channelState.channel, "alpha");
      assert.equal(result.updateInfo.version, "0.1.0");
      assert.deepEqual(updater.feedUrls, [ELECTRON_UPDATER_FEEDS.alpha]);
      assert.equal(apiRequests, 0);
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });
});

// 🟡 LAWOSS: tester alfy si kanál neprepína; build alfy musí sám ostať na alfa
// feede, inak by mu stable feed ani GitHub fallback ďalší build neponúkli.
describe("build alfy ostáva na kanáli alfa", {
  skip: process.platform !== "darwin" && process.platform !== "win32",
}, () => {
  const alphaVersion = "0.2.2-alpha.7.gabc1234";

  for (const stored of [null, "stable", "garbage"]) {
    it(`bez voľby testera (súbor kanála: ${stored ?? "žiadny"}) kontroluje alfa feed`, async () => {
      const userData = await mkdtemp(path.join(os.tmpdir(), "lawoss-updater-alpha-build-"));
      try {
        if (stored) {
          await writeFile(path.join(userData, "electron-updater-channel.v1.json"), stored === "garbage" ? "{" : JSON.stringify({ channel: stored }));
        }
        const app = { isPackaged: true, getVersion: () => alphaVersion, getPath: () => userData };
        const feedUrls = [];
        const updater = {
          setFeedURL({ url }) { feedUrls.push(url); },
          async checkForUpdates() { return { updateInfo: { version: "0.2.2-alpha.8.gdef5678" } }; },
        };
        let apiRequests = 0;
        const { channelState, result } = await checkForUpdatesWithFeedFallback(app, updater, {
          fetch: async () => { apiRequests += 1; throw new Error("unexpected stable API request"); },
        });
        assert.equal(channelState.channel, "alpha");
        assert.equal(channelState.feedUrl, ELECTRON_UPDATER_FEEDS.alpha);
        assert.deepEqual(feedUrls, [ELECTRON_UPDATER_FEEDS.alpha]);
        assert.equal(updater.allowPrerelease, true);
        assert.equal(result.updateInfo.version, "0.2.2-alpha.8.gdef5678");
        assert.equal(apiRequests, 0);
      } finally {
        await rm(userData, { recursive: true, force: true });
      }
    });
  }

  it("IPC getChannel aj setChannel(\"stable\") vrátia alpha, renderer sa zosúladí", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "lawoss-updater-alpha-ipc-"));
    const handlers = new Map();
    try {
      registerUpdaterIpc({
        app: { isPackaged: true, getVersion: () => alphaVersion, getPath: () => userData },
        ipcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
        getMainWindow: () => null,
        loadElectronUpdater: async () => null,
        prepareUpdaterInstall: async () => {},
      });
      const initial = await handlers.get("legalwork:updater:getChannel")(null);
      assert.equal(initial.channel, "alpha");
      assert.equal(initial.feedUrl, ELECTRON_UPDATER_FEEDS.alpha);
      const afterStable = await handlers.get("legalwork:updater:setChannel")(null, "stable");
      assert.equal(afterStable.channel, "alpha");
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("stabilný build bez súboru kanála ostáva na stable", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "lawoss-updater-stable-build-"));
    const handlers = new Map();
    try {
      registerUpdaterIpc({
        app: { isPackaged: true, getVersion: () => "0.2.1", getPath: () => userData },
        ipcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
        getMainWindow: () => null,
        loadElectronUpdater: async () => null,
        prepareUpdaterInstall: async () => {},
      });
      const state = await handlers.get("legalwork:updater:getChannel")(null);
      assert.equal(state.channel, "stable");
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });
});

describe("registered updater download IPC", () => {
  /** @param {{ primaryFailures?: number }} [options] */
  async function createHarness({ primaryFailures: initialPrimaryFailures = 1 } = {}) {
    const root = await mkdtemp(path.join(os.tmpdir(), "lawoss-updater-ipc-"));
    const handlers = new Map();
    const ipcMain = {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
    };
    let currentFeed = null;
    let primaryFailures = initialPrimaryFailures;
    let githubResolutions = 0;
    let downloadAttempts = 0;
    const checkFeeds = [];
    const updater = {
      on() {},
      setFeedURL({ url }) {
        currentFeed = url;
      },
      async checkForUpdates() {
        checkFeeds.push(currentFeed);
        if (currentFeed === STABLE_FEED && primaryFailures > 0) {
          primaryFailures -= 1;
          throw new Error("primary unavailable");
        }
        return { updateInfo: { version: "0.2.0" } };
      },
      async downloadUpdate() {
        downloadAttempts += 1;
        throw new Error("fallback download failed");
      },
      quitAndInstall() {},
    };
    const app = {
      isPackaged: true,
      getVersion: () => "0.1.0",
      getPath: () => root,
    };
    registerUpdaterIpc({
      app,
      ipcMain,
      getMainWindow: () => null,
      loadElectronUpdater: async () => ({ autoUpdater: updater }),
      prepareUpdaterInstall: async () => {},
      resolveGitHubFeed: async () => {
        githubResolutions += 1;
        return { feedUrl: GITHUB_TAG_FEED };
      },
    });
    return {
      cleanup: () => rm(root, { recursive: true, force: true }),
      invoke: async (channel, ...args) => handlers.get(channel)(null, ...args),
      metrics: () => ({ checkFeeds, downloadAttempts, githubResolutions }),
    };
  }

  it("po fallback checku neopakuje API ani download, keď retained fallback download zlyhá", async () => {
    const harness = await createHarness();
    try {
      const checked = await harness.invoke("legalwork:updater:check");
      assert.equal(checked.available, true);
      assert.equal(checked.feedFallback, true);

      const downloaded = await harness.invoke("legalwork:updater:download");
      assert.deepEqual(downloaded, { ok: false, reason: "fallback download failed" });
      assert.deepEqual(harness.metrics(), {
        checkFeeds: [STABLE_FEED, GITHUB_TAG_FEED],
        downloadAttempts: 1,
        githubResolutions: 1,
      });
    } finally {
      await harness.cleanup();
    }
  });

  it("po implicitnom fallback checku v download IPC neopakuje API ani download", async () => {
    const harness = await createHarness();
    try {
      const downloaded = await harness.invoke("legalwork:updater:download");
      assert.deepEqual(downloaded, { ok: false, reason: "fallback download failed" });
      assert.deepEqual(harness.metrics(), {
        checkFeeds: [STABLE_FEED, GITHUB_TAG_FEED],
        downloadAttempts: 1,
        githubResolutions: 1,
      });
    } finally {
      await harness.cleanup();
    }
  });

  it("po zlyhaní downloadu z primárneho zdroja povolí jeden fallback pokus", async () => {
    const harness = await createHarness({ primaryFailures: 0 });
    try {
      const checked = await harness.invoke("legalwork:updater:check");
      assert.equal(checked.available, true);
      assert.equal(checked.feedFallback, false);

      const downloaded = await harness.invoke("legalwork:updater:download");
      assert.deepEqual(downloaded, { ok: false, reason: "fallback download failed" });
      assert.deepEqual(harness.metrics(), {
        checkFeeds: [STABLE_FEED, GITHUB_TAG_FEED],
        downloadAttempts: 2,
        githubResolutions: 1,
      });
    } finally {
      await harness.cleanup();
    }
  });

  it("setChannel vymaže uloženú verziu aj fallback source", async () => {
    const harness = await createHarness();
    try {
      const checked = await harness.invoke("legalwork:updater:check");
      assert.equal(checked.feedFallback, true);
      await harness.invoke("legalwork:updater:setChannel", "stable");

      const downloaded = await harness.invoke("legalwork:updater:download");
      assert.deepEqual(downloaded, { ok: false, reason: "fallback download failed" });
      assert.deepEqual(harness.metrics(), {
        checkFeeds: [STABLE_FEED, GITHUB_TAG_FEED, STABLE_FEED, GITHUB_TAG_FEED],
        downloadAttempts: 2,
        githubResolutions: 2,
      });
    } finally {
      await harness.cleanup();
    }
  });
});

describe("staleUpdaterStatePaths", () => {
  it("targets the ShipIt cache on macOS", { skip: process.platform !== "darwin" }, () => {
    assert.deepEqual(staleUpdaterStatePaths(fakeApp), [
      "/Users/test/Library/Caches/com.eigenweltlabs.legalwork.ShipIt",
    ]);
  });

  it("is a no-op off macOS", { skip: process.platform === "darwin" }, () => {
    assert.deepEqual(staleUpdaterStatePaths(fakeApp), []);
  });
});

describe("formatUpdaterErrorReason", () => {
  it("explains that a local build without app-update.yml cannot self-update", () => {
    const error = Object.assign(
      new Error("ENOENT: no such file or directory, open '/Applications/LawOSS.app/Contents/Resources/app-update.yml'"),
      { code: "ENOENT" },
    );

    assert.equal(
      formatUpdaterErrorReason(error),
      "This local LAWOSS build cannot update itself because it has no updater configuration. Install a versioned LAWOSS release instead.",
    );
  });

  it("keeps unrelated updater errors unchanged", () => {
    const error = new Error("network timeout");
    assert.equal(formatUpdaterErrorReason(error), "network timeout");
  });
});

// Upstream v0.2.15 testy prevzaté bez výberu releasu z GitHubu upstreamu (PATCHES.md).
it("serializes a channel switch behind a download and recovers after failed checks", async () => {
  const run = serializeUpdaterTasks();
  const events = [];
  /** @type {() => void} */
  let finish = () => assert.fail("download not started");
  const download = run(async () => { events.push("download"); await new Promise((resolve) => { finish = () => resolve(undefined); }); events.push("downloaded"); });
  const change = run(() => { events.push("channel changed"); });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["download"]);
  finish();
  await Promise.all([download, change]);
  await assert.rejects(run(() => { throw new Error("offline"); }));
  await run(() => events.push("new check"));
  assert.deepEqual(events, ["download", "downloaded", "channel changed", "new check"]);
});

it("alpha fallback never offers an ARM-only macOS installer to an Intel Mac", () => {
  assert.equal(alphaFeedUrl("darwin", "x64"), STABLE_FEED);
  assert.match(alphaFeedUrl("darwin", "arm64"), /^https:\/\/github\.com\/Omni-Legal-Products\/lawoss\/releases\/download\/alpha-macos-latest$/);
  assert.match(alphaFeedUrl("win32", "x64"), /alpha-windows-latest$/);
  assert.match(alphaFeedUrl("win32", "arm64"), /alpha-windows-latest$/);
});

it("invokes onBeforeQuitForUpdate on before-quit-for-update event and installAndRestart", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lw-updater-quit-"));
  try {
    const handlers = new Map();
    const updaterInstance = Object.assign(new EventEmitter(), {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      disableDifferentialDownload: false,
      feedUrl: null,
      setFeedURL(cfg) { this.feedUrl = cfg; },
      async checkForUpdates() { return { updateInfo: { version: "9.9.9" } }; },
      async downloadUpdate() { return undefined; },
      quitCalls: 0,
      quitAndInstall() { this.quitCalls += 1; },
    });
    let beforeQuitCount = 0;
    const testApp = {
      isPackaged: true,
      getVersion: () => "1.0.0",
      getPath: (key) => (key === "userData" ? dir : path.join(dir, key)),
    };
    const testIpc = {
      handle(name, fn) { handlers.set(name, fn); },
    };
    const { ensureAutoUpdater } = registerUpdaterIpc({
      app: testApp,
      ipcMain: testIpc,
      getMainWindow: () => null,
      loadElectronUpdater: async () => ({ autoUpdater: updaterInstance }),
      prepareUpdaterInstall: async () => {},
      onBeforeQuitForUpdate: () => { beforeQuitCount += 1; },
    });
    const loaded = await ensureAutoUpdater();
    assert.equal(loaded, updaterInstance);
    updaterInstance.emit("before-quit-for-update");
    assert.equal(beforeQuitCount, 1);

    const download = handlers.get("legalwork:updater:download");
    const installAndRestart = handlers.get("legalwork:updater:installAndRestart");
    assert.ok(download && installAndRestart);
    const dl = await download();
    assert.deepEqual(dl, { ok: true });
    const res = await installAndRestart();
    assert.deepEqual(res, { ok: true });
    assert.equal(beforeQuitCount, 2);
    assert.equal(updaterInstance.quitCalls, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
