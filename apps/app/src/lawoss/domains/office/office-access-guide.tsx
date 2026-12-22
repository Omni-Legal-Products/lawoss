/** @jsxImportSource react */
import { useState } from "react";
import { TriangleAlert } from "lucide-react";

import { desktopBridge } from "@/app/lib/desktop";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

/** Trvalý návod pri aplikácii Office, ku ktorej údajom macOS nepustil LAWOSS (návrh č. 93). Spoločný pre prvé nastavenie aj Nastavenia. */
export function OfficeAccessGuide(props: {
  /** Názov aplikácie v macOS bez „Microsoft“: Word, Excel, PowerPoint. */
  app: string;
  again: boolean;
  busy: boolean;
  disabled?: boolean;
  onRetry: () => void;
  onLater: () => void;
}) {
  // Po otvorení nastavení je ďalším krokom „Skúsiť znova“; návrat do okna sám nič nepotvrdzuje.
  const [opened, setOpened] = useState(false);
  const app = props.app;
  return (
    <Alert>
      <TriangleAlert />
      <AlertTitle>{t("lawoss.office_access.title", { app })}</AlertTitle>
      <AlertDescription>
        {props.again ? <p className="text-foreground">{t("lawoss.office_access.still_denied", { app })}</p> : null}
        <ol className="list-decimal space-y-1 pl-4">
          <li>{t("lawoss.office_access.step_open")}</li>
          <li>{t("lawoss.office_access.step_allow", { app })}</li>
          <li>{t("lawoss.office_access.step_retry")}</li>
        </ol>
        <p className="mt-3 text-xs">{t("lawoss.office_access.path")}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant={opened ? "outline" : "default"}
            onClick={() => {
              setOpened(true);
              // Ak sa odkaz neotvorí, cesta v nastaveniach je napísaná v návode.
              void desktopBridge.officeAddinOpenAccessSettings().catch(() => undefined);
            }}
          >
            {t("lawoss.office_access.open_settings")}
          </Button>
          <Button
            size="sm"
            variant={opened ? "default" : "outline"}
            aria-busy={props.busy}
            disabled={props.busy || props.disabled}
            onClick={props.onRetry}
          >
            {t(props.busy ? "lawoss.office_access.retrying" : "lawoss.office_access.retry")}
          </Button>
          <Button size="sm" variant="ghost" disabled={props.busy} onClick={props.onLater}>
            {t("lawoss.office_access.later")}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
