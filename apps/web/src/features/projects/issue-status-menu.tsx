import {
  type Issue,
  issueCommands,
  issueStatus,
} from "@work-system/protocol/projects";
import { DropdownMenuContent } from "@work-system/ui/components/ui/dropdown-menu";
import {
  IssueStatusMenuItems,
  type IssueStatusMenuItemsProps,
} from "@work-system/ui/patterns/issue/issue-menus";
import type { IssuePullRequestStage } from "@work-system/ui/patterns/issue/issue-types";
import { CommandError } from "../../api";
import { type Connection, useData } from "./data";

type Props = {
  p: Connection;
  issue: Issue;
  stage?: IssuePullRequestStage;
  partial?: boolean;
  onChange: (value: Issue["status"]) => void;
};
/** Status items that read the pull request only while they are shown. */
export function useProjectIssueStatusMenu({
  p,
  issue,
  stage,
  partial,
  onChange,
}: Props): IssueStatusMenuItemsProps {
  const preview = useData(
    p,
    issueCommands.completion,
    { threadId: issue.threadId },
    !partial && stage !== "merged",
  );
  const reason = partial
    ? "Data changes are not applied yet"
    : preview.error instanceof CommandError &&
        preview.error.code === "not_mergeable"
      ? preview.error.message
      : stage !== "merged" && preview.isPending
        ? "Checking pull request…"
        : undefined;
  const current =
    issue.status === "in_progress"
      ? "in-progress"
      : issue.status === "need_review"
        ? "need-review"
        : issue.status;
  const pr =
    stage ??
    (preview.data?.pulls.length
      ? "open"
      : reason === "Pull request is still a draft"
        ? "draft"
        : undefined);
  return {
    status: current,
    pullRequest: pr,
    completeBlockedReason: reason,
    onStatusChange: (v) => onChange(issueStatus.parse(v.replace("-", "_"))),
  };
}
export function ProjectIssueStatusItems(props: Props) {
  return <IssueStatusMenuItems {...useProjectIssueStatusMenu(props)} />;
}
export function ProjectIssueStatusMenu(props: Props) {
  return (
    <DropdownMenuContent className="w-66">
      <ProjectIssueStatusItems {...props} />
    </DropdownMenuContent>
  );
}
