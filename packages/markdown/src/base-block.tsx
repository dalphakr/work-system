import {
  type Base,
  type BaseFile,
  type BaseHost,
  parseBase,
  type QueryResult,
  type RowScope,
  runQuery,
  toDisplay,
  type Value,
} from "@type32/obsidian-bases-parser";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { BlockError, DocumentsStatus } from "./block-status";
import { type ProjectDocument, resolveDocumentLink } from "./document-index.ts";
import { FileChip, useMarkdownFiles } from "./file-links";
import { useProjectDocuments } from "./project-documents";

function baseHost(
  documents: readonly ProjectDocument[],
  files: readonly string[],
): BaseHost {
  const byPath = new Map(
    documents.map((document) => [document.path, document]),
  );
  const backlinks = new Map<string, string[]>();
  for (const document of documents)
    for (const { link } of [...document.links, ...document.embeds]) {
      const target = resolveDocumentLink(link, document.path, files);
      if (!target) continue;
      const sources = backlinks.get(target) ?? [];
      if (!sources.includes(document.path)) sources.push(document.path);
      backlinks.set(target, sources);
    }
  const known = new Set(files);
  return {
    file(path): BaseFile | null {
      if (!known.has(path)) return null;
      const document = byPath.get(path);
      // Project listings carry no file times, so time properties read as empty.
      return document
        ? {
            path,
            ctime: 0,
            mtime: 0,
            size: document.text.length,
            frontmatter: document.frontmatter,
            tags: document.tags,
            links: document.links,
            embeds: document.embeds,
          }
        : { path, ctime: 0, mtime: 0, size: 0 };
    },
    resolve: (link, from) => resolveDocumentLink(link, from, files),
    backlinks: (path) => backlinks.get(path) ?? [],
  };
}

function propertyLabel(base: Base, property: string) {
  const configured = base.properties?.[property]?.displayName;
  if (typeof configured === "string" && configured) return configured;
  return property.replace(/^note\./, "");
}

function ValueView({ value, row }: { value: Value; row: RowScope }): ReactNode {
  switch (value.type) {
    case "Null":
      return null;
    case "File":
      return <FileChip file={{ path: value.path }} />;
    case "Link": {
      const target = row.context.host.resolve(value.path, row.path);
      return target ? (
        <FileChip file={{ path: target }} label={value.display ?? undefined} />
      ) : (
        toDisplay(value)
      );
    }
    case "List":
      return value.items.map((item, index) => (
        // Items have no identity beyond their position in the list.
        <Fragment key={index}>
          {index > 0 && ", "}
          <ValueView value={item} row={row} />
        </Fragment>
      ));
    default:
      return toDisplay(value);
  }
}

function Cell({ row, property }: { row: RowScope; property: string }) {
  if (property === "file.name")
    return (
      <FileChip
        file={{ path: row.path }}
        label={row.path.split("/").at(-1)?.replace(/\.md$/i, "")}
      />
    );
  return <ValueView value={row.property(property)} row={row} />;
}

function resultCount(result: QueryResult) {
  const shown = result.rows.length;
  if (shown < result.total) return `Showing ${shown} of ${result.total}`;
  return shown === 1 ? "1 result" : `${shown} results`;
}

function TableView({
  base,
  columns,
  result,
}: {
  base: Base;
  columns: string[];
  result: QueryResult;
}) {
  const grouped = result.groups.some((group) => group.key !== null);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHead key={column}>{propertyLabel(base, column)}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {result.groups.map((group, index) => (
          // Group keys may repeat as text, so the position identifies a group.
          <Fragment key={index}>
            {grouped && (
              <TableRow>
                <TableHead colSpan={columns.length}>
                  {group.key ? toDisplay(group.key) : "No value"}
                </TableHead>
              </TableRow>
            )}
            {group.rows.map((row) => (
              <TableRow key={row.path}>
                {columns.map((column) => (
                  <TableCell key={column}>
                    <Cell row={row} property={column} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </Fragment>
        ))}
      </TableBody>
      {result.summaries.size > 0 && (
        <TableFooter>
          <TableRow>
            {columns.map((column) => {
              const summary = result.summaries.get(column);
              return (
                <TableCell key={column}>
                  {summary ? toDisplay(summary) : null}
                </TableCell>
              );
            })}
          </TableRow>
        </TableFooter>
      )}
    </Table>
  );
}

function ListView({
  base,
  columns,
  result,
}: {
  base: Base;
  columns: string[];
  result: QueryResult;
}) {
  const details = columns.filter((column) => column !== "file.name");
  return (
    <ul className="work-markdown-base-list">
      {result.rows.map((row) => (
        <li key={row.path}>
          <Cell row={row} property="file.name" />
          {details.map((column) => (
            <p key={column}>
              <span>{propertyLabel(base, column)}</span>{" "}
              <ValueView value={row.property(column)} row={row} />
            </p>
          ))}
        </li>
      ))}
    </ul>
  );
}

/**
 * An Obsidian Bases view of the project's files, for a `base` code block or an
 * embedded `.base` file (06 FM-02, stage 4). `thisPath` is `this` in formulas.
 */
export function BaseBlock({
  source,
  thisPath,
  view: initialView,
  fallback,
}: {
  source: string;
  thisPath?: string;
  view?: string;
  fallback: ReactNode;
}) {
  const context = useMarkdownFiles();
  const documents = useProjectDocuments();
  const parsed = useMemo(() => parseBase(source), [source]);
  const views = parsed.base?.views ?? [];
  const [selected, setSelected] = useState(initialView);
  const view =
    views.find((item) => item.name === selected) ??
    views.find((item) => item.name === initialView) ??
    views[0];
  const query = useMemo(() => {
    if (!parsed.base || !view || documents.state !== "ready") return;
    try {
      const host = baseHost(documents.documents, documents.files);
      return {
        result: runQuery(parsed.base, view.name, {
          host,
          paths: documents.files,
          now: Date.now(),
          thisPath: thisPath ?? context?.documentPath ?? "",
        }),
      };
    } catch (error) {
      return {
        error:
          error instanceof Error ? error.message : "Couldn't run this base.",
      };
    }
  }, [parsed.base, view, documents, thisPath, context?.documentPath]);

  if (!parsed.base)
    return (
      <BlockError
        message={`Unable to parse this base: ${parsed.error}`}
        fallback={fallback}
      />
    );
  if (documents.state !== "ready")
    return <DocumentsStatus documents={documents} fallback={fallback} />;
  if (!query?.result || !view)
    return <BlockError message={query?.error ?? ""} fallback={fallback} />;
  const columns = view.order?.length ? view.order : ["file.name"];
  return (
    <section className="work-markdown-base" aria-label={view.name}>
      <div className="work-markdown-base-header">
        {views.length > 1 ? (
          <Tabs
            value={view.name}
            onValueChange={(value) => setSelected(String(value))}
          >
            <TabsList>
              {views.map((item) => (
                <TabsTrigger key={item.name} value={item.name}>
                  {item.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        ) : (
          <span>{view.name}</span>
        )}
        <span className="work-markdown-block-status">
          {resultCount(query.result)}
        </span>
      </div>
      {view.type === "cards" || view.type === "list" ? (
        <ListView base={parsed.base} columns={columns} result={query.result} />
      ) : (
        <TableView base={parsed.base} columns={columns} result={query.result} />
      )}
    </section>
  );
}
