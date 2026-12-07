// LAWOSS: panel Datové schránky v Nastaveniach › Integrácie. Syntetické údaje.
import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LegalworkServerError } from "../src/app/lib/legalwork-server";
import { t } from "../src/i18n";
import cs from "../src/i18n/locales/cs";
import de from "../src/i18n/locales/de";
import en from "../src/i18n/locales/en";
import sk from "../src/i18n/locales/sk";
import { DatoveSchrankyPanel, type DatoveSchrankyPanelProps } from "../src/lawoss/domains/integrations/datove-schranky-card";
import { dataBoxApi, dataBoxErrorKey, parseBoxes, passwordHint, productionAvailable, type DataBoxView } from "../src/lawoss/domains/integrations/datove-schranky";
import { datoveSchrankyCs, datoveSchrankyDe, datoveSchrankyEn, datoveSchrankySk } from "../src/lawoss/i18n/datove-schranky";

const now = new Date("2026-12-01T10:00:00.000Z");
const box: DataBoxView = {
  id: "ds-0123456789ab", label: "Kancelář", environment: "production", username: "syntuser", ownDbId: "adv0001", ownName: "Advokát Zkušební",
  allowSend: false, passwordSavedAt: "2026-11-20T10:00:00.000Z", credentialState: "ok",
};
const noop = () => {};
function render(overrides: Partial<DatoveSchrankyPanelProps>) {
  return renderToStaticMarkup(React.createElement(DatoveSchrankyPanel, {
    locale: "cs", now, boxes: [], busy: false, available: true, productionAvailable: true, error: null, notice: null, restartHint: false,
    onAdd: noop, onToggleSend: noop, onRemove: noop, onPassword: noop, ...overrides,
  }));
}

test("an empty panel offers the form with one password field, says where the password lives and warns about delivery", () => {
  const html = render({});
  expect(html).toContain("Datové schránky");
  expect(html).toContain("Není připojena žádná datová schránka.");
  expect(html).toContain("Uložit a ověřit");
  expect(html).toContain("Testovací prostředí (czebox.cz)");
  expect(html).toContain("Agent ho nikdy nevidí.");
  expect(html).toContain("Přihlášením se čekající zprávy mohou stát doručenými");
  expect((html.match(/<input/g) ?? []).length).toBe(4);
  expect((html.match(/type="checkbox"/g) ?? []).length).toBe(1);
  expect((html.match(/type="password"/g) ?? []).length).toBe(1);
  expect(html).not.toContain("Povolit odesílání");
});

test("a connected box shows its holder, id and state; sending is unchecked by default and explained", () => {
  const html = render({ boxes: [box, { ...box, id: "ds-aaaaaaaaaaaa", label: "Insolvence", environment: "test", ownDbId: "ins0002", allowSend: true }] });
  expect(html).toContain("Kancelář");
  expect(html).toContain("Advokát Zkušební · ID schránky adv0001 · syntuser");
  expect(html).toContain("Připojeno");
  expect(html).toContain("Testovací");
  expect((html.match(/Povolit odesílání/g) ?? []).length).toBe(2);
  expect(html).toContain("Bez vašeho potvrzení v něm se nic neodešle, ani v režimu YOLO.");
  const sendBoxes = [...html.matchAll(/<input id="ds-send-(ds-[0-9a-f]+)"[^>]*type="checkbox"[^>]*?( checked="")?\/>/g)].map((match) => [match[1], match[2] !== undefined]);
  expect(sendBoxes).toEqual([["ds-0123456789ab", false], ["ds-aaaaaaaaaaaa", true]]);
  expect(html).not.toContain("Nové heslo");
});

test("an expired, refused or old password shows the 90-day hint and a field for the new one", () => {
  const expired = render({ boxes: [{ ...box, credentialState: "password_expired" }] });
  expect(expired).toContain("Heslo vypršelo");
  expect(expired).toContain("Hesla do datové schránky vyprší po 90 dnech. Změňte heslo na portálu datových schránek a nové uložte zde.");
  expect(expired).toContain("Uložit nové heslo");
  expect(render({ boxes: [{ ...box, credentialState: "rejected" }] })).toContain("Datová schránka uložené heslo odmítla.");
  const old = render({ boxes: [{ ...box, passwordSavedAt: "2026-09-10T10:00:00.000Z" }] });
  expect(old).toContain("Toto heslo bylo uloženo před 82 dny.");
  expect(old).toContain("Uložit nové heslo");
  expect(passwordHint({ ...box, passwordSavedAt: "2026-09-17T10:00:00.000Z" }, now)).toBeNull();
  expect(passwordHint({ ...box, passwordSavedAt: "2026-09-16T10:00:00.000Z" }, now)).toEqual({ key: "lawoss.datove_schranky.password_age_hint", days: 76 });
});

