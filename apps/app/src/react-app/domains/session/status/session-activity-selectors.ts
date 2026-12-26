import type { SessionActivityStatus } from "./session-activity-store";

// A stream updates the activity timestamp on every delta. Remember only where
// to look first. Both a hit and a full scan always use the supplied snapshot.
function someSession<T>(matches: (value: T) => boolean) {
  let last: { workspace: string; session: string } | undefined;
  const enumerable = Object.prototype.propertyIsEnumerable;
  return (workspaces: Record<string, Record<string, T>>): boolean => {
    if (last && enumerable.call(workspaces, last.workspace)) {
      const sessions = workspaces[last.workspace];
      if (enumerable.call(sessions, last.session) && matches(sessions[last.session])) return true;
    }
    for (const workspace of Object.keys(workspaces)) {
      const sessions = workspaces[workspace];
      for (const session of Object.keys(sessions)) {
        if (matches(sessions[session])) {
          last = { workspace, session };
          return true;
        }
      }
    }
    last = undefined;
    return false;
  };
}

export const hasActiveRun = someSession<{ runActive: boolean }>(record => record.runActive);

// A waiting permission or question must still block reload after the run goes idle.
const liveStatuses: SessionActivityStatus[] = ["thinking", "responding", "compacting", "waiting"];
export const hasLiveSessionActivity = someSession<SessionActivityStatus>(status => liveStatuses.includes(status));
