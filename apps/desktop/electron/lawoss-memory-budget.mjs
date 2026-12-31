// LAWOSS: rozpočet RAM 2 GB pre celú aplikáciu (issue #367).
//
// Renderer (okno appky, karta prehliadača, náhľad) má bez limitu haldy V8
// strop daný veľkosťou RAM počítača; únik alebo obrovský dokument ho nechá
// rásť, kým systém nezačne swapovať. S limitom renderer pri vyčerpaní
// skončí s `render-process-gone: oom` a okno sa znovu načíta, ostatné
// procesy (engine, rozpracované chaty) bežia ďalej.
//
// Hlavný proces Electronu (a v ňom vložený server) týmto prepínačom
// obmedziť nejde: `js-flags` platia pre hlavný proces len z príkazového
// riadka pri spustení. Na to je potrebné server vyčleniť do vlastného procesu.

export const DEFAULT_RENDERER_HEAP_MB = 512;
const MAC_GPU_TILE_MB = 488;
const GPU_TILE_SWITCH = "force-gpu-mem-available-mb";
const DOUBLE_BUFFER = "double-buffer-compositing";
const GRAPHITE_SWITCHES = ["enable-skia-graphite", "disable-skia-graphite"];
const RENDERER_SWITCHES = [
  "skia-graphite-dawn-backend", "use-angle", "use-gl", "use-vulkan", "disable-gpu", "disable-gpu-compositing",
];

const selectsGraphite = (value) => value.split(",").some((feature) => /^\*?SkiaGraphite(?:[<.:]|$)/.test(feature.trim()));

// Chromium gives disable-skia-graphite precedence over an explicit enable.
// Check both feature lists and direct switches before choosing the fallback.
function preferAlternateRenderer(commandLine, args) {
  const cliChoice = GRAPHITE_SWITCHES.some((name) => commandLine.hasSwitch(name)) ||
    ["enable-features", "disable-features"].some((name) => selectsGraphite(commandLine.getSwitchValue(name)));
  let selected = cliChoice || RENDERER_SWITCHES.some((name) => commandLine.hasSwitch(name));
  // Defer writes so hasSwitch sees only the CLI while the last extra value wins.
  const overrides = new Map();
  const rest = args.filter((arg) => {
    const cleaned = arg.replace(/^--/, "");
    const [name] = cleaned.split("=", 1);
    const value = cleaned.slice(name.length + 1);
    if (name === "enable-features" || name === "disable-features") {
      selected ||= selectsGraphite(value);
      return true;
    }
    const graphite = GRAPHITE_SWITCHES.includes(name);
    if (!graphite && !RENDERER_SWITCHES.includes(name) && name !== DOUBLE_BUFFER) return true;
    if (name !== DOUBLE_BUFFER) selected = true;
    if (!(graphite && cliChoice) && !commandLine.hasSwitch(name)) overrides.set(name, value);
    return false;
  });
  for (const [name, value] of overrides) commandLine.appendSwitch(name, value);
  if (!selected) {
    if (!commandLine.hasSwitch(GPU_TILE_SWITCH)) commandLine.appendSwitch(GPU_TILE_SWITCH, String(MAC_GPU_TILE_MB));
    commandLine.appendSwitch("disable-skia-graphite");
    if (!commandLine.hasSwitch(DOUBLE_BUFFER)) commandLine.appendSwitch(DOUBLE_BUFFER);
  }
  return rest;
}

/**
 * Respect explicit macOS tile budgets. Apply the tested compositor defaults
 * together only on native Apple Silicon with no renderer selection.
 *
 * @param {{ commandLine: { hasSwitch(name: string): boolean, getSwitchValue(name: string): string, appendSwitch(name: string, value?: string): void } }} app
 * @param {string[]} args
 * @param {string} platform
 * @param {string} arch
 */
export function applyMacGpuDefaults(app, args, platform, arch) {
  if (platform !== "darwin") return args;
  let value = "";
  const rest = args.filter((arg) => {
    const cleaned = arg.replace(/^--/, "");
    if (cleaned !== GPU_TILE_SWITCH && !cleaned.startsWith(`${GPU_TILE_SWITCH}=`)) return true;
    value = cleaned.slice(GPU_TILE_SWITCH.length + 1);
    return false;
  });
  if (!app.commandLine.hasSwitch(GPU_TILE_SWITCH)) {
    // Chromium can assign zero bytes to tiles for an invalid explicit switch.
    const bytes = Number(value) * 1024 * 1024;
    const valid = /^\d+$/.test(value) && bytes > 0 && Number.isSafeInteger(bytes);
    if (valid) app.commandLine.appendSwitch(GPU_TILE_SWITCH, value);
  }
  return arch === "arm64" ? preferAlternateRenderer(app.commandLine, rest) : rest;
}

/** Limit haldy rendererov v MB; `LAWOSS_RENDERER_HEAP_MB=0` ho vypne. */
export function rendererHeapLimitMb(env = process.env) {
  const raw = String(env.LAWOSS_RENDERER_HEAP_MB ?? "").trim();
  if (!raw) return DEFAULT_RENDERER_HEAP_MB;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) return DEFAULT_RENDERER_HEAP_MB;
  // Pod 128 MB by appka nenaštartovala; taký údaj je preklep.
  return value === 0 ? 0 : Math.max(128, value);
}

/**
 * Pridá `--max-old-space-size` k `js-flags` rendererov. Explicitný limit
 * (napr. z ELECTRON_EXTRA_LAUNCH_ARGS) má prednosť. Volať pred `app.whenReady()`.
 *
 * @param {{ commandLine: { getSwitchValue(name: string): string, appendSwitch(name: string, value?: string): void } }} app
 * @returns {number | null} použitý limit alebo null
 */
export function applyRendererHeapLimit(app, env = process.env) {
  const limit = rendererHeapLimitMb(env);
  if (limit === 0) return null;
  const existing = String(app.commandLine.getSwitchValue("js-flags") ?? "").trim();
  if (/--max-old-space-size(?:=|\s|$)/.test(existing)) return null;
  app.commandLine.appendSwitch("js-flags", [existing, `--max-old-space-size=${limit}`].filter(Boolean).join(" "));
  return limit;
}
