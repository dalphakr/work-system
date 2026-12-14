import { type ReactNode, useMemo } from "react";
import { BlockError, DocumentsStatus } from "./block-status";
import { FileChip } from "./file-links";
import { useProjectDocuments } from "./project-documents";
import {
  parseSearch,
  type SearchMatch,
  type SearchResult,
  searchDocuments,
} from "./vault-search";

const linesPerResult = 3;

function matchedLines(result: SearchResult) {
  const { text } = result.document;
  const lines: { start: number; end: number; matches: SearchMatch[] }[] = [];
  for (const match of result.matches) {
    const last = lines.at(-1);
    if (last && match.start < last.end) {
      last.matches.push(match);
      continue;
    }
    if (lines.length === linesPerResult) break;
    const start = text.lastIndexOf("\n", match.start - 1) + 1;
    const newline = text.indexOf("\n", match.start);
    const end = newline < 0 ? text.length : newline;
    lines.push({ start, end, matches: [match] });
  }
  return lines;
}

function HighlightedLine({
  text,
  start,
  end,
  matches,
}: {
  text: string;
  start: number;
  end: number;
  matches: SearchMatch[];
}) {
  const parts: ReactNode[] = [];
  let at = start;
  for (const match of matches) {
    const from = Math.max(match.start, at);
    const to = Math.min(match.end, end);
    if (from > at) parts.push(text.slice(at, from));
    if (to > from) parts.push(<mark key={from}>{text.slice(from, to)}</mark>);
    at = Math.max(at, to);
  }
  if (at < end) parts.push(text.slice(at, end));
  return <p>{parts}</p>;
}

/** An Obsidian `query` block: the search results of the project's documents. */
export function QueryBlock({
  source,
  fallback,
}: {
  source: string;
  fallback: ReactNode;
}) {
  const documents = useProjectDocuments();
  const parsed = useMemo(() => {
    try {
      return { query: parseSearch(source) };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : "Invalid search query.",
      };
    }
  }, [source]);
  const query = parsed.query;
  const results = useMemo(
    () =>
      documents.state === "ready" && query
        ? searchDocuments(query, documents.documents)
        : undefined,
    [documents, query],
  );

  if (!query)
    return <BlockError message={parsed.error ?? ""} fallback={fallback} />;
  if (documents.state !== "ready")
    return <DocumentsStatus documents={documents} fallback={fallback} />;
  const count = results?.length ?? 0;
  return (
    <section className="work-markdown-query" aria-label="Search results">
      <p className="work-markdown-block-status">
        {count === 0
          ? "No results"
          : count === 1
            ? "1 result"
            : `${count} results`}
      </p>
      {results?.map((result) => (
        <div key={result.document.path} className="work-markdown-query-result">
          <FileChip file={{ path: result.document.path }} />
          {matchedLines(result).map((line) => (
            <HighlightedLine
              key={line.start}
              text={result.document.text}
              {...line}
            />
          ))}
        </div>
      ))}
    </section>
  );
}
