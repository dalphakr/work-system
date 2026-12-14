import type {
  Issue,
  IssueStatus,
  PullRequest,
} from "@work-system/protocol/projects";
import type { IssuePullRequestStage } from "@work-system/ui/patterns/issue/issue-types";
import type { CurrentIssueBadgeProps } from "@work-system/ui/shell/sidebar-menu";

const statusStage: Partial<Record<IssueStatus, IssuePullRequestStage>> = {
  in_progress: "draft",
  need_review: "open",
  completed: "merged",
};

/**
 * Picks the pull request stage for an Issue item or badge (03 Issue status
 * icons, 05 P-191): the stage matching the Issue status first, then the newest
 * visible draft or open PR, then a merged PR, and undefined if only closed or
 * files_merged PRs exist. Expects `pulls` in `updatedAt` descending order as
 * returned by `projects.pull.list`.
 */
export function issuePullStage(
  pulls: readonly Pick<PullRequest, "state">[] | undefined,
  status: IssueStatus | undefined,
): IssuePullRequestStage | undefined {
  if (!pulls?.length) return undefined;
  const matching = status ? statusStage[status] : undefined;
  if (matching && pulls.some((pr) => pr.state === matching)) return matching;
  const active = pulls.find(
    (pr) => pr.state === "draft" || pr.state === "open",
  );
  if (active) return active.state === "draft" ? "draft" : "open";
  return pulls.some((pr) => pr.state === "merged") ? "merged" : undefined;
}

/** Builds the sidebar / file header current Issue badge from the same PR stage rule (03 PJ-18). */
export function currentIssueBadge(
  issue: Pick<Issue, "identifier" | "status">,
  pulls: readonly Pick<PullRequest, "state">[] | undefined,
): CurrentIssueBadgeProps {
  const stage = issuePullStage(pulls, issue.status);
  if (stage === "draft" || stage === "open")
    return { issueKey: issue.identifier, stage };
  const status =
    issue.status === "in_progress"
      ? "in-progress"
      : issue.status === "need_review"
        ? "need-review"
        : issue.status;
  return { issueKey: issue.identifier, stage: "none", status };
}
