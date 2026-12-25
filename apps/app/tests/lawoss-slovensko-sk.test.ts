// LAWOSS #722: odpovede servera pre schránku slovensko.sk sa zúžia na polia, ktoré appka ukazuje; kľúč nikdy.
import { expect, test } from "bun:test";
import { LegalworkServerError } from "@/app/lib/legalwork-server";
import { inboxOf, mailboxApi, mailboxErrorKey, parseMailboxes, productionAvailable } from "@/lawoss/domains/integrations/slovensko-sk";
import { newMailbox } from "@/lawoss/domains/integrations/slovensko-sk-card";

test("mailbox list keeps only known fields and drops malformed entries", () => {
  const answer = { environments: ["fix"], accounts: [
    { id: "sk-000000000001", label: "Kancelária", environment: "fix", gatewayUrl: "https://brana.example.com/", sub: "ico://sk/1", credentialState: "ok", privateKeyPem: "TAJNE" },
    { id: 7, label: "zlé" },
  ] };
  const parsed = parseMailboxes(answer);
  expect(parsed).toEqual([{ id: "sk-000000000001", label: "Kancelária", environment: "fix", gatewayUrl: "https://brana.example.com/", sub: "ico://sk/1", obo: null, credentialState: "ok" }]);
  expect(JSON.stringify(parsed)).not.toContain("TAJNE");
  expect(productionAvailable(answer)).toBe(false);
  expect(productionAvailable({ environments: ["fix", "prod"] })).toBe(true);
});

test("the inbox is the system Inbox folder, and alpha forms always submit FIX", () => {
  expect(inboxOf([{ id: 2, name: "Moje", system: false }, { id: 1, name: "Inbox", system: true }])?.id).toBe(1);
  expect(inboxOf([{ id: 2, name: "Moje", system: false }])).toBeNull();
  const form = { label: " K ", environment: "prod" as const, gatewayUrl: " https://b/ ", sub: "ico://sk/1", obo: " ", privateKeyPem: "K" };
  expect(newMailbox(form, false)).toEqual({ label: "K", environment: "fix", gatewayUrl: "https://b/", sub: "ico://sk/1", privateKeyPem: "K" });
});

test("import goes to the selected case and gateway codes map to static keys", async () => {
  const calls: unknown[] = [];
  const api = mailboxApi(async (method, suffix, body) => { calls.push([method, suffix, body]); return { status: "imported", inputId: "IN-002", folder: "x" }; });
  expect(await api.importMessage("sk-000000000001", 42, "ws_1", "Spisy/2026-001")).toEqual({ status: "imported", inputId: "IN-002", folder: "x" });
  expect(calls).toEqual([["POST", "/sk-000000000001/spravy/42/import", { workspaceId: "ws_1", spis: "Spisy/2026-001" }]]);
  expect(mailboxErrorKey(new LegalworkServerError(503, "slovensko_sk_gateway_unavailable", "x"))).toBe("lawoss.slovensko_sk.error_unavailable");
  expect(mailboxErrorKey(new Error("x"))).toBe("lawoss.slovensko_sk.error_generic");
});
