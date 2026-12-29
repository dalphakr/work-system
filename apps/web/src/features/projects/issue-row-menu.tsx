import { accountCommands } from "@work-system/protocol/account";
import {
  type Issue,
  issueBranch,
  issueCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import { AssigneePopoverContent } from "@work-system/ui/patterns/issue/issue-assignee";
import type { IssueRowData } from "@work-system/ui/patterns/issue/issue-row";
import {
  type AssigneeMenuItemsProps,
  type IssueContextMenuAction,
  IssueContextMenuContent,
} from "@work-system/ui/screens/my-issues/issue-context-menu";
import { type KeyboardEvent, type MouseEvent, useState } from "react";
import { copyText } from "../../clipboard";
import type { OpenTarget, ScreenProps } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { locationUrl } from "../../location-url";
import { acceptsRowShortcut } from "../conversations/row-shortcuts";
import { hasProjectRuntime } from "../local/client";
import { useData } from "./data";
import { IssueDueDatePopoverContent } from "./issue-due-picker";
import { useThreadIssueRemoval } from "./issue-removal";
import { IssueTitleEditor, useRegenerateIssueTitle } from "./issue-rename";
import {
  handleIssueShortcut,
  IssueShortcutPopover,
  issueRowSelector,
  issueTitleSelector,
} from "./issue-shortcuts";
import { ProjectIssueStatusItems } from "./issue-status-menu";
import { notifySwitchFailed, useBranchSwitch } from "./switch-branch";

type Edit = (
  issue: Issue,
  fields: Partial<
    Pick<Issue, "assigneeId" | "status" | "priority" | "dueDate">
  >,
) => void;

const targets: Partial<Record<IssueContextMenuAction, OpenTarget>> = {
  "open-new-tab": "new-tab",
  "open-split": "split",
  "open-drawer": "drawer",
  "open-floating": "floating",
};

/**
 * Right-click menu of the issue rows in My issues and a project's Issues: the
 * S-91 opening items, then the Issue items (03, menu items of an Issue thread).
 */
export function useIssueRowMenu(
  p: ScreenProps,
  {
    rows,
    edit,
    canEdit,
    assigneeMenu,
    isCurrent,
    refresh,
  }: {
    rows: Map<string, Issue>;
    edit: Edit;
    canEdit?: boolean;
    assigneeMenu?: (issue: Issue) => AssigneeMenuItemsProps | undefined;
    isCurrent: (issue: Issue) => boolean;
    refresh: () => Promise<unknown>;
  },
) {
  const placement = useFramePlacement();
  const notices = useFrameToastManager();
  // The row opened by the last right-click. Its removal permission is read only
  // for that row, and Set due date anchors its popover to it.
  const [target, setTarget] = useState<{ id: string; rect: DOMRect }>();
  const [renaming, setRenaming] = useState<string>();
  const [dueFor, setDueFor] = useState<string>();
  const [assignFor, setAssignFor] = useState<string>();
  const targetIssue = target && rows.get(target.id);
  const details = useData(
    p,
    issueCommands.get,
    { threadId: targetIssue?.threadId ?? "" },
    !!targetIssue,
  );
  const targetProject = useData(
    p,
    projectCommands.get,
    { projectId: targetIssue?.projectId ?? "" },
    !!targetIssue,
  );
  const roster = useData(
    p,
    accountCommands.listMembers,
    { includeDeactivated: true },
    !!targetIssue && !assigneeMenu,
  );
  const targetWritable =
    !!targetProject.data?.role &&
    !targetProject.data.archived &&
    targetProject.data.access === "granted";
  const dynamicAssigneeMenu = (
    issue: Issue,
  ): AssigneeMenuItemsProps | undefined => {
    if (assigneeMenu) return assigneeMenu(issue);
    if (
      issue.identifier !== target?.id ||
      !targetWritable ||
      !targetProject.data
    )
      return undefined;
    const byId = new Map(roster.data?.members.map((m) => [m.id, m]));
    const members = targetProject.data.members
      .filter(({ userId }) => byId.get(userId)?.active)
      .map(({ userId }) => {
        const m = byId.get(userId);
        return {
          id: userId,
          name: m?.name ?? userId,
          avatarName: m?.name,
          avatarSrc: m?.avatar ?? undefined,
        };
      })
      .sort(
        (a, b) =>
          Number(b.id === p.session.member.id) -
            Number(a.id === p.session.member.id) ||
          a.name.localeCompare(b.name),
      );
    return {
      members,
      assigneeId: issue.assigneeId,
      onAssigneeChange: (assigneeId) => edit(issue, { assigneeId }),
      onClearAssignee: () => edit(issue, { assigneeId: null }),
    };
  };
  const removal = useThreadIssueRemoval(
    p,
    details.data?.threadId === targetIssue?.threadId ? details.data : undefined,
  );
  const switching = useBranchSwitch(p, refresh);
  const regenerateTitle = useRegenerateIssueTitle(p);
  const copy = (value: string, failure: string) =>
    void copyText(value).catch(() =>
      notices?.add({ type: "error", title: failure }),
    );
  function act(issue: Issue, action: IssueContextMenuAction) {
    const location = { kind: "issue", id: issue.threadId, title: issue.title };
    if (action === "open") p.navigate(location, { element: "thread" });
    else if (targets[action])
      p.navigate(location, { target: targets[action], element: "thread" });
    else if (action === "copy-link")
      copy(locationUrl(location).href, "Couldn't copy link.");
    else if (action === "copy-id")
      copy(issue.identifier, "Couldn't copy issue ID.");
    else if (action === "copy-branch-name" && issue.branch)
      copy(issue.branch, "Couldn't copy branch name.");
    else if (action === "rename") setRenaming(issue.threadId);
    else if (action === "regenerate-title") regenerateTitle(issue.threadId);
    else if (action === "set-due-date") setDueFor(issue.identifier);
    else if (action === "remove") removal.onRemove?.();
    else if (action === "set-current")
      void p.command(projectCommands.get, { projectId: issue.projectId }).then(
        (project) => {
          if (project.role && !project.archived && project.access === "granted")
            return switching.start(project, issue, false);
        },
        (error) => notifySwitchFailed(notices, issue.identifier, error),
      );
  }
  const dueIssue =
    dueFor === target?.id && targetWritable ? targetIssue : undefined;
  const assignment =
    targetIssue && assignFor === target?.id && targetWritable
      ? dynamicAssigneeMenu(targetIssue)
      : undefined;
  function eventRow(event: MouseEvent | KeyboardEvent) {
    return event.target instanceof Element
      ? event.target.closest<HTMLElement>(issueRowSelector)
      : null;
  }
  function fromRow(row: HTMLElement) {
    const id = row.querySelector('[data-slot="issue-id"]')?.textContent;
    return id ? rows.get(id) : undefined;
  }
  return {
    onContextMenuCapture(event: MouseEvent) {
      const row = eventRow(event);
      const issue = row && fromRow(row);
      if (issue)
        setTarget({ id: issue.identifier, rect: row.getBoundingClientRect() });
    },
    onKeyDown(event: KeyboardEvent) {
      const row = eventRow(event);
      if (!row || !event.currentTarget.contains(row)) return;
      if (
        !event.shiftKey &&
        acceptsRowShortcut(event.nativeEvent) &&
        (event.key === "ArrowUp" || event.key === "ArrowDown")
      ) {
        const titles = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(issueTitleSelector),
        );
        const index = titles.findIndex((title) => row.contains(title));
        const next = titles[index + (event.key === "ArrowDown" ? 1 : -1)];
        if (index >= 0 && next) {
          event.preventDefault();
          next.focus();
        }
        return;
      }
      const issue = fromRow(row);
      if (!issue || issue.titlePending) return;
      if (
        issue.hasStandaloneDataPull &&
        event.shiftKey &&
        event.key.toLowerCase() === "s"
      ) {
        handleIssueShortcut(event, row, {});
        return;
      }
      if (canEdit === false) return;
      if (
        target?.id === issue.identifier &&
        targetProject.isSuccess &&
        !targetWritable
      )
        return;
      const focusTarget = () =>
        setTarget({ id: issue.identifier, rect: row.getBoundingClientRect() });
      handleIssueShortcut(event, row, {
        current:
          hasProjectRuntime() &&
          issue.status !== "completed" &&
          issue.status !== "closed" &&
          !isCurrent(issue)
            ? () => act(issue, "set-current")
            : undefined,
        assignee: () => {
          focusTarget();
          setDueFor(undefined);
          setAssignFor(issue.identifier);
        },
        due: () => {
          focusTarget();
          setAssignFor(undefined);
          act(issue, "set-due-date");
        },
      });
    },
    renderContextMenu(item: IssueRowData) {
      const issue = rows.get(item.id);
      if (!issue) return null;
      const open = issue.status !== "completed" && issue.status !== "closed";
      const rowCanEdit =
        canEdit !== undefined
          ? canEdit
          : item.id === target?.id && targetWritable;
      return (
        <IssueContextMenuContent
          canEdit={rowCanEdit}
          canChangeStatus={
            rowCanEdit ||
            (issue.hasStandaloneDataPull &&
              item.id === target?.id &&
              !!targetProject.data?.role &&
              !targetProject.data.archived)
          }
          onAction={(action) => act(issue, action)}
          statusMenuItems={
            <ProjectIssueStatusItems
              p={p}
              issue={issue}
              onChange={(status) => edit(issue, { status })}
            />
          }
          priorityMenu={{
            priority: issue.priority,
            onPriorityChange: (priority) => edit(issue, { priority }),
          }}
          assigneeMenu={rowCanEdit ? dynamicAssigneeMenu(issue) : undefined}
          branchToSwitch={
            rowCanEdit &&
            hasProjectRuntime() &&
            open &&
            !isCurrent(issue) &&
            (item.id !== target?.id || targetWritable)
              ? (issue.branch ?? issueBranch(issue.identifier, issue.title))
              : undefined
          }
          hasBranch={!!issue.branch}
          canRemove={
            rowCanEdit &&
            item.id === target?.id &&
            removal.onRemove !== undefined
          }
          showRegenerateTitle={
            rowCanEdit && item.id === target?.id && targetWritable
          }
          showOpenInDrawer={placement !== "drawer"}
        />
      );
    },
    renderTitleEditor(item: IssueRowData) {
      const issue = rows.get(item.id);
      return issue && issue.threadId === renaming ? (
        <IssueTitleEditor
          p={p}
          issue={issue}
          close={() => setRenaming(undefined)}
        />
      ) : undefined;
    },
    overlays: (
      <>
        {dueIssue && target && (
          <IssueShortcutPopover
            rect={target.rect}
            close={() => setDueFor(undefined)}
          >
            <IssueDueDatePopoverContent
              align="start"
              dueDate={dueIssue.dueDate}
              onChange={(dueDate) => {
                edit(dueIssue, { dueDate });
                setDueFor(undefined);
              }}
            />
          </IssueShortcutPopover>
        )}
        {assignment && target && (
          <IssueShortcutPopover
            rect={target.rect}
            close={() => setAssignFor(undefined)}
          >
            <AssigneePopoverContent
              {...assignment}
              onAssigneeChange={(id) => {
                assignment.onAssigneeChange?.(id);
                setAssignFor(undefined);
              }}
              onClearAssignee={() => {
                assignment.onClearAssignee?.();
                setAssignFor(undefined);
              }}
            />
          </IssueShortcutPopover>
        )}
        {removal.dialog}
        {switching.dialog}
      </>
    ),
  };
}
