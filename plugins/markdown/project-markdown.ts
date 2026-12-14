import { useEffect, useMemo, useState } from "react";
import type { connectHost } from "./bridge";
import { readMarkdownFile } from "./file-resource";
import { extensions, loadMarkdownFiles } from "./global-resource";

type Host = Pick<ReturnType<typeof connectHost>, "request">;

const projectBlock = /^[ \t>]*(?:`{3,}|~{3,})[ \t]*(?:query|base)\b/m;

/** True when the document has a query or base block (06 FM-02, stage 4). */
export function readsProjectDocuments(text: string) {
  return projectBlock.test(text);
}

function projectOf(uri: string) {
  const start = "ws-file://".length;
  const end = uri.indexOf("/", start);
  return end < 0 ? uri : uri.slice(0, end);
}

/**
 * The Markdown files of the open file's project and a reader for them, from
 * the File's own read scope. Query and base blocks search these documents.
 */
export function useProjectMarkdown(
  host: Host | undefined,
  fileUri: string | undefined,
  enabled: boolean,
) {
  const [loaded, setLoaded] = useState<{
    fileUri: string;
    uris: ReadonlyMap<string, string>;
  }>();
  const scope =
    enabled && host && fileUri?.startsWith("ws-file://") ? fileUri : undefined;

  useEffect(() => {
    if (!scope || !host) return;
    const controller = new AbortController();
    const project = projectOf(scope);
    Promise.all(
      extensions.map((extension) =>
        loadMarkdownFiles(host, extension, controller.signal),
      ),
    ).then(
      (lists) =>
        setLoaded({
          fileUri: scope,
          uris: new Map(
            lists
              .flat()
              .filter((item) => projectOf(item.resourceUri) === project)
              .map((item) => [item.path, item.resourceUri]),
          ),
        }),
      () => {
        if (!controller.signal.aborted)
          setLoaded({ fileUri: scope, uris: new Map() });
      },
    );
    return () => controller.abort();
  }, [host, scope]);

  const uris = loaded?.fileUri === scope ? loaded?.uris : undefined;
  return useMemo(() => {
    if (!uris || !host) return {};
    return {
      files: [...uris.keys()],
      readProjectText: async (path: string, signal: AbortSignal) => {
        const uri = uris.get(path);
        if (!uri) throw new Error("The file isn't in this project.");
        signal.throwIfAborted();
        return (await readMarkdownFile(host, uri)).text;
      },
    };
  }, [host, uris]);
}
