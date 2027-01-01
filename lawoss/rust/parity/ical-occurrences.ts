/**
 * WP 2.3 parity, iCal expansion stages 1 and 2 (RRULE/EXDATE): lawoss_store::ical::item_occurrences vs the real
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
const day = () => pick(["2020-02-29", "2025-01-31", "2024-11-03", "2027-01-01", "2027-01-15", "2027-01-31", "2027-02-01", "2026-12-31", "2027-03-28", "2027-10-31", "2026-12-30"]);
const stamp = () => `${day().replaceAll("-", "")}T${pick(["000000", "013000", "023000", "103000", "230000", "235959"])}`;
const dateProp = (name: string) => pick([
  `${name};VALUE=DATE:${day().replaceAll("-", "")}`, `${name}:${stamp()}Z`, `${name}:${stamp()}`, `${name};TZID=${pick(zones)}:${stamp()}`,
  `${name};TZID=Europe/Prague:${stamp()}Z`, `${name}:${day().replaceAll("-", "")}`, `${name};VALUE=PERIOD:x`, `${name};X-FOO=1:${stamp()}Z`, `${name};TZID="Europe/Prague":${stamp()}`,
]);
const summary = () => pick([[], ["SUMMARY:Jednání"], ["SUMMARY:A\\, B\\; C\\\\ D\\nE\\x"], ["SUMMARY:"]]);
const days = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
function rrule() {
  const parts = [`FREQ=${pick(["DAILY", "WEEKLY", "MONTHLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY", "HOURLY"])}`];
  if (rnd() < 0.4) parts.push(`INTERVAL=${pick(["1", "2", "3", "7", "0", "13", "52"])}`);
  if (rnd() < 0.3) parts.push(`COUNT=${pick(["1", "3", "10", "40", "400", "0"])}`);
  if (rnd() < 0.3) parts.push(`UNTIL=${pick([day().replaceAll("-", ""), stamp(), `${stamp()}Z`, "20270615T120000Z", "20261201", "2027"])}`);
  if (rnd() < 0.4) parts.push(`BYDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(days)).join(",")}`);
  if (rnd() < 0.3) parts.push(`BYMONTHDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "15", "28", "29", "30", "31", "-1", "-2", "+5", "-31", "0"])).join(",")}`);
  if (rnd() < 0.15) parts.push(`WKST=${pick(days)}`);
  if (rnd() < 0.03) parts.push(pick(["BYSETPOS=1", "BYMONTH=2", "BYDAY=1MO", "X-Y=1"]));
  for (let i = parts.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); if (rnd() < 0.3) [parts[i], parts[j]] = [parts[j]!, parts[i]!]; }
  // ical.js never terminates on DAILY;INTERVAL=7k;BYDAY=<other weekday> (Rust defers): keep it out.
  if (parts.includes("FREQ=HOURLY")) return "FREQ=HOURLY;COUNT=3"; // contractions on DATE starts hang ical.js too
  // Same for DAILY;BYMONTHDAY with 0 or a negative day (the contraction never matches).
  if (parts.includes("FREQ=DAILY")) parts.splice(0, parts.length, ...parts.filter(p => !p.startsWith("BYMONTHDAY") && p !== "BYDAY=1MO"));
  if (parts.includes("FREQ=DAILY") && parts.some(p => p.startsWith("BYDAY"))) return parts.filter(p => !p.startsWith("INTERVAL")).join(";");
  return parts.join(";");
}
function component(kind: string, uid: string) {
  const lines = [`BEGIN:${kind}`, `UID:${uid}`, ...summary()];
  if (rnd() < 0.85) lines.push(dateProp("DTSTART"));
  const r = rnd();
  if (r < 0.4) lines.push(dateProp(kind === "VTODO" ? "DUE" : "DTEND"));
  else if (r < 0.6) lines.push(`DURATION:${pick(["P1D", "PT1H30M", "P1W", "PT45M", "P2DT3H", "PT1H", "-PT1H", "P1DT", "PT"])}`);
  if (kind === "VTODO" && rnd() < 0.5) lines.push(dateProp("DUE"));
  if (rnd() < 0.1) lines.push("STATUS:CANCELLED");
  if (rnd() < 0.45) lines.push(`RRULE:${rrule()}`);
  if (rnd() < 0.2) lines.push(`EXDATE${pick(["", ";VALUE=DATE", ";TZID=Europe/Prague"])}:${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick([day().replaceAll("-", ""), stamp(), `${stamp()}Z`])).join(",")}`);
  if (rnd() < 0.03) lines.push(`RDATE:${stamp()}Z`);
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
// PARITY_FOCUS=recur: clean single series (valid start, supported rule shapes) for stage-2 coverage.
function focusIcal(uid: string) {
  const d = () => pick(["2020-02-29", "2024-01-31", "2025-01-31", "2026-03-29", "2026-10-25", "2026-12-28", "2027-01-05", "2027-01-31"]).replaceAll("-", "");
  const t = () => pick(["000000", "023000", "093000", "235959"]);
  const allDay = rnd() < 0.3, s = d(), st = t();
  const start = allDay ? `DTSTART;VALUE=DATE:${s}` : pick([`DTSTART:${s}T${st}Z`, `DTSTART:${s}T${st}`, `DTSTART;TZID=Europe/Prague:${s}T${st}`, `DTSTART;TZID=America/New_York:${s}T${st}`]);
  const end = allDay ? pick(["", "DURATION:P1D", "DURATION:P2D", `DTEND;VALUE=DATE:${s}`]) : pick(["", "DURATION:PT1H", "DURATION:P1DT2H", "DURATION:PT0S"]);
  const freq = pick(process.env.PARITY_YEARLY === "1" ? ["YEARLY", "YEARLY", "DAILY", "WEEKLY", "MONTHLY"] : ["DAILY", "WEEKLY", "MONTHLY"]), parts = [`FREQ=${freq}`];
  if (rnd() < 0.5) parts.push(`INTERVAL=${pick(["1", "2", "3", "4", "13"])}`);
  if (rnd() < 0.3) parts.push(`COUNT=${pick(["1", "2", "5", "30", "500"])}`);
  else if (rnd() < 0.3) parts.push(`UNTIL=${pick([`${d()}`, `${d()}T${t()}Z`, `${d()}T${t()}`])}`);
  if (freq !== "MONTHLY" && rnd() < 0.6 && !(freq === "DAILY" && parts.some(p => p.startsWith("INTERVAL")))) parts.push(`BYDAY=${Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(days)).join(",")}`);
  if (freq === "MONTHLY" && process.env.PARITY_MONTHLY_BYDAY === "1" && rnd() < 0.7) {
    parts.push(`BYDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["", "", "1", "-1", "2", "3", "4", "-2", "5", "-5"]) + pick(days)).join(",")}`);
    if (rnd() < 0.3) parts.push(`BYSETPOS=${Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => pick(["1", "-1", "2", "3", "-2", "0", "+4"])).join(",")}`);
  }
  if (freq === "YEARLY" && rnd() < 0.5) parts.push(`BYDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["", "", "1", "-1", "2", "+3", "-2", "5", "-5"]) + pick(days)).join(",")}`);
  if (freq === "YEARLY" && rnd() < 0.5) parts.push(`BYMONTH=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "2", "3", "5", "10", "12"])).join(",")}`);
  if (freq === "YEARLY" && rnd() < 0.03) parts.push(pick(["BYWEEKNO=1", "BYYEARDAY=100", "BYSETPOS=1"]));
  if ((freq === "MONTHLY" || (freq === "YEARLY" && rnd() < 0.6)) && rnd() < 0.6) parts.push(`BYMONTHDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "15", "28", "29", "30", "31", "-1", "-2", "-31", "+5"])).join(",")}`);
  if (rnd() < 0.3) parts.push(`WKST=${pick(days)}`);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//t//EN", "BEGIN:VEVENT", `UID:${uid}`, "SUMMARY:Série", start];
  if (process.env.PARITY_RDATE !== "1" || rnd() < 0.7) lines.push(`RRULE:${parts.join(";")}`);
  if (process.env.PARITY_RDATE === "1" && rnd() < 0.7) {
    const v = () => allDay ? d() : `${d()}T${pick([st, st, t()])}${pick(["", "", "Z"])}`;
    lines.push(`RDATE${allDay ? ";VALUE=DATE" : pick(["", "", ";TZID=Europe/Prague", ";VALUE=PERIOD", ";VALUE=DATE"])}:${Array.from({ length: 1 + Math.floor(rnd() * 4) }, v).join(",")}`);
    if (rnd() < 0.3) lines.push(`RDATE:${v()}`);
  }
  if (end) lines.push(end);
  if (rnd() < 0.4) lines.push(`EXDATE${allDay ? ";VALUE=DATE" : ""}:${Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => allDay ? d() : `${d()}T${pick([st, t()])}${pick(["", "Z"])}`).join(",")}`);
  if (rnd() < 0.05) lines.push("STATUS:CANCELLED");
  lines.push("END:VEVENT");
  // Exceptions: RECURRENCE-ID in the start's form on one of the generated days (often a real occurrence).
  const startForm = start.split(":")[0]!.replace("DTSTART", "RECURRENCE-ID");
  for (let n = rnd() < 0.5 ? 1 + Math.floor(rnd() * 3) : 0; n > 0; n--) {
    const rid = allDay ? d() : `${pick([s, d(), d()])}T${pick([st, st, t()])}${start.startsWith("DTSTART:") && start.endsWith("Z") ? "Z" : ""}`;
    const moved = allDay ? `DTSTART;VALUE=DATE:${pick([rid, d()])}` : pick([`DTSTART:${rid.replace(/Z$/, "")}Z`, `DTSTART;TZID=Europe/Prague:${d()}T${t()}`, `DTSTART:${d()}T${t()}`]);
    const ex = ["BEGIN:VEVENT", `UID:${rnd() < 0.05 ? "other@x" : uid}`, `${rnd() < (process.env.PARITY_RANGE === "1" ? 0.5 : 0.05) ? startForm + pick([";RANGE=THISANDFUTURE", ";RANGE=THISANDFUTURE", ";RANGE=THISANDPRIOR"]) : startForm}:${rid}`, moved];
    if (rnd() < 0.3) ex.push(allDay ? "DURATION:P1D" : pick(["DURATION:PT2H", "DURATION:P3D"]));
    if (rnd() < 0.2) ex.push("STATUS:CANCELLED");
    if (rnd() < 0.5) ex.push("SUMMARY:Přesunuto");
    if (rnd() < 0.05) ex.splice(3, 1);
    lines.push(...ex, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
function item() {
  const uid = "u1@test", timeZone = pick(zones), kind = pick(["event", "deadline"]);
  const start = pick([day(), `${day()}T09:30:00`, `${day()}T02:30:00`, `${day()}T10:00:00+01:00`]);
  const base: any = { id: "3f2b6c1e-8d4a-4f7b-9c2e-1a2b3c4d5e6f", uid, projectId: "ws_a", kind, title: "Fallback", description: "", start, end: null, timeZone,
    status: pick(["active", "active", "completed", "cancelled"]), verified: false, assigneeUserId: pick([null, "u1"]), taskIds: [], attachmentPaths: [], sessionIds: [],
    reminders: [], provenance: { kind: "manual", source: "", reason: "" }, revision: 1, createdAt: "2027-01-01T08:00:00.000Z", updatedAt: "2027-01-01T08:00:00.000Z",
    deletedAt: rnd() < 0.05 ? "2027-01-02T08:00:00.000Z" : null };
  if (process.env.PARITY_FOCUS === "recur") { base.ical = focusIcal(uid); return base; }
  try { base.ical = rnd() < 0.4 ? itemCalendar({ ...base, timeZone: zones.slice(0, 5).includes(timeZone) ? timeZone : "Europe/Prague" }) : handIcal(uid); } catch { base.ical = handIcal(uid); }
  return base;
}
const cases = Array.from({ length: count }, () => { const from = day(); const to = pick(["2027-02-01", "2027-01-16", "2027-12-31", "2027-04-01"]); return { item: item(), name: pick(["A", "Spis"]), from: from < to ? from : "2026-12-30", to }; });
if (process.env.PARITY_DUMP) { (await import("node:fs")).writeFileSync(process.env.PARITY_DUMP, cases.map(c => JSON.stringify(c)).join("\n") + "\n"); process.exit(0); }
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
