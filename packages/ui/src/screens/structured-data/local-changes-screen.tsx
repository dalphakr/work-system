import { Button } from "@work-system/ui/components/ui/button";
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
import { cn } from "@work-system/ui/lib/utils";
import { LocalOnlyNote } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import type { DataBranch } from "@work-system/ui/patterns/structured-data/structured-data-types";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  EllipsisVerticalIcon,
  FileDiffIcon,
  FolderInputIcon,
  LaptopIcon,
  Undo2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import { MoreMenu } from "./structured-data-tab-headers";

export type LocalChangesTabHeaderProps = {
  layout: TabHeaderLayout;
  /** Display name of the RDB. */
  databaseName: string;
  branch: DataBranch;
  /** Tables picked with their Checkbox. While any are picked the button reads Apply selected. */
  selectedCount?: number;
  /** No local changes: the actions are off. */
  empty?: boolean;
  /** Original branch: opens the Apply changes Dialog. */
  onApply?: () => void;
  /** Issue branch: opens the Issue thread. */
  onOpenIssue?: () => void;
  /** Opens the Move Dialog for all changes. */
  onMove?: () => void;
  /** Asks with DiscardChangesAlertContent first. */
  onDiscardAll?: () => void;
};

/**
 * Header of the Local changes Diff tab: the RDB, `Original` or the Issue ID, then
 * Local changes (08 화면의 작업 중인 데이터 변경 Diff 탭).
 */
export function LocalChangesTabHeader({
  layout,
  databaseName,
  branch,
  selectedCount = 0,
  empty = false,
  onApply,
  onOpenIssue,
  onMove,
  onDiscardAll,
}: LocalChangesTabHeaderProps) {
  return (
    <TabHeader
      layout={layout}
      path={[
        databaseName,
        branch.kind === "original" ? "Original" : branch.issueKey,
      ]}
      current={{ label: "Local changes", icon: <FileDiffIcon /> }}
      actions={
        <>
          {branch.kind === "original" ? (
            <Button size="lg" disabled={empty} onClick={onApply}>
              {selectedCount > 0 ? "Apply selected" : "Apply changes"}
            </Button>
          ) : (
            <Button variant="ghost" size="lg" onClick={onOpenIssue}>
              Open issue
            </Button>
          )}
          <MoreMenu>
            <DropdownMenuItem disabled={empty} onClick={onMove}>
              <FolderInputIcon aria-hidden />
              Move to…
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              disabled={empty}
              onClick={onDiscardAll}
            >
              <Undo2Icon aria-hidden />
              Discard all…
            </DropdownMenuItem>
          </MoreMenu>
        </>
      }
    />
  );
}

/** More menu of a table in Local changes: `Move to…` and `Discard changes to this table…`. */
export function LocalChangesTableMenu({
  onMove,
  onDiscard,
}: {
  onMove?: () => void;
  /** Asks with DiscardChangesAlertContent first. */
  onDiscard?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label="More" />}
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem disabled={!onMove} onClick={onMove}>
          <FolderInputIcon aria-hidden />
          Move to…
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={onDiscard}>
          <Undo2Icon aria-hidden />
          Discard changes to this table…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type LocalChangesScreenProps = {
  /** LocalChangesTabHeader. Leave it out in a floating tab. */
  header?: ReactNode;
  /**
   * ready: the changes. empty: no local changes on this device.
   * elsewhere: another device or a disconnected local runtime, where local changes don't show (08 DV-16).
   */
  state: "ready" | "empty" | "elsewhere";
  /** DataDiff elements, one per table, with conflictOwner "mine". */
  children?: ReactNode;
  className?: string;
};

/** The device's local changes of one RDB and branch (08 화면의 작업 중인 데이터 변경 Diff 탭). */
export function LocalChangesScreen({
  header,
  state,
  children,
  className,
}: LocalChangesScreenProps) {
  return (
    <div
      data-slot="local-changes-screen"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      {header}
      {state !== "elsewhere" && (
        <div className="flex shrink-0 items-center gap-1 px-4 pt-3 text-muted-foreground">
          <LaptopIcon aria-hidden className="size-3" />
          <LocalOnlyNote />
        </div>
      )}
      {state === "ready" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {children}
        </div>
      ) : (
        <Empty className="min-h-0 flex-1 p-8">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LaptopIcon />
            </EmptyMedia>
            <EmptyTitle>No local changes</EmptyTitle>
            <EmptyDescription>
              {state === "empty"
                ? "Changes you make on this device appear here."
                : "Local changes are kept on the device where they were made."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
