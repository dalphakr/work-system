import {
  Alert,
  AlertAction,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import {
  ThreadAuthorName,
  ThreadAvatar,
  type ThreadPerson,
  type ThreadSize,
  ThreadStatusBadge,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { CircleAlertIcon, SmilePlus } from "lucide-react";
import type { ReactNode } from "react";
import { ChangedFiles, type ChangedFilesProps } from "./changed-files";
import { PRSectionTabs, type PRSectionTabsProps } from "./pr-section-tabs";
import { PRTimestamp } from "./pr-timestamp";
import type { PullRequestState, Reviewer } from "./pr-types";
import { ReviewSummary } from "./review-summary";

export type PRPostProps = {
  size?: ThreadSize;
  author: ThreadPerson;
  /** Formatted creation time, for example "January 9, 2024". */
  timestamp: string;
  timestampTitle?: string;
  state: PullRequestState | "unpublished";
  onCreatePullRequest?: () => void;
  reviewers: Reviewer[];
  /** ReviewerPopoverContent opened from the reviewers. */
  reviewerPicker?: ReactNode;
  /** MergeButton. Leave it out when the pull request cannot be merged. */
  mergeButton?: ReactNode;
  /** GH-09: the installed GitHub App cannot access this repository. */
  repositoryAccessNotice?: {
    repository: string;
    onOpenWorkspaceSettings: () => void;
  };
  /** SY-03: a timed GitHub refresh notice under the PR header. */
  syncNotice?: ReactNode;
  /** Uses the data-apply order for state, reviewers, failure and action. */
  dataApply?: boolean;
  /** Failure after a merge or a data apply. */
  mergeFailure?: ReactNode;
  /**
   * Why the data is not applied, under the status of a `data-not-applied` pull
   * request (03 MG-09): "Conflicts with original data", "Review required", or
   * "Couldn't apply data to {RDB}".
   */
  stateDetail?: string;
  /** Base branch for "Conflicts with {base}". */
  baseBranch?: string;
  /** Rendered Markdown of the pull request description. */
  children: ReactNode;
  files: ChangedFilesProps["files"];
  onFileSelect?: ChangedFilesProps["onFileSelect"];
  /** DataChanges under Files changed (08 DR-06). */
  dataChanges?: ReactNode;
  /** Reaction buttons before the add reaction button. */
  reactions?: ReactNode;
  onAddReaction?: () => void;
  section: PRSectionTabsProps["value"];
  onSectionChange?: PRSectionTabsProps["onValueChange"];
  sectionCounts: PRSectionTabsProps["counts"];
  className?: string;
};

/**
 * Root post of a pull request thread. It sits right below the ParentThread rows,
 * so it has no top padding. Figma: PR Post.
 */
export function PRPost({
  size = "standard",
  author,
  timestamp,
  timestampTitle,
  state,
  onCreatePullRequest,
  reviewers,
  reviewerPicker,
  mergeButton,
  repositoryAccessNotice,
  syncNotice,
  mergeFailure,
  dataApply = false,
  stateDetail,
  baseBranch,
  children,
  files,
  onFileSelect,
  dataChanges,
  reactions,
  onAddReaction,
  section,
  onSectionChange,
  sectionCounts,
  className,
}: PRPostProps) {
  return (
    <article
      data-slot="pr-post"
      className={cn(
        "flex shrink-0 flex-col",
        dataApply && "@container/pr-post",
        threadPaddingX[size],
        className,
      )}
    >
      <header
        data-slot="pr-post-header"
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <div data-slot="author" className="flex min-w-0 items-center gap-2">
          <ThreadAvatar person={author} size={size} />
          <ThreadAuthorName
            person={author}
            className="truncate text-base font-semibold"
          />
          <PRTimestamp
            title={timestampTitle}
            className="shrink-0 text-sm text-muted-foreground"
          >
            {timestamp}
          </PRTimestamp>
          {state === "unpublished" && <ThreadStatusBadge status="private" />}
        </div>
        {state === "unpublished" ? (
          <Button variant="outline" size="sm" onClick={onCreatePullRequest}>
            Create pull request
          </Button>
        ) : (
          <ReviewSummary
            state={state}
            baseBranch={baseBranch}
            reviewers={reviewers}
            reviewerPicker={reviewerPicker}
            mergeButton={mergeButton}
            dataApply={dataApply ? { failure: mergeFailure } : undefined}
            // A tab around 400px wide can't fit the status, reviewers, and merge button on one line.
            className="min-w-0 shrink flex-wrap gap-y-2"
          />
        )}
      </header>
      {repositoryAccessNotice && (
        <Alert
          variant="destructive"
          className="mt-2 flex items-center has-data-[slot=alert-action]:pr-2.5"
        >
          <CircleAlertIcon className="shrink-0" />
          <AlertTitle className="min-w-0 flex-1 wrap-anywhere">
            GitHub can't access {repositoryAccessNotice.repository}
          </AlertTitle>
          <AlertAction className="static shrink-0">
            <Button
              variant="outline"
              size="xs"
              onClick={repositoryAccessNotice.onOpenWorkspaceSettings}
            >
              Open workspace settings
            </Button>
          </AlertAction>
        </Alert>
      )}
      {syncNotice}
      {stateDetail !== undefined && (
        <p
          data-slot="state-detail"
          className={cn(
            "flex pt-2 text-sm text-muted-foreground",
            dataApply ? "wrap-anywhere" : "justify-end",
          )}
        >
          {stateDetail}
        </p>
      )}
      {!dataApply && mergeFailure !== undefined && (
        <div data-slot="merge-failure-row" className="flex justify-end pt-2">
          {mergeFailure}
        </div>
      )}
      <ThreadBody className="max-w-310.5 pt-4">{children}</ThreadBody>
      {files.length > 0 && (
        <ChangedFiles files={files} onFileSelect={onFileSelect} />
      )}
      {dataChanges}
      <div data-slot="reactions" className="flex flex-wrap gap-2 pt-4">
        {reactions}
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label="Add reaction"
          onClick={onAddReaction}
        >
          <SmilePlus />
        </Button>
      </div>
      <PRSectionTabs
        className="pt-4"
        value={section}
        onValueChange={onSectionChange}
        counts={sectionCounts}
      />
    </article>
  );
}
