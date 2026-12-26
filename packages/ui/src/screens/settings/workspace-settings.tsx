import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import type { DatabaseSummary } from "@work-system/ui/patterns/structured-data/structured-data-types";
import { DatabaseIcon, LockIcon, TriangleAlertIcon } from "lucide-react";
import { SettingsTextField } from "./settings-parts";

export interface WorkspaceGeneralSettingsProps {
  workspaceName: string;
  draftName: string;
  onDraftNameChange?: (name: string) => void;
  onSave?: () => void;
  saving?: boolean;
  error?: string;
}

/** Settings › Workspace › General. Owner and Admin only. */
export function WorkspaceGeneralSettings({
  workspaceName,
  draftName,
  onDraftNameChange,
  onSave,
  saving,
  error,
}: WorkspaceGeneralSettingsProps) {
  return (
    <SettingsTextField
      label="Workspace name"
      value={workspaceName}
      draft={draftName}
      onDraftChange={onDraftNameChange}
      onSave={onSave}
      saving={saving}
      error={error}
      inputProps={{ maxLength: 50 }}
    />
  );
}

export type ArchivedDatabaseRow = Pick<
  DatabaseSummary,
  "name" | "displayName" | "visibility"
> & { id: string };

export type ArchivedDatabasesContent =
  | { state: "loading" }
  | { state: "error"; retrying?: boolean }
  | {
      state: "ready";
      /** Archived external databases this viewer can both see and reconnect (DX-08, DP-03). */
      databases: readonly ArchivedDatabaseRow[];
    };

export interface ArchivedDatabasesSettingsProps {
  content: ArchivedDatabasesContent;
  onRetry: () => void;
  /** Opens the app's reconnect flow for this RDB. */
  onReconnect: (databaseId: string) => void;
}

export function ArchivedDatabasesSettings({
  content,
  onRetry,
  onReconnect,
}: ArchivedDatabasesSettingsProps) {
  if (content.state === "loading") {
    return (
      <div
        role="status"
        aria-label="Loading archived databases"
        aria-busy="true"
      >
        {["w-28", "w-36", "w-24"].map((width) => (
          <Item key={width} className="flex-nowrap px-0">
            <Skeleton className="size-4" />
            <ItemContent>
              <Skeleton className={`h-4 ${width}`} />
              <Skeleton className="h-3 w-20" />
            </ItemContent>
            <Skeleton className="h-7 w-20" />
          </Item>
        ))}
      </div>
    );
  }

  if (content.state === "error") {
    return (
      <div className="flex items-center gap-3 py-2 text-sm">
        <TriangleAlertIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span role="alert" className="flex-1">
          Couldn't load archived databases.
        </span>
        <RetryButton size="sm" pending={content.retrying} onClick={onRetry} />
      </div>
    );
  }

  if (content.databases.length === 0) {
    return (
      <Empty role="status">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <DatabaseIcon />
          </EmptyMedia>
          <EmptyTitle>No archived databases</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <ul aria-label="Archived databases" className="divide-y divide-border">
      {content.databases.map((database) => (
        <li key={database.id}>
          <Item className="px-0">
            <ItemMedia variant="icon">
              <DatabaseIcon />
            </ItemMedia>
            <ItemContent className="basis-36">
              <ItemTitle className="max-w-full">
                <span className="truncate" title={database.displayName}>
                  {database.displayName}
                </span>
                {database.visibility === "private" && (
                  <LockIcon
                    role="img"
                    aria-label="Private"
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                )}
              </ItemTitle>
              <ItemDescription className="line-clamp-none text-caption/5 tracking-normal wrap-anywhere">
                {database.name}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                size="sm"
                variant="outline"
                aria-label={`Reconnect ${database.displayName}`}
                aria-description={database.name}
                onClick={() => onReconnect(database.id)}
              >
                Reconnect
              </Button>
            </ItemActions>
          </Item>
        </li>
      ))}
    </ul>
  );
}
