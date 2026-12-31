import { join } from "node:path";
import type { Accelerator } from "../agent-sandbox/acceleration.js";
import type { SandboxMode } from "./sandbox-runtime-pool.js";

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

// Size the translation cache independently of guest RAM. The engine's code
// working set repeatedly fills the small cache used by ordinary scripts.
export function sandboxMachine(input: {
  mode: SandboxMode; accelerator: Accelerator; arm: boolean; disk: boolean; memoryMiB: number; cpus: number;
}) {
  const { mode, accelerator, arm, disk, memoryMiB, cpus } = input;
  if (accelerator !== "tcg") return { accel: accelerator, cpu: "host", memoryMiB, cpus };
  if (disk && arm && mode === "protected") {
    // Expose LSE atomics to the guest with Neoverse N1. Reserve room for
    // desktop review windows without cutting the two-engine RAM budget.
    return { accel: "tcg,tb-size=144", cpu: "neoverse-n1", memoryMiB: Math.min(640, memoryMiB), cpus: Math.min(2, cpus) };
  }
  return { accel: disk ? "tcg,tb-size=64" : "tcg", cpu: arm ? "cortex-a72" : "max", memoryMiB, cpus };
}
