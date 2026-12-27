// LAWOSS spec 89 (MČ 19. 12. 2026): hostiteľ sleduje podpísanú kópiu, o ktorú asistent požiadal Chevron7.
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { mkdtemp, mkdir, rm, writeFile, appendFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createChevron7Watch, watchTarget } from "./lawoss-chevron7-watch.mjs";

async function client() {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "lawoss-c7-watch-")));
  const root = path.join(base, "klient");
  await mkdir(path.join(root, "zmluvy"), { recursive: true });
  return { base, root, done: () => rm(base, { recursive: true, force: true }) };
}

const VALID = { status: "validated", validationState: "valid", fullyValid: true, signatureCount: 1 };

test("sleduje len PDF v priečinku klienta", async () => {
  const { base, root, done } = await client();
  try {
    assert.deepEqual(await watchTarget(path.join(root, "zmluvy", "a_podpisane.pdf"), root), { root, file: path.join(root, "zmluvy", "a_podpisane.pdf") });
    assert.equal(await watchTarget(path.join(base, "a_podpisane.pdf"), root), null);
    assert.equal(await watchTarget(path.join(root, "..", "a_podpisane.pdf"), root), null);
    assert.equal(await watchTarget(path.join(root, "a_podpisane.asice"), root), null);
    assert.equal(await watchTarget("a_podpisane.pdf", root), null);
    assert.equal(await watchTarget(path.join(root, "chyba", "a.pdf"), root), null);
  } finally { await done(); }
});

test("počká na dopísanú kópiu, overí ju a ohlási raz", async () => {
  const { root, done } = await client();
  const file = path.join(root, "zmluvy", "a_podpisane.pdf");
  const checked = [];
  const notified = [];
  const watch = createChevron7Watch({ interval: 10, validate: async (target, clientRoot) => { checked.push([target, clientRoot]); return VALID; }, notify: result => notified.push(result) });
  try {
    const first = watch.watch(file, root);
    const joined = watch.watch(file, root);
    await new Promise(resolve => setTimeout(resolve, 30));
    await writeFile(file, "%PDF-1.7\n");
    await new Promise(resolve => setTimeout(resolve, 5));
    await appendFile(file, "%%EOF\n");
    const [result, again] = await Promise.all([first, joined]);
    assert.deepEqual(result, { status: "signed", output: path.join("zmluvy", "a_podpisane.pdf"), validation: VALID });
    assert.deepEqual(again, result);
    assert.deepEqual(checked, [[file, root]]);
    assert.equal(notified.length, 1);
  } finally { watch.dispose(); await done(); }
});

test("čaká, kým CLI nie je obsadené, a nepodpis neprehlási za PDF", async () => {
  const { root, done } = await client();
  const file = path.join(root, "b_podpisane.pdf");
  let calls = 0;
  const watch = createChevron7Watch({ interval: 5, timeout: 200, validate: async () => (++calls < 3 ? { status: "busy" } : VALID) });
  try {
    await writeFile(file, "%PDF-1.7\n%%EOF\n");
    assert.equal((await watch.watch(file, root)).validation, VALID);
    assert.equal(calls, 3);
    const text = path.join(root, "c_podpisane.pdf");
    await writeFile(text, "nie je pdf");
    assert.deepEqual(await watch.watch(text, root), { status: "timeout" });
  } finally { watch.dispose(); await done(); }
});

test("najviac štyri sledovania naraz a zrušenie pri ukončení", async () => {
  const { root, done } = await client();
  const watch = createChevron7Watch({ interval: 5, validate: async () => VALID });
  try {
    const running = [1, 2, 3, 4].map(index => watch.watch(path.join(root, `${index}.pdf`), root));
    assert.deepEqual(await watch.watch(path.join(root, "5.pdf"), root), { status: "busy" });
    watch.dispose();
    for (const result of await Promise.all(running)) assert.deepEqual(result, { status: "cancelled" });
  } finally { await done(); }
});

test("completed polls release their abort listeners before a later disposal", async t => {
  const { root, done } = await client();
  const signals = t.mock.getter(AbortController.prototype, "signal");
  let tick = 0;
  const watch = createChevron7Watch({ interval: 1, timeout: 5, now: () => tick++, validate: async () => VALID });
  try {
    assert.deepEqual(await watch.watch(path.join(root, "missing.pdf"), root), { status: "timeout" });
    const signal = signals.mock.calls[0].result;
    assert.equal(signal.aborted, false);
    assert.equal(getEventListeners(signal, "abort").length, 0);
    watch.dispose();
    assert.equal(signal.aborted, true);
  } finally { watch.dispose(); await done(); }
});

test("disposal during a file probe does not subscribe to an already aborted signal", async t => {
  const { root, done } = await client();
  const signals = t.mock.getter(AbortController.prototype, "signal");
  let tick = 0;
  const watch = createChevron7Watch({ interval: 1, timeout: 5, validate: async () => VALID, now: () => {
    if (++tick === 2) watch.dispose();
    return tick;
  } });
  try {
    assert.deepEqual(await watch.watch(path.join(root, "missing.pdf"), root), { status: "cancelled" });
    assert.equal(getEventListeners(signals.mock.calls[0].result, "abort").length, 0);
  } finally { watch.dispose(); await done(); }
});

test("disposal during a busy retry cancels the timer without another validation", async t => {
  const { root, done } = await client();
  const file = path.join(root, "signed.pdf");
  let calls = 0;
  const watch = createChevron7Watch({ interval: 1, validate: async () => (++calls === 1 ? { status: "busy" } : VALID) });
  const add = AbortSignal.prototype.addEventListener;
  t.mock.method(AbortSignal.prototype, "addEventListener", function (type, listener, options) {
    add.call(this, type, listener, options);
    if (type === "abort" && calls === 1) queueMicrotask(() => watch.dispose());
  });
  try {
    await writeFile(file, "%PDF-1.7\n%%EOF\n");
    assert.deepEqual(await watch.watch(file, root), { status: "cancelled" });
    assert.equal(calls, 1);
  } finally { watch.dispose(); await done(); }
});

test("late validation after disposal cannot report a signed result", async () => {
  const { root, done } = await client();
  const file = path.join(root, "signed.pdf");
  const notices = [];
  const watch = createChevron7Watch({ interval: 1, validate: async () => {
    watch.dispose();
    return VALID;
  }, notify: result => notices.push(result) });
  try {
    await writeFile(file, "%PDF-1.7\n%%EOF\n");
    assert.deepEqual(await watch.watch(file, root), { status: "cancelled" });
    assert.deepEqual(notices, []);
  } finally { watch.dispose(); await done(); }
});
