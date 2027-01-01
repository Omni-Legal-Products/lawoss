import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { finished } from "node:stream/promises";

const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve("electron-builder"));
const libRequire = createRequire(builderRequire.resolve("app-builder-lib"));
const { createPackageWithOptions } = libRequire("@electron/asar");

export async function createFixtureArchive(stage, archive, options = {}) {
  // @electron/asar 3.4 returns the writer from end() while its last write can still be pending.
  const output = await createPackageWithOptions(stage, archive, options);
  await finished(output, { cleanup: true });
  assert.equal(output.closed, true, `ASAR writer still open for ${archive}`);
}
