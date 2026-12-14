import { pluginCommands } from "@work-system/protocol/plugins";
import { useIsMobile } from "@work-system/ui/hooks/use-mobile";
import {
  type PluginFilesContent,
  PluginFilesScreen,
} from "@work-system/ui/screens/plugin/plugin-files-screen";
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { app, connect, host } from "./bridge";
import "./style.css";

const listing = pluginCommands.listFiles.output.refine(({ items }) =>
  items.every(
    (row) =>
      row.kind === "file" &&
      row.name.toLowerCase().endsWith(".pdf") &&
      row.location.projectId === row.projectId &&
      row.location.source === row.source &&
      row.location.path === row.path,
  ),
);
const mount = document.getElementById("root");
if (!mount) throw Error("Missing PDF library");
const root = createRoot(mount);
let active: AbortController | undefined;
let disposed = false;
const spec = { extension: "pdf", kind: "file" } as const;
function Library({ content }: { content: PluginFilesContent }) {
  const narrow = useIsMobile();
  const [query, setQuery] = useState("");
  const [actionError, setActionError] = useState(false);
  function open(method: string, params: Record<string, unknown>) {
    const request = active;
    if (!request || request.signal.aborted) return;
    setActionError(false);
    void host
      .request({ method, params }, z.object({}), { signal: request.signal })
      .catch(() => {
        if (!request.signal.aborted) setActionError(true);
      });
  }
  return (
    <>
      <PluginFilesScreen
        kind="pdf"
        narrow={narrow}
        content={content}
        query={query}
        onQueryChange={setQuery}
        onOpenFile={(args) => open("work-system/open", args)}
        onFileContextMenu={(args) => open("work-system/contextMenu", args)}
      />
      {actionError && (
        <p role="alert" className="text-sm text-destructive">
          Couldn't open file.
        </p>
      )}
    </>
  );
}
function showListError() {
  if (!disposed)
    update({
      state: "ready",
      queries: [
        {
          state: "error",
          extension: "pdf",
          sources: [],
          onRetry: () => void refresh(),
        },
      ],
    });
}
function update(content: PluginFilesContent) {
  flushSync(() => root.render(<Library content={content} />));
}
async function refresh() {
  if (disposed) return;
  active?.abort();
  const request = new AbortController();
  active = request;
  update({ state: "loading" });
  try {
    const { items } = await host.request(
      {
        method: "work-system/command",
        params: { name: "customFile.list", input: spec },
      },
      listing,
      { signal: request.signal },
    );
    request.signal.throwIfAborted();
    const projects = new Map(
      items.map((item) => [
        item.projectId,
        {
          projectId: item.projectId,
          source: item.source,
          signal: request.signal,
        },
      ]),
    );
    update({
      state: "ready",
      queries: [
        {
          state: "ready",
          extension: "pdf",
          items,
          sources: [...projects.values()],
        },
      ],
    });
  } catch {
    if (!request.signal.aborted) showListError();
  }
}
// A size or theme update carries no new file grants. In particular, the
// initial resize must not cancel the list request or interrupt a filter.
app.onhostcontextchanged = (change) => {
  if ("work-system/context" in change) void refresh();
};
connect({
  input: () => void refresh(),
  invalidate: () => void refresh(),
  teardown() {
    disposed = true;
    active?.abort();
    flushSync(() => root.render(null));
  },
  failure: showListError,
});
