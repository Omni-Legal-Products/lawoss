import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { currentLocale, setLocale } from "../src/i18n";
import "../src/lawoss/i18n/all-languages";
import { UpdatesView } from "../src/react-app/domains/settings/pages/updates-view";

const noop = () => {};

test("dátum novej verzie je v jazyku rozhrania, nie surový čas z updatera", () => {
  const previous = currentLocale();
  setLocale("sk");
  try {
    const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
      <UpdatesView busy={false} webDeployment={false} appVersion="0.2.1" updateEnv={{ supported: true }} updateAutoCheck toggleUpdateAutoCheck={noop}
        updateAutoDownload={false} toggleUpdateAutoDownload={noop} updateStatus={{ state: "available", version: "0.2.2", date: "2026-12-25T12:00:00.000Z" }}
        anyActiveRuns={false} checkForUpdates={noop} downloadUpdate={noop} installUpdateAndRestart={noop} />
    </QueryClientProvider>);
    expect(html).toContain("25. 12. 2026");
    expect(html).not.toContain("2026-12-25T");
  } finally { setLocale(previous); }
});
