import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renameSkillDirectory } from "./skill-workflow-rename.js";

let root: string, from: string, to: string;
const bytes = new Uint8Array([0, 17, 128, 255]);
const resource = (dir: string) => join(dir, "resources", "sample.bin");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lawoss-skill-rename-"));
  from = join(root, "synthetic");
  to = join(root, "workflow-assistant-synthetic");
  await mkdir(join(from, "resources"), { recursive: true });
  await writeFile(resource(from), bytes);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function failure(code = "EPERM", errno = -4048, syscall = "rename") {
  return Object.assign(new Error(code), { code, errno, syscall, path: from, dest: to });
}

function clock(platform: NodeJS.Platform = "win32") {
  let time = 0;
  const delays: number[] = [];
  return {
    platform, delays, now: () => time,
    sleep: async (ms: number) => { time += ms; delays.push(ms); },
  };
}

test("an observed Windows lock clears and the original directory moves once", async () => {
  const timer = clock();
  let attempts = 0;
  await renameSkillDirectory(from, to, { ...timer, rename: async (source, target) => {
    attempts++;
    if (attempts === 1) throw failure();
    if (attempts === 2) throw failure("EBUSY", -4082);
    await rename(source, target);
  } });
  expect(attempts).toBe(3);
  expect(timer.delays).toEqual([10, 20]);
  expect(await readdir(root)).toEqual(["workflow-assistant-synthetic"]);
  expect(new Uint8Array(await readFile(resource(to)))).toEqual(bytes);
});

test("persistent Windows denial stays an error and does not change the source", async () => {
  const timer = clock();
  const locked = failure();
  let attempts = 0;
  await expect(renameSkillDirectory(from, to, { ...timer,
    rename: async () => { attempts++; throw locked; },
  })).rejects.toBe(locked);
  expect(timer.delays).toEqual([10, 20, 40, 80, 160, 160]);
  expect(attempts).toBe(7);
  expect(await readdir(root)).toEqual(["synthetic"]);
  expect(new Uint8Array(await readFile(resource(from)))).toEqual(bytes);
});

test("a delayed timer cannot start another rename past the deadline", async () => {
  const timer = clock();
  const locked = failure();
  let attempts = 0;
  await expect(renameSkillDirectory(from, to, { ...timer,
    sleep: () => timer.sleep(501),
    rename: async () => { attempts++; throw locked; },
  })).rejects.toBe(locked);
  expect(attempts).toBe(1);
});

test("a workflow created while waiting blocks a second rename even when the new folder is empty", async () => {
  let attempts = 0;
  await expect(renameSkillDirectory(from, to, { ...clock(),
    sleep: async () => { await mkdir(to); },
    rename: async () => { attempts++; throw failure(); },
  })).rejects.toMatchObject({ status: 409, code: "workflow_exists" });
  expect(attempts).toBe(1);
  expect(await readdir(to)).toEqual([]);
  expect(new Uint8Array(await readFile(resource(from)))).toEqual(bytes);
});

test("an occupied destination is rejected before calling rename", async () => {
  await mkdir(to);
  await writeFile(join(to, "SKILL.md"), "existing");
  let attempts = 0;
  await expect(renameSkillDirectory(from, to, { ...clock(),
    rename: async () => { attempts++; },
  })).rejects.toMatchObject({ status: 409, code: "workflow_exists" });
  expect(attempts).toBe(0);
  expect(await readFile(join(to, "SKILL.md"), "utf8")).toBe("existing");
});

test("a replacement source directory is never promoted on retry", async () => {
  const locked = failure();
  let attempts = 0;
  const original = join(root, "original");
  await expect(renameSkillDirectory(from, to, { ...clock(),
    sleep: async () => { await rename(from, original); await mkdir(from); },
    rename: async () => { attempts++; throw locked; },
  })).rejects.toBe(locked);
  expect(attempts).toBe(1);
  expect(await readdir(from)).toEqual([]);
  expect(new Uint8Array(await readFile(resource(original)))).toEqual(bytes);
});

test("other systems, permission errors, other operations and unrelated failures are not retried", async () => {
  for (const [platform, error] of [
    ["darwin", failure()], ["linux", failure("EBUSY")], ["win32", failure("EACCES")],
    ["win32", failure("EPERM", -1)], ["win32", failure("EPERM", -4048, "lstat")],
    ["win32", failure("ENOENT")], ["win32", failure("EXDEV")], ["win32", failure("ENOTEMPTY")],
  ] as const) {
    const timer = clock(platform);
    let attempts = 0;
    await expect(renameSkillDirectory(from, to, { ...timer,
      rename: async () => { attempts++; throw error; },
    })).rejects.toBe(error);
    expect(attempts).toBe(1);
    expect(timer.delays).toEqual([]);
  }
});
