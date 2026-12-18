import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { exportSkillFolder, readSkillArchive } from "./workspace-archive.mjs";

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) ? (crc >>> 1) ^ 0xedb88320 : (crc >>> 1);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeCustomZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const data = entry.data;
    const method = entry.compressed ? 8 : 0;
    const compressed = entry.compressed ? zlib.deflateRawSync(data) : data;
    const reportedUncompressedSize = entry.reportedUncompressedSize ?? data.length;
    const checksum = crc32(data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(reportedUncompressedSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(reportedUncompressedSize, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

describe("workspace-archive bounds", () => {
  it("exports and reads a valid skill zip", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "lw-archive-ok-"));
    try {
      const skillDir = path.join(dir, "my-skill");
      await writeFile(path.join(dir, "unused.txt"), "x").catch(() => {});
      const { mkdir } = await import("node:fs/promises");
      await mkdir(skillDir, { recursive: true });
      await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: my-skill\ndescription: ok\n---\nBody\n");
      const zipPath = path.join(dir, "my-skill.zip");
      await exportSkillFolder({ skillDir, skillName: "my-skill", outputPath: zipPath });
      const parsed = await readSkillArchive(zipPath);
      assert.equal(parsed.folderName, "my-skill");
      assert.equal(parsed.files.length, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects entries exceeding MAX_ENTRY_UNCOMPRESSED_BYTES and tampered deflate bombs", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "lw-archive-bomb-"));
    try {
      const bomb = Buffer.alloc(26 * 1024 * 1024);
      const headerReportedPath = path.join(dir, "header-bomb.zip");
      await writeFile(headerReportedPath, makeCustomZip([
        { name: "SKILL.md", data: Buffer.from("---\nname: bomb\n---\n"), compressed: false },
        { name: "payload.bin", data: bomb, compressed: true },
      ]));
      await assert.rejects(readSkillArchive(headerReportedPath), /exceeds uncompressed size limit/);

      const tamperedPath = path.join(dir, "tampered-bomb.zip");
      await writeFile(tamperedPath, makeCustomZip([
        { name: "SKILL.md", data: Buffer.from("---\nname: bomb\n---\n"), compressed: false },
        { name: "payload.bin", data: bomb, compressed: true, reportedUncompressedSize: 16 },
      ]));
      await assert.rejects(readSkillArchive(tamperedPath));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
