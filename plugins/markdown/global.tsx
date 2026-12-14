import "./viewer.css";
import {
  type PluginFilesQueryResult,
  PluginFilesScreen,
  type PluginListFile,
} from "@work-system/ui/screens/plugin/plugin-files-screen";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { connectHost } from "./bridge";
import {
  extensions,
  fileContextMenu,
  loadMarkdownFiles,
  type MarkdownExtension,
  openFile,
} from "./global-resource";

function Global() {
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 480);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 480px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<
    Partial<Record<MarkdownExtension, PluginFilesQueryResult>>
  >({});
  const connection = useRef<ReturnType<typeof connectHost>>(undefined);

  useEffect(() => {
    const requests = new Map<MarkdownExtension, AbortController>();
    let closed = false;
    let initialized = false;

    function retire() {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
      setResults({});
    }
    function failed(extension: MarkdownExtension): PluginFilesQueryResult {
      return {
        extension,
        sources: [],
        state: "error",
        onRetry: () => load(extension),
      };
    }
    function ready(
      extension: MarkdownExtension,
      items: readonly PluginListFile[],
      signal: AbortSignal,
    ): PluginFilesQueryResult {
      const projects = new Map(
        items.map(({ projectId, source }) => [
          projectId,
          { projectId, source, signal },
        ]),
      );
      return {
        extension,
        items,
        sources: [...projects.values()],
        state: "ready",
      };
    }
    function load(extension: MarkdownExtension) {
      if (closed) return;
      if (!initialized) {
        void initialize();
        return;
      }
      requests.get(extension)?.abort();
      const controller = new AbortController();
      requests.set(extension, controller);
      const { signal } = controller;
      setResults((previous) => {
        const item = previous[extension];
        return item?.state === "error"
          ? { ...previous, [extension]: { ...item, retrying: true } }
          : previous;
      });
      void loadMarkdownFiles(host, extension, signal).then(
        (items) => {
          if (!signal.aborted)
            setResults((values) => ({
              ...values,
              [extension]: ready(extension, items, signal),
            }));
        },
        () => {
          if (!signal.aborted)
            setResults((values) => ({
              ...values,
              [extension]: failed(extension),
            }));
        },
      );
    }
    function refresh() {
      retire();
      for (const extension of extensions) load(extension);
    }
    const host = connectHost((method) => {
      switch (method) {
        case "ping":
        case "ui/notifications/tool-input":
          return {};
        case "ui/resource-teardown":
          closed = true;
          retire();
          return {};
        case "ui/notifications/host-context-changed":
        case "work-system/notifications/query-invalidated":
          if (!closed) refresh();
          return {};
      }
    });
    connection.current = host;
    let initializing = false;
    async function initialize() {
      if (closed || initializing) return;
      initializing = true;
      try {
        await host.request("ui/initialize", {
          protocolVersion: "2026-01-26",
          appInfo: { name: "Markdown", version: "0.1.0" },
          appCapabilities: {},
        });
        if (closed) return;
        initialized = true;
        host.notify("ui/notifications/initialized");
        refresh();
      } catch {
        if (!closed)
          setResults({ md: failed("md"), markdown: failed("markdown") });
      } finally {
        initializing = false;
      }
    }
    void initialize();
    return () => {
      closed = true;
      for (const controller of requests.values()) controller.abort();
      connection.current = undefined;
      host.dispose();
    };
  }, []);

  const { md, markdown } = results;
  return (
    <div className="h-dvh">
      <PluginFilesScreen
        kind="markdown"
        narrow={narrow}
        query={query}
        onQueryChange={setQuery}
        content={
          md && markdown
            ? { state: "ready", queries: [md, markdown] }
            : { state: "loading" }
        }
        onOpenFile={(input) =>
          connection.current?.request("work-system/open", openFile.parse(input))
        }
        onFileContextMenu={(input) => {
          void connection.current
            ?.request("work-system/contextMenu", fileContextMenu.parse(input))
            .catch(() => {});
        }}
      />
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Global />);
