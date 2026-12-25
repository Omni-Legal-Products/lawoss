import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NODE = Bun.which("node");

test.skipIf(!NODE)("a response with a 20 MB base64 text parses under Node, which runs the packaged server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "isds-node-"));
  try {
    const built = await Bun.build({ entrypoints: [join(import.meta.dir, "../src/xml.ts")], outdir: dir, target: "node", format: "esm", naming: "xml.mjs" });
    expect(built.success).toBe(true);
    const script = join(dir, "run.mjs");
    writeFileSync(script, `
      import { parseXml } from "./xml.mjs";
      const blob = "QUJD".repeat(5 * 1024 * 1024);
      const parsed = parseXml("<r><dmEncodedContent>" + blob + "</dmEncodedContent><small>abc</small></r>");
      const restored = parsed.r.dmEncodedContent;
      process.stdout.write(JSON.stringify({ same: restored === blob, small: parsed.r.small }));
    `);
    const run = spawnSync(NODE!, [script], { encoding: "utf8", timeout: 60_000 });
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual({ same: true, small: "abc" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);
