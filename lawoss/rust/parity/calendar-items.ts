/**
 * WP 2.3 parity: lawoss_store::calendar::parse_item vs CalendarItemSchema.parse (zod 4.6.7).
 * Rust may defer (null) on anything; whenever it answers, the bytes must equal zod's output.
 *   bun lawoss/rust/parity/calendar-items.ts <calendar-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { rnd, pick } from "./frontmatter-gen.ts";
const { CalendarItemSchema } = await import("../../../packages/types/src/calendar.ts");
const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: calendar-items.ts <calendar-jsonl binary> [cases]");
const count = Number(countArg ?? 50000);
const uuid = () => pick(["3f2b6c1e-8d4a-4f7b-9c2e-1a2b3c4d5e6f", "00000000-0000-0000-0000-000000000000", "3F2B6C1E-8D4A-4F7B-AC2E-1A2B3C4D5E6F", "3f2b6c1e-8d4a-9f7b-9c2e-1a2b3c4d5e6f", "x"]);
const value = () => pick(["2027-01-31", "2028-02-29", "2027-02-29", "2027-01-31T09:30:00Z", "2027-01-31T09:30:00.123+01:00", "2027-01-31T09:30+01:00", "2027-01-31T09:30Z", "2027-01-31T09:30:00", "2027-01-31T24:00:00Z", "2027-1-31", null, 5]);
const iso = () => pick(["2027-01-01T08:00:00.000Z", "2027-01-01T08:00:00Z", "2027-01-01T08:00Z", "2027-01-01T08:00:00+01:00", "2027-13-01T08:00:00Z", ""]);
const str = (n: number) => pick(["", "a", "Lhůta 😀", "x".repeat(n), "x".repeat(n + 1), "\ud800"]);
const calc = () => ({ id: uuid(), skill: "czsk", version: "1", rule: "r", input: pick([{ b: 1, a: [2] }, {}, [], null, { ["__proto__"]: 1 }]), inputHash: "h", deadlineDay: pick(["2027-01-31", "2027-02-30"]), cutoff: "23:59", timeZone: "Europe/Prague", trace: pick([["t"], [], [1]]), sources: ["s"], codeHash: "c", createdAt: iso(), ...(rnd() < 0.2 ? { extra: 1 } : {}) });
const provenance = () => pick([{ kind: "manual" }, { kind: "manual", source: "s", reason: str(4000) }, { reason: "r", kind: "manual", source: 3 }, { kind: "imported", reason: "dropped" }, { kind: "imported", source: str(4000) }, { kind: "calculated", calculation: calc() }, { kind: "other" }, null]);
function item() {
  const it: Record<string, unknown> = {
    id: uuid(), uid: str(255), projectId: pick(["ws_a", ""]), kind: pick(["event", "deadline", "journal", "freebusy", "task"]),
    title: str(1000), description: str(20000), start: value(), end: value(), timeZone: pick(["Europe/Prague", 3]),
    status: pick(["active", "completed", "cancelled", "done"]), verified: pick([true, false, 0]), assigneeUserId: pick([null, "u1", 1]),
    taskIds: pick([[], ["t"], Array(101).fill("t"), [1]]), attachmentPaths: pick([undefined, [], ["a/b.pdf"], [".git/x"], ["a//b"], ["a:b"], ["ok/x.pdf"]]),
    sessionIds: pick([undefined, [], ["s"], [""], Array(51).fill("s")]), reminders: pick([[], [1440], [0, 525600], [525601], [1.5], [-0], Array(21).fill(1)]),
    provenance: provenance(), ical: pick(["", "BEGIN:VCALENDAR"]), revision: pick([0, 3, -1, 1.5, 2 ** 53]),
    createdAt: iso(), updatedAt: iso(), deletedAt: pick([null, iso()]), ...(rnd() < 0.2 ? { unknownKey: { a: 1 } } : {}),
  };
  if (it.attachmentPaths === undefined) delete it.attachmentPaths;
  if (it.sessionIds === undefined) delete it.sessionIds;
  if (rnd() < 0.05) delete it[pick(Object.keys(it))];
  // Shuffle stored key order: zod output must not depend on it.
  return Object.fromEntries(Object.entries(it).sort(() => rnd() - 0.5));
}
// Bias toward valid items so the accepting path gets real coverage.
const valid = (): Record<string, unknown> => ({ id: "3f2b6c1e-8d4a-4f7b-9c2e-1a2b3c4d5e6f", uid: "u", projectId: "ws_a", kind: "deadline", title: "T", description: "", start: "2027-01-31", end: null, timeZone: "Europe/Prague", status: "active", verified: false, assigneeUserId: null, taskIds: [], reminders: [1440], provenance: { kind: "manual" }, ical: "", revision: 0, createdAt: "2027-01-01T08:00:00.000Z", updatedAt: "2027-01-01T08:00:00.000Z", deletedAt: null });
const texts = Array.from({ length: count }, () => {
  if (rnd() < 0.5) { const v = valid(); const it = item(); for (const k of Object.keys(it).slice(0, Math.floor(rnd() * 4))) v[k] = it[k]; if (rnd() < 0.1) delete v[pick(Object.keys(v))]; return JSON.stringify(Object.fromEntries(Object.entries(v).sort(() => rnd() - 0.5))); }
  return rnd() < 0.02 ? pick(["{", "[]", "null"]) : JSON.stringify(item());
});
const run = spawnSync(binary, { input: texts.map(t => JSON.stringify(t)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const rust = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l) as string | null);
let wrong = 0, answered = 0, deferredValid = 0, zodValid = 0;
for (let i = 0; i < texts.length; i++) {
  let ts: string | null = null;
  try { const r = CalendarItemSchema.safeParse(JSON.parse(texts[i]!)); if (r.success) ts = JSON.stringify(r.data); } catch {}
  if (ts !== null) zodValid++;
  if (rust[i] === null) { if (ts !== null) deferredValid++; continue; }
  answered++;
  if (rust[i] !== ts && ++wrong <= 4) console.error("DIFF", texts[i]!.slice(0, 600), "\n zod= ", ts?.slice(0, 600), "\n rust=", rust[i]!.slice(0, 600));
}
console.log(`cases=${count} zodValid=${zodValid} rustAnswered=${answered} deferredButValid=${deferredValid} wrong=${wrong}`);
if (wrong) process.exit(1);
