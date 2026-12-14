import { listing, readPreview } from "../local/file-data";
import type { PreparedEmbed } from "./embed-lease.ts";
import {
  type ProjectDocumentStart,
  projectTextRequest,
} from "./embed-presentation.ts";

/** A declared .canvas or .base file in the parent document's project. */
export type DocumentEmbedTarget = {
  projectId: string;
  path: string;
  view?: string;
};

export type DocumentEmbed = Omit<ProjectDocumentStart, "dark"> & {
  read: (path: string, signal: AbortSignal) => Promise<string>;
};

/**
 * The file and the project's Markdown documents, read with the reader's
 * access the way the thread body reads them.
 */
export async function readDocumentEmbed(
  target: DocumentEmbedTarget,
  signal: AbortSignal,
): Promise<DocumentEmbed> {
  const tree = await listing(target.projectId);
  signal.throwIfAborted();
  const documents = tree.paths.filter((path) =>
    /\.(?:md|markdown)$/i.test(path),
  );
  return {
    path: target.path,
    view: target.view,
    files: [target.path, ...documents],
    async read(path, readSignal) {
      const preview = await readPreview(
        tree.local,
        target.projectId,
        path,
        readSignal,
      );
      if (preview.kind !== "text") throw new Error("The file isn't text.");
      return preview.content;
    },
  };
}

/**
 * A .canvas or .base embed that the host previews itself (P-315). The frame
 * asks for each document it needs, and the host reads only the listed paths
 * with the reader's own access.
 */
export function documentEmbed(
  document: DocumentEmbed,
  host: {
    dark: () => boolean;
    visible: () => boolean;
    subscribe: (listener: () => void) => () => void;
    sizeChanged: (height: number) => void;
  },
): PreparedEmbed {
  const listen = new AbortController();
  let unwatch = () => {};
  return {
    mount(_, port) {
      const update = () =>
        port.postMessage({ hidden: !host.visible() || listen.signal.aborted });
      unwatch = host.subscribe(update);
      update();
      const { read, ...shown } = document;
      const start: ProjectDocumentStart = { ...shown, dark: host.dark() };
      port.postMessage({ projectDocument: start });
      port.addEventListener(
        "message",
        ({ data }) => {
          if (!host.visible() || listen.signal.aborted) return;
          if (Number.isFinite(data?.widgetHeight) && data.widgetHeight > 0) {
            host.sizeChanged(data.widgetHeight);
            return;
          }
          const request = projectTextRequest.safeParse(data?.readProjectText);
          if (!request.success) return;
          const { id, path } = request.data;
          const failed = () => {
            if (!listen.signal.aborted)
              port.postMessage({ projectText: { id, failed: true } });
          };
          if (!document.files.includes(path)) {
            failed();
            return;
          }
          read(path, listen.signal).then(
            (text) => port.postMessage({ projectText: { id, text } }),
            failed,
          );
        },
        { signal: listen.signal },
      );
    },
    close() {
      listen.abort();
      unwatch();
    },
  };
}
