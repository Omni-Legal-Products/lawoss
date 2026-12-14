/** @jsxImportSource react */
import * as React from "react";
import { createRoot } from "react-dom/client";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "../../src/app/index.css";
import { createLegalworkServerClient } from "../../src/app/lib/legalwork-server";
import { setLanguagePreference } from "../../src/i18n";
import { DocumentProcessingPanel } from "../../src/react-app/domains/session/panel/document-processing-panel";
import { readDocumentGenerationProfile, type DocumentGenerationRequest } from "../../src/react-app/domains/session/panel/document-processing";

// The browser regression intercepts this synthetic API. No engine or model is connected.
const api = `${location.origin}/__document_polling_fixture`;
const client = createLegalworkServerClient({ baseUrl: api });
const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
setLanguagePreference("cs");

const protectedProfile = new URLSearchParams(location.search).has("protected-profile");
const model = { providerID: "synthetic-provider", modelID: "synthetic-model" };
// Keep background profile polling independent of the action-time request counts.
if (protectedProfile) focusManager.setFocused(false);

function Fixture() {
  const [sent, setSent] = React.useState(false);
  const generate = async (request: DocumentGenerationRequest) => {
    const response = await fetch(`${api}/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
    if (!response.ok) throw new Error("Synthetic send failed");
    setSent(true);
    return "synthetic-session";
  };
  const protectedGenerate = Object.assign(async (request: DocumentGenerationRequest) => {
    const target = { providerId: model.providerID, modelId: model.modelID, caseDirectory: request.caseDirectory };
    const { profile } = await readDocumentGenerationProfile(client, "synthetic", target, request.profileId ?? "");
    const result = await client.createLawossDocumentGeneration("synthetic", {
      ...target, profileId: profile?.id, sources: request.sources.map(({ id, hash }) => ({ id, hash })),
    });
    setSent(true);
    return result.session.id;
  }, { transport: "protected-documents-v1" as const, model });
  return <QueryClientProvider client={queries}>
    <main className="mx-auto flex h-screen max-w-lg flex-col bg-background text-foreground">
      <h1 className="p-4">Syntetický test generování · bez klientských dat</h1>
      <DocumentProcessingPanel client={client} workspaceId="synthetic" projectId="synthetic-project" workspaceRoot="/synthetic"
        folder="" selectedPaths={["source.pdf"]} onSelectPaths={() => {}} fileVersion="stable" active isRemote onGenerate={protectedProfile ? protectedGenerate : generate} />
      {sent ? <p role="status">Syntetické zadání přijato</p> : null}
    </main>
  </QueryClientProvider>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
