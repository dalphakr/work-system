import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import { GitPullRequestIcon, LaptopIcon } from "lucide-react";
import {
  DisabledHint,
  LOCAL_ONLY_HINT,
  LocalOnlyNote,
  pluralize,
} from "./structured-data-parts";
import type { DataBranch } from "./structured-data-types";

export type LocalChangesBarProps = {
  branch: DataBranch;
  /** Local changes of this branch on this device (08 DV-07). */
  localChangeCount: number;
  conflictCount?: number;
  /** The issue's open pull request with data changes. Shown without local changes too. */
  pullRequest?: { title: string; onOpen?: () => void };
  /**
   * Apply changes on the Original branch (08 DE-14). enabled: Require review is off.
   * disabled: review is on again and the changes must move to an issue.
   */
  apply?: "enabled" | "disabled";
  /** The first local change of this workspace registration (08 DV-17). */
  showFirstTimeNotice?: boolean;
  onReviewChanges?: () => void;
  onApplyChanges?: () => void;
  onDismissNotice?: () => void;
};

/** The bar under the Data and Structure tabs while the branch has changes (08 작업 중인 변경 막대). */
export function LocalChangesBar({
  branch,
  localChangeCount,
  conflictCount = 0,
  pullRequest,
  apply,
  showFirstTimeNotice = false,
  onReviewChanges,
  onApplyChanges,
  onDismissNotice,
}: LocalChangesBarProps) {
  const hasLocalChanges = localChangeCount > 0;
  return (
    <div
      data-slot="local-changes-bar"
      className="flex shrink-0 flex-col gap-2 border-b px-4 py-2"
    >
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {pullRequest && (
          <button
            type="button"
            className="flex min-w-0 items-center gap-1.5 font-medium underline-offset-4 outline-hidden hover:underline focus-visible:underline"
            onClick={pullRequest.onOpen}
          >
            <GitPullRequestIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{pullRequest.title}</span>
          </button>
        )}
        {hasLocalChanges && (
          <span className="flex items-center gap-2 font-medium">
            <span className="flex items-center gap-1.5">
              <LaptopIcon className="size-4 text-muted-foreground" />
              {pluralize(localChangeCount, "local change", "local changes")}
            </span>
            {branch.kind === "issue" && (
              <Badge variant="secondary">{branch.issueKey}</Badge>
            )}
          </span>
        )}
        {hasLocalChanges && <LocalOnlyNote />}
        {conflictCount > 0 && (
          <Badge variant="amber">
            {pluralize(conflictCount, "conflict", "conflicts")}
          </Badge>
        )}
        <span className="flex-1" />
        {hasLocalChanges && (
          <span className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onReviewChanges}>
              Review changes
            </Button>
            {apply === "enabled" && (
              <Button size="sm" onClick={onApplyChanges}>
                Apply changes
              </Button>
            )}
            {apply === "disabled" && (
              <DisabledHint hint="Move these changes to an issue to open a pull request">
                <Button size="sm" disabled>
                  Apply changes
                </Button>
              </DisabledHint>
            )}
          </span>
        )}
      </div>
      {showFirstTimeNotice && (
        <Alert className="has-data-[slot=alert-action]:pr-24">
          <LaptopIcon />
          <AlertTitle>Saved on this device only</AlertTitle>
          <AlertDescription>{LOCAL_ONLY_HINT}</AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={onDismissNotice}>
              Got it
            </Button>
          </AlertAction>
        </Alert>
      )}
    </div>
  );
}

/**
 * The Alert of the Original branch of an RDB whose Require review is on
 * (08 DE-13, 화면의 Require review). It blinks once when a cell is double-clicked.
 */
export function ReviewRequiredNotice({
  databaseName,
  flashCount = 0,
  onChooseIssue,
}: {
  /** The RDB's display name. */
  databaseName: string;
  /** Increases on each blocked edit. Each change blinks the Alert once. */
  flashCount?: number;
  onChooseIssue?: () => void;
}) {
  return (
    <div className="shrink-0 px-4 pt-3">
      <Alert
        key={flashCount}
        data-slot="review-required-notice"
        className={cn(
          "has-data-[slot=alert-action]:pr-32",
          flashCount > 0 && "animate-in fade-in-0 duration-500",
        )}
      >
        <GitPullRequestIcon />
        <AlertTitle className="font-normal">
          Changes to {databaseName} go through pull requests. Choose an issue to
          edit.
        </AlertTitle>
        <AlertAction className="top-1/2 -translate-y-1/2">
          <Button variant="outline" size="sm" onClick={onChooseIssue}>
            Choose issue
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}

/**
 * The reason line of 08 DE-13 for reasons 2 to 5, in the bar of 01 C-06.
 * Join database follows Join this database to edit on a public RDB.
 */
export function EditBlockedBar({
  message,
  action,
}: {
  message: string;
  action?: { label: string; onClick?: () => void; disabled?: boolean };
}) {
  return (
    <div
      data-slot="edit-blocked-bar"
      className="flex shrink-0 items-center gap-2 border-b px-4 py-2 text-sm text-muted-foreground"
    >
      <span className="flex min-h-7 min-w-0 items-center">{message}</span>
      {action && (
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={action.onClick}
          disabled={action.disabled}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}
