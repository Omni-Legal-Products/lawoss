/**
 * WP 2.3 parity, iCal expansion stages 1 and 2 (RRULE/EXDATE): lawoss_store::ical::item_occurrences vs the real
 * `occurrences` of apps/server/src/calendar/ical.ts (ical.js). Rust may defer; whenever it
 * answers, the JSON must be identical and TypeScript must not have thrown.
 *   TZ=<any> bun lawoss/rust/parity/ical-occurrences.ts <ical-occurrences binary> [cases]
 */
import { spawnSync } from "node:child_process";
import { rnd, pick, reseed } from "./frontmatter-gen.ts";
if (process.env.PARITY_SEED) reseed(Number(process.env.PARITY_SEED));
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
// PARITY_VTIMEZONE=1 (with PARITY_FOCUS=recur): embedded VTIMEZONE definitions and TZIDs pointing at them.
const std = (from: string, to: string, start: string, rule: string, name = "STANDARD") => [`BEGIN:${name}`, `DTSTART:${start}`, `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`, ...(rule ? [rule] : []), `END:${name}`];
const vtzDefs: Record<string, () => string[]> = {
  eu: () => [...std("+0200", "+0100", "19701025T030000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU"), ...std("+0100", "+0200", "19700329T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "DAYLIGHT")],
  us: () => [...std("-0400", "-0500", "20071104T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU"), ...std("-0500", "-0400", "20070311T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "DAYLIGHT")],
  fixed: () => std("+0530", "+0530", "19700101T000000", ""),
  rdate: () => [...std("+0200", "+0100", "20261025T030000", "RDATE:20261025T030000,20271031T030000"), "BEGIN:STANDARD", "DTSTART:20271031T030000", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "RDATE:20271031T030000", "END:STANDARD",
    ...std("+0100", "+0200", "20270328T020000", "RDATE:20270328T020000", "DAYLIGHT")],
  south: () => [...std("+1100", "+1000", "20080406T030000", "RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU"), ...std("+1000", "+1100", "20081005T020000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU", "DAYLIGHT")],
  history: () => [...std("+0200", "+0100", "19701025T030000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU;UNTIL=20261025T010000Z"), ...std("+0200", "+0300", "20270101T000000", "", "STANDARD"),
    ...std("+0100", "+0200", "19700329T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU;UNTIL=20260329T010000Z", "DAYLIGHT")],
  utcstart: () => std("+0100", "+0100", "19700101T000000Z", ""),
  weird: () => [...std("+0100", "+0000", "19701025T030000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "DAYLIGHT")],
  empty: () => [],
};
function vtimezone(tzid: string) {
  return ["BEGIN:VTIMEZONE", `TZID:${tzid}`, ...vtzDefs[pick(Object.keys(vtzDefs))]!(), "END:VTIMEZONE"];
}
// PARITY_FOCUS=recur: clean single series (valid start, supported rule shapes) for stage-2 coverage.
function focusIcal(uid: string) {
  const vtz = process.env.PARITY_VTIMEZONE === "1", tzid = pick(["Custom", "Custom", "Europe/Prague"]);
  const d = () => pick(["2020-02-29", "2024-01-31", "2025-01-31", "2026-03-29", "2026-10-25", "2026-12-28", "2027-01-05", "2027-01-31",
    ...(vtz ? ["2027-03-28", "2027-10-31", "2027-03-14", "2027-11-07", "2027-04-04", "2027-10-03", "2027-01-01"] : [])]).replaceAll("-", "");
  const t = () => pick(["000000", "023000", "093000", "235959", ...(vtz ? ["020000", "030000", "013000", "025959", "010000"] : [])]);
  const allDay = rnd() < 0.3, s = d(), st = t();
  const start = allDay ? `DTSTART;VALUE=DATE:${s}` : pick([`DTSTART:${s}T${st}Z`, `DTSTART:${s}T${st}`, `DTSTART;TZID=Europe/Prague:${s}T${st}`, `DTSTART;TZID=America/New_York:${s}T${st}`,
    ...(vtz ? Array(6).fill(`DTSTART;TZID=${tzid}:${s}T${st}`) : [])]);
  const end = allDay ? pick(["", "DURATION:P1D", "DURATION:P2D", `DTEND;VALUE=DATE:${s}`]) : pick(["", "DURATION:PT1H", "DURATION:P1DT2H", "DURATION:PT0S",
    ...(vtz ? [`DTEND;TZID=${tzid}:${s}T${pick(["103000", "040000", st])}`, `DTEND:${s}T${pick(["103000", "040000"])}Z`, `DTEND;TZID=Europe/Berlin:${s}T103000`] : [])]);
  const sub = process.env.PARITY_SUBDAILY === "1";
  const freq = pick(sub ? ["HOURLY", "HOURLY", "MINUTELY", "MINUTELY", "DAILY"] : process.env.PARITY_YEARLY === "1" ? ["YEARLY", "YEARLY", "DAILY", "WEEKLY", "MONTHLY"] : ["DAILY", "WEEKLY", "MONTHLY"]), parts = [`FREQ=${freq}`];
  if (rnd() < 0.5) parts.push(`INTERVAL=${pick(sub && freq !== "DAILY" ? ["1", "2", "3", "5", "15", "25", "90", "240", "1440", "7"] : ["1", "2", "3", "4", "13"])}`);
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
  // PARITY_RARE=1: YEARLY BYSETPOS (BYDAY without ordinals, so every month has a match: ical.js
  // loops forever otherwise) and BYYEARDAY alone or with BYDAY.
  if (freq === "YEARLY" && process.env.PARITY_RARE === "1") {
    for (let i = parts.length - 1; i > 0; i--) if (/^BY(DAY|MONTH|MONTHDAY|SETPOS|YEARDAY|WEEKNO)=/.test(parts[i]!)) parts.splice(i, 1);
    if (rnd() < 0.5) {
      parts.push(`BYDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(days)).join(",")}`, `BYMONTH=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "2", "3", "6", "10", "12"])).join(",")}`,
        `BYSETPOS=${Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => pick(["1", "-1", "2", "-2", "3", "+1", "-3"])).join(",")}`);
    } else {
      parts.push(`BYYEARDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "100", "-1", "-366", "366", "59", "60", "+32", "-100", "365", "0"])).join(",")}`);
      if (rnd() < 0.4) parts.push(`BYDAY=${Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(days)).join(",")}`);
      if (rnd() < 0.05) parts.push(pick(["BYMONTH=1", "BYMONTHDAY=1", "BYSETPOS=1"]));
    }
  }
  if ((freq === "MONTHLY" || (freq === "YEARLY" && rnd() < 0.6)) && rnd() < 0.6) parts.push(`BYMONTHDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "15", "28", "29", "30", "31", "-1", "-2", "-31", "+5"])).join(",")}`);
  // PARITY_SUBDAILY=1: HOURLY/MINUTELY (seconds, and for HOURLY minutes, reset to DTSTART; the interval
  // rolls over through the lazy normalisation) with BYDAY/BYMONTHDAY/BYMONTH/BYWEEKNO contractions.
  if (sub && freq !== "DAILY") {
    if (rnd() < 0.3) parts.push(`BYMONTHDAY=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "2", "15", "28", "31", "+5", "10"])).join(",")}`);
    if (rnd() < 0.3) parts.push(`BYMONTH=${Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(["1", "2", "3", "12", "6"])).join(",")}`);
    if (rnd() < 0.1) parts.push(`BYWEEKNO=${pick(["1", "2", "5,6", "53"])}`);
    if (rnd() < 0.03) parts.push(pick(["BYHOUR=9", "BYMINUTE=30", "BYSECOND=0", "BYSETPOS=1"]));
  }
  // PARITY_WEEKNO=1: BYWEEKNO for DAILY/WEEKLY (contraction, WEEKLY's 1 January + 7 × week jump) and
  // YEARLY (BYDAY filter with ical.js' `indexOf` truthiness, BYMONTH pre-pass). DAILY/WEEKLY only get
  // reachable weeks (1..53): ical.js never terminates on a contraction that cannot match.
  if (process.env.PARITY_WEEKNO === "1" && freq !== "MONTHLY" && rnd() < 0.8) {
    for (let i = parts.length - 1; i > 0; i--) if (/^BY(MONTHDAY|YEARDAY)=/.test(parts[i]!)) parts.splice(i, 1);
    const pool = freq === "YEARLY" ? ["1", "2", "10", "20", "26", "52", "53", "-1", "-52", "0", "+5", "9", "13"] : ["1", "2", "3", "10", "20", "26", "52", "53", "+5", "9", "13", "40"];
    // WEEKLY: after each BYDAY round ical.js lands on 1 January of the next year once the list wraps,
    // so only lists containing week 1 terminate (others hang Node; Rust stops at 10^7 and defers).
    const weeks = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(pool));
    if (freq === "WEEKLY") weeks.splice(Math.floor(rnd() * (weeks.length + 1)), 0, "1");
    parts.push(`BYWEEKNO=${weeks.join(",")}`);
  }
  if (rnd() < 0.3) parts.push(`WKST=${pick(days)}`);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//t//EN"];
  if (vtz) { lines.push(...vtimezone(tzid)); if (rnd() < 0.15) lines.push(...vtimezone(pick(["Custom", "Other"]))); }
  lines.push("BEGIN:VEVENT", `UID:${uid}`, "SUMMARY:Série", start);
  if (process.env.PARITY_RDATE !== "1" || rnd() < 0.7) lines.push(`RRULE:${parts.join(";")}`);
  if (process.env.PARITY_RDATE === "1" && rnd() < 0.7) {
    const v = () => allDay ? d() : `${d()}T${pick([st, st, t()])}${pick(["", "", "Z"])}`;
    lines.push(`RDATE${allDay ? ";VALUE=DATE" : pick(["", "", ";TZID=Europe/Prague", ";VALUE=PERIOD", ";VALUE=DATE", ...(vtz ? [`;TZID=${tzid}`, `;TZID=${tzid}`] : [])])}:${Array.from({ length: 1 + Math.floor(rnd() * 4) }, v).join(",")}`);
    if (rnd() < 0.3) lines.push(`RDATE:${v()}`);
  }
  if (end) lines.push(end);
  if (rnd() < 0.4) lines.push(`EXDATE${allDay ? ";VALUE=DATE" : vtz ? pick(["", `;TZID=${tzid}`, `;TZID=${tzid}`]) : ""}:${Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => allDay ? d() : `${d()}T${pick([st, t()])}${pick(["", "Z"])}`).join(",")}`);
  if (rnd() < 0.05) lines.push("STATUS:CANCELLED");
  lines.push("END:VEVENT");
  // Exceptions: RECURRENCE-ID in the start's form on one of the generated days (often a real occurrence).
  const startForm = start.split(":")[0]!.replace("DTSTART", "RECURRENCE-ID");
  for (let n = rnd() < 0.5 ? 1 + Math.floor(rnd() * 3) : 0; n > 0; n--) {
    const rid = allDay ? d() : `${pick([s, d(), d()])}T${pick([st, st, t()])}${start.startsWith("DTSTART:") && start.endsWith("Z") ? "Z" : ""}`;
    const moved = allDay ? `DTSTART;VALUE=DATE:${pick([rid, d()])}` : pick([`DTSTART:${rid.replace(/Z$/, "")}Z`, `DTSTART;TZID=Europe/Prague:${d()}T${t()}`, `DTSTART:${d()}T${t()}`,
      ...(vtz ? [`DTSTART;TZID=${tzid}:${d()}T${t()}`, `DTSTART;TZID=${tzid}:${rid.replace(/Z$/, "")}`] : [])]);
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
let wrong = 0, answered = 0, throws = 0, nonEmpty = 0, zoned = 0, zonedNonEmpty = 0, weekno = 0, weeknoNonEmpty = 0, subDaily = 0, subDailyNonEmpty = 0;
cases.forEach((c, i) => {
  // A deferred case is Node's alone; skipping it also keeps rules ical.js never finishes (Rust stops
  // at 10^7 steps and defers) from hanging the run. PARITY_TRACE=1 prints each answered case first.
  if (rust[i] === "\"defer\"") return;
  if (process.env.PARITY_TRACE === "1") console.error("case", i, c.item.ical.match(/RRULE:[^\r]*/)?.[0], c.item.ical.match(/DTSTART[^\r]*/)?.[0], c.from, c.to);
  let ts: string;
  try { ts = JSON.stringify(occurrences(c.item, c.name, c.from, c.to)); } catch (e) { ts = `throw:${(e as Error).message}`; throws++; }
  answered++; if (rust[i] !== "[]") nonEmpty++;
  if (/FREQ=(HOURLY|MINUTELY)/.test(c.item.ical)) { subDaily++; if (rust[i] !== "[]") subDailyNonEmpty++; }
  if (c.item.ical.includes("BYWEEKNO=")) { weekno++; if (rust[i] !== "[]") weeknoNonEmpty++; }
  if (c.item.ical.includes("BEGIN:VTIMEZONE")) { zoned++; if (rust[i] !== "[]") zonedNonEmpty++; }
  if (rust[i] !== ts && ++wrong <= 4) console.error("DIFF", JSON.stringify(c).slice(0, 1500), "\n ts=  ", ts.slice(0, 700), "\n rust=", rust[i]!.slice(0, 700));
});
console.log(`cases=${count} answered=${answered} nonEmpty=${nonEmpty} tsThrows=${throws} wrong=${wrong} zoned=${zoned} zonedNonEmpty=${zonedNonEmpty} weekno=${weekno} weeknoNonEmpty=${weeknoNonEmpty} subDaily=${subDaily} subDailyNonEmpty=${subDailyNonEmpty}`);
if (wrong) process.exit(1);
