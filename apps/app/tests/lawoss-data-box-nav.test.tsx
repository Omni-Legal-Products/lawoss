// LAWOSS: pošta dátových schránok v ľavom paneli podľa jurisdikcie (MČ 15. 12. 2026). Syntetické údaje.
import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DatoveSchrankyPanel } from "../src/lawoss/domains/integrations/datove-schranky-card";
import { dataBoxNavVisible } from "../src/lawoss/domains/integrations/data-box-nav";

const base = { hostAccess: true, hasBox: false, preference: null } as const;

test("a Czech practice has the mail row by default, even without a connected box", () => {
  expect(dataBoxNavVisible({ ...base, jurisdiction: "cz" })).toBe(true);
});

test("a Czech practice can turn the row off in settings", () => {
  expect(dataBoxNavVisible({ ...base, jurisdiction: "cz", preference: "off" })).toBe(false);
  expect(dataBoxNavVisible({ ...base, jurisdiction: "cz", preference: "off", hasBox: true })).toBe(false);
});

test("a Slovak or unknown practice sees the row only after opting in or connecting a box", () => {
  expect(dataBoxNavVisible({ ...base, jurisdiction: "sk" })).toBe(false);
  expect(dataBoxNavVisible({ ...base, jurisdiction: null })).toBe(false);
  expect(dataBoxNavVisible({ ...base, jurisdiction: "sk", preference: "on" })).toBe(true);
  expect(dataBoxNavVisible({ ...base, jurisdiction: "sk", hasBox: true })).toBe(true);
});

test("without host access the row never shows", () => {
  expect(dataBoxNavVisible({ ...base, hostAccess: false, jurisdiction: "cz", preference: "on" })).toBe(false);
});

test("the settings panel offers the sidebar switch in Slovak", () => {
  const noop = () => {};
  const html = renderToStaticMarkup(React.createElement(DatoveSchrankyPanel, {
    locale: "sk", now: new Date("2026-12-15T10:00:00.000Z"), boxes: [], busy: false, available: true, productionAvailable: false,
    error: null, notice: null, restartHint: false, onAdd: noop, onToggleSend: noop, onRemove: noop, onPassword: noop,
    navShown: false, onNavShown: noop,
  }));
  expect(html).toContain("data-lawoss-data-box-nav-toggle");
  expect(html).toContain("Zobraziť poštu dátových schránok v ľavom paneli");
  expect(html).toContain('role="switch"');
});
