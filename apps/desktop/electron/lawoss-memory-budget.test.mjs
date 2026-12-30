import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { appendFeatures, isFeatureSwitch } from "./chromium-features.mjs";
import * as budget from "./lawoss-memory-budget.mjs";

const { applyRendererHeapLimit, DEFAULT_RENDERER_HEAP_MB, rendererHeapLimitMb } = budget;

function fakeApp(initial = "") {
  const switches = new Map(initial ? [["js-flags", initial]] : []);
  const appended = [];
  return {
    switches,
    appended,
    commandLine: {
      hasSwitch: (name) => switches.has(name),
      removeSwitch: (name) => switches.delete(name),
      getSwitchValue: (name) => switches.get(name) ?? "",
      appendSwitch: (name, value = "") => { appended.push([name, value]); switches.set(name, value); },
    },
  };
}

test("renderer dostane predvolený limit haldy V8", () => {
  const app = fakeApp();
  assert.equal(applyRendererHeapLimit(app, {}), DEFAULT_RENDERER_HEAP_MB);
  assert.equal(app.switches.get("js-flags"), `--max-old-space-size=${DEFAULT_RENDERER_HEAP_MB}`);
});

const gpu = "force-gpu-mem-available-mb";
const graphiteOn = "enable-skia-graphite";
const graphiteOff = "disable-skia-graphite";
const doubleBuffer = "double-buffer-compositing";
const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");

// Exercise the real pre-ready switch loop without starting Electron or importing the rest of main.
function launch(app, platform, extra = "", arch = "x64") {
  const begin = main.indexOf('startupMark("main-module-loaded");');
  const end = main.indexOf("configureRemoteDebugging(app);");
  assert.ok(begin >= 0 && end > begin && end < main.indexOf("app.whenReady()"));
  const env = { ELECTRON_EXTRA_LAUNCH_ARGS: extra };
  runInNewContext(main.slice(begin, end), {
    app, process: { env, platform, arch }, startupMark() {}, appendFeatures, isFeatureSwitch,
    ...budget, applyRendererHeapLimit: (target) => applyRendererHeapLimit(target, env),
  });
}

test("Intel and Rosetta keep Chromium's tile and renderer defaults", () => {
  const app = fakeApp();
  launch(app, "darwin");
  launch(app, "darwin");
  assert.deepEqual(app.appended, [["js-flags", "--max-old-space-size=512"]]);
});

test("only native Apple Silicon selects the tile budget, alternate renderer and double buffering once", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    const app = fakeApp();
    launch(app, platform, "", "arm64");
    launch(app, platform, "", "arm64");
    const expected = platform === "darwin" ? [[gpu, "488"], [graphiteOff, ""], [doubleBuffer, ""]] : [];
    assert.deepEqual(app.appended, [...expected, ["js-flags", "--max-old-space-size=512"]]);
  }
});

test("explicit double buffering is preserved once without overriding a CLI value", () => {
  for (const cli of [undefined, "", "cli"]) {
    const app = fakeApp();
    if (cli !== undefined) app.switches.set(doubleBuffer, cli);
    const extra = `--${doubleBuffer} --other=kept ${doubleBuffer}=env`;
    launch(app, "darwin", extra, "arm64");
    launch(app, "darwin", extra, "arm64");
    assert.equal(app.switches.get(doubleBuffer), cli ?? "env");
    assert.equal(app.appended.filter(([name]) => name === doubleBuffer).length, cli === undefined ? 1 : 0);
    assert.equal(app.switches.has(`${doubleBuffer}=env`), false);
    assert.equal(app.switches.has("other=kept"), true);
    assert.equal(app.switches.has(graphiteOff), true);
  }
});

