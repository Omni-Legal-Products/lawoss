import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { installUpvsGuard, isUpvsUrl, removeUpvsCookies, UPVS_URL_PATTERNS } from "./lawoss-upvs-guard.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function fakeSession(cookieList = []) {
  const state = { filter: undefined, listener: undefined, removed: [] };
  return {
    state,
    webRequest: { onBeforeSendHeaders(filter, listener) {
      if (listener === null) { state.filter = state.listener = undefined; return; }
      state.filter = filter; state.listener = listener;
    } },
    cookies: {
      get: async () => cookieList,
      remove: async (url, name) => { state.removed.push([url, name]); },
    },
  };
}

const run = (session, url, resourceType = "mainFrame") => new Promise(resolve => session.state.listener({ url, resourceType }, resolve));

test("recognizes slovensko.sk and ÚPVS hosts only", () => {
  for (const url of ["https://www.slovensko.sk/sk/prihlasenie", "https://slovensko.sk/", "https://nove.slovensko.sk/schranka",
    "https://SCHRANKA.Slovensko.SK./x", "wss://ws.slovensko.sk/", "https://portal.upvsfixnew.gov.sk/", "https://iam.upvs.gov.sk/"]) {
    assert.equal(isUpvsUrl(url), true, url);
  }
  for (const url of ["https://slovensko.digital/", "https://ekosystem.slovensko.digital/", "https://notslovensko.sk/",
    "https://slovensko.sk.example.com/", "file:///slovensko.sk", "not a url", undefined, "https://lawoss.app/?r=slovensko.sk"]) {
    assert.equal(isUpvsUrl(url), false, String(url));
  }
});

test("cancels ÚPVS requests before sending and notifies once per quiet period for pages", async () => {
  const session = fakeSession();
  let clock = 0;
  const notices = [];
  installUpvsGuard(session, { notify: url => notices.push(url), now: () => clock, quietMs: 1000 });
  assert.deepEqual(session.state.filter, { urls: UPVS_URL_PATTERNS });
  assert.deepEqual(await run(session, "https://www.slovensko.sk/sk/schranka"), { cancel: true });
  assert.deepEqual(await run(session, "https://www.slovensko.sk/api/x", "xhr"), { cancel: true });
  assert.deepEqual(await run(session, "https://www.slovensko.sk/other"), { cancel: true });
  assert.deepEqual(notices, ["https://www.slovensko.sk/sk/schranka"]);
  clock = 1500;
  await run(session, "https://nove.slovensko.sk/");
  assert.deepEqual(notices, ["https://www.slovensko.sk/sk/schranka", "https://nove.slovensko.sk/"]);
  // A pattern false positive must pass unchanged.
  assert.deepEqual(await run(session, "https://slovensko.digital/"), {});
});

test("a failing notice never lets the request through", async () => {
  const session = fakeSession();
  installUpvsGuard(session, { notify: () => { throw new Error("no notifications"); }, logger: { warn() {} } });
  assert.deepEqual(await run(session, "https://www.slovensko.sk/"), { cancel: true });
});

test("refuses to start without webRequest", () => {
  assert.throws(() => installUpvsGuard({}), /webRequest/);
});

test("removes stored ÚPVS cookies and keeps others", async () => {
  const session = fakeSession([
    { domain: ".slovensko.sk", path: "/", name: "SESSION", secure: true },
    { domain: "schranka.slovensko.sk", path: "/app", name: "a", secure: false },
    { domain: ".lawoss.app", path: "/", name: "keep", secure: true },
  ]);
  assert.equal(await removeUpvsCookies(session), 2);
  assert.deepEqual(session.state.removed, [["https://slovensko.sk/", "SESSION"], ["http://schranka.slovensko.sk/app", "a"]]);
});

// Electron keeps one listener per webRequest event and session: another onBeforeSendHeaders on the
// shared browser partition would silently replace this guard.
test("no other desktop module registers onBeforeSendHeaders", () => {
  const offenders = [];
  const walk = directory => {
    for (const name of readdirSync(directory)) {
      if (name === "node_modules" || name === "runtime") continue;
      const file = path.join(directory, name);
      if (statSync(file).isDirectory()) { walk(file); continue; }
      if (!/\.(mjs|cjs|js|ts)$/.test(name) || name.startsWith("lawoss-upvs-guard")) continue;
      if (readFileSync(file, "utf8").includes("onBeforeSendHeaders")) offenders.push(path.relative(here, file));
    }
  };
  walk(here);
  assert.deepEqual(offenders, []);
});

test("main process installs the guard on the shared browser partition", () => {
  const main = readFileSync(path.join(here, "main.mjs"), "utf8");
  assert.match(main, /installUpvsGuard\(session\.fromPartition\(BROWSER_SESSION_PARTITION\)/);
  assert.match(readFileSync(path.join(here, "browser-panel.mjs"), "utf8"), /^export const BROWSER_SESSION_PARTITION = "persist:legalwork-browser";$/m);
});
