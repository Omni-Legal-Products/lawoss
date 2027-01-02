// Entry points for the notification center.
//
// Delivery classes:
// - notifyEvent: background/system events (cloud sync, reload receipts, …).
//   Center entry + unread badge only — never a popup.
// - notifyAlert: failures that need attention soon. Center entry plus a toast.
//   LAWOSS: the bell is switched off (shell-config.tsx), so a burst must not
//   collapse into a summary that points to it; every alert keeps its own text.
//
// Direct feedback for user actions (e.g. "skill installed") should keep using
// `toast` from @/components/ui/sonner and stay out of the center.
import { toast } from "@/components/ui/sonner";
import {
  useNotificationStore,
  type NotificationInput,
} from "@/react-app/kernel/notification-store";

/** Window event that asks the notification bell to open its panel. */
export const openNotificationCenterEvent = "legalwork-open-notification-center";

export function notifyEvent(input: NotificationInput): void {
  useNotificationStore.getState().add(input);
}

const ALERT_TOAST_ID = "legalwork-notification-alert";

type NotifyAlertOptions = {
  /** Optional button on the immediate toast (closures are fine here; the
   *  persistent center entry uses the serializable `action` instead). */
  toastAction?: { label: string; onClick: () => void };
};

export function notifyAlert(input: NotificationInput, options?: NotifyAlertOptions): void {
  useNotificationStore.getState().add({ severity: "error", ...input });

  const severity = input.severity ?? "error";
  const show =
    severity === "error" ? toast.error : severity === "warning" ? toast.warning : toast.info;
  show(input.title, {
    // The same alert again updates its toast instead of stacking.
    id: `${ALERT_TOAST_ID}:${input.title}:${input.body ?? ""}`,
    description: input.body,
    action: options?.toastAction,
  });
}
