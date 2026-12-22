import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setLocale } from "../src/i18n";
import { nextOfficeAccessDenied } from "../src/lawoss/domains/office/office-access";
import { OfficeAccessGuide } from "../src/lawoss/domains/office/office-access-guide";

// Návrh č. 93: macOS 27 odmietne zápis doplnku do údajov aplikácie Office bez výzvy.
const denied = { ok: false, reason: "office_manifest_access_denied" } as const;

test("návod sa ukáže len pri odmietnutom prístupe a druhé odmietnutie rozozná", () => {
  const first = nextOfficeAccessDenied(null, "word", denied);
  expect(first).toEqual({ app: "word", again: false });
  expect(nextOfficeAccessDenied(first, "word", denied)).toEqual({ app: "word", again: true });
  expect(nextOfficeAccessDenied(first, "excel", denied)).toEqual({ app: "excel", again: false });
  expect(nextOfficeAccessDenied(null, "word", { ok: false })).toBeNull();
});

test("návod zruší len úspech tej istej aplikácie", () => {
  const word = { app: "word", again: true } as const;
  expect(nextOfficeAccessDenied(word, "word", { ok: true })).toBeNull();
  expect(nextOfficeAccessDenied(word, "excel", { ok: true })).toEqual(word);
  expect(nextOfficeAccessDenied(word, "word", { ok: false })).toEqual(word);
});

test("návod menuje vybranú aplikáciu vo všetkých jazykoch a nežiada úplný prístup k disku", () => {
  const render = (again = false) =>
    renderToStaticMarkup(<OfficeAccessGuide app="Excel" again={again} busy={false} onRetry={() => {}} onLater={() => {}} />);
  try {
    for (const [language, retry] of [["sk", "Skúsiť znova"], ["cs", "Zkusit znovu"], ["en", "Try again"], ["de", "Erneut versuchen"]] as const) {
      setLocale(language);
      const html = render();
      expect(html).toContain("Microsoft Excel");
      expect(html).toContain(retry);
      expect(html).not.toContain("Word");
      expect(html).not.toContain("{app}");
    }
    setLocale("sk");
    expect(render()).not.toContain("Prístup je stále zamietnutý");
    expect(render(true)).toContain("Prístup je stále zamietnutý");
  } finally {
    setLocale("en");
  }
});
