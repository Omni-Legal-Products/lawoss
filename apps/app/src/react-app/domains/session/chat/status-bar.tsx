/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState } from "react";
import { Settings } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { useControlAction, type LegalworkControlAction } from "../../../shell/control/control-provider";
import type { LegalworkServerClient, LegalworkServerStatus } from "../../../../app/lib/legalwork-server";
import { engineStatusText, retryEngine, useEngineHealth, useEngineHealthPolling, useEngineRetryAvailable } from "@/lawoss/shell/engine-status"; // 🟡 LAWOSS #454, #477
import { McpStatusPopover } from "@/lawoss/lite/mcp-status-popover"; // 🟡 LAWOSS

const STATUS_BAR_BOOT_STARTED_AT = Date.now();
const STATUS_BAR_INITIALIZING_MS = 15_000;

type StatusDotVariant = "connected" | "loading" | "partial" | "disconnected";

type StatusDotProps = {
  variant: StatusDotVariant;
};

function StatusDot({ variant }: StatusDotProps) {
  return (
    <span className="relative flex size-2.5 shrink-0 items-center justify-center">
      {variant === "loading" ? (
        <span
          className="absolute inline-flex size-full animate-ping rounded-full bg-amber-9/35"
        />
      ) : null}
      <span
        className={cn(
          "relative inline-flex size-2.5 rounded-full",
          variant === "connected" && "bg-green-9",
          variant === "loading" && "bg-amber-9",
          variant === "partial" && "bg-amber-9",
          variant === "disconnected" && "bg-red-9",
        )}
      />
    </span>
  );
}

type StatusIndicatorProps = {
  clientConnected: boolean;
  legalworkServerStatus: LegalworkServerStatus;
  developerMode: boolean;
  mcpConnectedCount: number;
  loading?: boolean;
  initializing: boolean;
  folderUnavailable?: string; // 🟡 LAWOSS #494
  workspaceId?: string | null; // 🟡 LAWOSS
};

function StatusIndicator(props: StatusIndicatorProps) {
  // 🟡 LAWOSS #454: spojenie so serverom nestačí; kým engine nebeží, riadok nehlási „pripravené“.
  const canRetryEngine = useEngineRetryAvailable(); // 🟡 LAWOSS #477
  const engine = engineStatusText(useEngineHealth(), canRetryEngine);
  // 🟡 LAWOSS #477: /health hlási stav enginu, teda server beží; „Odpojené“ (zlyhaná kontrola schopností, ktorá
  // potrebuje engine) ani „Pripravujem“ po štarte nesmú skryť nedostupného agenta a jeho „Skúsiť znova“.
  if (!props.loading && engine) {
    return (
      <div className="flex min-w-0 items-center gap-2.5" data-lawoss-engine-status={engine.failed ? "error" : "starting"}>
        <StatusDot variant={engine.failed ? "disconnected" : "loading"} />
        <span className="shrink-0 font-medium text-foreground text-xs">{t(engine.label)}</span>
        <span className="truncate text-muted-foreground text-xs">{t(engine.hint)}</span>
        {engine.failed && canRetryEngine ? (
          <Button className="h-5 shrink-0 px-2 text-xs" variant="outline" size="xs" onClick={() => { void retryEngine().catch(() => undefined); }}>
            {t("lawoss.engine.retry")}
          </Button>
        ) : null}
      </div>
    );
  }

  if (props.loading || (props.legalworkServerStatus === "disconnected" && props.initializing)) {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <StatusDot variant="loading" />
        <span className="shrink-0 font-medium text-foreground text-xs">
          {t("session.preparing_workspace")}
        </span>
        <span className="truncate text-muted-foreground text-xs">
          {t("session.loading_detail")}
        </span>
      </div>
    );
  }

  if (props.clientConnected) {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <Tooltip>
          <TooltipTrigger render={<span className="inline-flex" />}>
            <StatusDot variant="connected" />
          </TooltipTrigger>
          <TooltipContent>{t("status.connected")}</TooltipContent>
        </Tooltip>
        {/* 🟡 LAWOSS: zoznam nástrojov po prejdení myšou; nahrádza „Registre pripravené“ v bočnom paneli. */}
        <McpStatusPopover workspaceId={props.workspaceId} label={props.mcpConnectedCount > 0
          ? t("status.mcp_connected", undefined, { count: props.mcpConnectedCount })
          : t("status.ready_for_tasks")} />
        {props.developerMode ? (
          <span className="truncate text-muted-foreground text-xs">
            {t("status.developer_mode")}
          </span>
        ) : null}
      </div>
    );
  }

  // 🟡 LAWOSS #494: server beží, chýba len priečinok vybraného klienta; nie „Odpojené · v nastaveniach“ pre celú appku.
  if (props.folderUnavailable && props.legalworkServerStatus !== "disconnected") {
    return (
      <div className="flex min-w-0 items-center gap-2.5" data-lawoss-folder-unavailable="">
        <StatusDot variant="partial" />
        <span className="shrink-0 font-medium text-foreground text-xs">{t("lawoss.status.folder_unavailable")}</span>
        <span className="truncate text-muted-foreground text-xs">{t("lawoss.status.folder_unavailable_hint", { name: props.folderUnavailable })}</span>
      </div>
    );
  }

  if (props.legalworkServerStatus === "limited") {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <StatusDot variant="partial" />
        <span className="shrink-0 font-medium text-foreground text-xs">
          {t("status.limited_mode")}
        </span>
        <span className="truncate text-muted-foreground text-xs">
          {props.mcpConnectedCount > 0
            ? t("status.limited_mcp_hint", undefined, { count: props.mcpConnectedCount })
            : t("status.limited_hint")}
        </span>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <StatusDot variant="disconnected" />
      <span className="shrink-0 font-medium text-foreground text-xs">
        {t("status.disconnected_label")}
      </span>
      <span className="truncate text-muted-foreground text-xs">
        {t("status.disconnected_hint")}
      </span>
    </div>
  );
}

