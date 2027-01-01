/**
 * lawoss-core::locale_compare vs String.prototype.localeCompare, under the runtime's default
 * locale and explicit cs/sk/de/en/pl/fr/hu collators. Rust may decline (null) outside its
 * alphabet; whenever it answers, the sign must match every locale.
 *   bun|node lawoss/rust/parity/locale-compare.ts <core-jsonl binary> [cases]
 */
import { spawnSync } from "node:child_process";
const [binary, countArg] = process.argv.slice(2);
if (!binary) throw new Error("usage: locale-compare.ts <core-jsonl binary> [cases]");
const count = Number(countArg ?? 200000);
let seed = 11; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const alpha = "0123456789-:+.TZtz ", extra = "ach_/Éé\u0000\ud800";
const dates = ["2027-02-01", "2027-02-01T09:30:00Z", "2027-02-01T09:30:00+01:00", "2027-02-01T09:30", "2027-02-01T09:30:00.5Z", "2027-02-01t09:30:00z", "2026-12-31T23:59:59.999-05:00"];
const mutate = (s: string, pool: string) => { const i = Math.floor(rnd() * (s.length + 1)); return s.slice(0, i) + pool[Math.floor(rnd() * pool.length)] + s.slice(i + (rnd() < 0.5 ? 1 : 0)); };
const str = () => {
  let s = rnd() < 0.6 ? dates[Math.floor(rnd() * dates.length)]! : Array.from({ length: Math.floor(rnd() * 8) }, () => alpha[Math.floor(rnd() * alpha.length)]).join("");
  for (let k = Math.floor(rnd() * 3); k > 0; k--) s = mutate(s, alpha);
  if (rnd() < 0.05) s = mutate(s, extra);
  return s;
};
const pairs = Array.from({ length: count }, () => [str(), str()] as const);
const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const run = spawnSync(binary, { input: pairs.map(([a, b]) => JSON.stringify({ op: "localeCompare", a: units(a), b: units(b) })).join("\n") + "\n", maxBuffer: 1 << 30 });
if (run.status !== 0) throw new Error(run.stderr.toString());
const rust = run.stdout.toString("utf8").trimEnd().split("\n").map(l => JSON.parse(l) as number | null);
const collators = ["cs-CZ", "sk-SK", "de-DE", "en-US", "en-GB", "pl-PL", "fr-FR", "hu-HU"].map(l => new Intl.Collator(l));
let wrong = 0, answered = 0;
pairs.forEach(([a, b], i) => {
  if (rust[i] === null) return;
  answered++;
  const signs = [Math.sign(a.localeCompare(b)), ...collators.map(c => Math.sign(c.compare(a, b)))];
  if (signs.some(s => s !== rust[i]) && ++wrong <= 5) console.error("DIFF", JSON.stringify(a), JSON.stringify(b), "js", signs, "rust", rust[i]);
});
console.log(`pairs=${count} answered=${answered} declined=${count - answered} wrong=${wrong} (default locale ${Intl.Collator().resolvedOptions().locale})`);
if (wrong) process.exit(1);
