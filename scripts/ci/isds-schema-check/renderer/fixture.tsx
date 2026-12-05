import React from "react";
import { createRoot } from "react-dom/client";
import { createLegalworkServerClient } from "@/app/lib/legalwork-server";
import { setLocale } from "@/i18n";
import { DataBoxComposer } from "@/lawoss/domains/integrations/data-box-composer";
import "@/app/index.css";
import "@/lawoss/lite/pages/lite.css";
import "@/lawoss/lite/pages/okf-glass.css";
import "@/lawoss/lite/pages/matter.css";
setLocale("cs");
const client = createLegalworkServerClient({ baseUrl: location.origin, token: "fixture-local-session", hostToken: "fixture-local-owner" });
const revalidate = async () => {
  const response = await fetch("/fixture/revalidate", { method: "POST" });
  if (!response.ok) throw new Error("Synthetic case changed");
};
createRoot(document.getElementById("root")!).render(
  <DataBoxComposer matterTitle="Ukázkový případ" matterPath="pripady/ukazkovy-pripad" workspaceId="synthetic-office" client={client} revalidate={revalidate} />
);
