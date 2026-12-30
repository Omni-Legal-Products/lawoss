import { expect, spyOn, test } from "bun:test";
import type { MatterInput } from "../../../lawoss/okf/read";
import { inputCounts } from "../src/lawoss/lite/client-cards";
import { folderInputs, unfiledInputs } from "../src/lawoss/lite/inputs-model";

const row = (id: string, original: string, state = "pending") => `| ${id} | 2026-12-29 | SYN | ${original} | ${state} | |\n`;
const inherited = (content: string, path = "C/VSTUPY.md") => ({ path, content, scope: "client" as const });

// Count only splits of the complete synthetic register, independent of CPU speed.
function scans(content: string, project: () => unknown): number {
  const split = spyOn(String.prototype, "split");
  try {
    project();
    return split.mock.contexts.filter((value) => value === content).length;
  } finally {
    split.mockRestore();
  }
}

test("počet spracovaní spoločného VSTUPY.md nezávisí od počtu prípadov", () => {
  const content = row("IN-1", "00_Inbox/a.pdf") + row("IN-2", "00_Inbox/b.pdf", "processed");
  const inputs = Array.from({ length: 80 }, (_, i) => ({ path: `C/M${i}`, records: [], inheritedIntakes: [inherited(content)] }));
  const clients = [{ path: "C", intake: inherited(content), inboxFiles: ["C/00_Inbox/a.pdf", "C/00_Inbox/b.pdf", "C/00_Inbox/c.pdf"] }];
  const data = { inputs, clients, matters: [] };
  expect(unfiledInputs(data).map((entry) => entry.id)).toEqual(["IN-1", ""]);
  expect(inputCounts(inputs, [], clients)).toEqual({ processed: 1, waiting: 0, unfiled: 2 });
  expect(scans(content, () => unfiledInputs(data))).toBeLessThanOrEqual(2);
  expect(scans(content, () => inputCounts(inputs, [], clients))).toBeLessThanOrEqual(3);
  expect(scans(content, () => folderInputs({ inputs }))).toBe(0);
});

test("pri A/B/A rozhoduje posledný riadok každého ID, poradie určí prvý a súbory ostanú evidované", () => {
  const a = row("1", "old.pdf") + row("", "empty.pdf") + row("1", "a.pdf");
  const b = row("1", "b.pdf") + row("2", "other.pdf") + row("3", "00_Inbox/done.pdf", "processed");
  const inputs: MatterInput[] = [
    { path: "C/M1", records: [], intake: row("1", "own.pdf"), inheritedIntakes: [inherited(a)] },
    { path: "C/M2", records: [], inheritedIntakes: [inherited(a), inherited(b), inherited(a), inherited(a, "D/VSTUPY.md")] },
  ];
  const clients = [{ path: "C", inboxFiles: ["C/00_Inbox/done.pdf"] }];
  const current = () => unfiledInputs({ inputs, clients, matters: [] }).map(({ original }) => original);
  expect(current()).toEqual(["own.pdf", "a.pdf", "empty.pdf", "other.pdf", "a.pdf", "empty.pdf"]);
  expect(inputCounts(inputs, [], clients)).toEqual({ processed: 0, waiting: 0, unfiled: 6 });
  inputs[0]!.inheritedIntakes = [inherited(b)];
  inputs[1]!.inheritedIntakes = [inherited(b)];
  expect(current()).toEqual(["own.pdf", "b.pdf", "other.pdf"]);
  expect(inputCounts(inputs, [], clients)).toEqual({ processed: 1, waiting: 0, unfiled: 3 });
});

test("vlastný register medzi dvoma zdedenými s rovnakou cestou nemení prednosť posledného zdroja", () => {
  for (const path of ["", "client"]) {
    const source = inherited(row("1", "https://example.invalid/a"), path ? `${path}/VSTUPY.md` : "VSTUPY.md");
    const inputs: MatterInput[] = [
      { path: "M1", records: [], inheritedIntakes: [source] },
      { path, records: [], intake: row("1", "https://example.invalid/b") },
      { path: "M2", records: [], inheritedIntakes: [source] },
    ];
    expect(inputCounts(inputs, [path])).toEqual({ processed: 0, waiting: 0, unfiled: 1 });
    if (path) expect(unfiledInputs({ inputs, matters: [] }).map((entry) => entry.original)).toEqual(["https://example.invalid/a"]);
  }
});
