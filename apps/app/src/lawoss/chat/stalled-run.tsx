/** LAWOSS: upozornenie pod bežiacou odpoveďou, keď model dlho nič neposlal, s možnosťou nadviazať (`run-progress.ts`). */
import { useEffect, useState } from "react";
import { LoaderCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { runSilence } from "./run-progress";

const CHECK_EVERY_MS = 5_000;

export function StalledRunNotice({ workspaceId, sessionId, onRestart }: {
  workspaceId: string;
  sessionId: string;
  onRestart?: () => Promise<void>;
}) {
  const [silence, setSilence] = useState<ReturnType<typeof runSilence>>(null);
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    const check = () => setSilence(runSilence(workspaceId, sessionId));
    check();
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [workspaceId, sessionId]);
  if (!silence && !restarting) return null;
  return (
    <div role="status" className="not-prose flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
      <p className="min-w-0 flex-1">{silence === "input" ? t("lawoss.chat.run_silent_input") : t("lawoss.chat.run_silent")}</p>
      {onRestart ? (
        <Button variant="outline" size="sm" className="h-7 gap-1.5 text-xs" disabled={restarting}
          onClick={() => { setRestarting(true); void onRestart().finally(() => setRestarting(false)); }}>
          {restarting ? <LoaderCircle size={12} className="animate-spin" /> : <RotateCcw size={12} />}
          {t("lawoss.chat.run_silent_restart")}
        </Button>
      ) : null}
    </div>
  );
}
