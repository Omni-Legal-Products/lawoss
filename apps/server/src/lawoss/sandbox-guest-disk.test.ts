import { join } from "node:path";
import { expect, test } from "bun:test";
import { sandboxGuestDisk, sandboxMachine } from "./sandbox-guest-disk.js";

test("the disk is an explicit read-only raw image, even for paths containing QEMU option syntax", () => {
  const root = "/Applications/LAWOSS,discard=unmap.app/Contents/Resources";
  const args = sandboxGuestDisk(root, { "rootfs.squashfs": "a".repeat(64) });
  expect(args).toHaveLength(4);
  expect(args[0]).toBe("-blockdev");
  expect(JSON.parse(args[1])).toEqual({
    driver: "raw", "node-name": "system", "read-only": true,
    file: { driver: "file", filename: join(root, "rootfs.squashfs"), "read-only": true },
  });
  expect(args.slice(2)).toEqual(["-device", "virtio-blk-device,drive=system"]);
});

test("an image absent from the trusted manifest cannot be attached", () => {
  expect(sandboxGuestDisk("/runtime", { "initrd.gz": "a".repeat(64) })).toEqual([]);
});

test("only the protected ARM disk running in software uses the engine memory budget", () => {
  const base = { arm: true, disk: true, memoryMiB: 3072, cpus: 3 };
  expect(sandboxMachine({ ...base, mode: "protected", accelerator: "tcg" })).toEqual({
    accel: "tcg,tb-size=144", cpu: "neoverse-n1", cpus: 2, memoryMiB: 640,
  });
  expect(sandboxMachine({ ...base, mode: "protected", accelerator: "tcg", cpus: 1, memoryMiB: 512 })).toMatchObject({
    cpus: 1, memoryMiB: 512,
  });
  expect(sandboxMachine({ ...base, mode: "protected", accelerator: "tcg", arm: false })).toEqual({
    accel: "tcg,tb-size=64", cpu: "max", cpus: 3, memoryMiB: 3072,
  });
  for (const mode of ["restricted", "direct"] satisfies Array<"restricted" | "direct">) {
    expect(sandboxMachine({ ...base, mode, accelerator: "tcg" })).toEqual({
      accel: "tcg,tb-size=64", cpu: "cortex-a72", cpus: 3, memoryMiB: 3072,
    });
  }
  expect(sandboxMachine({ ...base, mode: "protected", accelerator: "hvf" })).toEqual({
    accel: "hvf", cpu: "host", cpus: 3, memoryMiB: 3072,
  });
  expect(sandboxMachine({ ...base, mode: "protected", accelerator: "tcg", disk: false })).toEqual({
    accel: "tcg", cpu: "cortex-a72", cpus: 3, memoryMiB: 3072,
  });
  expect(sandboxMachine({ ...base, mode: "restricted", accelerator: "tcg", disk: false, arm: false })).toEqual({
    accel: "tcg", cpu: "max", cpus: 3, memoryMiB: 3072,
  });
});
