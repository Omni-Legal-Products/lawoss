// WP 2.2/2.3: generator + parity check for `GET /workspace/:id/calendar/rules`.
//   bun lawoss/rust/parity/calendar-rules.ts --write   regenerate data/calendar-skills.json
//   bun lawoss/rust/parity/calendar-rules.ts           compare it and the Rust codeHash with Node
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const root = new URL("../../../", import.meta.url).pathname;
const { DEADLINE_SKILLS } = await import(`${root}apps/server/src/calendar/deadline-rules.ts`);
const { DEADLINE_CODE } = await import(`${root}apps/server/src/calendar/calculator-code.ts`);
const { createHash } = await import("node:crypto");
const target = `${root}lawoss/rust/crates/lawoss-server/data/calendar-skills.json`;
const text = `${JSON.stringify(DEADLINE_SKILLS, null, 2)}\n`;
if (process.argv.includes("--write")) { writeFileSync(target, text); console.log("written", target); process.exit(0); }
let bad = 0;
if (readFileSync(target, "utf8") !== text) { console.error("calendar-skills.json is stale; run with --write"); bad++; }
const nodeHash = createHash("sha256").update(DEADLINE_CODE).digest("hex");
const bin = `${root}lawoss/rust/target/release/lawoss-server`;
const rust = execFileSync(bin, ["--print-calendar-rules"], { encoding: "utf8" });
const parsed = JSON.parse(rust);
if (parsed.codeHash !== nodeHash) { console.error("codeHash differs", parsed.codeHash, nodeHash); bad++; }
if (JSON.stringify(parsed.skills) !== JSON.stringify(DEADLINE_SKILLS)) { console.error("skills differ"); bad++; }
if (rust !== JSON.stringify({ skills: DEADLINE_SKILLS, codeHash: nodeHash })) { console.error("body bytes differ"); bad++; }
console.log(bad ? `FAIL ${bad}` : "calendar rules: 0 differences");
process.exit(bad ? 1 : 0);
