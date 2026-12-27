import { expect, test } from "bun:test";
import type { UIMessage } from "ai";
import { createTranscriptTargetReader, deriveOpenTargets } from "../src/react-app/domains/session/artifacts/open-target";

const message = (id: string, ...parts: UIMessage["parts"]): UIMessage => ({ id, role: "assistant", parts });
const text = (value: string) => ({ type: "text" as const, text: value });
const tool = (output: unknown) => ({
  type: "dynamic-tool" as const, toolName: "read", toolCallId: "call", state: "output-available" as const,
  input: { path: "input.docx" }, output,
});

test("pri dopĺňaní odpovede sa nemení poradie ani prednosť súborov s rovnakou cestou", () => {
  const read = createTranscriptTargetReader();
  const first = message("1", text("A.pdf B.pdf"));
  const writes = message("2", { ...tool({ path: "b.pdf" }), toolName: "write", input: { path: "a.pdf" } });
  const last = message("3", text("C.pdf"));
  for (const list of [[first, writes, last], [first, writes, last], [last, first], [writes, first], [first, first], []]) {
    expect(read(list)).toEqual(deriveOpenTargets(list));
  }
  expect(read([first, writes, last]).map(t => t.value)).toEqual(["a.pdf", "b.pdf", "C.pdf"]);
});

test("rovnaké ID, zmena roly, textu aj rozpracovaného nástroja vždy vrátia aktuálne ciele", () => {
  const read = createTranscriptTargetReader();
  const answer = text("old.pdf");
  const part = tool("https://first.example/test");
  const item = message("same", answer, part);
  const check = () => expect(read([item])).toEqual(deriveOpenTargets([item]));
  check();
  answer.text = "new.pdf";
  check();
  item.role = "user";
  check();
  part.output = "https://next.example/test";
  check();
  part.toolName = "grep";
  check();
  part.toolName = "write";
  const metadata = { path: "third.txt" };
  part.output = metadata;
  check();
  metadata.path = "fourth.txt";
  check();
  part.input.path = "different.docx";
  check();
  item.parts = [text("https://next.example/test")];
  check();
  expect(read([message("same", text("new-session.pdf"))]).map(t => t.value)).toEqual(["new-session.pdf"]);
});

test("výsledok overenia súboru ani úprava cieľa sa neprenesú do ďalšieho čítania", () => {
  const read = createTranscriptTargetReader();
  const messages = [message("1", text("draft.pdf"), tool("https://site.example/page"))];
  for (const target of read(messages)) {
    target.exists = true;
    target.value = "changed";
  }
  expect(read(messages)).toEqual(deriveOpenTargets(messages));
  const user = { ...messages[0]!, role: "user" as const };
  expect(deriveOpenTargets([user], { includeFileMentions: true })).toHaveLength(2);
  expect(read([user])).toHaveLength(1);
});

test("nezmenené časti sa pri ďalšom tokene opakovane neprehľadávajú", () => {
  const read = createTranscriptTargetReader();
  const old = message("1", text("draft.pdf"), tool("https://other.example"));
  const original = String.prototype.matchAll;
  let scans = 0;
  try {
    String.prototype.matchAll = function (regexp: RegExp) {
      scans++;
      return original.call(this, regexp);
    };
    read([old, message("2", text("a"))]);
    const cold = scans;
    scans = 0;
    read([old, message("2", text("ab"))]);
    expect(scans).toBeGreaterThan(0);
    expect(scans).toBeLessThan(cold);
  } finally {
    String.prototype.matchAll = original;
  }
});