test("errors, notices, the restart hint and the unavailable state are told in the lawyer's language", () => {
  expect(render({ error: "lawoss.datove_schranky.error_auth" })).toContain("Datová schránka odmítla uživatelské jméno nebo heslo. Nic se neuložilo.");
  const added = render({ boxes: [box], notice: "lawoss.datove_schranky.added", restartHint: true });
  expect(added).toContain("Odesílání zůstává vypnuté, dokud ho nepovolíte. Nástroje pro datové schránky získá agent po restartu LAWOSS.");
  expect(render({ boxes: [box], notice: "lawoss.datove_schranky.added" })).not.toContain("po restartu LAWOSS");
  const unavailable = render({ available: false, boxes: null });
  expect(unavailable).toContain("jen v desktopové aplikaci LAWOSS");
  expect((unavailable.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(4);
  expect(render({ locale: "sk" })).toContain("Nie je pripojená žiadna dátová schránka.");
  expect(render({ locale: "en" })).toContain("Save and verify");
  expect(render({ locale: "de" })).toContain("Speichern und prüfen");
});

test("server errors map to fixed messages and an unknown one stays generic", () => {
  expect(dataBoxErrorKey(new LegalworkServerError(422, "data_box_password_expired", "x"))).toBe("lawoss.datove_schranky.error_password_expired");
  expect(dataBoxErrorKey(new LegalworkServerError(409, "data_box_account_exists", "x"))).toBe("lawoss.datove_schranky.error_exists");
  expect(dataBoxErrorKey(new LegalworkServerError(500, "internal_error", "x"))).toBe("lawoss.datove_schranky.error_generic");
  expect(dataBoxErrorKey(new Error("offline"))).toBe("lawoss.datove_schranky.error_generic");
});

test("the panel's API sends each action to its route and keeps only the fields the panel shows", async () => {
  const calls: unknown[][] = [];
  const api = dataBoxApi(async (...call) => {
    calls.push(call);
    return call[0] === "GET" ? { accounts: [{ ...box, password: "nesmi-projit" }, { id: 1 }] } : { account: { ...box, allowSend: true } };
  });
  const listed = await api.list();
  expect(listed).toEqual([box]);
  expect(JSON.stringify(listed)).not.toContain("nesmi-projit");
  expect((await api.update(box.id, { allowSend: true })).allowSend).toBe(true);
  await api.add({ label: "Kancelář", environment: "test", username: "syntuser", password: "synteticke" });
  await api.remove(box.id);
  expect(calls).toEqual([
    ["GET"], ["PATCH", "/ds-0123456789ab", { allowSend: true }],
    ["POST", "", { label: "Kancelář", environment: "test", username: "syntuser", password: "synteticke" }], ["DELETE", "/ds-0123456789ab"],
  ]);
  expect(() => parseBoxes({ items: [] })).toThrow();
});

test("every locale carries every data box text, registered in the app's dictionaries, with Czech and Slovak diacritics", () => {
  const keys = Object.keys(datoveSchrankyEn).sort();
  for (const [name, own, registered] of [["cs", datoveSchrankyCs, cs], ["sk", datoveSchrankySk, sk], ["de", datoveSchrankyDe, de], ["en", datoveSchrankyEn, en]] as const) {
    expect([name, Object.keys(own).sort()]).toEqual([name, keys]);
    for (const key of keys) expect([name, key, Reflect.get(registered, key)]).toEqual([name, key, Reflect.get(own, key)]);
    expect([name, Object.values(own).every((text) => text.trim() !== "")]).toEqual([name, true]);
  }
  expect(datoveSchrankyCs["lawoss.datove_schranky.allow_send"]).toBe("Povolit odesílání");
  expect(datoveSchrankySk["lawoss.datove_schranky.allow_send"]).toBe("Povoliť odosielanie");
  expect(t("lawoss.datove_schranky.box_id", { lng: "cs", id: "adv0001" })).toBe("ID schránky adv0001");
});

test("an alpha build offers no production box and says it connects only to czebox", () => {
  const html = render({ productionAvailable: false });
  expect(html).not.toContain("Testovací prostředí (czebox.cz)");
  expect((html.match(/type="checkbox"/g) ?? []).length).toBe(0);
  expect(html).toContain("Tato alfa verze se připojí jen k testovacímu prostředí ISDS (czebox.cz).");
});

test("production is offered only when the server says so", async () => {
  expect(productionAvailable({ accounts: [], environments: ["production", "test"] })).toBe(true);
  expect(productionAvailable({ accounts: [], environments: ["test"] })).toBe(false);
  expect(productionAvailable({ accounts: [] })).toBe(false);
  const loaded = await dataBoxApi(async () => ({ accounts: [box], environments: ["test"] })).load();
  expect(loaded).toEqual({ boxes: [box], productionAvailable: false });
  expect(dataBoxErrorKey(new LegalworkServerError(403, "data_box_environment_unavailable", "x"))).toBe("lawoss.datove_schranky.test_only");
});
