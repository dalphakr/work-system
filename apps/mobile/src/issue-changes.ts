import { type Issue, issueCommands } from "@work-system/protocol/projects";
import type { CommandInput, Workspace } from "./api";

export type IssueValues = Pick<
  Issue,
  "title" | "status" | "assigneeId" | "dueDate" | "priority"
>;

export function issueValues({
  title,
  status,
  assigneeId,
  dueDate,
  priority,
}: IssueValues): IssueValues {
  return { title, status, assigneeId, dueDate, priority };
}

/**
 * Compare with the snapshot that opened the editor. A later push may
 * replace the live row while the user is still editing. Replaying all
 * fields would undo a coworker's changes and replay an old PR transition.
 */
export function issueChanges(
  original: IssueValues & { threadId: string },
  draft: IssueValues,
): CommandInput<typeof issueCommands.update> | null {
  const change: CommandInput<typeof issueCommands.update> = {
    threadId: original.threadId,
  };
  const title = draft.title.trim();
  if (title !== original.title) change.title = title;
  if (original.priority !== draft.priority) change.priority = draft.priority;
  if (original.status !== draft.status) change.status = draft.status;
  if (original.assigneeId !== draft.assigneeId)
    change.assigneeId = draft.assigneeId;
  if (original.dueDate !== draft.dueDate) change.dueDate = draft.dueDate;
  return Object.keys(change).length === 1 ? null : change;
}

/** Workspace.call supplies issueOnly for every PR-sensitive status.
 * A refusal must reach the editor unchanged, without a second request. */
export async function saveIssueChanges(
  api: Pick<Workspace, "call">,
  original: IssueValues & { threadId: string },
  draft: IssueValues,
) {
  const change = issueChanges(original, draft);
  return change ? api.call(issueCommands.update, change) : null;
}
