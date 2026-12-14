import { cn } from "@work-system/ui/lib/utils";
import { ThreadBody } from "@work-system/ui/patterns/thread/thread-body";
import {
  ThreadAuthorName,
  ThreadAvatar,
  type ThreadPerson,
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import type { ReactNode } from "react";
import { PRTimestamp } from "./pr-timestamp";
import type { PullRequestState, Reviewer } from "./pr-types";
import { ReviewSummary } from "./review-summary";

export type PRReplyProps = {
  size?: ThreadSize;
  author: ThreadPerson;
  timestamp: string;
  timestampTitle?: string;
  state: PullRequestState;
  reviewers: Reviewer[];
  /** Rendered Markdown of the pull request description. */
  children: ReactNode;
  /** ThreadActions of the thread patterns. */
  actions?: ReactNode;
  className?: string;
};

/** A pull request in the reply list of an Issue thread. Figma: PR reply in an Issue thread. */
export function PRReply({
  size = "standard",
  author,
  timestamp,
  timestampTitle,
  state,
  reviewers,
  children,
  actions,
  className,
}: PRReplyProps) {
  return (
    <article
      data-slot="pr-reply"
      className={cn(
        "flex items-start gap-2.5 py-4",
        threadPaddingX[size],
        className,
      )}
    >
      <ThreadAvatar person={author} size={size} />
      <div
        data-slot="pr-reply-content"
        className="flex min-w-0 flex-1 flex-col"
      >
        <header
          data-slot="pr-reply-header"
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex min-w-0 items-center gap-1">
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
          </div>
          <ReviewSummary state={state} reviewers={reviewers} size="sm" />
        </header>
        <ThreadBody className="max-w-300 pt-4">{children}</ThreadBody>
        {actions !== undefined && (
          <div data-slot="pr-reply-actions" className="pt-4">
            {actions}
          </div>
        )}
      </div>
    </article>
  );
}
