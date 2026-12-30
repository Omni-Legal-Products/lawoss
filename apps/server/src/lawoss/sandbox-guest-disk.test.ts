import { join } from "node:path";
import { expect, test } from "bun:test";
import { sandboxGuestDisk } from "./sandbox-guest-disk.js";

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
