/** Od zod 4.4 neprejde chýbajúci kľúč s `z.unknown()` a od 4.5 čas bez sekúnd; tieto vstupy appka prijíma ďalej. */
import { expect, test } from "bun:test";
import { CalendarValueSchema } from "@legalwork/types/calendar";
import { calendarEventsInput } from "../connectors/calendar.js";
import { channelMessage } from "../host-channel-schema.js";
import { managedSettingsFileSchema } from "../managed-engine-settings.js";
import { deliverySchema } from "./deadlines/schema.js";
import { summarySchema } from "./documents/validation.js";

test("chýbajúca nepovinná hodnota neznámeho typu prejde", () => {
  expect(channelMessage.safeParse({ type: "result", id: 1, ok: true }).success).toBe(true);
  expect(managedSettingsFileSchema.safeParse({ version: 2, workspaces: {} }).success).toBe(true);
  const source = { file: "a.txt", documentId: "1", url: "", date: "", type: "", summary: "" };
  expect(summarySchema.shape.sources.safeParse([source]).success).toBe(true);
});

test("čas s posunom bez sekúnd prejde", () => {
  const time = "2026-12-24T10:15+01:00";
  expect(CalendarValueSchema.safeParse(time).success).toBe(true);
  expect(deliverySchema.shape.occurredAt.safeParse(time).success).toBe(true);
  expect(calendarEventsInput.shape.timeMin.safeParse(time).success).toBe(true);
  expect(deliverySchema.shape.occurredAt.safeParse("2026-12-24T10:15").success).toBe(false);
});
