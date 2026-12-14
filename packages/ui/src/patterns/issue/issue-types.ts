import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";

/** Progress status of an issue. */
export type IssueStatus =
  | "backlog"
  | "todo"
  | "in-progress"
  | "need-review"
  | "completed"
  | "closed";

/** Priority of an issue. Issues created from the composer start at "none". */
export type IssuePriority = "none" | "high" | "medium" | "low";

/** Stage of the pull request that completes the issue, if one exists. */
export type IssuePullRequestStage = "draft" | "open" | "merged";

/** How close the due date is. The caller decides the thresholds. */
export type IssueDueState = "upcoming" | "soon" | "overdue";

export type IssueDue = {
  /** Formatted date, for example "Nov 27". */
  label: string;
  state: IssueDueState;
};

/** A project member who can be picked as an assignee or reviewer. */
export type IssueMember = ThreadPerson & {
  id: string;
};

/**
 * Work on the linked pull request that a status change started. Completed merges
 * the pull request (ST-07) and Closed closes it. A failed merge stays until a
 * retry or a change of the pull request (ST-09).
 */
export type IssuePendingAction = "merging" | "closing" | "merge-failed";

/** Fields shared by every compact view of an issue. */
export type IssueSummary = {
  /** Issue ID such as "PRA-001". */
  id: string;
  title: string;
  /** The ID and known fields are available while the generated title is pending (IS-05, IS-06). */
  titlePending?: boolean;
  status: IssueStatus;
  priority: IssuePriority;
  pullRequest?: IssuePullRequestStage;
  due?: IssueDue;
  /**
   * The member working on the issue (IS-12). It starts as the thread author and
   * can be changed or cleared. Undefined and null both mean No assignee.
   */
  assignee?: IssueMember | null;
  /** The issue is the current issue of this device. */
  isCurrent?: boolean;
  /** While a merge or close runs, the status shows a spinner and a badge. */
  pending?: IssuePendingAction;
};

/** Review result of the linked pull request, shown on issue rows. */
export type IssueReviewSummary = "changes-requested" | "ready-to-merge";

export const issueStatusLabel: Record<IssueStatus, string> = {
  backlog: "Backlog",
  todo: "To-do",
  "in-progress": "In progress",
  "need-review": "Need review",
  completed: "Completed",
  closed: "Closed",
};

export const issuePriorityLabel: Record<IssuePriority, string> = {
  none: "No priority",
  high: "High",
  medium: "Medium",
  low: "Low",
};

const dueLabelPrefix: Record<IssueDueState, string> = {
  upcoming: "Due",
  soon: "Due soon:",
  overdue: "Overdue:",
};

/** Accessible description of a due date, for example "Due soon: Nov 20". */
export function issueDueDescription(due: IssueDue): string {
  return `${dueLabelPrefix[due.state]} ${due.label}`;
}
