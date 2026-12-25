import { expect, test } from "bun:test";
import { isRunSilent, noteRunEvent, RUN_SILENT_AFTER_MS } from "../src/lawoss/chat/run-progress";

const late = RUN_SILENT_AFTER_MS + 1;
const run = (session: string, events: [string, number, string?][]) => { for (const [type, at, id] of events) noteRunEvent("w", session, type, id, at); };

test("model prestal posielať vstup nástroja uprostred kroku", () => {
  run("ses_1", [["session.execution.started", 0], ["session.step.started", 10], ["session.tool.input.started", 20, "call_1"]]);
  expect(isRunSilent("w", "ses_1", RUN_SILENT_AFTER_MS)).toBe(false);
  expect(isRunSilent("w", "ses_1", 20 + late)).toBe(true);
  run("ses_1", [["session.tool.input.delta", 20 + late, "call_1"]]);
  expect(isRunSilent("w", "ses_1", 30 + late)).toBe(false);
});

test("bežiaci nástroj a zhutňovanie nie sú ticho modelu", () => {
  run("ses_2", [["session.tool.called", 0, "call_1"], ["session.tool.called", 0, "call_2"], ["session.tool.success", 5, "call_1"]]);
  expect(isRunSilent("w", "ses_2", 10 * late)).toBe(false);
  run("ses_2", [["session.tool.failed", 10, "call_2"], ["session.compaction.started", 20]]);
  expect(isRunSilent("w", "ses_2", 10 * late)).toBe(false);
  run("ses_2", [["session.compaction.ended", 30]]);
  expect(isRunSilent("w", "ses_2", 30 + late)).toBe(true);
});

test("skončený ani nevidený beh sa neposudzuje a udalosti mimo behu čas neposunú", () => {
  run("ses_3", [["session.step.started", 0], ["session.usage.updated", late]]);
  expect(isRunSilent("w", "ses_3", late)).toBe(true);
  run("ses_3", [["session.execution.interrupted", late]]);
  expect(isRunSilent("w", "ses_3", 5 * late)).toBe(false);
  expect(isRunSilent("w", "ses_neznama", 5 * late)).toBe(false);
});
