import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { cn } from "@work-system/ui/lib/utils";
import {
  DataObjectBadge,
  formatCount,
  pluralize,
  ReviewOffBadge,
} from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type {
  DatabaseSchema,
  DatabaseSummary,
} from "@work-system/ui/patterns/structured-data/structured-data-types";
import { EditBlockedBar } from "@work-system/ui/patterns/structured-data/table-bars";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  DatabaseIcon,
  GlobeIcon,
  LayersIcon,
  LockIcon,
  MessageCircleIcon,
  ServerIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import {
  ItemListSkeleton,
  LoadErrorEmpty,
  NoAccessState,
} from "./structured-data-states";

type DatabaseScreenSummary = Omit<DatabaseSummary, "schemas"> & {
  schemas: (
    | DatabaseSchema
    | (Omit<DatabaseSchema, "tables"> & { tableCount: number })
  )[];
};

export type DatabaseScreenContent =
  | { state: "loading" }
  | { state: "error"; message: string; onRetry?: () => void }
  | { state: "no-access" }
  | { state: "ready"; database: DatabaseScreenSummary };

export type DatabaseScreenProps = {
  size?: ThreadSize;
  /** DatabaseTabHeader. Leave it out in a floating tab, where the dialog header shows the path. */
  header?: ReactNode;
  content: DatabaseScreenContent;
  joinPending?: boolean;
  onJoin?: () => void;
  schemaAction?: ReactNode;
  onOpenSchema?: (schema: string) => void;
  className?: string;
};

/** Inside of the RDB tab: summary, join bar, and schemas (08 RDB 탭과 Schema 탭). */
export function DatabaseScreen({
  size = "standard",
  header,
  content,
  joinPending,
  onJoin,
  onOpenSchema,
  schemaAction,
  className,
}: DatabaseScreenProps) {
  if (content.state === "no-access") {
    return (
      <div className={cn("flex size-full min-h-0 flex-col", className)}>
        <NoAccessState />
      </div>
    );
  }
  const database = content.state === "ready" ? content.database : undefined;
  return (
    <div
      data-slot="database-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      {database?.visibility === "public" && !database.joined && (
        <EditBlockedBar
          message="Join this database to edit"
          action={
            onJoin
              ? {
                  label: "Join database",
                  onClick: onJoin,
                  disabled: joinPending,
                }
              : undefined
          }
        />
      )}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto py-6",
          threadPaddingX[size],
        )}
      >
        {database?.unavailable && (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>
              Can't reach {database.displayName}. Retrying every minute.
            </AlertTitle>
          </Alert>
        )}
        {content.state === "error" && (
          <LoadErrorEmpty message={content.message} onRetry={content.onRetry} />
        )}
        {content.state === "loading" && (
          <>
            <Skeleton className="h-5 w-80" />
            <ItemListSkeleton />
          </>
        )}
        {database && <DatabaseSummaryRow database={database} />}
        {database && (
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-medium">Schemas</h2>
              {schemaAction}
            </div>
            <ItemGroup className="gap-2">
              {database.schemas.map((schema) => (
                <Item
                  key={schema.name}
                  variant="outline"
                  size="sm"
                  render={onOpenSchema ? <button type="button" /> : undefined}
                  className={cn("text-left", onOpenSchema && "hover:bg-muted")}
                  onClick={
                    onOpenSchema ? () => onOpenSchema(schema.name) : undefined
                  }
                >
                  <ItemMedia variant="icon">
                    <LayersIcon className="text-muted-foreground" />
                  </ItemMedia>
                  <ItemContent className="basis-24">
                    <ItemTitle className="max-w-full">
                      <span className="truncate" title={schema.name}>
                        {schema.name}
                      </span>
                      {schema.locked && (
                        <LockIcon
                          aria-label="Read only"
                          className="size-3 text-muted-foreground"
                        />
                      )}
                      {schema.branchStatus && (
                        <DataObjectBadge
                          status={schema.branchStatus}
                          previousName={schema.previousName}
                        />
                      )}
                    </ItemTitle>
                    <ItemDescription>
                      {pluralize(
                        "tableCount" in schema
                          ? schema.tableCount
                          : schema.tables.length,
                        "table",
                        "tables",
                      )}
                    </ItemDescription>
                  </ItemContent>
                  <ThreadCount count={schema.threadCount} />
                </Item>
              ))}
            </ItemGroup>
          </section>
        )}
      </div>
    </div>
  );
}

/** Kind, visibility, Review off, and server version of the RDB. */
function DatabaseSummaryRow({ database }: { database: DatabaseScreenSummary }) {
  const source =
    database.source.kind === "built-in"
      ? "Built-in"
      : ["PostgreSQL", database.source.host].filter(Boolean).join(" · ");
  return (
    <div
      data-slot="database-summary"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground"
    >
      <span className="flex items-center gap-1.5">
        <DatabaseIcon className="size-4" />
        {source}
      </span>
      <span className="flex items-center gap-1.5">
        {database.visibility === "public" ? (
          <GlobeIcon className="size-4" />
        ) : (
          <LockIcon className="size-4" />
        )}
        {database.visibility === "public" ? "Public" : "Private"}
      </span>
      {database.serverVersion && (
        <span className="flex items-center gap-1.5">
          <ServerIcon className="size-4" />
          {database.serverVersion}
        </span>
      )}
      {database.readOnly && <Badge variant="secondary">Read only</Badge>}
      {!database.reviewRequired && <ReviewOffBadge />}
    </div>
  );
}

/** Top-level threads of a schema or table channel, at the right of its Item. */
export function ThreadCount({ count }: { count?: number }) {
  if (count === undefined) return null;
  return (
    <ItemActions
      aria-label={`${formatCount(count)} threads`}
      className="gap-1 text-sm text-muted-foreground"
    >
      <MessageCircleIcon className="size-4" />
      {formatCount(count)}
    </ItemActions>
  );
}