export type StatusBarProps = {
  clientConnected: boolean;
  legalworkServerStatus: LegalworkServerStatus;
  developerMode: boolean;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  providerConnectedIds: string[];
  mcpConnectedCount: number;
  loading?: boolean;
  showSettingsButton?: boolean;
  initializing?: boolean;
  /** 🟡 LAWOSS #477: klient servera, cez ktorý si riadok sám pýta zdravie enginu. */
  legalworkServerClient?: LegalworkServerClient | null;
  /** 🟡 LAWOSS #494: meno klienta, ktorého priečinok chýba (vybraný priestor), inak nič. */
  folderUnavailable?: string;
  /** 🟡 LAWOSS: priečinok, ktorého Integrácie otvorí zoznam nástrojov. */
  workspaceId?: string | null;
};

export function StatusBar(props: StatusBarProps) {
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  useEngineHealthPolling(props.legalworkServerClient); // 🟡 LAWOSS #477
  const [initializing, setInitializing] = useState(
    () => Date.now() - STATUS_BAR_BOOT_STARTED_AT < STATUS_BAR_INITIALIZING_MS,
  );

  useEffect(() => {
    if (!initializing) return;
    const remaining = Math.max(
      0,
      STATUS_BAR_INITIALIZING_MS - (Date.now() - STATUS_BAR_BOOT_STARTED_AT),
    );
    const timeout = window.setTimeout(() => setInitializing(false), remaining);
    return () => window.clearTimeout(timeout);
  }, [initializing]);

  const settingsControlAction = useMemo<LegalworkControlAction>(() => ({
    id: "status.settings.open",
    label: props.settingsOpen ? "Go back from settings" : "Open settings from the status bar",
    description: "Use the visible settings button in the status bar.",
    sideEffect: "navigation",
    disabled: props.showSettingsButton === false,
    targetRef: settingsButtonRef,
    execute: props.onOpenSettings,
  }), [props.onOpenSettings, props.settingsOpen, props.showSettingsButton]);
  useControlAction(settingsControlAction);

  return (
    <div className="border-t border-border bg-background">
      <div className="flex h-8 items-center justify-between gap-3 px-4 md:px-6">
        <StatusIndicator
          clientConnected={props.clientConnected}
          legalworkServerStatus={props.legalworkServerStatus}
          developerMode={props.developerMode}
          mcpConnectedCount={props.mcpConnectedCount}
          loading={props.loading}
          initializing={initializing}
          folderUnavailable={props.folderUnavailable}
          workspaceId={props.workspaceId}
        />

        <div className="flex items-center gap-1">
          {props.showSettingsButton !== false ? (
            <Tooltip>
              <TooltipTrigger
                render={(
                  <Button
                    ref={settingsButtonRef}
                    className="text-muted-foreground gap-2"
                    variant="ghost"
                    size="icon-xs"
                    onClick={props.onOpenSettings}
                    aria-label={props.settingsOpen ? t("status.back") : t("status.settings")}
                  >
                    <Settings className="size-3.5" />
                  </Button>
                )}
              />
              <TooltipContent>{t("status.settings")}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </div>
  );
}
