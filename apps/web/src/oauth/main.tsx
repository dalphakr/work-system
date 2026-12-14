import "@work-system/ui/styles/globals.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { Consent } from "./consent";

const root = document.getElementById("root");
if (!root) throw new Error("The application root is missing.");
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
createRoot(root).render(
  <QueryClientProvider client={client}>
    <Consent request={window.location.hash.slice(1)} />
  </QueryClientProvider>,
);
