import { lazy, Suspense } from "react";
import { isIPad } from "./ipad/platform.ts";
import "@work-system/ui/styles/globals.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { Application } from "./application";
import { ExternalLinkNotices } from "./external-link-notices";
import { featureModules } from "./features";
import { limitNativeContextMenu } from "./native-context-menu";

const root = document.getElementById("root");
if (!root) throw new Error("The application root is missing.");
limitNativeContextMenu(window);
const client = new QueryClient({
  // On iPad the native host can still serve the checkout and the data journal
  // with no network. A disconnected command must finish locally or fail now,
  // rather than silently resuming against a different selection on reconnect.
  defaultOptions: isIPad()
    ? {
        queries: {
          retry: false,
          networkMode: "always",
          refetchOnReconnect: true,
        },
        mutations: { retry: false, networkMode: "always" },
      }
    : { queries: { retry: false } },
});
const app = <Application features={featureModules} />;
const TabletEntry = lazy(() => import("./ipad/entry.tsx"));
createRoot(root).render(
  <QueryClientProvider client={client}>
    {isIPad() ? (
      <Suspense fallback={null}>
        <TabletEntry>{app}</TabletEntry>
      </Suspense>
    ) : (
      app
    )}
    <ExternalLinkNotices />
  </QueryClientProvider>,
);
