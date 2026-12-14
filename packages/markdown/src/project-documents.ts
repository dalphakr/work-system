import { useEffect, useRef, useState } from "react";
import { type ProjectDocument, readProjectDocument } from "./document-index.ts";
import { useMarkdownFiles } from "./file-links";

export type ProjectDocuments =
  | { state: "unavailable" }
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; documents: ProjectDocument[]; files: readonly string[] };

const markdownPath = /\.(?:md|markdown)$/i;

type ReadText = (path: string, signal: AbortSignal) => Promise<string>;

// Blocks in the same view share reads for a short time instead of reading
// every document again for each block or render.
const cacheLifetime = 15_000;
const readCache = new Map<string, { at: number; text: Promise<string> }>();

function cachedRead(key: string, path: string, read: ReadText) {
  const cached = readCache.get(key);
  if (cached && Date.now() - cached.at < cacheLifetime) return cached.text;
  // The shared read outlives one block, so it is not tied to a block's signal.
  const text = read(path, new AbortController().signal);
  readCache.set(key, { at: Date.now(), text });
  text.catch(() => readCache.delete(key));
  return text;
}

async function readAll(
  paths: readonly string[],
  scope: string,
  read: ReadText,
  signal: AbortSignal,
) {
  const documents: ProjectDocument[] = [];
  let failed = 0;
  let next = 0;
  async function worker() {
    while (next < paths.length) {
      const path = paths[next++];
      if (path === undefined) return;
      try {
        const text = await cachedRead(`${scope}\0${path}`, path, read);
        signal.throwIfAborted();
        documents.push(readProjectDocument(path, text));
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof DOMException && error.name === "AbortError")
          throw error;
        failed += 1;
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  if (failed && !documents.length)
    throw new Error("No document could be read.");
  return documents.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Reads the current project's Markdown documents with the host's reader. The
 * host supplies `files` and `readProjectText` only where the reader may see
 * the project (a project thread or a Markdown File).
 */
export function useProjectDocuments(): ProjectDocuments {
  const context = useMarkdownFiles();
  const files = context?.files;
  const read = context?.readProjectText;
  const readRef = useRef(read);
  readRef.current = read;
  const available = !!files && !!read;
  const key = available
    ? `${context?.currentProjectId ?? ""}\n${files.join("\n")}`
    : "";
  const [result, setResult] = useState<{
    key: string;
    value: ProjectDocuments;
  }>();

  useEffect(() => {
    if (!key) return;
    const [scope = "", ...paths] = key.split("\n");
    const controller = new AbortController();
    const reader: ReadText = (path, signal) => {
      const current = readRef.current;
      if (!current) return Promise.reject(new Error("No reader."));
      return current(path, signal);
    };
    readAll(
      paths.filter((path) => markdownPath.test(path)),
      scope,
      reader,
      controller.signal,
    ).then(
      (documents) =>
        setResult({
          key,
          value: { state: "ready", documents, files: paths },
        }),
      () => {
        if (!controller.signal.aborted)
          setResult({ key, value: { state: "error" } });
      },
    );
    return () => controller.abort();
  }, [key]);

  if (!available) return { state: "unavailable" };
  return result?.key === key ? result.value : { state: "loading" };
}
