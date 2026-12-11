import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMORY_DIR, ensureBrain, applyRecordWrite, planWrite, newRecord } from "../src/index.ts";
import { buildMatterMemoryOverview, OVERVIEW_JSON_BUDGET, OVERVIEW_LIMITS } from "../src/overview.ts";

function spis(): string {
  const dir = mkdtempSync(join(tmpdir(), "okf-overview-"));
  mkdirSync(join(dir, MEMORY_DIR));
  writeFileSync(join(dir, "_STATUS.md"), ["---", "manual_updated: 2026-12-01", "---", "# Status", "", "> **Fáza:** príprava žaloby", "> **Ďalší krok:** plná moc", ""].join("\n"));
  writeFileSync(join(dir, "VSTUPY.md"), ["| ID | Přijato | Zdroj | Originál | Stav | Výsledné záznamy |", "|---|---|---|---|---|---|",
    "| IN-001 | 2026-12-02T10:00:00+01:00 | e-mail klienta | [zmluva.pdf](zmluva.pdf) | pending | |",
    "| IN-002 | 2026-12-03T10:00:00+01:00 | ruční vložení (LAWOSS) | faktura.pdf | processed | R-001 |", ""].join("\n"));
  ensureBrain(dir, "sk");
  return dir;
}

test("overview projects records, deadlines, history, status, BRAIN.md and pending inputs without writing", () => {
  const dir = spis();
  applyRecordWrite(dir, planWrite(undefined, newRecord({
    id: "R-001", type: "decision", jurisdiction: "sk", title: "Nepodávať námietku", description: "zdržanie",
    created: "2026-11-20", updated: "2026-12-05", deadlines: ["2026-12-20 vyjadrenie k žalobe"],
    truth: "Miestnu príslušnosť nenapádame.",
    timeline: [{ date: "2026-11-20", text: "rozhodnuté" }, { date: "2026-12-05", text: "potvrdené klientom" }],
  }), "test"), undefined);
  applyRecordWrite(dir, planWrite(undefined, newRecord({
    id: "T-001", type: "task", jurisdiction: "sk", title: "Hotová úloha", description: "úloha", created: "2026-11-20", updated: "2026-11-21",
    deadlines: ["2026-11-25"], state: "done", truth: "Hotovo.", timeline: [{ date: "2026-11-21", text: "splnené" }],
  }), "test"), undefined);
  const overview = buildMatterMemoryOverview(dir, {}, new Date("2026-12-11T10:00:00Z"));
  assert.equal(overview.version, 1);
  assert.equal(overview.language, "sk");
  assert.equal(overview.records.length, 2);
  const decision = overview.records.find((r) => r.id === "R-001");
  assert.ok(decision);
  assert.equal(decision.scope, "matter");
  assert.match(decision.file ?? "", /^memory\/R-001/);
  assert.deepEqual(decision.history.map((e) => e.date), ["2026-12-05", "2026-11-20"]);
  // Hotová úloha už nenesie lehotu; lehota bez dátumu prevezme text za dátumom.
  assert.deepEqual(overview.deadlines.map((d) => [d.date, d.label, d.recordId]), [["2026-12-20", "vyjadrenie k žalobe", "R-001"]]);
  assert.equal(overview.inputs.total, 1);
  assert.equal(overview.inputs.pending[0]?.id, "IN-001");
  assert.equal(overview.brain.present, true);
  assert.ok(overview.brain.steps.length >= 4);
  assert.equal(overview.status?.state, "stale");
  assert.match(overview.status?.text ?? "", /príprava žaloby/);
  assert.equal(overview.complete, true);
});

test("long truth and history are bounded and a missing memory folder is incomplete, not empty", () => {
  const dir = spis();
  applyRecordWrite(dir, planWrite(undefined, newRecord({
    id: "M-001", type: "matter", jurisdiction: "sk", title: "Spis", description: "vec", created: "2026-01-01", updated: "2026-01-20",
    truth: "x".repeat(5000), timeline: Array.from({ length: 20 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, "0")}`, text: `udalosť ${i}` })),
  }), "test"), undefined);
  const [record] = buildMatterMemoryOverview(dir).records;
  assert.ok(record);
  assert.equal(record.truth.length, OVERVIEW_LIMITS.truth);
  assert.equal(record.truthTruncated, true);
  assert.equal(record.history.length, OVERVIEW_LIMITS.history);
  assert.equal(record.historyTotal, 20);

  const empty = mkdtempSync(join(tmpdir(), "okf-overview-none-"));
  const none = buildMatterMemoryOverview(empty);
  assert.equal(none.brain.present, false);
  assert.equal(none.records.length, 0);
});

test("a large memory fits one host page: truth and history shrink first, then trailing records drop", () => {
  const dir = spis();
  for (let i = 1; i <= 80; i++) applyRecordWrite(dir, planWrite(undefined, newRecord({
    id: `D-${String(i).padStart(3, "0")}`, type: "decision", jurisdiction: "sk", title: `Rozhodnutie ${i}`, description: "d",
    created: "2026-01-01", updated: "2026-01-02", truth: "y".repeat(1500),
    timeline: Array.from({ length: 10 }, (_, d) => ({ date: `2026-01-${String(d + 1).padStart(2, "0")}`, text: "z".repeat(200) })),
  }), "test"), undefined);
  const overview = buildMatterMemoryOverview(dir);
  assert.ok(JSON.stringify(overview).length <= OVERVIEW_JSON_BUDGET);
  assert.equal(overview.truncated, true);
  assert.ok(overview.records.length > 20);
  assert.ok(overview.records.every((r) => r.history.length <= 3 && r.truth.length <= 280));
});
