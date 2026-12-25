import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const i18n = resolve(import.meta.dir, "../src/i18n/index.ts");

/** Samostatný proces mimo apps/app: preload testov inak zaregistruje všetky jazyky naraz. */
const script = `
const values = new Map([["legalwork.language", "sk"]]);
globalThis.window = { localStorage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }, addEventListener() {}, setTimeout, requestIdleCallback() {} };
const { currentLocale, loadLanguage, setLanguagePreference, startLocale, t } = await import(${JSON.stringify(i18n)});
const settle = () => new Promise((done) => setTimeout(done, 300));
const seen = {};
seen.before = t("common.close");
await startLocale();
seen.started = [currentLocale(), t("common.close"), t("common.close", "de")];
setLanguagePreference("de");
seen.pending = [currentLocale(), t("common.close")];
setLanguagePreference("cs");
await loadLanguage("de"); await loadLanguage("cs"); await settle();
seen.last = [currentLocale(), t("common.close")];
console.log(JSON.stringify(seen));
`;

describe("štart appky načíta len používaný jazyk", () => {
  test("pred vykreslením je pripravený zvolený jazyk; pri rýchlom prepínaní vyhrá posledná voľba", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "lawoss-i18n-"));
    try {
      const child = Bun.spawn([process.execPath, "-e", script], { cwd, stdout: "pipe", stderr: "pipe" });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect([code, err]).toEqual([0, ""]);
      expect(JSON.parse(out)).toEqual({
        before: "common.close",
        started: ["sk", "Zavrieť", "common.close"],
        pending: ["sk", "Zavrieť"],
        last: ["cs", "Zavřít"],
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 20_000);
});
