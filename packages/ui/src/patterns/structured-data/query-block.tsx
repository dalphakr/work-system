import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { useHighlightedCode } from "@work-system/ui/hooks/use-highlighted-code";
import { cn } from "@work-system/ui/lib/utils";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CodeXmlIcon,
  CopyIcon,
  DatabaseIcon,
  EllipsisIcon,
  GitBranchIcon,
  RotateCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { DataGrid } from "./data-grid";
import { SqlCodeInput, type SqlCodeInputProps } from "./sql-code-input";
import { formatCount, pluralize } from "./structured-data-parts";
import type { DataColumn, DataRow } from "./structured-data-types";

/** The result of a query in a document (08 EV). */
export type QueryBlockResult =
  | { state: "loading" }
  | {
      state: "ready";
      columns: DataColumn[];
      rows: DataRow[];
      rowCount: number;
      /** More than 10,000 rows (08 EV-06). */
      truncated: boolean;
      /** An input changed and the query runs again. The last result dims (08 EV-13). */
      rerunning?: boolean;
    }
  /** SQL errors and component attribute errors (08 EV-10). */
  | { state: "error"; message: string }
  /** The RDB doesn't exist or the viewer can't read it (08 EV-02). */
  | { state: "no-access" }
  /** A write statement (08 EV-03). */
  | { state: "read-only" }
  /** The RDB was disconnected (08 DX-08). */
  | { state: "disconnected" };

export type QueryBlockAction = "refresh" | "copy-sql";
export type QuerySqlEditorTarget = { sql: string; rdb: string };

export type QueryBlockProps = {
  /** The query's name, such as `orders_by_month`. */
  name: string;
  /** The RDB's display name when it isn't the built-in RDB. */
  databaseName?: string;
  /** RDB name from the declaration, which may differ from its display name. */
  rdb?: string;
  /** Issue ID of the data branch when it isn't Original (08 EV-04). */
  branch?: string;
  sql: string;
  result: QueryBlockResult;
  /** When the result was read, such as `Updated 3 min ago` (08 EV-07). */
  updatedAt?: string;
  /** Blocks start collapsed to their header line. */
  expanded: boolean;
  /**
   * Shows the SQL above the result when the block is expanded. Editable files
   * and drafts pass false because the editable SQL code block sits right
   * above the block (08 EV-09).
   */
  showSql?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onMenuAction?: (action: QueryBlockAction) => void;
  onOpenInSqlEditor?: (target: QuerySqlEditorTarget) => void;
};

/** A message in place of a block that can't show its result (08 EV-02, EV-03, EV-10). */
export function QueryBlockAlert({
  title,
  description,
}: {
  title: string;
  description?: string;
}) {
  return (
    <Alert variant="destructive" data-slot="query-block-alert">
      <TriangleAlertIcon />
      <AlertTitle>{title}</AlertTitle>
      {description && (
        <AlertDescription className="font-mono text-xs">
          {description}
        </AlertDescription>
      )}
    </Alert>
  );
}

/** The message of a result that can't be shown, or undefined. */
function resultAlert(result: QueryBlockResult, name: string) {
  if (result.state === "error")
    return { title: result.message, description: name };
  if (result.state === "no-access") {
    return { title: "Database not found or you don't have access." };
  }
  if (result.state === "read-only") {
    return { title: "Queries in documents are read-only.", description: name };
  }
  if (result.state === "disconnected") {
    return { title: "This database is disconnected." };
  }
  return undefined;
}

/** Highlighted SQL lines in a muted box, in the code style of documents (14/20). */
function SqlLines({ sql }: { sql: string }) {
  const lines = useHighlightedCode(sql, "sql");
  return (
    <div className="overflow-x-auto px-3 py-2 font-mono text-sm/5 whitespace-pre">
      {lines.map((line, index) => (
        // Lines are positional; the text decides what each one holds.
        <div key={index} className="min-h-5">
          {line}
        </div>
      ))}
    </div>
  );
}

/**
 * A named `sql` block of a document in view mode (08 쿼리 블록과 컴포넌트). It
 * starts collapsed to its header; a click shows the SQL and the result table.
 *
 * The header keeps the query's target readable in narrow tabs: the name, the
 * database, and the branch wrap onto their own lines before they truncate, and
 * the row count and time move to the next line together.
 */
