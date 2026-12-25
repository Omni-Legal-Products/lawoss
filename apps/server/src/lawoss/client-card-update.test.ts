import { expect, test } from "bun:test";
import { ClientCardError, planClientCardUpdate } from "./client-card-update.js";

const CARD = "---\r\nokf: 1\r\ntitle: \"1olej copy\"\r\nclient_type: fo\r\nico: \"\"\r\n---\r\n# Karta\r\n";

test("writes only the given fields, keeps CRLF, the rest byte for byte, and lists old → new", () => {
  const plan = planClientCardUpdate(CARD, { legal_name: "Kallisto s.r.o.", ico: "46946373", client_type: "po", country: "sk",
    registry_status: "verified", registry_source: "ORSR; RPO", registry_retrieved_at: "2026-12-19T18:51:53+01:00" });
  expect(plan.rows).toEqual([
    { field: "legal_name", before: "", after: "Kallisto s.r.o." },
    { field: "ico", before: "", after: "46946373" },
    { field: "client_type", before: "fo", after: "po" },
    { field: "country", before: "", after: "SK" },
    { field: "registry_status", before: "", after: "verified" },
    { field: "registry_source", before: "", after: "ORSR; RPO" },
    { field: "registry_retrieved_at", before: "", after: "2026-12-19T18:51:53+01:00" },
  ]);
  expect(plan.next.startsWith("---\r\nokf: 1\r\ntitle: \"1olej copy\"\r\nclient_type: \"po\"\r\nico: \"46946373\"\r\n")).toBe(true);
  expect(plan.next.endsWith("registry_retrieved_at: \"2026-12-19T18:51:53+01:00\"\r\n---\r\n# Karta\r\n")).toBe(true);
});

test("unchanged values are no rows; an identifying change drops a verified status", () => {
  const verified = planClientCardUpdate(CARD, { legal_name: "Kallisto s.r.o.", registry_status: "verified", registry_source: "ORSR" }).next;
  expect(planClientCardUpdate(verified, { legal_name: "Kallisto s.r.o." }).rows).toEqual([]);
  expect(planClientCardUpdate(verified, { address: "Hlavná 88/71, Košice" }).rows.map(row => row.field)).toEqual(["address", "registry_status"]);
});

test("refuses verified without a source and a header it cannot change safely", () => {
  expect(() => planClientCardUpdate(CARD, { registry_status: "verified" })).toThrow(ClientCardError);
  expect(() => planClientCardUpdate("# bez hlavičky\n", { ico: "1" })).toThrow(ClientCardError);
  expect(() => planClientCardUpdate("---\nacts_by:\n  - A\n---\n", { acts_by: "B" })).toThrow(ClientCardError);
});

test("an identifier of a natural person stays in identifier", () => {
  const plan = planClientCardUpdate("---\nidentifier: \"X1\"\n---\n", { ico: "X2" });
  expect(plan.rows).toEqual([{ field: "identifier", before: "X1", after: "X2" }]);
});
