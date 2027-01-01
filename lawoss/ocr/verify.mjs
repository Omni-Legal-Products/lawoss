// Run with the packaged Node and the installed OCR directory. A working JS fallback
// is useful at runtime, but does not establish that the package contains usable Wasm.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const directory = resolve(process.argv[2]);
for (const name of ["layout-worker.cjs", "layout-resize.cjs", "layout.wasm"]) {
  const expected = readFileSync(new URL(`../../apps/server/resources/ocr/${name}`, import.meta.url));
  assert(readFileSync(join(directory, name)).equals(expected), `Packaged ${name} differs from the build input`);
}
const { createLayoutResizer } = createRequire(import.meta.url)(join(directory, "layout-resize.cjs"));
const resizer = createLayoutResizer();
assert.equal(resizer.backend(), "uninitialized");
const pixels = Uint8ClampedArray.from({ length: 9 * 17 * 4 }, (_, i) => (31 * i + 5) & 255);
const tensor = resizer.resizeRgb(pixels, 9, 17);
assert.equal(resizer.backend(), "wasm");
assert.equal(createHash("sha256").update(tensor).digest("hex"), "0a0bcd2b5ac51da0a244aba5b436fd2d9987bddc4e95b1a11a4bf6efc1838df6");
