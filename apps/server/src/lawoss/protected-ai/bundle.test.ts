import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syntheticHostConfig } from "../test-support/host-config.js";
import { protectedGuestBundleFactory } from "./bundle.js";

test("protected generation refuses a missing or self-declared runtime before creating a worker", async () => {
  const {root, config} = await syntheticHostConfig();
  const runtime = await mkdtemp(join(tmpdir(), "protected-assets-refusal-"));
  try {
    const create = protectedGuestBundleFactory(config, {runtimeDirectory: runtime});
    await expect(create({modelId: "synthetic", operationId: "synthetic"})).rejects.toMatchObject({code: "protected_runtime_unavailable"});
    await writeFile(join(runtime, "manifest.json"), JSON.stringify({version: 1, architecture: "aarch64", files: {}}));
    await expect(create({modelId: "synthetic", operationId: "synthetic"})).rejects.toMatchObject({code: "protected_runtime_unavailable"});
  } finally {await rm(runtime, {recursive: true}); await rm(root, {recursive: true});}
});

// The optional reviewed binary keeps routine unit tests small. Stub guest files
// exercise only the installed bundle loader, never claim boot/package acceptance.
test.skipIf(!process.env.LAWOSS_PROTECTED_TEST_ENGINE)("restored document bundles bind the exact private checkpoint and refuse changed snapshot bytes", async () => {
  const {createHash} = await import("node:crypto");
  const {copyFile, mkdir, readFile, stat} = await import("node:fs/promises");
  const {default: pins} = await import("./engine-pins.json", {with: {type: "json"}});
  const {root, config} = await syntheticHostConfig();
  const runtime = join(root, "runtime"); await mkdir(runtime);
  const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
  const architecture = process.arch === "arm64" ? "arm64" : "x64", pin = pins.architectures[architecture];
  const snapshot = join(root, "saved.sqlite"), checkpointBytes = Buffer.from("SQLite format 3\0SYNTHETIC-CHECKPOINT");
  await writeFile(snapshot, checkpointBytes);
  await copyFile(process.env.LAWOSS_PROTECTED_TEST_ENGINE!, join(runtime, "protected-opencode"));
  const manifest = {schemaVersion: 1, engineVersion: pins.engineVersion, architecture, repository: pins.repository, releaseTag: pins.releaseTag, releaseId: pins.releaseId,
    asset: {name: pin.name, sha256: pin.sha256}, binary: {sha256: pin.binarySha256, size: pin.binarySize},
    versionProof: {version: pins.engineVersion, binarySha256: pin.binarySha256, environment: "linux-bookworm-guest"}};
  await writeFile(join(runtime, "protected-opencode-manifest.json"), JSON.stringify(manifest));
  for (const name of ["kernel", "initrd.gz", "protected-engine.mjs", "plugin.mjs"]) await writeFile(join(runtime, name), `SYNTHETIC LOADER FIXTURE ${name}`);
  const files: Record<string, string> = {"protected-opencode": pin.binarySha256};
  for (const name of ["protected-opencode-manifest.json", "kernel", "initrd.gz", "protected-engine.mjs"]) files[name] = digest(await readFile(join(runtime, name)));
  if (architecture === "arm64") {
    await writeFile(join(runtime, "rootfs.squashfs"), "synthetic disk");
    files["rootfs.squashfs"] = digest("synthetic disk");
  }
  await writeFile(join(runtime, "manifest.json"), JSON.stringify({version: 1, architecture: architecture === "arm64" ? "aarch64" : "x86_64", files}));
  const create = protectedGuestBundleFactory(config, {runtimeDirectory: runtime, pluginPath: join(runtime, "plugin.mjs")});
  let bundle: Awaited<ReturnType<typeof create>> | undefined;
  try {
    const checkpoint = {path: snapshot, sha256: digest(checkpointBytes)};
    bundle = await create({modelId: "synthetic", operationId: "synthetic", checkpoint});
    expect(await readFile(join(bundle.directory, "snapshot.sqlite"))).toEqual(checkpointBytes);
    const settings = JSON.parse(await readFile(join(bundle.directory, "config.json"), "utf8"));
    expect(settings.checkpointSha256).toBe(checkpoint.sha256);
    expect(settings.systemEngineSha256).toBe(architecture === "arm64" ? pin.binarySha256 : undefined);
    expect(await bundle.currentBinding!()).toMatchObject({checkpointSha256: checkpoint.sha256});
    if (process.platform !== "win32") expect((await stat(join(bundle.directory, "plugin"))).mode & 0o777).toBe(0o500);
    if (architecture === "arm64") {
      await expect(stat(join(bundle.directory, "opencode"))).rejects.toMatchObject({code: "ENOENT"});
      await writeFile(join(runtime, "rootfs.squashfs"), "substituted disk");
      await expect(bundle.currentBinding!()).rejects.toThrow("system disk");
      await writeFile(join(runtime, "rootfs.squashfs"), "synthetic disk");
    }
    await bundle.dispose!();
    await expect(stat(bundle.directory)).rejects.toMatchObject({code: "ENOENT"});
    await bundle.dispose!();
    await writeFile(snapshot, "CHANGED");
    await expect(create({modelId: "synthetic", operationId: "synthetic", checkpoint})).rejects.toMatchObject({code: "protected_runtime_unavailable"});
  } finally {await bundle?.dispose?.(); await rm(root, {recursive: true});}
});
