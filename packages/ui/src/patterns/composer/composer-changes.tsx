import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@work-system/ui/components/ui/collapsible";
import { cn } from "@work-system/ui/lib/utils";
import { ChangedFileItem } from "@work-system/ui/patterns/pr/changed-files";
import type { ChangedFile } from "@work-system/ui/patterns/pr/pr-types";
import {
  ChevronDownIcon,
  GitCommitHorizontalIcon,
  GitPullRequestArrowIcon,
} from "lucide-react";
import type { ComposerNotice } from "./composer";

/** Kind of a local change, as `local.repo.getStatus` returns it (v0.1 06, FL-01). */
export type ComposerChangeStatus = "added" | "modified" | "deleted" | "renamed";

/** One row of the change list. A custom file is one row with its folder path (v0.1 07, CF-17). */
export interface ComposerChange extends ChangedFile {
  status: ComposerChangeStatus;
}

/** `update` adds commits to the open pull request of the issue (v0.1 03, PR-11). */
export type ComposerPullRequestMode = "create" | "update";

export interface ComposerChangesProps {
  /** Default beside a standard composer, Small beside compact and floating ones. */
  size?: "default" | "small";
  /** Update shows `Updating the open pull request` above the list. */
  mode?: ComposerPullRequestMode;
  /** Every local change of the local folder, in the order to list them (PR-03). */
  changes: ReadonlyArray<ComposerChange>;
  /** Paths the pull request includes. Every path at first, and new files come in selected (PR-03). */
  selectedPaths: ReadonlyArray<string>;
  /** Receives the next selection in the order of `changes`. */
  onSelectedPathsChange?: (paths: string[]) => void;
  /** Whether the rows are shown under the title row. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Opens the file's local diff as a Drawer tab. Without it the rows are not interactive. */
  onOpenFile?: (path: string) => void;
  /** Commits on the Issue branch that are not pushed yet (PR-03). */
  unpushedCommits?: number;
  /** A condition of PR-02 is not met. Its reason and fix take the place of the list. */
  blocked?: ComposerNotice;
  className?: string;
}

const statusBadges: Partial<
  Record<
    ComposerChangeStatus,
    { label: string; variant: "green" | "destructive" }
  >
> = {
  added: { label: "Added", variant: "green" },
  deleted: { label: "Deleted", variant: "destructive" },
};

/**
 * The change list of the PR type (v0.1 03, 입력창의 PR 유형). It sits between the
 * context bar and the field. The whole row opens the diff, and its Checkbox only
 * changes the selection.
 */
export function ComposerChanges({
  size = "default",
  mode = "create",
  changes,
  selectedPaths,
  onSelectedPathsChange,
  open = true,
  onOpenChange,
  onOpenFile,
  unpushedCommits = 0,
  blocked,
  className,
}: ComposerChangesProps) {
  const selected = new Set(selectedPaths);
  const selectedCount = changes.filter((change) =>
    selected.has(change.path),
  ).length;
  const showList = blocked === undefined && changes.length > 0;
  if (
    mode === "create" &&
    unpushedCommits === 0 &&
    blocked === undefined &&
    changes.length === 0
  ) {
    return null;
  }

  function setSelected(path: string, checked: boolean) {
    onSelectedPathsChange?.(
      changes
        .map((change) => change.path)
        .filter((candidate) =>
          candidate === path ? checked : selected.has(candidate),
        ),
    );
  }

  return (
    <section
      data-slot="composer-changes"
      data-size={size}
      aria-label="Changes"
      className={cn(
        "flex min-h-0 flex-col gap-2 pt-4",
        size === "default" ? "px-6" : "px-4",
        className,
      )}
    >
      {mode === "update" && (
        <p
          data-slot="composer-changes-mode"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <GitPullRequestArrowIcon aria-hidden className="size-4 shrink-0" />
          Updating the open pull request
        </p>
      )}
      {unpushedCommits > 0 && (
        <p
          data-slot="composer-unpushed-commits"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <GitCommitHorizontalIcon aria-hidden className="size-4 shrink-0" />
          {unpushedCommits === 1
            ? "1 unpushed commit will be included"
            : `${unpushedCommits} unpushed commits will be included`}
        </p>
      )}
      {blocked && (
        <div
          data-slot="composer-changes-blocked"
          className="flex items-center gap-3 rounded-lg border px-3 py-2.5"
        >
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            {blocked.message}
          </p>
          {blocked.action && (
            <Button
              variant="outline"
              size="sm"
              onClick={blocked.action.onClick}
            >
              {blocked.action.label}
            </Button>
          )}
        </div>
      )}
      {showList && (
        <Collapsible
          open={open}
          onOpenChange={onOpenChange}
          data-slot="composer-change-list"
          className="group/changes flex min-h-0 flex-col overflow-hidden rounded-lg border"
        >
          <div
            data-slot="composer-changes-title"
            className="flex shrink-0 items-center gap-2 py-1 pr-1 pl-3 group-data-open/changes:border-b"
          >
            <Checkbox
              checked={selectedCount === changes.length}
              onCheckedChange={(checked) =>
                onSelectedPathsChange?.(
                  checked ? changes.map((change) => change.path) : [],
                )
              }
              aria-label="Select all changes"
            />
            <span className="text-sm font-medium">Changes</span>
            <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
              {selectedCount} of {changes.length} selected
            </span>
            <CollapsibleTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Toggle changes"
                />
              }
            >
              <ChevronDownIcon className="transition-transform group-data-closed/changes:-rotate-90" />
            </CollapsibleTrigger>
          </div>
          {/* Five rows, then the list scrolls. It also gives way when the composer reaches its height limit. */}
          <CollapsibleContent className="max-h-57.5 min-h-0 overflow-y-auto">
            {changes.map((change) => {
              const badge = statusBadges[change.status];
              return (
                // The file name's button stretches over this row, under the Checkbox.
                <div
                  key={change.path}
                  data-slot="composer-change"
                  className={cn(
                    "relative flex items-center pl-3",
                    onOpenFile && "hover:bg-muted",
                  )}
                >
                  <Checkbox
                    className="z-10"
                    checked={selected.has(change.path)}
                    onCheckedChange={(checked) =>
                      setSelected(change.path, checked)
                    }
                    aria-label={`Include ${change.path}`}
                  />
                  <ChangedFileItem
                    file={change}
                    onSelect={onOpenFile}
                    className="static min-w-0 flex-1 hover:bg-transparent"
                    trailing={
                      badge && (
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                      )
                    }
                  />
                </div>
              );
            })}
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}
