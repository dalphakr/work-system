import type { Issue } from "@work-system/protocol/projects";
import { projectCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { cn } from "@work-system/ui/lib/utils";
import { AssigneePopoverContent } from "@work-system/ui/patterns/issue/issue-assignee";
import { IssuePriorityMenuContent } from "@work-system/ui/patterns/issue/issue-menus";
import { IssueRow } from "@work-system/ui/patterns/issue/issue-row";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import { useEffect } from "react";
import type { ScreenProps, Session } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { useIssueUpdate } from "../projects/complete-issue";
import { useData } from "../projects/data";
import { IssueDueDatePopoverContent } from "../projects/issue-due-picker";
import { useIssueRowMenu } from "../projects/issue-row-menu";
import { ProjectIssueStatusMenu } from "../projects/issue-status-menu";
import { issueRow, useCurrentBranches } from "../projects/issues";

type Member = Pick<Session["member"], "id" | "name" | "avatar" | "active">;

/**
 * The Issues section of a thread (03 IS-16). Its rows are the Issue rows of the
 * project's Issues: properties change in place (IS-09, LI-05), PR changes show
 * Merging, Closing or Merge failed (ST-09), and the right-click menu is the same.
 */
export function ThreadIssues({
  p,
  issues,
  members,
  size,
  isLoadingMore,
  onLoadMore,
  onOpen,
  onRefresh,
}: {
  p: ScreenProps;
  issues: readonly Issue[];
  members: readonly Member[];
  size: ThreadSize;
  isLoadingMore: boolean;
  onLoadMore?: () => void;
  onOpen: (threadId: string) => void;
  onRefresh: () => Promise<unknown>;
}) {
  const notices = useFrameToastManager();
  // Sub-issues live in the channel of this thread, so they share one project.
  const projectId = issues[0]?.projectId ?? "";
  const project = useData(p, projectCommands.get, { projectId }, !!projectId);
  const currentBranches = useCurrentBranches(p, [...issues]);
  const { action, update, dialog, rowPending, failureMenu } = useIssueUpdate(
    p,
    "row",
    issues.length > 0,
  );
  useEffect(() => {
    if (action.error)
      notices?.add({
        type: "error",
        title: "Couldn't update the issue",
        description: action.error.message,
      });
  }, [action.error, notices]);
  const succeeded = action.isSuccess;
  useEffect(() => {
    if (succeeded) void onRefresh();
  }, [succeeded, onRefresh]);
  const rows = new Map(issues.map((issue) => [issue.identifier, issue]));
  const person = (id: string) => {
    const member = members.find((m) => m.id === id);
    return {
      id,
      name: member ? member.name + (member.active ? "" : " (deactivated)") : id,
      avatarName: member?.name,
      avatarSrc: member?.avatar ?? undefined,
    };
  };
  const writable =
    !!project.data?.role &&
    !project.data.archived &&
    project.data.access === "granted";
  const eligible = (project.data?.members ?? [])
    .filter(({ userId }) => members.find((m) => m.id === userId)?.active)
    .map(({ userId }) => person(userId))
    .sort(
      (a, b) =>
        Number(b.id === p.session.member.id) -
          Number(a.id === p.session.member.id) || a.name.localeCompare(b.name),
    );
  const isCurrent = (issue: Issue) =>
    !!issue.branch && currentBranches.get(issue.projectId) === issue.branch;
  const rowMenu = useIssueRowMenu(p, {
    rows,
    edit: update,
    canEdit: writable,
    assigneeMenu: writable
      ? (issue) => ({
          members: eligible,
          assigneeId: issue.assigneeId,
          onAssigneeChange: (assigneeId) => update(issue, { assigneeId }),
          onClearAssignee: () => update(issue, { assigneeId: null }),
        })
      : undefined,
    isCurrent,
    refresh: onRefresh,
  });
  if (!issues.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No sub-issues yet</EmptyTitle>
          <EmptyDescription>
            Reply with the Issue type to create one
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );

  return (
    <>
      {dialog}
      {rowMenu.overlays}
      {/* Right-clicks are read here to know the row the menu belongs to. */}
      {/* biome-ignore lint/a11y/useSemanticElements: Groups existing controls for shortcuts without applying fieldset form layout. */}
      <div
        role="group"
        aria-label="Thread issues"
        className={cn("py-4", threadPaddingX[size])}
        onContextMenuCapture={rowMenu.onContextMenuCapture}
        onKeyDown={rowMenu.onKeyDown}
      >
        <ul aria-label="Sub-issues" className="flex flex-col rounded-lg border">
          {issues.map((issue) => {
            const ended =
              issue.status === "completed" || issue.status === "closed";
            const item = {
              ...issueRow(issue),
              pullRequest: issue.pullRequest,
              reviewSummary: ended ? undefined : issue.reviewSummary,
              isCurrent: isCurrent(issue),
              pending: rowPending(issue.threadId),
              assignee: issue.assigneeId ? person(issue.assigneeId) : null,
            };
            const row = (
              <IssueRow
                key={issue.threadId}
                size={size}
                showAssignee
                issue={item}
                onOpen={() => onOpen(issue.threadId)}
                priorityMenu={
                  writable ? (
                    <IssuePriorityMenuContent
                      priority={item.priority}
                      onPriorityChange={(priority) =>
                        update(issue, { priority })
                      }
                    />
                  ) : undefined
                }
                statusMenu={
                  writable || issue.hasStandaloneDataPull ? (
                    <ProjectIssueStatusMenu
                      p={p}
                      issue={issue}
                      onChange={(status) => update(issue, { status })}
                    />
                  ) : undefined
                }
                assigneePicker={
                  writable ? (
                    <AssigneePopoverContent
                      assigneeId={issue.assigneeId}
                      members={eligible}
                      onClearAssignee={() =>
                        update(issue, { assigneeId: null })
                      }
                      onAssigneeChange={(assigneeId) =>
                        update(issue, { assigneeId })
                      }
                    />
                  ) : undefined
                }
                duePicker={
                  writable ? (
                    <IssueDueDatePopoverContent
                      dueDate={issue.dueDate}
                      onChange={(dueDate) => update(issue, { dueDate })}
                    />
                  ) : undefined
                }
                mergeFailureMenu={failureMenu(issue.threadId)}
                titleEditor={rowMenu.renderTitleEditor(item)}
              />
            );
            return (
              <ContextMenu key={issue.threadId}>
                <ContextMenuTrigger render={row} />
                {rowMenu.renderContextMenu(item)}
              </ContextMenu>
            );
          })}
        </ul>
        {onLoadMore && (
          <Button
            variant="ghost"
            className="mx-auto mt-2 flex"
            disabled={isLoadingMore}
            aria-busy={isLoadingMore}
            onClick={onLoadMore}
          >
            Load more issues
          </Button>
        )}
      </div>
    </>
  );
}
