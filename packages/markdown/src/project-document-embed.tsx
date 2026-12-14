import { Spinner } from "@work-system/ui/components/ui/spinner";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { BaseBlock } from "./base-block";
import { BlockError } from "./block-status";
import { CanvasView, readJsonCanvas } from "./canvas-view";
import { FileChip, useMarkdownFiles } from "./file-links";
import { isProjectDocumentEmbed } from "./project-document-path";
import type { FileReference } from "./syntax";

export { embeddedView, isProjectDocumentEmbed } from "./project-document-path";

function CanvasEmbed({
  file,
  source,
  renderText,
}: {
  file: FileReference;
  source: string;
  renderText: (text: string) => ReactNode;
}) {
  const read = useMemo(() => {
    try {
      return { canvas: readJsonCanvas(source) };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : "Invalid canvas.",
      };
    }
  }, [source]);
  if (!read.canvas)
    return (
      <BlockError
        message={read.error ?? ""}
        fallback={<FileChip file={file} />}
      />
    );
  return (
    <CanvasView
      canvas={read.canvas}
      renderText={renderText}
      label={file.path.split("/").at(-1) ?? file.path}
    />
  );
}

/**
 * A .base or .canvas file embedded with `![[…]]` (06 FM-02, stage 4). The file
 * chip above it opens the file. A file the host can't read stays a chip.
 */
export function ProjectDocumentEmbed({
  file,
  view,
  renderText,
}: {
  file: FileReference;
  view?: string;
  renderText: (text: string) => ReactNode;
}) {
  const read = useMarkdownFiles()?.readProjectText;
  // Hosts may create the reader on each render. Read again only for a new file.
  const reader = useRef(read);
  reader.current = read;
  const readable = !!read;
  const [loaded, setLoaded] = useState<{
    path: string;
    text?: string;
    failed?: true;
  }>();
  useEffect(() => {
    const current = reader.current;
    if (!readable || !current) return;
    const controller = new AbortController();
    current(file.path, controller.signal).then(
      (text) => setLoaded({ path: file.path, text }),
      () => {
        if (!controller.signal.aborted)
          setLoaded({ path: file.path, failed: true });
      },
    );
    return () => controller.abort();
  }, [readable, file.path]);

  const current = loaded?.path === file.path ? loaded : undefined;
  if (!read || current?.failed) return <FileChip file={file} />;
  return (
    <figure className="work-markdown-file-embed">
      <figcaption>
        <FileChip file={file} />
      </figcaption>
      {current?.text === undefined ? (
        <p className="work-markdown-block-status">
          <Spinner />
          Loading…
        </p>
      ) : /\.canvas$/i.test(file.path) ? (
        <CanvasEmbed
          file={file}
          source={current.text}
          renderText={renderText}
        />
      ) : (
        <BaseBlock
          source={current.text}
          thisPath={file.path}
          view={view}
          fallback={<FileChip file={file} />}
        />
      )}
    </figure>
  );
}
