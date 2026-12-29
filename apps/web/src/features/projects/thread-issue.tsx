import { accountCommands } from "@work-system/protocol/account";
import {
  type Issue,
  issueCommands,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { AssigneePopoverContent } from "@work-system/ui/patterns/issue/issue-assignee";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import { IssuePriorityMenuContent } from "@work-system/ui/patterns/issue/issue-menus";
import { useEffect, useState } from "react";
import type { ScreenProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform";
import { locationUrl } from "../../location-link";
import { hasProjectRuntime } from "../local/client";
import { useProjectBranch } from "./branch-badge";
import { useIssueUpdate } from "./complete-issue";
import { type Connection, useAction, useData } from "./data";
import { IssueDueDatePopoverContent } from "./issue-due-picker";
import { issuePullStage } from "./issue-pull-stage";
import { useIssueTitleEditor } from "./issue-rename";
import { handleIssueShortcut, IssueShortcutPopover } from "./issue-shortcuts";
import { ProjectIssueStatusMenu } from "./issue-status-menu";
import { issueRow } from "./issues";
import { useBranchSwitch } from "./switch-branch";
import { TabletIssue } from "./tablet-issue";

type Props = { p: ScreenProps; threadId: string };
export function useThreadIssueAssignee(
  p: Connection,
  issue: Issue | undefined,
) {
  const project = useData(
    p,
    projectCommands.get,
    { projectId: issue?.projectId ?? "" },
    !!issue,
  );
  const roster = useData(
    p,
    accountCommands.listMembers,
    { includeDeactivated: true },
    !!issue,
  );
  const members = (roster.data?.members ?? [])
    .filter(
      (m) => m.active && project.data?.members.some((pm) => pm.userId === m.id),
    )
    .map(({ id, name, avatar }) => ({
      id,
      name,
      avatarSrc: avatar ?? undefined,
    }))
    .sort(
      (a, b) =>
        Number(b.id === p.session.member.id) -
          Number(a.id === p.session.member.id) || a.name.localeCompare(b.name),
    );
  const assigned = roster.data?.members.find((m) => m.id === issue?.assigneeId);
  const writable =
    !!project.data?.role &&
    !project.data.archived &&
    project.data.access === "granted";
  const action = useAction(p);
  const assign = (assigneeId: string | null) => {
    if (issue && writable && issue.assigneeId !== assigneeId)
      action.mutate(() =>
        p.command(issueCommands.update, {
          threadId: issue.threadId,
          assigneeId,
        }),
      );
  };
  return {
    assigned,
    project: project.data,
    canEdit: writable,
    canChangeStatus:
      writable ||
      (!!issue?.hasStandaloneDataPull &&
        !!project.data?.role &&
        !project.data.archived),
    error: action.error,
    assigneeMenu: writable
      ? {
          members,
          assigneeId: issue?.assigneeId,
          onAssigneeChange: assign,
          onClearAssignee: () => assign(null),
        }
      : undefined,
  };
}

export function ProjectThreadIssue({ p, threadId }: Props) {
  const q = useData(p, issueCommands.get, { threadId }),
    issue = q.data;
  const {
    assigned,
    project,
    canEdit: writable,
    canChangeStatus,
    assigneeMenu,
    error,
  } = useThreadIssueAssignee(p, issue);
  const prs = useData(p, pullCommands.list, { issueId: threadId }, !!issue);
  const branch = useProjectBranch(p.session, issue?.projectId);
  const current = useData(
    p,
    issueCommands.forBranch,
    { projectId: issue?.projectId ?? "", branch: branch ?? "" },
    !!branch && !!issue,
  );
  const notices = useFrameToastManager();
  const { action, dialog, update, rowPending } = useIssueUpdate(
    p,
    "thread",
    issue?.pullRequest === "open" ||
      !!prs.data?.pulls.some((pr) => pr.state === "open"),
  );
  useEffect(() => {
    if (action.error)
      notices?.add({
        type: "error",
        title: "Couldn't update the issue",
        description: action.error.message,
      });
  }, [action.error, notices]);
  useEffect(() => {
    if (error)
      notices?.add({
        type: "error",
        title: "Couldn't update the issue",
        description: error.message,
      });
  }, [error, notices]);
  const titleEditor = useIssueTitleEditor(p, issue, writable);
  const switching = useBranchSwitch(p, () => q.refetch());
  const [dueAnchor, setDueAnchor] = useState<DOMRect>();
  if (!issue) return null;
  const duePicker = writable ? (
    <IssueDueDatePopoverContent
      dueDate={issue.dueDate}
      onChange={(dueDate) => {
        if (dueDate !== issue.dueDate) update(issue, { dueDate });
        setDueAnchor(undefined);
      }}
    />
  ) : undefined;
  const partial =
    prs.data?.pulls.some((pr) => pr.state === "files_merged") ?? false;
  const stage =
    issuePullStage(prs.data?.pulls, issue.status) ?? issue.pullRequest;
  const active = prs.data?.pulls.find(
    (pr) => pr.state === "draft" || pr.state === "open",
  );
  const menuStage =
    active && stage === "merged"
      ? active.state === "draft"
        ? "draft"
        : "open"
      : stage;
  const location = { kind: "issue", id: threadId, title: issue.title };
  const isCurrent = !!branch && current.data?.threadId === threadId;
  const maySwitch =
    project &&
    hasProjectRuntime() &&
    !isCurrent &&
    issue.status !== "completed" &&
    issue.status !== "closed";
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: Groups existing controls for shortcuts without applying fieldset form layout. */}
      <div
        role="group"
        data-tablet-issue={isIPad() || undefined}
        aria-label="Issue actions"
        onKeyDown={(event) => {
          if (
            (!writable &&
              !(
                canChangeStatus &&
                event.shiftKey &&
                event.key.toLowerCase() === "s"
              )) ||
            issue.titlePending ||
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          )
            return;
          const item = event.currentTarget;
          handleIssueShortcut(event, item, {
            current: maySwitch
              ? () => void switching.start(project, issue, false)
              : undefined,
            due: () => setDueAnchor(item.getBoundingClientRect()),
          });
        }}
      >
        <IssueItem
          titleEditor={titleEditor}
          duePicker={duePicker}
          issue={{
            ...issueRow(issue),
            pending: rowPending(threadId),
            isCurrent,
            pullRequest: stage,
            assignee: issue.assigneeId
              ? {
                  id: issue.assigneeId,
                  name: assigned
                    ? assigned.name + (assigned.active ? "" : " (deactivated)")
                    : issue.assigneeId,
                  avatarName: assigned?.name,
                  avatarSrc: assigned?.avatar ?? undefined,
                }
              : null,
          }}
          href={locationUrl(location).href}
          onOpen={(e) => {
            e.preventDefault();
            p.navigate(location, { element: "thread" });
          }}
          priorityMenu={
            writable ? (
              <IssuePriorityMenuContent
                priority={issue.priority}
                onPriorityChange={(priority) => update(issue, { priority })}
              />
            ) : undefined
          }
          statusMenu={
            canChangeStatus ? (
              <ProjectIssueStatusMenu
                p={p}
                issue={issue}
                stage={menuStage}
                partial={partial}
                onChange={(status) => update(issue, { status })}
              />
            ) : undefined
          }
          assigneePicker={
            assigneeMenu ? (
              <AssigneePopoverContent {...assigneeMenu} />
            ) : undefined
          }
        />
        {isIPad() && writable && assigneeMenu && !issue.titlePending && (
          <TabletIssue
            key={threadId}
            p={p}
            issue={issue}
            members={assigneeMenu.members}
            pending={action.isPending || !!rowPending(threadId)}
            error={action.error?.message}
            stage={menuStage}
            partial={partial}
            update={update}
          />
        )}
      </div>
      {writable && dueAnchor && (
        <IssueShortcutPopover
          rect={dueAnchor}
          close={() => setDueAnchor(undefined)}
        >
          {duePicker}
        </IssueShortcutPopover>
      )}
      {switching.dialog}
      {dialog}
    </>
  );
}
