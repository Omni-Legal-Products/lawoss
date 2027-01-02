import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

function loadPreload(file, bridgeName, platform = "darwin", argv) {
  const messages = [];
  const nativeFilePaths = new WeakMap();
  const ipc = Object.assign(new EventEmitter(), {
    send: (...args) => messages.push(args),
    invoke: async (...args) => { messages.push(args); return "ok"; },
  });
  const exposed = new Map();
  const classes = new Set();
  const documentElement = { dataset: {}, classList: {
    add: (name) => classes.add(name),
    toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name),
  } };
  const overlayEvents = new EventEmitter();
  const overlay = {
    visible: true,
    addEventListener: overlayEvents.on.bind(overlayEvents),
    emit: overlayEvents.emit.bind(overlayEvents),
  };
  // Sandboxed preloads can require electron but cannot import ESM or Node APIs.
  vm.runInNewContext(readFileSync(new URL(file, import.meta.url), "utf8"), {
    require: (name) => {
      assert.equal(name, "electron");
      return { ipcRenderer: ipc, webUtils: { getPathForFile: (selected) => nativeFilePaths.get(selected) ?? "" }, contextBridge: { exposeInMainWorld: (name, value) => {
        assert.equal(name, bridgeName);
        exposed.set(name, value);
      } } };
    },
    process: { platform, versions: { electron: "35.0.0" }, ...(argv ? { argv } : {}) },
    navigator: { windowControlsOverlay: overlay },
    window: { addEventListener() {}, dispatchEvent() {} },
    document: { documentElement, addEventListener() {} },
  }, { filename: file });
  return { bridge: exposed.get(bridgeName), ipc, messages, documentElement, classes, overlay, nativeFilePaths };
}

test("Windows fullscreen geometry releases the caption area and restores it on exit", () => {
  const { classes, overlay } = loadPreload("./preload.cjs", "__LEGALWORK_ELECTRON__", "win32");
  assert.equal(classes.has("legalwork-platform-windows"), true);
  assert.equal(classes.has("legalwork-window-controls-hidden"), false);
  overlay.visible = false;
  overlay.emit("geometrychange");
  assert.equal(classes.has("legalwork-window-controls-hidden"), true);
  overlay.visible = true;
  overlay.emit("geometrychange");
  assert.equal(classes.has("legalwork-window-controls-hidden"), false);
});

test("main preload runs with sandbox APIs and preserves native invocation and events", async () => {
  const { bridge, ipc, messages, documentElement, classes } = loadPreload("./preload.cjs", "__LEGALWORK_ELECTRON__");
  assert.equal(await bridge.invokeDesktop("workspaceList"), "ok");
  assert.deepEqual(messages[0], ["legalwork:desktop", "workspaceList"]);
  assert.equal(bridge.meta.platform, "darwin");
  assert.equal(await bridge.system.getArchitectureDownload(), "ok");
  assert.deepEqual(messages[1], ["legalwork:system:architecture-download"]);
  assert.equal(documentElement.dataset.legalworkShell, "electron");
  assert.equal(classes.has("legalwork-electron"), true);
  bridge.audio.sendDictationLevel(0.7);
  assert.deepEqual(messages.at(-1), ["legalwork:audio:dictation-level", 0.7]);
  bridge.audio.sendMeetingLevel("meeting-id", 0.4);
  assert.deepEqual(messages.at(-1), ["legalwork:audio:meeting-level", "meeting-id", 0.4]);
  let calls = 0;
  const unsubscribe = bridge.audio.onEvent(() => calls++);
  ipc.emit("legalwork:audio:event", {}, { kind: "transcript" });
  unsubscribe();
  ipc.emit("legalwork:audio:event", {}, { kind: "transcript" });
  assert.equal(calls, 1);
  assert.equal(await bridge.serverProcess.status(), "ok");
  assert.deepEqual(messages.at(-1), ["legalwork:server-process:status"]);
  const statuses = [];
  const stopWatching = bridge.serverProcess.onStatus((status) => statuses.push(status));
  ipc.emit("legalwork:server-process:status", {}, { stopped: true });
  stopWatching();
  ipc.emit("legalwork:server-process:status", {}, { stopped: false });
  assert.deepEqual(statuses, [{ stopped: true }]);
});

