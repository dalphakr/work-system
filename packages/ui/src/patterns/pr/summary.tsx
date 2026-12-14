import { Alert, AlertTitle } from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { cn } from "@work-system/ui/lib/utils";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { List, RotateCwIcon, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { type DiffView, useResponsiveDiffView } from "./diff-view";
import { PRSectionMessage } from "./pr-section-message";

/**
 * ready: the groups. generating: the first summary is being written.
 * updating: the previous groups stay while new commits are summarized.
 * failed: the summary could not be generated. private: the pull request is not
 * on GitHub yet.
 */
export type SummarySectionState =
  | "ready"
  | "generating"
  | "updating"
  | "failed"
  | "private";

export type SummarySectionProps = {
  size?: ThreadSize;
  state: SummarySectionState;
  /** Use the same saved view as the PR Diff section. */
  view?: DiffView;
  /** Summary groups in order. Render fragments with the supplied effective diffStyle. */
  children?: ReactNode | ((diffStyle: DiffView) => ReactNode);
  onRetry?: () => void;
  className?: string;
};

/**
 * Body of the Summary section of a pull request thread. The workspace model groups
 * the changes and explains each group, like the Guide of Linear Diffs.
 */
export function SummarySection({
  size = "standard",
  state,
  view,
  children,
  onRetry,
  className,
}: SummarySectionProps) {
  const { ref, diffStyle } = useResponsiveDiffView(view);
  return (
    <div
      ref={ref}
      data-slot="summary-section"
      className={cn(
        "flex min-w-0 flex-col gap-10 py-4",
        threadPaddingX[size],
        className,
      )}
    >
      {state === "updating" && (
        <Alert className="max-w-310.5">
          <Spinner />
          <AlertTitle>Updating for new commits</AlertTitle>
        </Alert>
      )}
      {(state === "ready" || state === "updating") &&
        (typeof children === "function" ? children(diffStyle) : children)}
      {state === "generating" && <SummarySkeleton />}
      {state === "failed" && (
        <PRSectionMessage
          icon={TriangleAlert}
          title="Couldn't generate a summary"
          action={
            <Button variant="outline" onClick={onRetry}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          }
        />
      )}
      {state === "private" && (
        <PRSectionMessage
          icon={List}
          description="The summary is generated after the pull request is created"
        />
      )}
    </div>
  );
}

function SummarySkeleton() {
  return (
    <div aria-busy="true" className="flex w-full max-w-310.5 flex-col gap-3">
      <span className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        Generating summary
      </span>
      <Skeleton className="h-6 w-64" />
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-11 w-full" />
    </div>
  );
}

export type SummaryGroupProps = {
  /** Position of the group from 1, shown as "01 / 03" with the total. */
  index: number;
  total: number;
  title: string;
  /** Two to four sentences on the purpose and effect of the changes, as rendered Markdown. */
  description: ReactNode;
  /**
   * DiffFile elements of the related changes with their line ranges, collapsed at
   * first. Their file names open the file in the Diff section.
   */
  children: ReactNode;
};

function twoDigits(value: number) {
  return String(value).padStart(2, "0");
}

/** One group of related changes in the Summary section. */
export function SummaryGroup({
  index,
  total,
  title,
  description,
  children,
}: SummaryGroupProps) {
  return (
    <section
      data-slot="summary-group"
      aria-label={title}
      className="flex w-full max-w-310.5 flex-col"
    >
      <span className="text-xs text-muted-foreground tabular-nums">
        {twoDigits(index)} / {twoDigits(total)}
      </span>
      <h4 className="pt-1 text-heading-4 font-medium">{title}</h4>
      <ThreadBody className="pt-2">{description}</ThreadBody>
      <div data-slot="summary-changes" className="flex flex-col gap-2 pt-4">
        {children}
      </div>
    </section>
  );
}