export function QueryBlock({
  name,
  databaseName,
  rdb = "workspace",
  branch,
  sql,
  result,
  updatedAt,
  expanded,
  showSql = true,
  onExpandedChange,
  onMenuAction,
  onOpenInSqlEditor,
}: QueryBlockProps) {
  if (result.state === "loading") {
    return (
      <Skeleton data-slot="query-block" className="h-9 w-full rounded-lg" />
    );
  }
  const alert = resultAlert(result, name);
  if (alert !== undefined) return <QueryBlockAlert {...alert} />;
  const ready = result.state === "ready" ? result : undefined;
  const ExpandIcon = expanded ? ChevronDownIcon : ChevronRightIcon;

  return (
    <div
      data-slot="query-block"
      className="@container/query flex flex-col overflow-hidden rounded-lg border bg-background"
    >
      <div className="flex items-start gap-2 pr-1 pl-2 text-sm @max-xs/query:gap-1 @max-xs/query:pl-1">
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-start gap-2 py-2 text-left outline-hidden @max-xs/query:gap-1 focus-visible:underline"
          onClick={() => onExpandedChange?.(!expanded)}
        >
          <ExpandIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <DatabaseIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground @max-xs/query:hidden" />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              title={name}
              className="max-w-full truncate font-mono text-xs/5 font-medium"
            >
              {name}
            </span>
            {databaseName && (
              <span
                title={databaseName}
                className="max-w-full truncate text-muted-foreground"
              >
                {databaseName}
              </span>
            )}
            {branch && (
              <Badge variant="secondary" title={branch} className="max-w-full">
                <GitBranchIcon className="@max-xs/query:hidden" />
                <span className="truncate">{branch}</span>
              </Badge>
            )}
            {(ready || updatedAt) && (
              <span className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-x-2 text-right text-xs/5 text-muted-foreground">
                {ready && (
                  <span>
                    {ready.truncated
                      ? "10,000+ rows"
                      : pluralize(ready.rowCount, "row", "rows")}
                  </span>
                )}
                {updatedAt && <span>{updatedAt}</span>}
              </span>
            )}
          </span>
        </button>
        <div className="py-1">
          <QueryMenu
            onMenuAction={onMenuAction}
            openSqlEditor={
              onOpenInSqlEditor
                ? () => onOpenInSqlEditor({ sql, rdb })
                : undefined
            }
          />
        </div>
      </div>
      {expanded && (
        <>
          {showSql && (
            <div className="border-t bg-muted/40">
              <SqlLines sql={sql} />
            </div>
          )}
          {ready && (
            <div
              className={cn(
                "flex max-h-80 min-h-0 flex-col border-t",
                ready.rerunning && "opacity-50",
              )}
            >
              <DataGrid
                columns={ready.columns}
                rows={ready.rows}
                selection="hidden"
                editState="blocked"
                showRowThreads={false}
                empty={
                  <p className="px-3 py-4 text-sm text-muted-foreground">
                    No results
                  </p>
                }
              />
            </div>
          )}
          {ready?.truncated && (
            <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">
              Showing the first 10,000 rows
            </p>
          )}
        </>
      )}
    </div>
  );
}

function QueryMenu({
  onMenuAction,
  openSqlEditor,
}: {
  onMenuAction?: (action: QueryBlockAction) => void;
  openSqlEditor?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label="Query actions" />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem onClick={() => onMenuAction?.("refresh")}>
          <RotateCwIcon aria-hidden />
          Refresh
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!openSqlEditor} onClick={openSqlEditor}>
          <CodeXmlIcon aria-hidden />
          Open in SQL editor
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onMenuAction?.("copy-sql")}>
          <CopyIcon aria-hidden />
          Copy SQL
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type QueryBlockEditorProps = {
  name: string;
  /** The `connection=` value when it isn't the built-in RDB. */
  connection?: string;
  code: SqlCodeInputProps;
  result: QueryBlockResult;
};

/**
 * A query block in the block editor (08 EV-09): the SQL as a code block and a
 * preview of the result below it. ⌘Enter runs it.
 */
export function QueryBlockEditor({
  name,
  connection,
  code,
  result,
}: QueryBlockEditorProps) {
  const alert = resultAlert(result, name);
  return (
    <div
      data-slot="query-block-editor"
      className="flex flex-col overflow-hidden rounded-lg border bg-background"
    >
      <div className="flex h-9 items-center gap-2 border-b px-3 font-mono text-xs text-muted-foreground">
        <span>sql {name}</span>
        {connection && <span>connection={connection}</span>}
        <span className="flex-1" />
        <span className="font-sans">⌘↵ to run</span>
      </div>
      <div className="flex h-48 flex-col">
        <SqlCodeInput {...code} />
      </div>
      <div className="border-t">
        {result.state === "loading" && (
          <div className="flex flex-col gap-2 p-3">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-1/3" />
          </div>
        )}
        {alert && (
          <div className="p-3">
            <QueryBlockAlert {...alert} />
          </div>
        )}
        {result.state === "ready" && (
          <div className="flex max-h-60 min-h-0 flex-col">
            <DataGrid
              columns={result.columns}
              rows={result.rows}
              selection="hidden"
              editState="blocked"
              showRowThreads={false}
              empty={
                <p className="px-3 py-4 text-sm text-muted-foreground">
                  No results
                </p>
              }
            />
          </div>
        )}
        {result.state === "ready" && (
          <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">
            {formatCount(result.rowCount)}{" "}
            {result.rowCount === 1 ? "row" : "rows"}
          </p>
        )}
      </div>
    </div>
  );
}
