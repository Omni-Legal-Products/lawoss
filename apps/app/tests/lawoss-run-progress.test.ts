import { expect, test } from "bun:test";
import { INPUT_SILENT_AFTER_MS, noteRunEvent, RUN_SILENT_AFTER_MS, runSilence } from "../src/lawoss/chat/run-progress";

const late = RUN_SILENT_AFTER_MS + 1;
const run = (session: string, events: [string, number, string?][]) => { for (const [type, at, id] of events) noteRunEvent("w", session, type, id, at); };

test("model prestal posielať odpoveď uprostred kroku", () => {
  run("ses_1", [["session.execution.started", 0], ["session.step.started", 10], ["session.text.started", 20]]);
  expect(runSilence("w", "ses_1", RUN_SILENT_AFTER_MS)).toBeNull();
  expect(runSilence("w", "ses_1", 20 + late)).toBe("model");
  run("ses_1", [["session.text.delta", 20 + late]]);
  expect(runSilence("w", "ses_1", 30 + late)).toBeNull();
});

test("písanie dokumentu do nástroja engine priebežne nehlási, preto sa naň čaká päť minút", () => {
  run("ses_4", [["session.execution.started", 0], ["session.step.started", 10], ["session.tool.input.started", 20, "call_1"]]);
  expect(runSilence("w", "ses_4", 20 + late)).toBeNull();
  expect(runSilence("w", "ses_4", 19 + INPUT_SILENT_AFTER_MS)).toBeNull();
  expect(runSilence("w", "ses_4", 20 + INPUT_SILENT_AFTER_MS)).toBe("input");
  // Dopísaný vstup spustí nástroj; po ňom platí pre model opäť minúta.
  const done = 100_000;
  run("ses_4", [["session.tool.input.ended", done, "call_1"], ["session.tool.called", done, "call_1"]]);
  expect(runSilence("w", "ses_4", done + INPUT_SILENT_AFTER_MS)).toBeNull();
  run("ses_4", [["session.tool.success", done, "call_1"], ["session.step.started", done]]);
  expect(runSilence("w", "ses_4", done + late)).toBe("model");
});

test("nedopísaný vstup po zlyhaní nástroja ani po novom behu ticho nezakrýva", () => {
  run("ses_5", [["session.tool.input.started", 0, "call_1"], ["session.tool.failed", 5, "call_1"]]);
  expect(runSilence("w", "ses_5", 5 + late)).toBe("model");
  run("ses_5", [["session.tool.input.started", 10, "call_2"], ["session.execution.started", 20]]);
  expect(runSilence("w", "ses_5", 20 + late)).toBe("model");
});

test("bežiaci nástroj a zhutňovanie nie sú ticho modelu", () => {
  run("ses_2", [["session.tool.called", 0, "call_1"], ["session.tool.called", 0, "call_2"], ["session.tool.success", 5, "call_1"]]);
  expect(runSilence("w", "ses_2", 10 * late)).toBeNull();
  run("ses_2", [["session.tool.failed", 10, "call_2"], ["session.compaction.started", 20]]);
  expect(runSilence("w", "ses_2", 10 * late)).toBeNull();
  run("ses_2", [["session.compaction.ended", 30]]);
  expect(runSilence("w", "ses_2", 30 + late)).toBe("model");
});

test("skončený ani nevidený beh sa neposudzuje a udalosti mimo behu čas neposunú", () => {
  run("ses_3", [["session.step.started", 0], ["session.usage.updated", late]]);
  expect(runSilence("w", "ses_3", late)).toBe("model");
  run("ses_3", [["session.execution.interrupted", late]]);
  expect(runSilence("w", "ses_3", 5 * late)).toBeNull();
  expect(runSilence("w", "ses_neznama", 5 * late)).toBeNull();
});
