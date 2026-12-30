// LAWOSS: rozpočet RAM 2 GB (issue #367) – meranie fyzickej pamäte celého
// stromu procesov aplikácie. Čisté funkcie sú tu, aby sa dali testovať bez appky.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Compile outside the bundle, from an MSVC developer prompt targeting the native host. */
export function buildWindowsSampler(root) {
  const file = join(root, "footprint.exe");
  execFileSync("cl.exe", [
    "/nologo", "/O2", "/W4", "/WX", "/std:c11", "/Fe:footprint.exe",
    join(import.meta.dirname, "footprint-win32.c"), "ntdll.lib", "user32.lib", "shell32.lib",
  ], { cwd: root, timeout: 60_000, windowsHide: true, stdio: "inherit" });
  return file;
}

/** `ps -Ao pid=,ppid=,command=` → záznamy procesov (macOS, Linux). */
export function parseProcessTable(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] });
  }
  return rows;
}

/** Koreň, jeho potomkovia a procesy, ktorých príkaz obsahuje niektorú značku (aj osirelé). */
export function selectTree(rows, rootPid, markers = []) {
  const selected = new Set(rows.some((row) => row.pid === rootPid) ? [rootPid] : []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (selected.has(row.pid)) continue;
      if (selected.has(row.ppid) || markers.some((marker) => marker && row.command.includes(marker))) {
        selected.add(row.pid);
        changed = true;
      }
    }
  }
  return rows.filter((row) => selected.has(row.pid));
}

/** Hodnota stĺpca MEM z macOS `top` (napr. "512K", "1.2M", "2G", "80M+") → MiB. */
export function parseTopMemory(value) {
  const match = String(value).trim().match(/^([\d.]+)([BKMG])?[+-]?$/);
  if (!match) return 0;
  const factor = { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[match[2] ?? "B"];
  return Number(match[1]) * factor;
}

/** macOS `top -l 1 -stats pid,mem` → mapa pid → MiB (physical footprint). */
export function parseTopOutput(text) {
  const result = new Map();
  let header = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\s*PID\s+MEM/.test(line)) { header = true; continue; }
    if (!header) continue;
    const [pid, mem] = line.trim().split(/\s+/);
    if (/^\d+$/.test(pid ?? "")) result.set(Number(pid), parseTopMemory(mem));
  }
  return result;
}

/** Linux `/proc/<pid>/smaps_rollup` → Pss v MiB (zdieľaná pamäť rozpočítaná). */
export function parseSmapsRollup(text) {
  const match = String(text).match(/^Pss:\s+(\d+)\s+kB/m);
  return match ? Number(match[1]) / 1024 : 0;
}

/** Druh procesu pre prehľad (nie pre limit). */
export function processKind(command) {
  const c = command.toLowerCase();
  if (c.includes("lawoss-server")) return "rust";
  if (c.includes("layout-worker.cjs")) return "layout";
  if (/\b(?:ocr|native)-worker\.cjs/.test(c) || c.includes("llama-server")) return "ocr";
  if (c.includes("lawoss-engine-watchdog")) return "watchdog";
  if (c.includes("--type=gpu")) return "gpu";
  if (c.includes("--type=renderer")) return "renderer";
  if (c.includes("--type=utility")) return "utility";
  if (/sidecars[\\/]opencode/.test(c) || /\bopencode(-[a-z0-9_-]+)?(\.exe)?\s+serve\b/.test(c)) return "engine";
  if (/\bnpm(-cli)?\b/.test(c)) return "npm";
  if (c.includes("run.mjs") || c.includes(".cache/lawoss/")) return "mcp";
  if (/(^|[\\/])node(\.exe)?\s/.test(c)) return "node";
  return "main";
}

/** Fyzická pamäť vybraných procesov v MiB podľa platformy. */
export function measureFootprints(pids, platform = process.platform) {
  if (pids.length === 0) return new Map();
  if (platform === "darwin") {
    const args = ["-l", "1", "-stats", "pid,mem"];
    for (const pid of pids) args.push("-pid", String(pid));
    return parseTopOutput(execFileSync("top", args, { encoding: "utf8", timeout: 20_000 }));
  }
  if (platform === "linux") {
    const result = new Map();
    for (const pid of pids) {
      try { result.set(pid, parseSmapsRollup(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))); }
      catch { /* Process exited. */ }
    }
    return result;
  }
  throw new Error(`Memory budget measurement is not implemented for ${platform}`);
}

export function parseFootprints(text) {
  const rows = [], footprints = new Map();
  for (const line of text.trimEnd().split(/\r?\n/)) {
    const [pid, ppid, bytes, command] = line.split("\t");
    if (!command || !/^\d+$/.test(pid) || !/^\d+$/.test(ppid) || !/^\d+$/.test(bytes) || footprints.has(Number(pid))) {
      throw new Error("Invalid footprint data");
    }
    rows.push({ pid: Number(pid), ppid: Number(ppid), command });
    footprints.set(Number(pid), Number(bytes) / 1048576);
  }
  return { rows, footprints };
}