test("explicit Graphite, backend and GPU modes suppress all three defaults", () => {
  for (const [name, value] of [[graphiteOn, ""], [graphiteOff, ""], ["skia-graphite-dawn-backend", "metal"],
    ["use-angle", "metal"], ["use-gl", "angle"], ["use-vulkan", "native"], ["disable-gpu", ""], ["disable-gpu-compositing", ""]]) {
    const cli = fakeApp();
    cli.switches.set(name, value);
    launch(cli, "darwin", "", "arm64");
    assert.deepEqual(cli.appended, [["js-flags", "--max-old-space-size=512"]]);
    for (const prefix of ["", "--"]) {
      const mode = `${prefix}${name}${value ? "=" + value : ""}`;
      const app = fakeApp();
      launch(app, "darwin", mode, "arm64");
      assert.deepEqual(app.appended, [[name, value], ["js-flags", "--max-old-space-size=512"]]);
      const custom = fakeApp();
      launch(custom, "darwin", `${mode} ${gpu}=640`, "arm64");
      assert.deepEqual(custom.appended, [[gpu, "640"], [name, value], ["js-flags", "--max-old-space-size=512"]]);
    }
  }
});

test("the last repeated backend argument wins unless the CLI chose it", () => {
  const extra = "--first=1 --use-angle=default --second=2 --use-angle=metal";
  for (const cli of [undefined, "gl"]) {
    const app = fakeApp();
    if (cli) app.switches.set("use-angle", cli);
    launch(app, "darwin", extra, "arm64");
    assert.equal(app.switches.get("use-angle"), cli ?? "metal");
    assert.deepEqual(app.appended.filter(([name]) => name === "use-angle"), cli ? [] : [["use-angle", "metal"]]);
    assert.deepEqual(app.appended.filter(([name]) => name.includes("=")), [["first=1", ""], ["second=2", ""]]);
    assert.equal(app.switches.has(graphiteOff), false);
    assert.equal(app.switches.has(gpu), false);
  }
});

test("the CLI Graphite choice wins over an opposing environment switch", () => {
  for (const [name, value, extra] of [[graphiteOn, "", graphiteOff], [graphiteOff, "", graphiteOn],
    ["enable-features", "First,SkiaGraphite:option/true", graphiteOff], ["disable-features", "SkiaGraphite", graphiteOn]]) {
    const app = fakeApp();
    app.switches.set(name, value);
    launch(app, "darwin", `--${extra}`, "arm64");
    assert.equal(app.switches.has(extra), false);
    assert.equal(app.switches.get(name), value);
    assert.equal(app.switches.has(doubleBuffer), false);
    assert.equal(app.switches.has(gpu), false);
  }
});

test("feature overrides keep their parameters and unrelated features still merge", () => {
  for (const flag of ["enable-features", "disable-features"]) {
    for (const feature of ["SkiaGraphite", "SkiaGraphite:max_pending_recordings/4", "SkiaGraphite<Study.Group:p/1"]) {
      const cli = fakeApp();
      cli.switches.set(flag, `First,${feature}`);
      launch(cli, "darwin", "", "arm64");
      assert.deepEqual(cli.appended, [["js-flags", "--max-old-space-size=512"]]);
      const app = fakeApp();
      app.switches.set(flag, "First");
      launch(app, "darwin", `--${flag}=${feature},Other,First`, "arm64");
      assert.equal(app.switches.get(flag), `First,${feature},Other`);
      assert.equal(app.switches.has(graphiteOff), false);
      assert.equal(app.switches.has(doubleBuffer), false);
      assert.equal(app.switches.has(gpu), false);
    }
  }
  const app = fakeApp();
  launch(app, "darwin", "--enable-features=SkiaGraphitePrecompilation,Other --disable-features=Third", "arm64");
  assert.equal(app.switches.get("enable-features"), "SkiaGraphitePrecompilation,Other");
  assert.equal(app.switches.get("disable-features"), "Third");
  assert.equal(app.switches.has(graphiteOff), true);
  assert.equal(app.switches.has(doubleBuffer), true);
  assert.equal(app.switches.get(gpu), "488");
});

test("an explicit Chromium switch wins over extra launch arguments, including empty or malformed values", () => {
  for (const value of ["768", "", "invalid"]) {
    for (const extra of ["", `--${gpu}=512`, `${gpu}=320`, gpu, `--${gpu}`]) {
      for (const arch of ["x64", "arm64"]) {
        const app = fakeApp();
        app.switches.set(gpu, value);
        launch(app, "darwin", extra, arch);
        assert.equal(app.switches.get(gpu), value);
        const defaults = arch === "arm64" ? [[graphiteOff, ""], [doubleBuffer, ""]] : [];
        assert.deepEqual(app.appended, [...defaults, ["js-flags", "--max-old-space-size=512"]]);
      }
    }
  }
});

