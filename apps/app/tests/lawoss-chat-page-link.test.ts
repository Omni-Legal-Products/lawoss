import { expect, test } from "bun:test";

import { resolveHrefOpenTarget, type OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";

const pdf: OpenTarget = { id: "file:01_podklady/zmluva.pdf", kind: "file", value: "01_Podklady/zmluva.pdf", name: "zmluva.pdf", preview: "pdf", confidence: 100, reason: "tool" };

test("odkaz na stranu v chate nesie stranu, cesta ostáva bez nej", () => {
  expect(resolveHrefOpenTarget("01_Podklady/zmluva.pdf#page=4", [])).toMatchObject({ value: "01_Podklady/zmluva.pdf", preview: "pdf", page: 4 });
  expect(resolveHrefOpenTarget("01_Podklady/zmluva%20o%20dielo.pdf#page=12", [])).toMatchObject({ value: "01_Podklady/zmluva o dielo.pdf", page: 12 });
});

test("strana sa pripojí aj k súboru, ktorý chat už pozná, a jeho záznam nezmení", () => {
  expect(resolveHrefOpenTarget("01_Podklady/zmluva.pdf#page=4", [pdf])).toEqual({ ...pdf, page: 4 });
  expect(resolveHrefOpenTarget("01_Podklady/zmluva.pdf", [pdf])).toBe(pdf);
  expect(pdf.page).toBeUndefined();
});

test("bez použiteľnej strany alebo mimo PDF sa nič nepridá", () => {
  for (const href of ["zmluva.pdf", "zmluva.pdf#page=0", "zmluva.pdf#4", "zmluva.docx#page=4"]) expect(resolveHrefOpenTarget(href, [])?.page).toBeUndefined();
});
