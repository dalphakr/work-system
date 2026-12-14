import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";

/**
 * State of a pull request as shown in its status: the first matching row of PT-02
 * in the spec. "ready-for-review" is an open pull request with nothing else to
 * report and reads "Waiting for review".
 * "data-conflicts" is the row 08 DR-12 adds after "conflicts". "data-not-applied"
 * is `files_merged` of 03 MG-09: merged on GitHub with data not applied yet.
 */
export type PullRequestState =
  | "merged"
  | "closed"
  | "merging"
  | "draft"
  | "conflicts"
  | "data-conflicts"
  | "changes-requested"
  | "checks-failing"
  | "checks-running"
  | "review-required"
  | "blocked"
  | "ready-to-merge"
  | "ready-for-review"
  | "data-not-applied";

/** "pending" represents an outstanding review request, including a re-request after a submitted review. */
export type ReviewerState =
  | "approved"
  | "changes-requested"
  | "commented"
  | "pending";

export type Reviewer = ThreadPerson & {
  review: ReviewerState;
};

export type ChangedFile = {
  /** Path from the repository root, for example "backend/app/controllers/api/payments_controller.rb". */
  path: string;
  additions: number;
  deletions: number;
  /** False when the file contributes no line counts, for example a binary diff. */
  lineCountsAvailable?: boolean;
  openIn?: { label: string; onSelect: () => void };
};

export type PullRequestSectionCounts = {
  comments: number;
  summary: number;
  diff: number;
  shares: number;
  /** Distinct files mentioned in the thread. Omit while the count is unknown. */
  files?: number;
};

/** Sections of a pull request thread, chosen with the section tabs of the PR post. */
export type PullRequestSection = keyof PullRequestSectionCounts;

const stateLabels: Record<Exclude<PullRequestState, "conflicts">, string> = {
  merged: "Merged",
  closed: "Closed",
  merging: "Merging",
  draft: "Draft",
  "data-conflicts": "Conflicts with original data",
  "changes-requested": "Changes requested",
  "checks-failing": "Checks are failing",
  "checks-running": "Checks are running",
  "review-required": "Review required",
  blocked: "Blocked by branch protection",
  "ready-to-merge": "Ready to merge",
  "ready-for-review": "Waiting for review",
  "data-not-applied": "Data not applied",
};

/** Status text of PT-02, for example "Conflicts with main". */
export function pullRequestStateLabel(
  state: PullRequestState,
  baseBranch = "main",
): string {
  if (state === "conflicts") {
    return `Conflicts with ${baseBranch}`;
  }
  return stateLabels[state];
}

/** Merge methods in the order of the merge menu (MG-03). */
export type MergeMethod = "squash" | "merge" | "rebase";

export const mergeMethodLabel: Record<MergeMethod, string> = {
  squash: "Squash and merge",
  merge: "Create a merge commit",
  rebase: "Rebase and merge",
};

export const reviewerStateLabel: Record<ReviewerState, string> = {
  approved: "Approved",
  "changes-requested": "Changes requested",
  commented: "Commented",
  pending: "Review requested",
};

/** Splits a path into the file name and its folder. */
export function splitFilePath(path: string): { name: string; folder: string } {
  const slash = path.lastIndexOf("/");
  if (slash === -1) {
    return { name: path, folder: "" };
  }
  return { name: path.slice(slash + 1), folder: path.slice(0, slash) };
}