test("macOS forwards one positive whole-number override with or without the switch prefix", () => {
  for (const [extra, expected] of [[`${gpu}=320`, "320"], [`--${gpu}=0256`, "0256"], [`${gpu}=128 --${gpu}=576`, "576"]]) {
    for (const arch of ["x64", "arm64"]) {
      const app = fakeApp();
      launch(app, "darwin", extra, arch);
      const defaults = arch === "arm64" ? [[graphiteOff, ""], [doubleBuffer, ""]] : [];
      assert.deepEqual(app.appended, [[gpu, expected], ...defaults, ["js-flags", "--max-old-space-size=512"]]);
    }
  }
});

test("invalid environment values only fall back to a budget with the automatic renderer", () => {
  for (const suffix of ["", "=", "=0", "=000", "=-1", "=0.5", "=1e3", "=0x100", "=not=a-number", "=17592186044416"]) {
    for (const prefix of ["", "--"]) {
      const arg = `${prefix}${gpu}${suffix}`;
      for (const [arch, mode, expected] of [["x64", "", undefined], ["arm64", "--disable-gpu", undefined], ["arm64", "", "488"]]) {
        const app = fakeApp();
        launch(app, "darwin", `${mode} ${arg}`, arch);
        assert.equal(app.switches.get(gpu), expected);
      }
    }
  }
});

test("unrelated launch flags and feature merging are unchanged, with no default on Windows or Linux", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    const app = fakeApp("--expose-gc");
    app.switches.set("enable-features", "First");
    launch(app, platform, `--enable-features=Second,First --${gpu}-suffix=1 --other=value ${gpu}=320`);
    assert.equal(app.switches.get("enable-features"), "First,Second");
    assert.equal(app.switches.get("js-flags"), "--expose-gc --max-old-space-size=512");
    assert.equal(app.switches.get(`${gpu}-suffix=1`), "");
    assert.equal(app.switches.get("other=value"), "");
    assert.equal(app.switches.get(gpu), platform === "darwin" ? "320" : undefined);
    assert.equal(app.switches.has(`${gpu}=320`), platform !== "darwin");
    if (platform !== "darwin") {
      const clean = fakeApp();
      launch(clean, platform);
      assert.deepEqual(clean.appended, [["js-flags", "--max-old-space-size=512"]]);
    }
  }
});

test("ostatné js-flags ostanú a explicitný limit má prednosť", () => {
  const other = fakeApp("--expose-gc");
  applyRendererHeapLimit(other, { LAWOSS_RENDERER_HEAP_MB: "768" });
  assert.equal(other.switches.get("js-flags"), "--expose-gc --max-old-space-size=768");
  const explicit = fakeApp("--max-old-space-size=2048");
  assert.equal(applyRendererHeapLimit(explicit, {}), null);
  assert.equal(explicit.switches.get("js-flags"), "--max-old-space-size=2048");
});

test("nastavenie z prostredia: 0 vypne, nezmysel a príliš malé číslo nie", () => {
  assert.equal(rendererHeapLimitMb({ LAWOSS_RENDERER_HEAP_MB: "0" }), 0);
  assert.equal(applyRendererHeapLimit(fakeApp(), { LAWOSS_RENDERER_HEAP_MB: "0" }), null);
  assert.equal(rendererHeapLimitMb({ LAWOSS_RENDERER_HEAP_MB: "abc" }), DEFAULT_RENDERER_HEAP_MB);
  assert.equal(rendererHeapLimitMb({ LAWOSS_RENDERER_HEAP_MB: "-5" }), DEFAULT_RENDERER_HEAP_MB);
  assert.equal(rendererHeapLimitMb({ LAWOSS_RENDERER_HEAP_MB: "64" }), 128);
});
