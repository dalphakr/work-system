import { useQuery } from "@tanstack/react-query";
import { issueCommands, pullCommands } from "@work-system/protocol/projects";
import { callCommand } from "../../api";
import type { Session } from "../../feature";
import { projectKey } from "../projects/data";
import { currentIssueBadge } from "../projects/issue-pull-stage";

export function useCurrentFileIssue(
  session: Session,
  projectId: string,
  branch: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [
      ...projectKey({ session }),
      "current-file-issue",
      projectId,
      branch,
    ],
    enabled: enabled && !!projectId && !!branch,
    queryFn: async ({ signal }) => {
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
      return { issue, badge: currentIssueBadge(issue, pulls) };
    },
  });
}
