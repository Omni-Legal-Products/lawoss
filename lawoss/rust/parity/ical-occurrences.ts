/**
 * WP 2.3 parity, iCal expansion stage 1: lawoss_store::ical::item_occurrences vs the real
 * `occurrences` of apps/server/src/calendar/ical.ts (ical.js). Rust may defer; whenever it
 * answers, the JSON must be identical and TypeScript must not have thrown.
 *   TZ=<any> bun lawoss/rust/parity/ical-occurrences.ts <ical-occurrences binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { rnd, pick } from "./frontmatter-gen.ts";
const src = "../../../apps/server/src";
const { occurrences, itemCalendar } = await import(`${src}/calendar/ical.ts`);
const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: ical-occurrences.ts <ical-occurrences binary> [cases]");
const count = Number(countArg ?? 20000);
const zones = ["Europe/Prague", "Europe/Berlin", "America/New_York", "Asia/Kolkata", "Australia/Lord_Howe", "UTC", "europe/prague", "Nowhere/Zone"];
const day = () => pick(["2027-01-01", "2027-01-15", "2027-01-31", "2027-02-01", "2026-12-31", "2027-03-28", "2027-10-31", "2026-12-30"]);
const stamp = () => `${day().replaceAll("-", "")}T${pick(["000000", "013000", "023000", "103000", "230000", "235959"])}`;
const dateProp = (name: string) => pick([
  `${name};VALUE=DATE:${day().replaceAll("-", "")}`, `${name}:${stamp()}Z`, `${name}:${stamp()}`, `${name};TZID=${pick(zones)}:${stamp()}`,
  `${name};TZID=Europe/Prague:${stamp()}Z`, `${name}:${day().replaceAll("-", "")}`, `${name};VALUE=PERIOD:x`, `${name};X-FOO=1:${stamp()}Z`, `${name};TZID="Europe/Prague":${stamp()}`,
]);
const summary = () => pick([[], ["SUMMARY:Jednání"], ["SUMMARY:A\\, B\\; C\\\\ D\\nE\\x"], ["SUMMARY:"]]);
function component(kind: string, uid: string) {
  const lines = [`BEGIN:${kind}`, `UID:${uid}`, ...summary()];
  if (rnd() < 0.85) lines.push(dateProp("DTSTART"));
  const r = rnd();
  if (r < 0.4) lines.push(dateProp(kind === "VTODO" ? "DUE" : "DTEND"));
  else if (r < 0.6) lines.push(`DURATION:${pick(["P1D", "PT1H30M", "P1W", "PT45M", "P2DT3H", "PT1H", "-PT1H", "P1DT", "PT"])}`);
  if (kind === "VTODO" && rnd() < 0.5) lines.push(dateProp("DUE"));
  if (rnd() < 0.1) lines.push("STATUS:CANCELLED");
  if (rnd() < 0.05) lines.push("RRULE:FREQ=DAILY;COUNT=3");
  if (rnd() < 0.05) lines.push(`RECURRENCE-ID:${stamp()}Z`);
  if (rnd() < 0.1) lines.push("BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "END:VALARM");
  lines.push(`END:${kind}`);
  return lines;
}
function handIcal(uid: string) {
  const lines = ["BEGIN:VCALENDAR", pick(["VERSION:2.0", "VERSION:2.0", "VERSION:1.0"]), "PRODID:-//t//EN"];
  if (rnd() < 0.05) lines.push("BEGIN:VTIMEZONE", "TZID:Custom", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0100", "END:STANDARD", "END:VTIMEZONE");
  for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) lines.push(...component(pick(["VEVENT", "VEVENT", "VTODO", "VJOURNAL"]), rnd() < 0.8 ? uid : "other@x"));
  lines.push("END:VCALENDAR");
  let text = lines.join(pick(["\r\n", "\n"])) + "\r\n";
  if (rnd() < 0.1) text = text.replace(/SUMMARY:(.{3})/, "SUMMARY:$1\r\n ");
  return text;
}
function item() {
  const uid = "u1@test", timeZone = pick(zones), kind = pick(["event", "deadline"]);
  const start = pick([day(), `${day()}T09:30:00`, `${day()}T02:30:00`, `${day()}T10:00:00+01:00`]);
  const base: any = { id: "3f2b6c1e-8d4a-4f7b-9c2e-1a2b3c4d5e6f", uid, projectId: "ws_a", kind, title: "Fallback", description: "", start, end: null, timeZone,
    status: pick(["active", "active", "completed", "cancelled"]), verified: false, assigneeUserId: pick([null, "u1"]), taskIds: [], attachmentPaths: [], sessionIds: [],
    reminders: [], provenance: { kind: "manual", source: "", reason: "" }, revision: 1, createdAt: "2027-01-01T08:00:00.000Z", updatedAt: "2027-01-01T08:00:00.000Z",
    deletedAt: rnd() < 0.05 ? "2027-01-02T08:00:00.000Z" : null };
  try { base.ical = rnd() < 0.4 ? itemCalendar({ ...base, timeZone: zones.slice(0, 5).includes(timeZone) ? timeZone : "Europe/Prague" }) : handIcal(uid); } catch { base.ical = handIcal(uid); }
  return base;
}
const cases = Array.from({ length: count }, () => { const from = day(); const to = pick(["2027-02-01", "2027-01-16", "2027-12-31", "2027-04-01"]); return { item: item(), name: pick(["A", "Spis"]), from: from < to ? from : "2026-12-30", to }; });
const run = spawnSync(binary, { input: cases.map(c => JSON.stringify(c)).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const rust = run.stdout.toString("utf8").trimEnd().split("\n");
let wrong = 0, answered = 0, throws = 0, nonEmpty = 0;
cases.forEach((c, i) => {
  let ts: string;
  try { ts = JSON.stringify(occurrences(c.item, c.name, c.from, c.to)); } catch (e) { ts = `throw:${(e as Error).message}`; throws++; }
  if (rust[i] === "\"defer\"") return;
  answered++; if (rust[i] !== "[]") nonEmpty++;
  if (rust[i] !== ts && ++wrong <= 4) console.error("DIFF", JSON.stringify(c).slice(0, 1500), "\n ts=  ", ts.slice(0, 700), "\n rust=", rust[i]!.slice(0, 700));
});
console.log(`cases=${count} answered=${answered} nonEmpty=${nonEmpty} tsThrows=${throws} wrong=${wrong}`);
if (wrong) process.exit(1);
