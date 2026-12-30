import { join } from "node:path";

// Both block layers must be read-only. JSON keeps commas and option-like
// segments in application paths literal. Never autodetect the image format.
export function sandboxGuestDisk(resources: string, files: Record<string, string>): string[] {
  if (!files["rootfs.squashfs"]) return [];
  const block = {
    driver: "raw", "node-name": "system", "read-only": true,
    file: { driver: "file", filename: join(resources, "rootfs.squashfs"), "read-only": true },
  };
  return ["-blockdev", JSON.stringify(block), "-device", "virtio-blk-device,drive=system"];
}
