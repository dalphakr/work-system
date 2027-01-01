import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadPerson,
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  type LucideIcon,
  Table2,
  UserRound,
} from "lucide-react";
import type { ReactNode } from "react";
import { PersonAvatar } from "./person-avatar";
import { PRTimestamp } from "./pr-timestamp";

/**
 * A PR timeline event (03 PT-06). A transition to open is "ready-for-review"
 * after a draft and "reopened" after closing. "data" covers structured data
 * edits (08 DR-05, DR-14). "merged" also covers a GitHub merge with data
 * changes pending (03 MG-09).
 */
export type ActivityKind =
  | "draft-opened"
  | "opened"
  | "commit"
  | "ready-for-review"
  | "converted-to-draft"
  | "review-requested"
  | "review-request-removed"
  | "merged"
  | "closed"
  | "reopened"
  | "force-pushed"
  | "data";

const activityIcon: Record<ActivityKind, LucideIcon> = {
  "draft-opened": GitPullRequestDraft,
  opened: GitPullRequest,
  commit: GitCommitHorizontal,
  "ready-for-review": GitPullRequest,
  "converted-to-draft": GitPullRequestDraft,
  "review-requested": UserRound,
  "review-request-removed": UserRound,
  merged: GitMerge,
  closed: GitPullRequestClosed,
  reopened: GitPullRequest,
  "force-pushed": GitCommitHorizontal,
  data: Table2,
};

const activityColor: Partial<Record<ActivityKind, string>> = {
  opened: "text-success-foreground",
  reopened: "text-success-foreground",
  "ready-for-review": "text-success-foreground",
  "draft-opened": "text-muted-foreground",
  "converted-to-draft": "text-muted-foreground",
  closed: "text-destructive",
  merged: "text-badge-purple-foreground",
};

export type ActivityRowProps = {
  size?: ThreadSize;
  kind: ActivityKind;
  actor: ThreadPerson;
  /** ProfilePopoverContent for an actor identified as a workspace member. */
  actorProfile?: ReactNode;
  /** Sentence such as "Draft opened with 1 commit", or a commit message. */
  children: ReactNode;
  /** Relative time, for example "1 week ago". */
  timestamp: string;
  timestampTitle?: string;
  className?: string;
};

/**
 * An event in a pull request thread that is not a written post. Consecutive
 * activity rows have no separator between them, so pass them to ReplyList as one
 * fragment. Figma: Activity Row.
 */
export function ActivityRow({
  size = "standard",
  kind,
  actor,
  actorProfile,
  children,
  timestamp,
  timestampTitle,
  className,
}: ActivityRowProps) {
  const Icon = activityIcon[kind];
  const avatar = <PersonAvatar person={actor} size="xs" />;
  return (
    <div
      data-slot="activity-row"
      className={cn(
        "flex items-center gap-2.5 py-4",
        threadPaddingX[size],
        className,
      )}
    >
      <div
        data-slot="activity-avatar-column"
        className="flex w-8 shrink-0 justify-center"
      >
        {actorProfile ? (
          <Popover>
            <PopoverTrigger
              aria-label={`View profile of ${actor.name}`}
              className="inline-flex rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring"
            >
              {avatar}
            </PopoverTrigger>
            {actorProfile}
          </Popover>
        ) : (
          avatar
        )}
      </div>
      <div
        data-slot="activity"
        className="grid min-w-0 grid-cols-list-item items-start gap-x-2 text-sm"
      >
        <Icon
          aria-hidden
          className={cn("size-5 shrink-0", activityColor[kind])}
        />
        <span
          className="line-clamp-2 wrap-anywhere"
          title={typeof children === "string" ? children : undefined}
        >
          {children}
        </span>
        <PRTimestamp
          title={timestampTitle}
          className="self-end text-muted-foreground"
        >
          {timestamp}
        </PRTimestamp>
      </div>
    </div>
  );
}
