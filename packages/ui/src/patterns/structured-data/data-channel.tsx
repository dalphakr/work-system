import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import { ThreadList } from "@work-system/ui/patterns/thread/thread-list";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import {
  ArrowUpRightIcon,
  ChartLineIcon,
  ChevronRightIcon,
  DatabaseIcon,
  EllipsisVerticalIcon,
  LayersIcon,
  LinkIcon,
  MessageCircleIcon,
  RotateCwIcon,
  Table2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";

/** What a data channel is about (08 DC-01). */
export type DataChannelTarget =
  | { kind: "rdb"; database: string }
  | { kind: "schema"; database: string; schema: string }
  | { kind: "table"; database: string; schema: string; table: string }
  | { kind: "metric_view"; database: string; metricView: string };

/** The target's name: the RDB's display name, the schema, the table, or the Metric View. */
export function dataChannelTargetName(target: DataChannelTarget) {
  if (target.kind === "rdb") return target.database;
  if (target.kind === "schema") return target.schema;
  if (target.kind === "table") return target.table;
  return target.metricView;
}

type PathItem = {
  label: string;
  icon: ReactNode;
  level: DataChannelTarget["kind"];
};

function pathOf(target: DataChannelTarget): PathItem[] {
  const rdb = {
    label: target.database,
    icon: <DatabaseIcon />,
    level: "rdb" as const,
  };
  if (target.kind === "rdb") return [rdb];
  if (target.kind === "metric_view") {
    return [
      rdb,
      {
        label: target.metricView,
        icon: <ChartLineIcon />,
        level: "metric_view",
      },
    ];
  }
  const schema = {
    label: target.schema,
    icon: <LayersIcon />,
    level: "schema" as const,
  };
  if (target.kind === "schema") return [rdb, schema];
  return [
    rdb,
    schema,
    { label: target.table, icon: <Table2Icon />, level: "table" },
  ];
}

export type DataChannelHeaderProps = {
  /** wide: main and split tabs. narrow: floating tab. drawer: opened with Comments (08 DC-06). */
  layout: TabHeaderLayout;
  /** The RDB's display name goes in target.database. */
  target: DataChannelTarget;
  /** A path item opens that target's tab. */
  onOpenPath?: (level: DataChannelTarget["kind"]) => void;
  onCopyLink?: () => void;
};

/**
 * The tab header of a data channel (08 화면의 채널): RDB, Schema, Table, then
 * Comments. Laid out like the file comments header of 06.
 */
export function DataChannelHeader({
  layout,
  target,
  onOpenPath,
  onCopyLink,
}: DataChannelHeaderProps) {
  // The Drawer is as narrow as a floating tab, so its path uses the small items too.
  const small = layout !== "wide";
  const path = pathOf(target);
  const last = path[path.length - 1];
  const separator = (
    <ChevronRightIcon
      aria-hidden="true"
      className={cn(
        "shrink-0 text-muted-foreground",
        small ? "size-3" : "size-4",
      )}
    />
  );
  return (
    <header
      data-slot="tab-header"
      data-layout={layout}
      className={cn(
        "flex w-full shrink-0 items-center justify-between",
        small ? "p-4" : "p-2",
        layout === "wide" && "border-b border-border",
      )}
    >
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1">
        {path.map((item) => (
          <Fragment key={item.level}>
            <Button
              type="button"
              variant="ghost"
              size={small ? "xs" : "lg"}
              title={item.label}
              className={cn(
                "min-w-0 px-1.5 text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                item === last ? "shrink" : "shrink-3",
              )}
              onClick={() => onOpenPath?.(item.level)}
            >
              {!small && item === last && item.icon}
              <span className="truncate">{item.label}</span>
            </Button>
            {separator}
          </Fragment>
        ))}
        <Button
          variant="ghost"
          size={small ? "xs" : "lg"}
          aria-current="page"
          className="shrink-0 px-1.5"
        >
          <MessageCircleIcon className={small ? "size-3" : undefined} />
          Comments
        </Button>
      </nav>
      {layout === "wide" && last && (
        <div className="flex shrink-0 items-center gap-1 px-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon-lg" aria-label="More" />
              }
            >
              <EllipsisVerticalIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => onOpenPath?.(last.level)}>
                <ArrowUpRightIcon aria-hidden />
                Open {last.label}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={onCopyLink}>
                <LinkIcon aria-hidden />
                Copy link
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </header>
  );
}

export type RowThreadLabelProps = {
  table: string;
  /** Ancestors retain the row identity without an open-row control. */
  passive?: boolean;
  /** Primary key values joined by `,`. */
  primaryKey: string;
  /** The original has no row with this key (08 DC-08). */
  rowDeleted?: boolean;
  /** Opens the table scrolled to the row. */
  onOpenRow?: () => void;
};

/** The line above the body of a thread pinned to a row (08 DC-08). Put it first in the ThreadRow body. */
export function RowThreadLabel({
  table,
  passive,
  primaryKey,
  rowDeleted = false,
  onOpenRow,
}: RowThreadLabelProps) {
  const label = (
    <>
      <Table2Icon className="size-3 shrink-0" />
      <span className="truncate" title={`${table} · ${primaryKey}`}>
        {table} · {primaryKey}
      </span>
    </>
  );
  const style = "flex min-w-0 items-center gap-1 text-sm text-muted-foreground";
  return (
    <span data-slot="row-thread-label" className="flex items-center gap-2">
      {passive ? (
        <span className={style}>{label}</span>
      ) : (
        <button
          type="button"
          disabled={rowDeleted}
          className={cn(
            style,
            "outline-hidden hover:text-foreground focus-visible:text-foreground disabled:hover:text-muted-foreground",
          )}
          onClick={onOpenRow}
        >
          {label}
        </button>
      )}
      {rowDeleted && <Badge variant="amber">Row deleted</Badge>}
    </span>
  );
}

export type DataChannelContent =
  | { state: "loading" }
  | { state: "error" }
  | { state: "empty" }
  | {
      state: "ready";
      /** ThreadRow and DateDivider items, oldest first. */
      threads: ReactNode;
      /** Shows the New threads button while newer threads arrived below the visible part (01 L-03). */
      onShowNewThreads?: () => void;
    }
  /** 02 P-09. Leave out the header and the composer. */
  | { state: "no-access" };

export type DataChannelBodyProps = {
  /** standard in a main tab, compact in a split tab, floating in a floating tab or the Drawer. */
  size?: ThreadSize;
  /** The target's name for the empty text. */
  targetName: string;
  content: DataChannelContent;
  /**
   * The target was deleted, such as `This table no longer exists in Workspace.`
   * The threads stay (08 DC-05).
   */
  deletedMessage?: string;
  /** Threads of one row only, opened from the row's thread count (08 DC-08). */
  rowFilter?: { primaryKey: string; onClear?: () => void };
  onRetry?: () => void;
};

/** The thread list of a data channel, between DataChannelHeader and the Composer. */
export function DataChannelBody({
  size = "standard",
  targetName,
  content,
  deletedMessage,
  rowFilter,
  onRetry,
}: DataChannelBodyProps) {
  if (content.state === "no-access") {
    return (
      <Empty className="min-h-0 flex-1 p-8">
        <EmptyHeader className="max-w-none">
          <EmptyTitle>
            This page doesn't exist or you don't have access.
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div
      data-slot="data-channel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {deletedMessage !== undefined && (
        <div className={cn("shrink-0 pt-4", threadPaddingX[size])}>
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>{deletedMessage}</AlertTitle>
          </Alert>
        </div>
      )}
      {rowFilter && (
        <div
          data-slot="row-filter"
          className={cn(
            "flex shrink-0 items-center gap-2 border-b py-2",
            threadPaddingX[size],
          )}
        >
          <Badge
            variant="secondary"
            className="max-w-full min-w-0 gap-0.5 pr-0.5"
          >
            <span className="truncate" title={`Row ${rowFilter.primaryKey}`}>
              Row {rowFilter.primaryKey}
            </span>
            <button
              type="button"
              aria-label="Show all threads"
              className="flex size-4 shrink-0 items-center justify-center rounded-full outline-hidden hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={rowFilter.onClear}
            >
              <XIcon className="size-3" />
            </button>
          </Badge>
        </div>
      )}
      {content.state === "ready" && (
        <ThreadList onShowNewThreads={content.onShowNewThreads}>
          {content.threads}
        </ThreadList>
      )}
      {content.state === "loading" && (
        <ThreadList>
          {["w-3/5", "w-4/5", "w-1/2"].map((width) => (
            <div
              key={width}
              aria-hidden="true"
              className={cn(
                "flex items-start gap-2.5 py-4",
                threadPaddingX[size],
              )}
            >
              <Skeleton
                className={cn(
                  "shrink-0 rounded-full",
                  size === "floating" ? "size-6" : "size-8",
                )}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
                <Skeleton className="h-4 w-40" />
                <Skeleton className={cn("h-4", width)} />
              </div>
            </div>
          ))}
        </ThreadList>
      )}
      {content.state === "error" && (
        <ChannelEmpty
          media={<TriangleAlertIcon />}
          title="Couldn't load threads."
          action={
            <Button variant="outline" onClick={onRetry}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          }
        />
      )}
      {content.state === "empty" && (
        <ChannelEmpty
          media={<MessageCircleIcon />}
          title="No comments yet"
          description={`Start a thread about ${targetName}.`}
        />
      )}
    </div>
  );
}

function ChannelEmpty({
  media,
  title,
  description,
  action,
}: {
  media: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Empty className="min-h-0 flex-1 p-8">
      <EmptyHeader className="max-w-none gap-1">
        <EmptyMedia variant="icon" className="mb-3">
          {media}
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && (
          <EmptyDescription className="leading-5">
            {description}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** In place of the Composer for someone who hasn't joined the RDB (08 화면의 채널). */
export function DataChannelJoinBar({
  databaseName,
  onJoin,
}: {
  databaseName: string;
  onJoin?: () => void;
}) {
  return (
    <div
      data-slot="data-channel-join-bar"
      className="flex shrink-0 items-center justify-center gap-3 border-t border-border px-6 py-4"
    >
      <span className="text-sm text-muted-foreground">
        Join {databaseName} to comment
      </span>
      <Button size="sm" onClick={onJoin}>
        Join database
      </Button>
    </div>
  );
}
