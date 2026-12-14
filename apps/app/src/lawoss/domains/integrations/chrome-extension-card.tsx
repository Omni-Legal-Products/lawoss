/** @jsxImportSource react */
// LAWOSS #727: zapnutie mosta pre rozšírenie Chrome „LAWOSS pre slovensko.sk“ (návrh 87). Len desktop na macOS.
import { useCallback, useEffect, useState } from "react";
import type { LawossChromeExtensionStatus } from "@legalwork/types/desktop-ipc";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { desktopBridge } from "@/app/lib/desktop";
import { isDesktopRuntime, isMacPlatform, isWindowsPlatform } from "@/app/utils";
import { t, type Language } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { Surface } from "@/react-app/design-system/surface";

export type ChromeExtensionPanelProps = {
  locale: Language; status: LawossChromeExtensionStatus | null; busy: boolean; failed: boolean;
  onToggle: (enabled: boolean) => void; onReveal: () => void;
};

/** Plain-value panel so it renders the same in the app and in a test. */
export function ChromeExtensionPanel({ locale, status, busy, failed, onToggle, onReveal }: ChromeExtensionPanelProps) {
  const enabled = status?.enabled === true;
  return (
    <Surface className="space-y-3 p-5" aria-label={t("lawoss.slovensko_sk.chrome_title", locale)} data-lawoss-chrome-extension={enabled ? "on" : "off"}>
      <div className="space-y-1">
        <h4 className="text-[15px] font-semibold text-dls-text">{t("lawoss.slovensko_sk.chrome_title", locale)}</h4>
        <p className="text-xs leading-relaxed text-dls-secondary">{t("lawoss.slovensko_sk.chrome_description", locale)}</p>
        <p className="text-xs leading-relaxed text-dls-secondary">{t("lawoss.slovensko_sk.chrome_install", locale)}</p>
      </div>
      {failed && <Alert variant="destructive"><AlertDescription>{t("lawoss.slovensko_sk.chrome_failed", locale)}</AlertDescription></Alert>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dls-border pt-3">
        <p role="status" className="text-xs text-dls-secondary">{t(enabled ? "lawoss.slovensko_sk.chrome_on" : "lawoss.slovensko_sk.chrome_off", locale)}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" disabled={busy || !status} onClick={onReveal}>{t("lawoss.slovensko_sk.chrome_reveal", locale)}</Button>
          <Button size="sm" variant={enabled ? "outline" : "default"} disabled={busy || !status} aria-pressed={enabled} onClick={() => onToggle(!enabled)}>
            {t(enabled ? "lawoss.slovensko_sk.chrome_disable" : "lawoss.slovensko_sk.chrome_enable", locale)}
          </Button>
        </div>
      </div>
    </Surface>
  );
}

export function ChromeExtensionCard() {
  const locale = useLocale();
  const shown = isDesktopRuntime() && (isMacPlatform() || isWindowsPlatform());
  const [status, setStatus] = useState<LawossChromeExtensionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!shown) return;
    let current = true;
    void desktopBridge.lawossChromeExtensionStatus().then(next => { if (current) setStatus(next); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [shown]);
  const toggle = useCallback(async (enabled: boolean) => {
    setBusy(true); setFailed(false);
    try { setStatus(await desktopBridge.lawossChromeExtensionSetEnabled(enabled)); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }, []);
  if (!shown || status?.supported === false) return null;
  return <ChromeExtensionPanel locale={locale} status={status} busy={busy} failed={failed}
    onToggle={enabled => void toggle(enabled)} onReveal={() => void desktopBridge.lawossChromeExtensionReveal()} />;
}
