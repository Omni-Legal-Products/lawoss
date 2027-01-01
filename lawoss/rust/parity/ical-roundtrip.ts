/**
 * WP 2.3 parity, iCal writer: lawoss_store::ical_write vs ical.js 2.2.1 as apps/server/src/calendar/ical.ts
 * uses it. Case A: serializeCalendar(fromString(fromString(text).toString())). Case B:
 * exportCalendar(items, "calendar"). Rust may defer; whenever it answers, Node must not have thrown
 * and the text must be identical.
 *   [PARITY_SEED=<n>] bun lawoss/rust/parity/ical-roundtrip.ts <ical-roundtrip binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { rnd, pick, reseed } from "./frontmatter-gen.ts";
if (process.env.PARITY_SEED) reseed(Number(process.env.PARITY_SEED));
const src = "../../../apps/server/src";
const { exportCalendar, serializeCalendar, itemCalendar } = await import(`${src}/calendar/ical.ts`);
const ICAL = (await import("../../../apps/server/node_modules/ical.js/dist/ical.js")).default;
const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: ical-roundtrip.ts <ical-roundtrip binary> [cases]");
const count = Number(countArg ?? 20000);
const n = (k: number) => Math.floor(rnd() * k);
const text = () => pick(["Jednání", "A\\, B\\; C\\\\ D\\nE\\x", "", "x:y;z,w", "žluťoučký kůň úpěl ďábelské ódy ".repeat(1 + n(5)), "\\N", "a\\", "🙂 emoji 🙂".repeat(n(12)), "tab\there", " lead", "trail "]);
const pval = () => pick(["1", "a,b", "\"quoted;x:y\"", "\"q\"", "x^ny^^z^'w", "Europe/Prague", "", "\"\"", "a\"b", "ž", "\"a,b\";", "v\\,w"]);
const params = () => Array.from({ length: n(3) }, () => `;${pick(["X-FOO", "x-bar", "CN", "LANGUAGE", "ALTREP", "X-A", "ROLE", "VALUE"])}=${pval()}`).join("");
const stamp = () => `${pick(["20270101", "20261231", "20270615", "2027", "19700101"])}${pick(["", "T000000", "T103000Z", "T235959", "T1030"])}`;
const days = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const rrule = () => {
  const parts = [`FREQ=${pick(["DAILY", "WEEKLY", "MONTHLY", "YEARLY", "HOURLY", "SECONDLY", "daily", "X"])}`];
  if (rnd() < 0.4) parts.push(`INTERVAL=${pick(["1", "2", "0", "-1", "x", "+3", "007"])}`);
  if (rnd() < 0.3) parts.push(`COUNT=${pick(["1", "10", "0", "1e3"])}`);
  if (rnd() < 0.3) parts.push(`UNTIL=${stamp()}`);
  if (rnd() < 0.4) parts.push(`BYDAY=${Array.from({ length: 1 + n(3) }, () => `${pick(["", "", "1", "-1", "+2", "53", "0", "x"])}${pick(days)}`).join(",")}`);
  if (rnd() < 0.3) parts.push(`BYMONTHDAY=${Array.from({ length: 1 + n(3) }, () => pick(["1", "31", "-1", "+5", "0", "32", "x", "1", " 2"])).join(",")}`);
  if (rnd() < 0.2) parts.push(`BYMONTH=${pick(["1", "12", "13", "2,2", "-1"])}`);
  if (rnd() < 0.15) parts.push(`WKST=${pick([...days, "XX", "mo"])}`);
  if (rnd() < 0.1) parts.push(pick(["BYSETPOS=1,-1", "BYYEARDAY=100", "BYWEEKNO=5", "BYHOUR=9", "X-Y=1", "RSCALE=GREGORIAN", "", "Q"]));
  return parts.join(";");
};
const prop = () => {
  const r = n(16);
  if (r === 0) return `SUMMARY${params()}:${text()}`;
  if (r === 1) return `DESCRIPTION${params()}:${text()}`;
  if (r === 2) return `DTSTART${pick(["", ";VALUE=DATE", ";TZID=Europe/Prague", ";TZID=Nowhere/X", ";TZID=\"Europe/Berlin\"", ";TZID=Custom", ";TZID=Custom", ";TZID=\"X;Y\""])}:${stamp()}`;
  if (r === 3) return `DTEND${pick(["", ";TZID=Custom", ";TZID=Other\\,x"])}:${stamp()}`;
  if (r === 4) return `RRULE:${rrule()}`;
  if (r === 5) return `EXDATE${pick(["", ";VALUE=DATE"])}:${Array.from({ length: 1 + n(3) }, stamp).join(",")}`;
  if (r === 6) return `RDATE${pick(["", ";VALUE=PERIOD", ";VALUE=DATE"])}:${pick([stamp(), `${stamp()}/PT1H`, `${stamp()}/${stamp()}`, `${stamp()},${stamp()}`])}`;
  if (r === 7) return `${pick(["SEQUENCE", "PRIORITY", "PERCENT-COMPLETE"])}:${pick(["0", "5", "-3", "+2", "007", "x", "1.5", "", " 4"])}`;
  if (r === 8) return `X-${pick(["FOO", "legalwork-kind", "A-B"])}${params()}:${text()}`;
  if (r === 9) return `CATEGORIES:${pick(["a,b", "a\\,b", "x", "a,,b", ""])}`;
  if (r === 10) return `STATUS:${pick(["CONFIRMED", "CANCELLED", "NEEDS-ACTION", "COMPLETED"])}`;
  if (r === 11) return `DUE${pick(["", ";VALUE=DATE"])}:${stamp()}`;
  if (r === 12) return `ATTENDEE${params()}:mailto:${pick(["a@b.cz", "x"])}`;
  if (r === 13) return `${pick(["X-BOOL;VALUE=BOOLEAN", "X-INT;VALUE=INTEGER", "X-OFF;VALUE=UTC-OFFSET", "X-T;VALUE=TIME", "X-TXT;VALUE=TEXT", "X-F;VALUE=FLOAT", "TZOFFSETFROM"])}:${pick(["TRUE", "false", "12", "+0100", "-0530", "103000", "a\\,b", "1.5", "+01:00"])}`;
  if (r === 14) return `COMPLETED:${stamp()}`;
  return pick(["URL:http://x/?a=1;b=2", "GEO:1.5;2.5", "CLASS:PUBLIC", "TRANSP:OPAQUE", "LOCATION;ALTREP=\"http://a:b\":Praha", `COMMENT:${"x".repeat(60 + n(40))}`, "X-EMPTY:", "ORGANIZER;CN=\"Říha, V.\":mailto:v@r.cz"]);
};
const zonesDefs: (() => string[])[] = [
  () => ["BEGIN:VTIMEZONE", "TZID:Custom", "END:VTIMEZONE"],
  () => ["BEGIN:VTIMEZONE", "TZID:Custom", "BEGIN:STANDARD", "DTSTART:19701025T030000", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "TZNAME:CET", "END:STANDARD",
    "BEGIN:DAYLIGHT", "DTSTART:19700329T020000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "TZNAME:CEST", "END:DAYLIGHT", "END:VTIMEZONE"],
  () => ["BEGIN:VTIMEZONE", `TZID:${pick(["Europe/Prague", "Custom", "Other\\,x", "X;Y"])}`, "X-LIC-LOCATION:Europe/Prague", "BEGIN:STANDARD", "DTSTART:19700101T000000", `TZOFFSETFROM:${pick(["+0100", "-0530", "+01"])}`, "TZOFFSETTO:+0100", "END:STANDARD", "END:VTIMEZONE"],
  () => ["BEGIN:VTIMEZONE", "X-NO-TZID:1", "END:VTIMEZONE"],
  () => ["BEGIN:VTIMEZONE", "TZID;VALUE=INTEGER:5", "END:VTIMEZONE"],
];
const comp = (kind: string, depth = 0): string[] => {
  const lines = [`BEGIN:${kind}`];
  if (rnd() < 0.95) lines.push(`UID${pick(["", "", "", ";VALUE=INTEGER", ";X=1"])}:${pick(["u1@x", "u2", "5"])}`);
  for (let k = n(8); k > 0; k--) lines.push(prop());
  if (depth === 0 && rnd() < 0.3) lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `TRIGGER${pick(["", ";VALUE=DATE-TIME", ";RELATED=END"])}:${pick(["-PT15M", "20270101T000000Z", "PT0S"])}`, `DESCRIPTION:${text()}`, "END:VALARM");
  if (depth === 0 && rnd() < 0.05) lines.push(...comp("X-SUB", 1));
  lines.push(`END:${kind}`);
  return lines;
};
const cal = () => {
  const lines = [pick(["BEGIN:VCALENDAR", "BEGIN:VCALENDAR", "begin:vcalendar"]), pick(["VERSION:2.0", "VERSION:2.0", "VERSION:2.0", "VERSION:1.0", "VERSION;VALUE=INTEGER:2.0"]), "PRODID:-//t//EN"];
  for (let k = rnd() < 0.2 ? 1 + n(2) : 0; k > 0; k--) lines.push(...pick(zonesDefs)());
  for (let k = 1 + n(3); k > 0; k--) lines.push(...comp(pick(["VEVENT", "VEVENT", "VTODO", "VTODO", "VJOURNAL", "VFREEBUSY", "VALARM"])));
  lines.push("END:VCALENDAR");
  let out = lines.join(pick(["\r\n", "\r\n", "\n"]));
  if (rnd() < 0.2) out = out.replace(/([ -~]{20})/g, (m) => rnd() < 0.2 ? `${m}\r\n ` : m); // pre-folded input
  if (rnd() < 0.05) out += pick(["\r\n", "  ", "\r\n\r\n"]);
  return out;
};
type Task = { id: string; title: string; description: string; due: string; updated: number; status: string };
const task = (): Task => ({
  id: pick(["t1", "c0a80101-0000-4000-8000-00000000000a", "ž"]), title: text(), description: pick([text(), "", "a\rb", "line\nbreak"]),
  due: pick(["2027-01-31", "2024-02-29", "2023-02-29", "9999-12-31", "2027-1-31", "2027-03-28T01:30:00Z", "2027-03-28T02:30:00+01:00", "2027-10-31T02:30:00.999+02:00",
    "2027-06-15T10:00", "2027-06-15T10:00:00", "2027-06-15T24:00:00Z", "0999-01-01", "20270115", "2027-06-15T10:00:00.5Z", "2027-06-15 10:00:00Z"]),
  updated: pick([1_798_761_600_000, 0, -1, 1_798_761_600_999, 253_402_300_800_000, 8_640_000_000_000_001, -62_198_755_200_000]),
  status: pick(["active", "completed"]),
});
type Item = { ical: string; status: string; kind: string; uid: string; start: string | null; timeZone: string; cutoff: string | null };
const instant = () => pick(["2027-01-31", "2027-03-28", "2027-10-31", "2026-12-31", "2027-03-28T02:30:00", "2027-10-31T02:30", "2027-06-15T10:00:00", "2027-06-15T10:00",
  "2027-06-15T10:00:00Z", "2027-06-15T10:00:00.123+02:00", "2027-06-15T23:59:59.999Z", "", "2027-02-30", "2027-06-15T10:00:00.5Z", "9999-12-31"]);
const item = (): Item => ({
  ical: cal(), status: pick(["active", "cancelled", "completed", "x"]), kind: pick(["deadline", "deadline", "event", "hearing"]),
  uid: pick(["u1@x", "new@x", "ž@x"]), start: rnd() < 0.15 ? null : instant(), timeZone: pick(["Europe/Prague", "Europe/Prague", "America/New_York", "Asia/Kolkata", "Nowhere/Zone", "UTC"]),
  cutoff: rnd() < 0.7 ? null : instant(),
});
const cases: { text?: string; items?: Item[]; task?: Task; native?: boolean }[] = [];
for (let i = 0; i < count; i++) {
  const native = rnd() < 0.5;
  if (rnd() < 0.15) { cases.push({ task: task(), native }); continue; }
  if (rnd() < 0.4) cases.push({ text: cal() });
  else cases.push({ items: Array.from({ length: n(4) }, item), native });
}
const expected = cases.map(c => {
  try {
    if (c.text !== undefined) {
      const root = ICAL.Component.fromString(ICAL.Component.fromString(c.text).toString());
      if (!root.getAllSubcomponents().length) return { skip: true };
      return { ok: serializeCalendar(root) };
    }
    if (c.task) {
      const t = c.task;
      const item = { id: t.id, uid: `task-${t.id}@legalwork`, projectId: "p", title: t.title, description: t.description, kind: "deadline", start: t.due, end: null,
        timeZone: "Europe/Berlin", status: t.status, verified: true, assigneeUserId: null, taskIds: [], attachmentPaths: [], sessionIds: [], reminders: [],
        provenance: { kind: "manual", source: "Task due date", reason: "" }, revision: 0, createdAt: "x", updatedAt: new Date(t.updated).toISOString(), deletedAt: null, ical: "" };
      item.ical = itemCalendar(item);
      return { ok: exportCalendar([item], c.native ? "native" : "calendar") };
    }
    return { ok: exportCalendar(c.items!.map((x, k) => ({ ...x, id: `i${k}`, deletedAt: null,
      provenance: x.cutoff === null ? { kind: "manual", source: "", reason: "" } : { kind: "calculated", calculation: { cutoff: x.cutoff } } })), c.native ? "native" : "calendar") };
  } catch { return { threw: true }; }
});
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify(c)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(`binary failed: ${run.stderr}`);
const got = run.stdout.toString().trim().split("\n").map(l => JSON.parse(l));
const misses = new Map<string, number>();
let answered = 0, wrong = 0, skipped = 0, tasks = 0, tasksAnswered = 0, tasksNode = 0, nativeTodos = 0, zoneExports = 0;
for (let i = 0; i < cases.length; i++) {
  const e = expected[i]!, g = got[i];
  if (cases[i]!.task) { tasks++; if ("ok" in e) tasksNode++; if (g !== "defer") tasksAnswered++;
    if (process.env.PARITY_TASK_MISSES && "ok" in e && g === "defer") { const t = cases[i]!.task!; misses.set(`${t.due}|${t.updated}|${JSON.stringify(t.description).slice(0, 12)}`, (misses.get(`${t.due}|${t.updated}|${JSON.stringify(t.description).slice(0, 12)}`) ?? 0) + 1); } }
  if (g === "defer") continue;
  if ("skip" in e) { skipped++; continue; }
  answered++;
  if (cases[i]!.items && typeof g === "string" && /BEGIN:VTIMEZONE\r\nTZID:(?!UTC\r)/.test(g)) zoneExports++;
  if (cases[i]!.native && typeof g === "string" && /BEGIN:VTODO\r\n(?:(?!END:VTODO)[\s\S])*\r\nDUE[:;]/.test(g)) nativeTodos++;
  if (!("ok" in e) || e.ok !== g) {
    if (wrong++ < 5) console.log(JSON.stringify({ case: cases[i], node: e, rust: g }, null, 1));
  }
}
console.log(JSON.stringify({ cases: cases.length, answered, skipped, wrong, tasks, tasksNode, tasksAnswered, nativeTodos, zoneExports }));
if (process.env.PARITY_TASK_MISSES) console.log([...misses].sort((a, b) => b[1] - a[1]).slice(0, 25));
if (wrong) process.exit(1);
