import { expect, test } from "bun:test";
import { mailDay, writtenDay } from "./document-day.js";

test("the signing place and day is read in Slovak and Czech", () => {
  expect(writtenDay("Zmluva\nV Košiciach dňa 3. marca 2026\n_____")).toBe("2026-03-03");
  expect(writtenDay("V Bratislave, dňa 12.03.2026 podpísané")).toBe("2026-03-12");
  expect(writtenDay("Ve Zlíně dne 5. července 2025")).toBe("2025-07-05");
  expect(writtenDay("V Brně dne 5. června 2025")).toBe("2025-06-05");
  expect(writtenDay("Vo Zvolene dňa 1.\u00a02.\u00a02026")).toBe("2026-02-01");
  expect(writtenDay("Okresný súd\nBratislava, 7. 8. 2026\nVec")).toBe("2026-08-07");
});

test("all month names of both languages map to their month", () => {
  const sk = ["januára", "februára", "marca", "apríla", "mája", "júna", "júla", "augusta", "septembra", "októbra", "novembra", "decembra"];
  const cs = ["ledna", "února", "března", "dubna", "května", "června", "července", "srpna", "září", "října", "listopadu", "prosince"];
  for (const names of [sk, cs]) expect(names.map((name) => writtenDay(`V Prahe dňa 9. ${name} 2025`)?.slice(5, 7))).toEqual(names.map((_, i) => String(i + 1).padStart(2, "0")));
});

test("anything ambiguous stays without a date", () => {
  expect(writtenDay("V Košiciach dňa 3. 3. 2026\nV Prahe dňa 5. 3. 2026")).toBeUndefined();
  expect(writtenDay("podľa zmluvy uzavretej v Košiciach dňa 3. 3. 2020")).toBeUndefined();
  expect(writtenDay("Splatnosť 3. 3. 2026, V Košiciach dňa ________")).toBeUndefined();
  expect(writtenDay("V Košiciach dňa 31. 2. 2026")).toBeUndefined();
  expect(writtenDay("Faktúra vystavená 3. 3. 2026")).toBeUndefined();
});

test("both signatures on the same day are one date", () => {
  expect(writtenDay("V Košiciach dňa 3. 3. 2026      V Košiciach dňa 3. marca 2026")).toBe("2026-03-03");
});

test("an email carries the sender's own day from its header only", () => {
  expect(mailDay("From: a@example.com\r\nDate: Tue, 3 Mar 2026 23:30:00 -0500\r\n\r\nText")).toBe("2026-03-03");
  expect(mailDay("From: a@example.com\r\n\r\nDate: Tue, 3 Mar 2026 10:00:00 +0100")).toBeUndefined();
});
