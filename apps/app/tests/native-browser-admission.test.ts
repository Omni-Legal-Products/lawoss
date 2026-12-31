import { expect,test } from "bun:test";
import { createClient } from "../src/app/lib/opencode";
import { createLegalworkServerClient } from "../src/app/lib/legalwork-server";
import { attachTaskBrowser, isProtectedBrowserMount, observeBrowserTasks } from "../src/react-app/domains/session/artifacts/task-browser";
import { sendSessionPrompt,sendSessionCommand } from "../src/app/lib/system-reminder";
import {
  clearDocumentGenerationsForTest, PROTECTED_DOCUMENT_GENERATION_TRANSPORT, submitBoundDocumentGeneration,
} from "../src/react-app/domains/session/panel/document-generation-lifecycle";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";

const sessionId = "document-chat", projectId = "stored-project", workspaceId = "engine-workspace";
function startProtectedSession(baseUrl: string) {
  return submitBoundDocumentGeneration({
    key: "document-task",
    metadata: { projectId, workspaceId, baseUrl, root: "/fixture", directory: "/fixture/case", transport: PROTECTED_DOCUMENT_GENERATION_TRANSPORT },
    preflight: async () => {}, create: async () => sessionId, send: async () => {},
  });
}

test("protected activity and navigation skip project lookup while ordinary tasks keep browser ownership", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const client = createLegalworkServerClient({ baseUrl: "http://localhost:8210", token: "fixture" });
  const calls: unknown[] = [];
  const attached = Promise.withResolvers<void>();
  const browser = {
    registerConnection: async (registration: unknown) => { calls.push(registration); return { connectionId: "ordinary" }; },
    attachSession: async (context: unknown) => { calls.push(context); attached.resolve(); return { attached: true }; },
    releaseSession: async (id: string) => { calls.push("release:" + id); },
  };
  let owner = projectId;
  const runtime = {
    getProject: async (id: string) => {
      calls.push("lookup:" + id);
      return { projectId: owner, workspaceId: "mounted", workspaceRoot: "/ordinary", client, isRemoteWorkspace: false };
    },
    releaseTask: (id: string) => { calls.push("cleanup:" + id); },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __LEGALWORK_ELECTRON__: { browser } } });
  const stop = observeBrowserTasks(runtime);
  const activity = useSessionActivityStore.getState();
  try {
    await startProtectedSession(client.baseUrl);
    await attachTaskBrowser(runtime, sessionId, projectId, true, () => true);
    expect(calls).toEqual([]);
    // A legacy route without the project ID checks the resolved owner before registration.
    await attachTaskBrowser(runtime, sessionId, undefined, true, () => true);
    activity.setRunStatus(projectId, sessionId, { type: "idle" });
    expect(calls).toEqual(["lookup:" + sessionId, "cleanup:" + sessionId]);

    calls.length = 0;
    owner = "another-project";
    activity.setRunStatus(owner, sessionId, { type: "busy" });
    await attached.promise;
    const registration = { baseUrl: client.baseUrl, token: "fixture" };
    const context = { workspaceId: "mounted", sessionId, directory: "/ordinary", connectionId: "ordinary", taskActive: true };
    await attachTaskBrowser(runtime, sessionId, owner, true, () => true);
    activity.setRunStatus(owner, sessionId, { type: "idle" });
    expect(calls).toEqual([
      "lookup:" + sessionId, registration, context,
      "lookup:" + sessionId, registration, { ...context, takeControl: true },
      "cleanup:" + sessionId, "release:" + sessionId,
    ]);

    calls.length = 0;
    // A cached project for the same session ID cannot take over a different workspace route.
    await attachTaskBrowser(runtime, sessionId, "different-project", true, () => true);
    expect(calls).toEqual(["lookup:" + sessionId]);

    calls.length = 0;
    let current = true;
    browser.registerConnection = async () => { current = false; return { connectionId: "departed" }; };
    await attachTaskBrowser(runtime, sessionId, owner, true, () => current);
    expect(calls).toEqual(["lookup:" + sessionId]);
  } finally {
    stop();
    clearDocumentGenerationsForTest();
    activity.removeSession(projectId, sessionId);
    activity.removeSession(owner, sessionId);
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("a previous task's delayed registration cannot attach to a new run", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<{ connectionId: string }>();
  const attached = Promise.withResolvers<void>();
  const connections: string[] = [];
  let registrations = 0;
  const browser = {
    registerConnection: async () => {
      if (++registrations === 1) { started.resolve(); return first.promise; }
      return { connectionId: "current" };
    },
    attachSession: async ({ connectionId }: { connectionId: string }) => { connections.push(connectionId); attached.resolve(); },
    releaseSession: async () => {},
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __LEGALWORK_ELECTRON__: { browser } } });
  const client = createLegalworkServerClient({ baseUrl: "http://localhost:8210", token: "fixture" });
  const stop = observeBrowserTasks({
    getProject: async () => ({ projectId, workspaceId, workspaceRoot: "/ordinary", client, isRemoteWorkspace: false }),
    releaseTask: () => {},
  });
  const activity = useSessionActivityStore.getState();
  try {
    activity.setRunStatus(projectId, sessionId, { type: "busy" });
    await started.promise;
    activity.setRunStatus(projectId, sessionId, { type: "idle" });
    activity.setRunStatus(projectId, sessionId, { type: "busy" });
    await attached.promise;
    first.resolve({ connectionId: "expired" });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(connections).toEqual(["current"]);
  } finally {
    first.resolve({ connectionId: "expired" });
    stop();
    activity.removeSession(projectId, sessionId);
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("protected browser admission compares canonical server mounts and keeps path prefixes distinct", async () => {
  const mount = { baseUrl: "http://localhost/prefix", workspaceId };
  try {
    await startProtectedSession("http://LOCALHOST:80/prefix/");
    expect(isProtectedBrowserMount(mount, sessionId)).toBe(true);
    expect(isProtectedBrowserMount({ ...mount, baseUrl: "http://localhost" }, sessionId)).toBe(false);
    clearDocumentGenerationsForTest();
    await startProtectedSession("invalid URI");
    expect(isProtectedBrowserMount(mount, sessionId)).toBe(false);
  } finally {
    clearDocumentGenerationsForTest();
    useSessionActivityStore.getState().removeSession(projectId, sessionId);
  }
});

test("a protected follow-up skips browser admission only for the matching server, workspace and session", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const calls: string[] = [];
  const server = Bun.serve({ port: 0, fetch(request) {
    calls.push(new URL(request.url).pathname);
    return Response.json({ accepted: true });
  } });
  const browser = {
    registerConnection: async () => { calls.push("register"); return { connectionId: "ordinary" }; },
    attachSession: async () => { calls.push("attach"); return { attached: true }; },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __LEGALWORK_ELECTRON__: { browser } } });
  const send = (workspace: string, session: string, base = server.url.origin) =>
    sendSessionPrompt(createClient(`${base}/workspace/${workspace}/opencode`, "/fixture/case", { mode: "legalwork", token: "fixture" }),
      { sessionID: session, parts: [{ type: "text", text: "Continue" }] });
  try {
    await startProtectedSession(server.url.origin);
    await send(workspaceId, sessionId);
    expect(calls).toEqual([`/workspace/${workspaceId}/sessions/${sessionId}/dispatch`]);
    for (const ordinary of [() => send(projectId, sessionId), () => send(workspaceId, "another"), () => send(workspaceId, sessionId, server.url.origin + "/other")]) {
      calls.length = 0;
      await ordinary();
      expect(calls.slice(0, 2)).toEqual(["register", "attach"]);
      expect(calls[2]).toEndWith("/dispatch");
    }
  } finally {
    server.stop(true);
    clearDocumentGenerationsForTest();
    useSessionActivityStore.getState().removeSession(projectId, sessionId);
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("ordinary desktop prompt and command await browser authorization; hidden context skips it and failure leaves chat usable",async()=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,"window"),calls:string[]=[];
 let fail=false;
 const server=Bun.serve({port:0,async fetch(request){calls.push(`dispatch:${(await request.json()).kind}`);return Response.json({accepted:true,staged:true});}});
 Object.defineProperty(globalThis,"window",{configurable:true,value:{__LEGALWORK_ELECTRON__:{browser:{registerConnection:async(input:{baseUrl:string;token:string})=>{expect(input).toEqual({baseUrl:server.url.origin,token:"nonsecret-fixture"});calls.push("register");return {connectionId:"opaque-fixture"};},attachSession:async(input:{workspaceId:string;sessionId:string;connectionId?:string})=>{expect(input).toMatchObject({workspaceId:"matter",sessionId:"chat",connectionId:"opaque-fixture"});calls.push("attach");if(fail)throw new Error("Browser intentionally unavailable");return {attached:true};}}}}});
 try{
  const client=createClient(`${server.url.origin}/workspace/matter/opencode`,"/fixture",{mode:"legalwork",token:"nonsecret-fixture"});
  await sendSessionPrompt(client,{sessionID:"chat",parts:[{type:"text",text:"Review"}]});
  await sendSessionCommand(client,{sessionID:"chat",command:"review",arguments:"source"});
  await sendSessionPrompt(client,{sessionID:"chat",noReply:true,parts:[{type:"text",text:"Hidden state",synthetic:true}]});
  fail=true;await sendSessionPrompt(client,{sessionID:"chat",parts:[{type:"text",text:"Continue"}]});
  expect(calls).toEqual(["register","attach","dispatch:prompt","register","attach","dispatch:command","dispatch:synthetic","register","attach","dispatch:prompt"]);
 }finally{server.stop(true);if(original)Object.defineProperty(globalThis,"window",original);else Reflect.deleteProperty(globalThis,"window");}
});
