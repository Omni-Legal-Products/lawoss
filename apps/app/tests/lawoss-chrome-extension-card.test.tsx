// LAWOSS #727: karta rozšírenia Chrome pre slovensko.sk v Integráciách.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { t } from "../src/i18n";
import { ChromeExtensionPanel } from "../src/lawoss/domains/integrations/chrome-extension-card";

const status = { supported: true, enabled: false, listening: false, extensionId: "mijokdkhlcagmgedbdkpbnlpfggnpbod", extensionPath: "/Applications/LAWOSS.app/Contents/Resources/chrome-extension" };
const noop = () => {};

test("every language has the card text and the off state offers turning it on", () => {
  for (const locale of ["sk", "cs", "en", "de"] as const) {
    const html = renderToStaticMarkup(<ChromeExtensionPanel locale={locale} status={status} busy={false} failed={false} onToggle={noop} onReveal={noop} />);
    expect(html).toContain(t("lawoss.slovensko_sk.chrome_title", locale));
    expect(html).toContain(t("lawoss.slovensko_sk.chrome_enable", locale));
    expect(html).toContain(t("lawoss.slovensko_sk.chrome_off", locale));
    expect(t("lawoss.slovensko_sk.chrome_description", locale)).not.toBe("lawoss.slovensko_sk.chrome_description");
  }
});

test("the on state offers turning it off; actions wait for the status", () => {
  const on = renderToStaticMarkup(<ChromeExtensionPanel locale="sk" status={{ ...status, enabled: true }} busy={false} failed={false} onToggle={noop} onReveal={noop} />);
  expect(on).toContain('data-lawoss-chrome-extension="on"');
  expect(on).toContain("Vypnúť");
  const pending = renderToStaticMarkup(<ChromeExtensionPanel locale="sk" status={null} busy={false} failed={true} onToggle={noop} onReveal={noop} />);
  expect(pending).toContain(t("lawoss.slovensko_sk.chrome_failed", "sk"));
  expect(pending.match(/<button[^>]*\sdisabled=""/g)?.length).toBe(2);
});
