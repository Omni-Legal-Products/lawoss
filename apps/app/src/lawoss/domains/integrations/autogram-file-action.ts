import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { desktopBridge, openDesktopUrl } from "@/app/lib/desktop";
import { isDesktopRuntime, isWindowsPlatform } from "@/app/utils";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { isChevron7FileSelection, refreshChevron7Files } from "./chevron7-file-action";

/** Official Autogram releases (slovensko-digital): Windows installer with eID support. */
export const AUTOGRAM_WINDOWS_INSTALL_URL = "https://github.com/slovensko-digital/autogram/releases/latest";

export const autogramSigningStatusQuery = {
  queryKey: ["lawoss", "autogram", "signing-status"] as const,
  queryFn: () => desktopBridge.autogramSigningStatus(),
  staleTime: 30_000,
  retry: false,
};

const LABEL_KEY = {
  checking: "lawoss.integrations.autogram_sign.checking",
  retry: "lawoss.integrations.autogram_sign.retry",
  sign: "lawoss.integrations.autogram_sign.sign",
  install: "lawoss.integrations.autogram_sign.install",
} as const;

type Selection = { workspaceId: string; serverUrl: string; relativePath: string };
type SigningStatus = { installed: boolean; running: boolean } | undefined;

/** Label of the PDF action from the last known Autogram state. */
export function autogramActionLabel(isPending: boolean, status: SigningStatus): keyof typeof LABEL_KEY {
  if (isPending) return "checking";
  if (!status) return "retry";
  return status.installed || status.running ? "sign" : "install";
}

/** Windows counterpart of the Chevron7 action: same selection rules, Autogram does preview, certificate and PIN. */
export function useAutogramFileAction(selection: Selection | null, openInSource?: () => void) {
  const cache = useQueryClient();
  const enabled = isChevron7FileSelection(selection, isDesktopRuntime() && isWindowsPlatform());
  const statusQuery = useQuery({ ...autogramSigningStatusQuery, enabled: enabled && !openInSource });
  const [busy, setBusy] = useState(false);
  if (!enabled || !selection) return null;
  if (openInSource) return { label: t("lawoss.integrations.chevron7.open_source"), disabled: false, onClick: openInSource };
  const status = statusQuery.isError ? undefined : statusQuery.data;
  const labelKey = autogramActionLabel(statusQuery.isPending, status);
  const install = () => void openDesktopUrl(AUTOGRAM_WINDOWS_INSTALL_URL);
  const onClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (labelKey === "retry") {
        if ((await statusQuery.refetch()).isError) toast.error(t("lawoss.integrations.autogram_sign.unknown"));
        return;
      }
      if (labelKey === "install") return install();
      const result = await desktopBridge.autogramSignPdf(selection);
      if (result.status === "cancelled") return;
      if (result.status === "signed" || result.status === "interrupted") refreshChevron7Files(cache, selection);
      if (result.status === "signed") {
        toast.success(t("lawoss.integrations.autogram_sign.signed", { file: result.relativePath?.split("/").pop() ?? "" }));
      } else if (result.status === "unavailable") {
        void statusQuery.refetch();
        toast.info(t("lawoss.integrations.autogram_sign.unavailable"), { action: { label: t("lawoss.integrations.autogram_sign.install"), onClick: install } });
      } else if (result.status === "busy" || result.status === "interrupted") {
        toast.info(t(result.status === "busy" ? "lawoss.integrations.autogram_sign.busy" : "lawoss.integrations.autogram_sign.interrupted"));
      } else {
        toast.error(t(result.status === "invalid-file" ? "lawoss.integrations.chevron7.invalid"
          : result.status === "too-large" ? "lawoss.integrations.autogram_sign.too_large" : "lawoss.integrations.autogram_sign.failed"));
      }
    } catch {
      toast.error(t("lawoss.integrations.autogram_sign.failed"));
    } finally {
      setBusy(false);
    }
  };
  return { label: t(LABEL_KEY[labelKey]), disabled: busy || statusQuery.isPending, onClick };
}
