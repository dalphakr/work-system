import { type Issue, issueCommands } from "@work-system/protocol/projects";
import type { SidebarProps } from "../../feature";

/** Recent order uses offsets. Read subsequent pages serially at the API limit. */
export async function fileIssueOptions(
  command: SidebarProps["command"],
  projectId: string,
  signal: AbortSignal,
) {
  const issues = new Map<string, Issue>();
  for (let offset = 0; ; ) {
    signal.throwIfAborted();
    const page = await command(
      issueCommands.list,
      {
        projectId,
        open: true,
        order: "recent",
        offset,
        limit: offset ? 500 : 50,
      },
      signal,
    );
    for (const issue of page.issues) {
      if (
        issue.projectId === projectId &&
        issue.status !== "closed" &&
        issue.status !== "completed"
      )
        issues.set(issue.threadId, issue);
    }
    if (!page.hasMore || !page.issues.length) return [...issues.values()];
    offset += page.issues.length;
  }
}
