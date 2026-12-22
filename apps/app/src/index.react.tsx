/** @jsxImportSource react */
import * as React from "react";
import ReactDOM from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, HashRouter } from "react-router-dom";

import { TooltipProvider } from "@/components/ui/tooltip";
import { getLegalWorkDeployment } from "./app/lib/legalwork-deployment";
import { bootstrapTheme } from "./app/theme";
import { bootstrapLawoss } from "../../../lawoss/theme/bootstrap";
import { isDesktopRuntime } from "./app/utils";
import { preloadSettingsWhenIdle } from "./lawoss/shell/lazy-pages";
import { startLocale } from "./i18n";
import { getReactQueryClient } from "./react-app/infra/query-client";
import {
  createDefaultPlatform,
  PlatformProvider,
} from "./react-app/kernel/platform";
import { AppProviders } from "./react-app/shell/providers";
import { AppRoot } from "./react-app/shell/app-root";
import { startDeepLinkBridge } from "./react-app/shell/startup-deep-links";
import "./app/index.css";

bootstrapLawoss();
bootstrapTheme();
startDeepLinkBridge();

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element not found");
}

root.dataset.legalworkDeployment = getLegalWorkDeployment();

const platform = createDefaultPlatform();
const queryClient = getReactQueryClient();
const desktop = isDesktopRuntime();
const Router = desktop ? HashRouter : BrowserRouter;

// LAWOSS: only the language in use is loaded before the first paint; no top-level await, the language chunk may import from this one.
void startLocale().finally(() => {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <PlatformProvider value={platform}>
            <AppProviders>
              <Router>
                <AppRoot />
              </Router>
            </AppProviders>
          </PlatformProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
  preloadSettingsWhenIdle();
});
