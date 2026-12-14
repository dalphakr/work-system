import { useQuery } from "@tanstack/react-query";
import { issueCommands, pullCommands } from "@work-system/protocol/projects";
import type { CurrentIssueBadgeProps } from "@work-system/ui/shell/sidebar-menu";
import { callCommand } from "../../api";
import type { Session } from "../../feature";
import { currentIssueBadge } from "../projects/issue-pull-stage";

export function useCurrentFileIssue(
  session: Session,
  projectId: string,
  branch: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [
      "current-file-issue",
      session.workspace.id,
      session.member.id,
      projectId,
      branch,
    ],
    enabled: enabled && !!projectId && !!branch,
    queryFn: async ({ signal }): Promise<CurrentIssueBadgeProps | null> => {
      const issue = await callCommand(
        issueCommands.forBranch,
        { projectId, branch },
        signal,
      );
      if (!issue) return null;
      const { pulls } = await callCommand(
        pullCommands.list,
        { issueId: issue.threadId },
        signal,
      );
      return currentIssueBadge(issue, pulls);
    },
  });
}
