import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import {
  GitPullRequestIcon,
  LaptopIcon,
  TriangleAlertIcon,
  UnplugIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { DataGrid } from "./data-grid";
import { formatCount, pluralize } from "./structured-data-parts";
import type {
  DataBranch,
  DataCellPosition,
  DataColumn,
  DataRow,
} from "./structured-data-types";

type SqlRowsResult = {
  state: "rows";
  columns: DataColumn[];
  /** Up to 1,000 rows. */
  rows: DataRow[];
  rowCount: number;
  durationMs: number;
  /** The query returned more than 1,000 rows. */
  truncated: boolean;
};

/** What the result area shows (08 SQL 편집기의 결과 영역). */
export type SqlResult =
  | { state: "idle" }
  | { state: "sql-setup-required" }
  | { state: "running"; recording?: boolean }
  | SqlRowsResult
  /** A write recorded in the local changes (08 DE-09). */
  | { state: "written"; changeCount: number; returnedRows?: SqlRowsResult }
  /** A write on the Original branch of an RDB whose Require review is on. */
  | { state: "review-required" }
  /** A write while the local runtime is disconnected (08 DV-16). */
  | { state: "runtime-disconnected" }
  | { state: "error"; message: string; line?: number }
  | { state: "canceled" }
  | { state: "timed-out" };

export type SqlResultAreaProps = {
  result: SqlResult;
  branch: DataBranch;
  /** The RDB's display name. */
  databaseName: string;
  onCancel?: () => void;
  onRunAgain?: () => void;
  onReviewChanges?: () => void;
  onChooseIssue?: () => void;
  onOpenSettings?: () => void;
  edited?: boolean;
  columnWidths?: Readonly<Record<string, number>>;
  onColumnWidthChange?: (column: string, width: number) => void;
};

/** The lower half of the SQL editor. */
export function SqlResultArea({
  result,
  branch,
  databaseName,
  onCancel,
  onRunAgain,
  onReviewChanges,
  onChooseIssue,
  onOpenSettings,
  edited,
  columnWidths,
  onColumnWidthChange,
}: SqlResultAreaProps) {
  if (result.state === "rows") {
    return (
      <div data-slot="sql-result" className="flex h-full min-h-0 flex-col">
        <SqlRows {...{ result, edited, columnWidths, onColumnWidthChange }} />
      </div>
    );
  }

  let content: ReactNode;
  if (result.state === "idle") {
    content = (
      <p className="text-sm text-muted-foreground">
        Run a query to see results
      </p>
    );
  } else if (result.state === "running") {
    content = (
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <Spinner />
        Running…
        {!result.recording && (
          <Button variant="outline" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    );
  } else if (result.state === "canceled") {
    content = (
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        Query canceled.
        <Button variant="outline" size="sm" onClick={onRunAgain}>
          Run again
        </Button>
      </div>
    );
  } else if (result.state === "written") {
    content = (
      <div className="flex flex-col items-center gap-2 text-center">
        <div className="flex flex-wrap items-center justify-center gap-3 text-sm font-medium">
          <span className="flex items-center gap-1.5">
            <LaptopIcon className="size-4 text-muted-foreground" />
            {formatCount(result.changeCount)}{" "}
            {result.changeCount === 1 ? "change" : "changes"} added to local
            changes
          </span>
          {result.changeCount > 0 && (
            <Button variant="outline" size="sm" onClick={onReviewChanges}>
              Review changes
            </Button>
          )}
        </div>
        {result.changeCount > 0 && (
          <p className="text-sm text-muted-foreground">
            {branch.kind === "original"
              ? `Apply them to update ${databaseName}.`
              : `Add them to a pull request on ${branch.issueKey}.`}
          </p>
        )}
      </div>
    );
  }

  if (result.state === "written" && result.returnedRows) {
    return (
      <div data-slot="sql-result" className="flex h-full min-h-0 flex-col">
        <div className="shrink-0 border-b p-3">{content}</div>
        <SqlRows
          result={result.returnedRows}
          {...{ edited, columnWidths, onColumnWidthChange }}
        />
      </div>
    );
  }

  if (content !== undefined) {
    return (
      <div
        data-slot="sql-result"
        className="flex h-full items-center justify-center p-6"
      >
        {content}
      </div>
    );
  }

  return (
    <div data-slot="sql-result" className="h-full overflow-auto p-4">
      {result.state === "sql-setup-required" && (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>
            Database roles are required to run SQL or change the schema.
          </AlertTitle>
          {onOpenSettings && (
            <AlertDescription>
              <Button variant="outline" size="sm" onClick={onOpenSettings}>
                Open settings
              </Button>
            </AlertDescription>
          )}
        </Alert>
      )}
      {result.state === "review-required" && (
        <Alert className="has-data-[slot=alert-action]:pr-32">
          <GitPullRequestIcon />
          <AlertTitle className="font-normal">
            Write queries on {databaseName} go through pull requests. Choose an
            issue to run them.
          </AlertTitle>
          <AlertAction className="top-1/2 -translate-y-1/2">
            <Button variant="outline" size="sm" onClick={onChooseIssue}>
              Choose issue
            </Button>
          </AlertAction>
        </Alert>
      )}
      {result.state === "runtime-disconnected" && (
        <Alert>
          <UnplugIcon />
          <AlertTitle className="font-normal">
            Write queries are unavailable. Restart Work System to run them.
          </AlertTitle>
        </Alert>
      )}
      {result.state === "error" &&
        (edited ? (
          <div role="status">
            <EditedRunNotice />
            <p className="px-4 py-2 font-mono text-xs text-muted-foreground">
              {result.message}
            </p>
          </div>
        ) : (
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertTitle className="font-mono text-xs">
              {result.message}
            </AlertTitle>
            {result.line !== undefined && (
              <AlertDescription>Line {result.line}</AlertDescription>
            )}
          </Alert>
        ))}
      {result.state === "timed-out" && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Query timed out after 30 seconds.</AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="xs"
              className="mt-1"
              onClick={onRunAgain}
            >
              Run again
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function EditedRunNotice() {
  return (
    <p className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
      Edited since this run
    </p>
  );
}

function SqlRows({
  result,
  edited,
  columnWidths,
  onColumnWidthChange,
}: Pick<
  SqlResultAreaProps,
  "edited" | "columnWidths" | "onColumnWidthChange"
> & { result: SqlRowsResult }) {
  const [activeCell, setActiveCell] = useState<DataCellPosition>();
  const active =
    activeCell &&
    result.rows.some((row) => row.key === activeCell.rowKey) &&
    result.columns.some((column) => column.name === activeCell.column)
      ? activeCell
      : undefined;
  return (
    <>
      {edited && <EditedRunNotice />}
      <div
        className={cn("flex min-h-0 flex-1 flex-col", edited && "opacity-50")}
      >
        <DataGrid
          columns={result.columns}
          rows={result.rows}
          selection="hidden"
          activeCell={active}
          onActiveCellChange={setActiveCell}
          editState="blocked"
          showRowThreads={false}
          columnWidths={columnWidths}
          onColumnWidthChange={onColumnWidthChange}
          empty={
            <p className="px-3 py-4 text-sm text-muted-foreground">
              No results
            </p>
          }
        />
      </div>
      <div className="flex h-8 shrink-0 items-center gap-3 border-t px-4 text-xs text-muted-foreground">
        <span>
          {pluralize(result.rowCount, "row", "rows")} ·{" "}
          {formatCount(result.durationMs)} ms
        </span>
        {result.truncated && <span>Showing the first 1,000 rows</span>}
      </div>
    </>
  );
}
