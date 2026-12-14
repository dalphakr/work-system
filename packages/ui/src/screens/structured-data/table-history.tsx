import { Button } from "@work-system/ui/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@work-system/ui/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { DataChangeCountsLabel } from "@work-system/ui/patterns/structured-data/data-diff";
import {
  DisabledHint,
  pluralize,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { DataChangeCounts } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  ThreadAuthorName,
  type ThreadPerson,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  BotIcon,
  ChevronDownIcon,
  EllipsisVerticalIcon,
  HistoryIcon,
  Undo2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import { LoadErrorEmpty } from "./structured-data-states";

/** Header of the History Drawer tab: the table, then History (08 화면의 History). */
export function TableHistoryTabHeader({
  layout = "drawer",
  tableName,
}: {
  layout?: TabHeaderLayout;
  tableName: string;
}) {
  return (
    <TabHeader
      layout={layout}
      path={[tableName]}
      current={{ label: "History", icon: <HistoryIcon /> }}
    />
  );
}

/** One change applied to the original data (08 DH-02). */
export type DataHistoryEntry = {
  id: string;
  /** Who applied the changes or merged the pull request. */
  actor: ThreadPerson;
  /**
   * applied: `{name} applied {n} changes` with Apply changes (08 DE-14).
   * merged: `{name} merged {PR title}` (08 DR-15).
   */
  kind: "applied" | "merged";
  /** Changes in an applied entry. */
  changeCount?: number;
  /** Title of a merged pull request. */
  pullRequestTitle?: string;
  /** The Agent that recorded the changes. */
  agentName?: string;
  /**
   * The member who allowed a cloud agent's request, when actor is that agent (P-249, P-269).
   * The row shows `Allowed by {name}`.
   */
  allowedBy?: string;
  /** Relative time, for example "2 hours ago". */
  timestamp: string;
  exactTimestamp?: string;
  counts: DataChangeCounts;
};

export type DataHistoryItemProps = {
  entry: DataHistoryEntry;
  /** Whether the diff is shown. Uncontrolled items use defaultOpen. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Opens the merged pull request. */
  onOpenPullRequest?: () => void;
  /** Revert in the more menu (08 DH-03). */
  onRevert?: () => void;
  /** Why Revert is off, such as a disconnected local runtime. The item shows it in a Tooltip. */
  revertDisabledHint?: string;
  /** DataDiff of the entry's changes, shown when the item is open. */
  children?: ReactNode;
};

/** An activity row of History that opens to its data diff (08 화면의 History). */
export function DataHistoryItem({
  entry,
  open,
  defaultOpen = false,
  onOpenChange,
  onOpenPullRequest,
  onRevert,
  revertDisabledHint,
  children,
}: DataHistoryItemProps) {
  const revertItem = (
    <DropdownMenuItem
      disabled={revertDisabledHint !== undefined}
      onClick={onRevert}
    >
      <Undo2Icon aria-hidden />
      Revert
    </DropdownMenuItem>
  );
  return (
    <Collapsible
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      data-slot="data-history-item"
      className="group/history flex flex-col border-b"
    >
      <div className="flex min-h-12 items-center gap-2.5 px-4 py-2 text-sm">
        <PersonAvatar person={entry.actor} size="xs" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="min-w-0">
            <ThreadAuthorName person={entry.actor} className="font-medium" />{" "}
            {entry.kind === "applied" ? (
              `applied ${pluralize(entry.changeCount ?? 0, "change", "changes")}`
            ) : (
              <>
                merged{" "}
                {onOpenPullRequest ? (
                  <button
                    type="button"
                    className="font-medium underline-offset-4 hover:underline"
                    onClick={onOpenPullRequest}
                  >
                    {entry.pullRequestTitle}
                  </button>
                ) : (
                  <span>{entry.pullRequestTitle}</span>
                )}
              </>
            )}
          </span>
          {entry.agentName !== undefined && (
            <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
              <BotIcon aria-hidden className="size-3.5" />
              {entry.agentName}
            </span>
          )}
          {entry.allowedBy !== undefined && (
            <span
              className="min-w-0 truncate text-muted-foreground"
              title={`Allowed by ${entry.allowedBy}`}
            >
              Allowed by {entry.allowedBy}
            </span>
          )}
          {entry.exactTimestamp ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="shrink-0 cursor-default text-muted-foreground"
                  />
                }
              >
                {entry.timestamp}
              </TooltipTrigger>
              <TooltipContent>{entry.exactTimestamp}</TooltipContent>
            </Tooltip>
          ) : (
            <span className="shrink-0 text-muted-foreground">
              {entry.timestamp}
            </span>
          )}
        </div>
        <DataChangeCountsLabel counts={entry.counts} />
        {(onRevert !== undefined || revertDisabledHint !== undefined) && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon-xs" aria-label="More" />
              }
            >
              <EllipsisVerticalIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              {revertDisabledHint === undefined ? (
                revertItem
              ) : (
                <DisabledHint hint={revertDisabledHint} side="left">
                  {revertItem}
                </DisabledHint>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <CollapsibleTrigger
          render={
            <Button variant="ghost" size="icon-xs" aria-label="Toggle diff" />
          }
        >
          <ChevronDownIcon className="transition-transform group-data-closed/history:-rotate-90" />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="flex flex-col gap-4 px-4 pb-4">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

const skeletonRows = ["first", "second", "third", "fourth", "fifth"];

export type TableHistoryProps = {
  state: "ready" | "loading" | "empty" | "error";
  onRetry?: () => void;
  /** More entries are left. History loads 100 at a time. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** DataHistoryItem elements, latest first. */
  children?: ReactNode;
  className?: string;
};

/** Body of the History Drawer tab of a table (08 DH-02). */
export function TableHistory({
  state,
  onRetry,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  children,
  className,
}: TableHistoryProps) {
  return (
    <div
      data-slot="table-history"
      className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto", className)}
    >
      {state === "ready" && children}
      {state === "ready" && hasMore && (
        <div className="px-4 py-3">
          <Button
            variant="ghost"
            size="xs"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore && <Spinner />}
            Show 100 more
          </Button>
        </div>
      )}
      {state === "loading" && (
        <div aria-busy="true" className="flex flex-col">
          {skeletonRows.map((key) => (
            <div
              key={key}
              className="flex h-12 items-center gap-2.5 border-b px-4"
            >
              <Skeleton className="size-6 rounded-full" />
              <Skeleton className="h-4 w-48" />
              <Skeleton className="ml-auto h-3 w-16" />
            </div>
          ))}
        </div>
      )}
      {state === "empty" && (
        <Empty className="min-h-0 flex-1 p-8">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HistoryIcon />
            </EmptyMedia>
            <EmptyTitle>No history yet</EmptyTitle>
            <EmptyDescription>
              Changes applied through Work System appear here. Changes made
              outside Work System aren't recorded.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {state === "error" && (
        <LoadErrorEmpty message="Couldn't load history." onRetry={onRetry} />
      )}
    </div>
  );
}
