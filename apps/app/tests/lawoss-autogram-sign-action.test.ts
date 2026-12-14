import { describe, expect, test } from "bun:test";

import { autogramActionLabel } from "../src/lawoss/domains/integrations/autogram-file-action";
import { isChevron7FileSelection } from "../src/lawoss/domains/integrations/chevron7-file-action";

describe("LAWOSS podpis PDF cez Autogram na Windows", () => {
  test("ponúkne podpis, keď je Autogram nainštalovaný alebo už beží", () => {
    expect(autogramActionLabel(false, { installed: true, running: false })).toBe("sign");
    expect(autogramActionLabel(false, { installed: false, running: true })).toBe("sign");
  });

  test("bez Autogramu ponúkne inštaláciu, neznámy stav nie je „nenainštalovaný“", () => {
    expect(autogramActionLabel(false, { installed: false, running: false })).toBe("install");
    expect(autogramActionLabel(false, undefined)).toBe("retry");
    expect(autogramActionLabel(true, undefined)).toBe("checking");
  });

  test("výber súboru má tie isté hranice ako Chevron7", () => {
    const selection = { workspaceId: "w", serverUrl: "http://127.0.0.1:4096", relativePath: "Spis/SYN zmluva.pdf" };
    expect(isChevron7FileSelection(selection, true)).toBe(true);
    expect(isChevron7FileSelection(selection, false)).toBe(false);
    expect(isChevron7FileSelection({ ...selection, relativePath: "../x.pdf" }, true)).toBe(false);
    expect(isChevron7FileSelection({ ...selection, serverUrl: "https://example.com" }, true)).toBe(false);
  });
});
