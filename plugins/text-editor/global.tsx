import {
  listedFileExtension,
  pluginFileItem,
} from "@work-system/protocol/plugins";
import { useIsMobile } from "@work-system/ui/hooks/use-mobile";
import {
  type PluginFilesContent,
  type PluginFilesQueryResult,
  PluginFilesScreen,
} from "@work-system/ui/screens/plugin/plugin-files-screen";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { connectHost } from "../markdown/bridge";
import { fileContextMenu, openFile } from "../markdown/global-resource";
import { appInfo, context, extensions } from "./document";
import "./style.css";

const mount = document.getElementById("root");
if (!mount) throw new Error("Missing text file library.");
const root = createRoot(mount);
const listing = z.object({
  items: z.array(
    pluginFileItem
      .extend({
        kind: z.literal("file"),
        location: openFile.shape.target,
      })
      .refine(
        (row) =>
          row.location.path === row.path &&
          row.projectId === row.location.projectId &&
          row.source === row.location.source,
      ),
  ),
});
let active: AbortController | undefined;
let closed = false;
let ready = false;
let initializing = false;
function Library({ content }: { content: PluginFilesContent }) {
  const [query, setQuery] = useState("");
  return (
    <PluginFilesScreen
      kind="document"
      emptyTitle="No text files yet"
      query={query}
      onQueryChange={setQuery}
      narrow={useIsMobile()}
      content={content}
      onOpenFile={(args) =>
        host.request("work-system/open", openFile.parse(args))
      }
      onFileContextMenu={(args) => {
        void host
          .request("work-system/contextMenu", fileContextMenu.parse(args))
          .catch(() => {});
      }}
    />
  );
}
async function refresh() {
  if (!ready || closed) return;
  active?.abort();
  active = new AbortController();
  const { signal } = active;
  root.render(<Library content={{ state: "loading" }} />);
  try {
    const response = await host.request(
      "work-system/command",
      {
        name: "customFile.list",
        input: { kind: "file", extensions: "declared" },
      },
      AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    );
    if (signal.aborted) return;
    const { items } = listing.parse(response);
    // The existing screen validates each row against its extension and source.
    const groups = new Map<string, typeof items>();
    for (const extension of extensions) groups.set(extension, []);
    for (const item of items)
      groups.get(listedFileExtension(item.path))?.push(item);
    const queries: PluginFilesQueryResult[] = [];
    for (const [extension, rows] of groups) {
      if (!rows.length) continue;
      const sources = new Map(
        rows.map(({ projectId, source }) => [
          projectId,
          { source, projectId, signal },
        ]),
      );
      queries.push({
        state: "ready",
        extension,
        items: rows,
        sources: [...sources.values()],
      });
    }
    root.render(<Library content={{ state: "ready", queries }} />);
  } catch {
    if (!signal.aborted) showError(refresh);
  }
}
function showError(onRetry: () => void) {
  root.render(
    <Library
      content={{
        state: "ready",
        queries: [{ state: "error", sources: [], extension: "txt", onRetry }],
      }}
    />,
  );
}
function appearance(params: unknown) {
  const update = context.parse(params);
  if (update.theme)
    document.documentElement.classList.toggle("dark", update.theme === "dark");
  return update["work-system/context"];
}
function close() {
  if (closed) return;
  closed = true;
  active?.abort();
  root.unmount();
}
const host = connectHost((method, params) => {
  switch (method) {
    case "ping":
    case "ui/notifications/tool-input":
      return {};
    case "ui/resource-teardown":
      close();
      return {};
    case "work-system/notifications/query-invalidated":
      refresh();
      return {};
    case "ui/notifications/host-context-changed":
      if (appearance(params)) refresh();
      return {};
  }
});
async function initialize() {
  if (closed || initializing) return;
  initializing = true;
  try {
    const result = await host.request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo,
      appCapabilities: {},
    });
    if (closed) return;
    appearance(z.object({ hostContext: context }).parse(result).hostContext);
    ready = true;
    host.notify("ui/notifications/initialized");
    refresh();
  } catch {
    if (!closed) showError(initialize);
  } finally {
    initializing = false;
  }
}
window.addEventListener(
  "pagehide",
  () => {
    close();
    host.dispose();
  },
  { once: true },
);
void initialize();
