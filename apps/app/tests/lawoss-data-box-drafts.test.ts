import { expect, test } from "bun:test";
import { EMPTY_LEGAL_TITLE } from "../src/lawoss/domains/integrations/data-box-message";
import {
  dataBoxDraftApi, draftIdForForward, draftIdForMatter, draftIdForReply, hasDraftContent, parseDataBoxDraft, parseDataBoxDraftList,
  type DataBoxDraftInput,
} from "../src/lawoss/domains/integrations/data-box-drafts";

test("draft IDs are deterministic, host-safe and distinct per matter, reply or forward", () => {
  const a1 = draftIdForMatter("ws_1", "Spisy/2026-01");
  const a2 = draftIdForMatter("ws_1", "Spisy/2026-01");
  const b1 = draftIdForMatter("ws_1", "Spisy/2026-02");
  const r1 = draftIdForReply("ws_1", "Spisy/2026-01", "900123");
  const f1 = draftIdForForward("ws_1", "Spisy/2026-01", "900123");
  const f2 = draftIdForForward("ws_1", "", "900123");

  expect(a1).toBe(a2);
  expect(a1).toMatch(/^dr-m-[0-9a-f]{8}$/);
  expect(b1).not.toBe(a1);
  expect(r1).toMatch(/^dr-r-[0-9a-f]{8}-900123$/);
  expect(f1).toMatch(/^dr-f-[0-9a-f]{8}-900123$/);
  expect(f1).not.toBe(r1);
  expect(f2).not.toBe(f1);
  expect(f1).toMatch(/^dr-[a-zA-Z0-9_-]{4,80}$/);
});

test("hasDraftContent detects non-empty fields and ignores blank state", () => {
  const empty = {
    recipient: "",
    subject: "   ",
    files: [],
    refs: {},
    personal: false,
    title: { ...EMPTY_LEGAL_TITLE },
    messageType: "",
  };
  expect(hasDraftContent(empty)).toBe(false);
  expect(hasDraftContent({ ...empty, subject: "Výzva" })).toBe(true);
  expect(hasDraftContent({ ...empty, recipient: "soud001" })).toBe(true);
  expect(hasDraftContent({ ...empty, files: [{ path: "a.pdf", size: 10 }] })).toBe(true);
  expect(hasDraftContent({ ...empty, refs: { naseCisloJednaci: "1 C 2/2026" } })).toBe(true);
  expect(hasDraftContent({ ...empty, personal: true })).toBe(true);
  expect(hasDraftContent({ ...empty, title: { ...EMPTY_LEGAL_TITLE, zakon: "99" } })).toBe(true);
  expect(hasDraftContent({ ...empty, messageType: "I" })).toBe(true);
});

test("parseDataBoxDraft and dataBoxDraftApi validate payloads and encode queries", async () => {
  const raw = {
    id: "dr-m-0123abcd",
    workspaceId: "ws_1",
    matterPath: "Spisy/Novák",
    matterTitle: "Novák",
    sender: "ds-1",
    recipient: "snkabbm",
    pickedRecipient: { id: "snkabbm", name: "Městský soud v Praze", ic: "00215660", type: "OVM", address: "Praha", publicAuthority: true },
    subject: "Vyjádření",
    files: [{ path: "Spisy/Novák/podani.pdf", size: 1200 }, { bad: true }],
    refs: { naseCisloJednaci: "N-1", badNum: 12 },
    personal: true,
    title: { zakon: "99", rok: "1963", paragraf: "42", odstavec: "", pismeno: "" },
    messageType: "E",
    updatedAt: 1700000000000,
  };
  const parsed = parseDataBoxDraft(raw);
  expect(parsed).toMatchObject({
    id: "dr-m-0123abcd",
    subject: "Vyjádření",
    files: [{ path: "Spisy/Novák/podani.pdf", size: 1200 }],
    refs: { naseCisloJednaci: "N-1" },
    personal: true,
    messageType: "E",
  });
  expect(parseDataBoxDraftList({ drafts: [raw, { id: "invalid" }] })).toHaveLength(1);

  const calls: { method: string; suffix: string; body?: unknown }[] = [];
  const api = dataBoxDraftApi(async (method, suffix, body) => {
    calls.push({ method, suffix, body });
    if (method === "GET") return { drafts: [raw] };
    if (method === "POST") return { draft: raw };
    return { deleted: true };
  });

  await api.list({ workspaceId: "ws_1", matterPath: "Spisy/Novák" });
  await api.save(raw as DataBoxDraftInput);
  await api.remove("dr-m-0123abcd");

  expect(calls.map((c) => [c.method, c.suffix])).toEqual([
    ["GET", "/koncepty?workspaceId=ws_1&spis=Spisy%2FNov%C3%A1k"],
    ["POST", "/koncepty"],
    ["DELETE", "/koncepty/dr-m-0123abcd"],
  ]);
});

test("reopening waits for the newest queued edit, while other drafts remain writable", async () => {
  const first = parseDataBoxDraft({
    id: "dr-m-0123abcd", workspaceId: "ws_1", matterPath: "case", matterTitle: "Case", subject: "A",
  });
  if (!first) throw new Error("Missing test draft");
  const started = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<void>();
  const calls: string[] = [];
  let stored = first;
  const request = async (method: string, _suffix: string, body?: unknown) => {
    if (method === "GET") {
      calls.push("read");
      return { drafts: [stored] };
    }
    const draft = parseDataBoxDraft(body);
    if (!draft) throw new Error("Invalid draft");
    calls.push(draft.subject);
    if (draft.subject === "A") {
      started.resolve();
      await slow.promise;
    }
    if (draft.id === first.id) stored = draft;
    return { draft };
  };
  const api = dataBoxDraftApi(request);
  const saving = api.save(first);
  await started.promise;
  const pending = api.save({ ...first, subject: "B" });
  const latest = api.save({ ...first, subject: "C" });
  const reopened = dataBoxDraftApi(request).list({ workspaceId: first.workspaceId }, first.id);
  await api.save({ ...first, id: "dr-m-1234bcde", subject: "Other" });
  expect(calls).toEqual(["A", "Other"]);
  slow.resolve();
  await Promise.all([saving, pending, latest]);
  expect((await reopened)[0]?.subject).toBe("C");
  expect(calls).toEqual(["A", "Other", "C", "read"]);
});
