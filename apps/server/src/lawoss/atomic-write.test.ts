import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { receiveRequestFile } from "../file-upload.js";
import { atomicWrite, writeExclusive } from "./atomic-write.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "lawoss-atomic-write-"));
  roots.push(root);
  const target = join(root, "note.md");
  await writeFile(target, "original");
  return { root, target };
}

test("failed exclusive creation leaves the other writer's temporary bytes alone", async () => {
  const { target } = await fixture();
  const tmp = target + ".tmp-other";
  await writeFile(tmp, "other");
  await expect(writeExclusive(tmp, file => file.writeFile("replacement"), 0o600)).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(tmp, "utf8")).toBe("other");
});

test("a failed write or late cancellation leaves only the previous version", async () => {
  const { root, target } = await fixture();
  const controller = new AbortController();
  const failure = new Error("write interrupted");
  await expect(atomicWrite(target, async file => {
    await file.writeFile("partial");
    throw failure;
  })).rejects.toBe(failure);
  await expect(atomicWrite(target, file => file.writeFile("replacement"), {
    signal: controller.signal, beforeRename: async () => controller.abort(failure),
  })).rejects.toBe(failure);
  expect(await readdir(root)).toEqual(["note.md"]);
  expect(await readFile(target, "utf8")).toBe("original");
});

test("binary upload appends each chunk and stops on an idle client disconnect", async () => {
  const { root, target } = await fixture();
  const upload = (request: Request) =>
    atomicWrite(target, file => receiveRequestFile(request, file, 4), { signal: request.signal });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([0, 255]));
      controller.enqueue(new Uint8Array([128, 10]));
      controller.close();
    },
  });
  await upload(new Request("http://local/upload", { method: "POST", body }));
  const expected = new Uint8Array([0, 255, 128, 10]);
  expect(new Uint8Array(await readFile(target))).toEqual(expected);

  const controller = new AbortController();
  let cancelled = false;
  const idle = new ReadableStream<Uint8Array>({
    pull() { controller.abort(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const request = new Request("http://local/upload", { method: "POST", signal: controller.signal, body: idle });
  await expect(upload(request)).rejects.toThrow();
  expect(cancelled).toBe(true);
  expect(request.body?.locked).toBe(false);
  expect(await readdir(root)).toEqual(["note.md"]);
  expect(new Uint8Array(await readFile(target))).toEqual(expected);
});

test("a close error preserves the primary write failure and releases the temporary path", async () => {
  const { root, target } = await fixture();
  const writeError = new Error("write interrupted");
  const closeError = new Error("close failed");
  await expect(atomicWrite(target, async file => {
    const close = file.close.bind(file);
    file.close = async () => {
      await close();
      throw closeError;
    };
    throw writeError;
  })).rejects.toMatchObject({ errors: [writeError, closeError] });
  expect(await readdir(root)).toEqual(["note.md"]);
  expect(await readFile(target, "utf8")).toBe("original");
});