export function treeSample(rows, footprints, rootPid, phase, t, unlisted = 0) {
  let totalMb = 0, missing = unlisted;
  const byKind = {};
  for (const row of rows) {
    const mb = footprints.get(row.pid);
    if (!Number.isFinite(mb) || mb <= 0) { missing++; continue; }
    const kind = row.pid === rootPid ? "main" : processKind(row.command);
    byKind[kind] = (byKind[kind] ?? 0) + mb;
    totalMb += mb;
  }
  for (const kind of Object.keys(byKind)) byKind[kind] = Math.round(byKind[kind]);
  return { t, phase, processes: rows.length + unlisted, byKind, totalMb, missing,
    ...(unlisted ? { unlisted } : {}), rootPresent: rows.some(row => row.pid === rootPid) };
}

function complete(sample) {
  return sample.rootPresent === true && sample.missing === 0 && Number.isInteger(sample.processes) && sample.processes > 0
    && Number.isFinite(sample.totalMb) && sample.totalMb > 0 && Number.isFinite(sample.t);
}

// A worker can exit between the job query and the system snapshot. Record
// every lower bound, but never let one certify a peak or hide either endpoint.
export function windowsCoverage(samples) {
  if (!samples.length || !complete(samples[0]) || !complete(samples.at(-1))) return false;
  let partial = 0, partialPeak = 0, completePeak = 0;
  for (const sample of samples) {
    if (complete(sample)) completePeak = Math.max(completePeak, sample.totalMb);
    else {
      if (sample.rootPresent !== true || !Number.isInteger(sample.missing) || sample.missing <= 0 ||
          sample.missing >= sample.processes || !Number.isFinite(sample.t) || !(sample.totalMb > 0)) return false;
      partial++;
      partialPeak = Math.max(partialPeak, sample.totalMb);
    }
  }
  return partial * 100 <= samples.length && partialPeak < completePeak;
}

export function summarize(samples, budgetMb, requiredPhases = []) {
  const valid = samples.filter(complete);
  const totals = valid.map(sample => sample.totalMb).sort((a, b) => a - b);
  const pick = q => totals.length ? Math.round(totals[Math.floor(q * totals.length)]) : null;
  // Even an incomplete reading is a lower bound. Never drop a known overrun.
  const peak = samples.reduce((best, sample) => Number.isFinite(sample.totalMb) && sample.totalMb > (best?.totalMb ?? 0) ? sample : best, null);
  const phaseCounts = {};
  let maxGapSeconds = 0;
  for (const [index, sample] of valid.entries()) {
    phaseCounts[sample.phase] = (phaseCounts[sample.phase] ?? 0) + 1;
    if (index) maxGapSeconds = Math.max(maxGapSeconds, sample.t - valid[index - 1].t);
  }
  const missingPhases = requiredPhases.filter(phase => !phaseCounts[phase]);
  return {
    budgetMb,
    samples: valid.length,
    incompleteSamples: samples.length - valid.length,
    phaseCounts, missingPhases, maxGapSeconds: Number(maxGapSeconds.toFixed(3)),
    peakMb: peak ? Math.ceil(peak.totalMb) : null,
    peakBytes: peak ? Math.ceil(peak.totalMb * 1024 * 1024) : null,
    peakAtSeconds: peak?.t ?? null,
    peakPhase: peak?.phase ?? null,
    peakByKind: peak?.byKind ?? {},
    medianMb: pick(0.5),
    p95Mb: pick(0.95),
    maxProcesses: valid.reduce((max, sample) => Math.max(max, sample.processes), 0),
    withinBudget: Number.isFinite(budgetMb) && budgetMb > 0 && valid.length > 0 && missingPhases.length === 0
      && peak.totalMb <= budgetMb,
  };
}

/** Require one unambiguous registration for every fixture before exercising the scenario. */
export function planClientVisits(workspaces, paths, clients, open) {
  const wanted = new Set(paths);
  if (!Number.isSafeInteger(clients) || !Number.isSafeInteger(open) || open < 1 || open > clients ||
      paths.length !== clients || wanted.size !== clients) throw new Error("Invalid client scenario");
  const matches = workspaces.filter(({ path }) => wanted.has(path));
  const ids = matches.map(({ id }) => id);
  const selectedIds = new Set(ids);
  if (matches.length !== clients || new Set(matches.map(({ path }) => path)).size !== clients ||
      selectedIds.size !== clients || ids.some((id) => typeof id !== "string" || !id.trim()) ||
      workspaces.some(({ path, id }) => !wanted.has(path) && selectedIds.has(id))) {
    throw new Error("Missing or ambiguous synthetic registration");
  }
  return [...ids.slice(0, open), ids[0]];
}


/** A failed shutdown cannot certify that the complete scenario stayed within budget. */
export function cleanExit(shutdown, orphans) {
  return shutdown.rootExited && shutdown.exitCode === 0 && shutdown.signal === null
    && !shutdown.forcedCleanupLogged && orphans === 0;
}
