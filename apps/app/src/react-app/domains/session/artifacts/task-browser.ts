import { allDocumentGenerations, hasProtectedDocumentSession, PROTECTED_DOCUMENT_GENERATION_TRANSPORT } from "../panel/document-generation-lifecycle";
import { changedActivityRecords, useSessionActivityStore } from "../status/session-activity-store";
import type { DocumentProject } from "./document-runtime-store";

type TaskRuntime = {
  getProject(sessionId: string): Promise<DocumentProject>;
  releaseTask(sessionId: string): void;
};

function serverMount(baseUrl: string) {
  try {
    const url = new URL(baseUrl);
    url.search = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

// SDK prompts know the server mount, not the persisted UI project ID.
export function isProtectedBrowserMount(mount: { baseUrl: string; workspaceId: string }, sessionId: string) {
  return allDocumentGenerations().some(([, binding]) =>
    binding.transport === PROTECTED_DOCUMENT_GENERATION_TRANSPORT && binding.sessionId === sessionId &&
    binding.workspaceId === mount.workspaceId && serverMount(binding.baseUrl) === mount.baseUrl);
}

export async function browserContext(project: DocumentProject, sessionId: string) {
  const browser = window.__LEGALWORK_ELECTRON__?.browser;
  const registration = project.client.token ? await browser?.registerConnection?.({ baseUrl: project.client.baseUrl, token: project.client.token }) : undefined;
  return { workspaceId: project.workspaceId, sessionId, directory: project.workspaceRoot, ...(registration ? { connectionId: registration.connectionId } : {}) };
}

function browserTaskActive(projectId: string, sessionId: string, state = useSessionActivityStore.getState()) {
  const record = state.recordsByWorkspaceId[projectId]?.[sessionId];
  return Boolean(record && (record.runActive || record.compacting || record.waitingPermissionIds.length || record.waitingQuestionIds.length));
}

// Automatic attachment is optional. The main process still authorizes every
// ordinary attachment and all explicit browser operations.
export async function attachTaskBrowser(runtime: TaskRuntime, sessionId: string, projectId: string | undefined, takeControl: boolean, current: () => boolean) {
  const browser = window.__LEGALWORK_ELECTRON__?.browser;
  if (!browser?.attachSession || (projectId && hasProtectedDocumentSession(projectId, sessionId))) return;
  const project = await runtime.getProject(sessionId);
  if (projectId !== undefined && project.projectId !== projectId) return;
  const eligible = () => current() && !hasProtectedDocumentSession(project.projectId, sessionId);
  if (!eligible()) return;
  const context = await browserContext(project, sessionId);
  if (!eligible()) return;
  return browser.attachSession({ ...context, ...(takeControl ? { takeControl: true } : {}), taskActive: browserTaskActive(project.projectId, sessionId) });
}

export function observeBrowserTasks(runtime: TaskRuntime) {
  // At most one registration per active task. A later busy state cannot revive a retired attempt.
  const pending = new Map<string, symbol>();
  const unsubscribe = useSessionActivityStore.subscribe((state, previous) => {
    for (const { workspaceId: projectId, sessionId } of changedActivityRecords(state, previous)) {
      const active = browserTaskActive(projectId, sessionId, state), wasActive = browserTaskActive(projectId, sessionId, previous);
      if (active === wasActive) continue;
      const key = JSON.stringify([projectId, sessionId]);
      if (active) {
        const attempt = Symbol();
        pending.set(key, attempt);
        const current = () => pending.get(key) === attempt;
        void attachTaskBrowser(runtime, sessionId, projectId, false, current).catch(() => {}).finally(() => {
          if (current()) pending.delete(key);
        });
      } else {
        pending.delete(key);
        runtime.releaseTask(sessionId);
        if (!hasProtectedDocumentSession(projectId, sessionId)) void window.__LEGALWORK_ELECTRON__?.browser?.releaseSession?.(sessionId);
      }
    }
  });
  return () => { unsubscribe(); pending.clear(); };
}