test("project copies exchange native picker paths for an opaque main-process capability", async () => {
  const { bridge, messages, nativeFilePaths } = loadPreload("./preload.cjs", "__LEGALWORK_ELECTRON__");
  const selected = {};
  nativeFilePaths.set(selected, "/selected/Agreement.txt");
  assert.equal(await bridge.files.copyIntoProject("workspace-1", [selected], "Documents"), "ok");
  assert.deepEqual(structuredClone(messages), [
    ["legalwork:files:authorize-copy", { workspaceId: "workspace-1", paths: ["/selected/Agreement.txt"], folder: "Documents" }],
    ["legalwork:desktop", "workspaceCopyFiles", { capability: "ok" }],
  ]);
  await assert.rejects(bridge.files.copyIntoProject("workspace-1", [{}], "Documents"), /Native files are required/);
  const forged = [{}];
  Object.defineProperty(forged, "map", { value: () => ["/unselected/Secrets.txt"] });
  await assert.rejects(bridge.files.copyIntoProject("workspace-1", forged, "Documents"), /Native files are required/);
  assert.equal(messages.length, 2);
});

test("menu and call preloads preserve their sandboxed IPC bridges", () => {
  const menu = loadPreload("./menu-overlay-preload.cjs", "__LEGALWORK_MENU_OVERLAY__");
  menu.bridge.ready();
  assert.deepEqual(menu.messages[0], ["legalwork:menu-overlay:ready"]);
  menu.ipc.emit("legalwork:menu-overlay:show", {}, { id: "request" });
  const requests = [];
  menu.bridge.onShow((value) => { requests.push(value); });
  assert.equal(requests[0].id, "request");
  const overlay = loadPreload("./audio/call-overlay-preload.cjs", "__LEGALWORK_CALL_OVERLAY__");
  overlay.bridge.ask("ask-1", "Question");
  assert.deepEqual(overlay.messages[0], ["legalwork:audio:overlay-ask", "ask-1", "Question"]);
  assert.equal(overlay.bridge.platform, "darwin");
});

test("main preload exposes the OS language list from the main process as read-only data (LAWOSS N-2)", () => {
  const { bridge } = loadPreload("./preload.cjs", "__LEGALWORK_ELECTRON__", "darwin", ["electron", "--type=renderer", "--lawoss-system-languages=en-US,sk-SK,bad;tag,<x>"]);
  assert.deepEqual([...bridge.systemLanguages], ["en-US", "sk-SK"]);
  assert.equal(Object.isFrozen(bridge.systemLanguages), true);
  assert.deepEqual([...loadPreload("./preload.cjs", "__LEGALWORK_ELECTRON__").bridge.systemLanguages], []);
});

test("dictation preload exposes only its own controls and status subscriptions", () => {
  const { bridge, ipc, messages } = loadPreload("./audio/dictation-hud-preload.cjs", "dictationHud");
  bridge.action("cancel");
  bridge.action("stopwatch-start", 2, "matter", "Review notes");
  bridge.pointer(true);
  assert.deepEqual(messages, [
    ["legalwork:dictation-hud:action", "cancel", undefined, undefined, undefined],
    ["legalwork:dictation-hud:action", "stopwatch-start", 2, "matter", "Review notes"],
    ["legalwork:dictation-hud:pointer", true],
  ]);
  const states = [];
  const levels = [];
  bridge.onState((state) => states.push(state));
  bridge.onLevel((level) => levels.push(level));
  ipc.emit("legalwork:dictation-hud:state", {}, { state: "listening" });
  ipc.emit("legalwork:dictation-hud:level", {}, 0.5);
  assert.equal(states[0].state, "listening");
  assert.equal(levels[0], 0.5);
  assert.equal(bridge.invokeDesktop, undefined);
});
