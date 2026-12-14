import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { cn } from "@work-system/ui/lib/utils";
import { ChooseIssueDialog } from "@work-system/ui/patterns/structured-data/structured-data-menu";
import {
  DataObjectBadge,
  formatCount,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type {
  DataEditBlock,
  SchemaTable,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { EyeIcon, PlusIcon, Table2Icon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ThreadCount } from "./database-screen";
import {
  ItemListSkeleton,
  LoadErrorEmpty,
  NoAccessState,
} from "./structured-data-states";

export type SchemaScreenContent =
  | { state: "loading" }
  | { state: "error"; message: string; onRetry?: () => void }
  /** The schema no longer exists in the RDB. */
  | { state: "deleted" }
  | { state: "no-access" }
  | { state: "ready"; tables: SchemaTable[] };

export type SchemaScreenProps = {
  size?: ThreadSize;
  /** SchemaTabHeader. Leave it out in a floating tab. */
  header?: ReactNode;
  /** The RDB's display name for the Alerts. */
  databaseName: string;
  content: SchemaScreenContent;
  /**
   * Why New table can't run, if it can't. The empty state shows New table when
   * it can, and on Original with Require review on, where it opens the Choose
   * issue Dialog (08 DE-13 6, P-240).
   */
  editBlock?: DataEditBlock;
  onNewTable?: () => void;
  /** Choose issue in that Dialog. It opens the branch selector. */
  onChooseIssue?: () => void;
  onOpenTable?: (table: string, background?: boolean) => void;
  className?: string;
};

/** Inside of the Schema tab: one Item per table (08 RDB 탭과 Schema 탭). */
export function SchemaScreen({
  size = "standard",
  header,
  databaseName,
  content,
  editBlock,
  onNewTable,
  onChooseIssue,
  onOpenTable,
  className,
}: SchemaScreenProps) {
  const [choosingIssue, setChoosingIssue] = useState(false);
  if (content.state === "no-access") {
    return (
      <div className={cn("flex size-full min-h-0 flex-col", className)}>
        <NoAccessState />
      </div>
    );
  }
  const empty = content.state === "ready" && content.tables.length === 0;
  const reviewRequired = editBlock === "review-required";
  return (
    <div
      data-slot="schema-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      {content.state === "error" && (
        <LoadErrorEmpty message={content.message} onRetry={content.onRetry} />
      )}
      {content.state === "deleted" && (
        <div className="shrink-0 px-4 pt-3">
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>
              This schema no longer exists in {databaseName}.
            </AlertTitle>
          </Alert>
        </div>
      )}
      {empty && (
        <Empty className="min-h-0 flex-1">
          <EmptyHeader>
            <EmptyTitle>No tables yet</EmptyTitle>
          </EmptyHeader>
          {((editBlock === undefined && onNewTable) || reviewRequired) && (
            <EmptyContent>
              <Button
                size="sm"
                onClick={() =>
                  reviewRequired ? setChoosingIssue(true) : onNewTable?.()
                }
              >
                <PlusIcon data-icon="inline-start" />
                New table
              </Button>
            </EmptyContent>
          )}
        </Empty>
      )}
      {(content.state === "loading" || content.state === "ready") && !empty && (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col overflow-y-auto py-6",
            threadPaddingX[size],
          )}
        >
          {content.state === "loading" && <ItemListSkeleton />}
          {content.state === "ready" && (
            <ItemGroup className="gap-2">
              {content.tables.map((table) => (
                <Item
                  key={table.name}
                  variant="outline"
                  size="sm"
                  render={onOpenTable ? <button type="button" /> : undefined}
                  onAuxClick={
                    onOpenTable
                      ? (event) => {
                          if (event.button === 1) {
                            event.preventDefault();
                            onOpenTable(table.name, true);
                          }
                        }
                      : undefined
                  }
                  className={cn("text-left", onOpenTable && "hover:bg-muted")}
                  onClick={
                    onOpenTable
                      ? (event) =>
                          onOpenTable(
                            table.name,
                            event.metaKey || event.ctrlKey,
                          )
                      : undefined
                  }
                >
                  <ItemMedia variant="icon">
                    {table.kind === "view" ? (
                      <EyeIcon className="text-muted-foreground" />
                    ) : (
                      <Table2Icon className="text-muted-foreground" />
                    )}
                  </ItemMedia>
                  <ItemContent className="basis-24">
                    <ItemTitle className="max-w-full">
                      <span className="truncate" title={table.name}>
                        {table.name}
                      </span>
                      {table.branchStatus && (
                        <DataObjectBadge
                          status={table.branchStatus}
                          previousName={table.previousName}
                        />
                      )}
                    </ItemTitle>
                    {table.description && (
                      <ItemDescription
                        className="line-clamp-1"
                        title={table.description}
                      >
                        {table.description}
                      </ItemDescription>
                    )}
                  </ItemContent>
                  {(table.exactRows !== undefined ||
                    table.estimatedRows != null) && (
                    <span className="shrink-0 text-sm text-muted-foreground">
                      {table.exactRows !== undefined
                        ? formatCount(table.exactRows)
                        : table.estimatedRows != null &&
                          `~${formatCount(table.estimatedRows)}`}{" "}
                      rows
                    </span>
                  )}
                  <ThreadCount count={table.threadCount} />
                </Item>
              ))}
            </ItemGroup>
          )}
        </div>
      )}
      <ChooseIssueDialog
        open={choosingIssue}
        onOpenChange={setChoosingIssue}
        title="New table"
        databaseName={databaseName}
        onChooseIssue={() => {
          setChoosingIssue(false);
          onChooseIssue?.();
        }}
      />
    </div>
  );
}
