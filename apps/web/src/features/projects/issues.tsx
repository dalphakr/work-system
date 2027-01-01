import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import {
  issueCommands as c,
  type Issue,
  type IssueStatus,
  projectCommands,
} from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { formatDueDate, relativeTime } from "@work-system/ui/lib/date-time";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { AssigneePopoverContent } from "@work-system/ui/patterns/issue/issue-assignee";
import { IssuePriorityMenuContent } from "@work-system/ui/patterns/issue/issue-menus";
import type { IssueRowData } from "@work-system/ui/patterns/issue/issue-row";
import {
  type IssuesGroupData,
  IssuesScreen,
  type IssuesSection,
} from "@work-system/ui/screens/my-issues/issues-screen";
import { ProjectIssuesMenuContent } from "@work-system/ui/screens/my-issues/project-issues-menu";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { EllipsisVerticalIcon, ListTodoIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { z } from "zod";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { locationUrl } from "../../location-url";
import { hasProjectRuntime, localCommand } from "../local/client";
import { useIssueUpdate } from "./complete-issue";
import { projectKey, useAction, useData } from "./data";
import { githubConnectionCancelled } from "./github-gate";
import { IssueDueDatePopoverContent } from "./issue-due-picker";
import { useIssueRowMenu } from "./issue-row-menu";
import { ProjectIssueStatusMenu } from "./issue-status-menu";
import { joinActiveProject } from "./join-project";

import { useProjectEvents } from "./live";
import { projectSettingsTitle } from "./management";

const statuses: IssueStatus[] = [
  "need_review",
  "in_progress",
  "todo",
  "backlog",
  "completed",
  "closed",
];
const checkout = z.object({ branch: z.string() });
type IssueCursor = NonNullable<z.output<typeof c.list.output>["nextCursor"]>;
const ended = (status: IssueStatus) =>
  status === "completed" || status === "closed";

function useIssuePages(
  p: ScreenProps,
  mine: boolean,
  projectId: string | undefined,
  section: IssuesSection,
) {
  const groupStatuses = statuses.filter(
    (status) => ended(status) === (section === "done"),
  );
  const firstPage: { cursors: IssueCursor[] | null } = { cursors: null };
  return useInfiniteQuery({
    queryKey: [...projectKey(p), c.list.name, { mine, projectId, section }],
    initialPageParam: firstPage,
    queryFn: async ({ pageParam: { cursors: pageParam }, signal }) => {
      const requests = pageParam
        ? pageParam.map((cursor) => ({ status: cursor.status, cursor }))
        : groupStatuses.map((status) => ({ status, cursor: undefined }));
      const groups = await Promise.all(
        requests.map(({ status, cursor }, index) =>
          p.command(
            c.list,
            {
              mine,
              projectId,
              status,
              cursor,
              limit: 50,
              includeCounts: !pageParam && index === 0 ? true : undefined,
            },
            signal,
          ),
        ),
      );
      return {
        issues: groups.flatMap((group) => group.issues),
        cursors: groups.flatMap((group) =>
          group.nextCursor ? [group.nextCursor] : [],
        ),
        counts: groups[0]?.counts,
      };
    },
    getNextPageParam: (last) =>
      last.cursors.length ? { cursors: last.cursors } : undefined,
    select: ({ pages }) => {
      const byThread = new Map<string, Issue>();
      for (const page of pages)
        for (const issue of page.issues)
          if (!byThread.has(issue.threadId))
            byThread.set(issue.threadId, issue);
      return {
        issues: Array.from(byThread.values()),
        counts: pages[0]?.counts,
      };
    },
    retry: false,
  });
}

export function useCurrentBranches(
  { session }: Pick<ScreenProps, "session">,
  issues: Issue[],
) {
  const projectIds = hasProjectRuntime()
    ? [
        ...new Set(
          issues
            .filter((issue) => issue.branch)
            .map((issue) => issue.projectId),
        ),
      ]
    : [];
  const checkouts = useQueries({
    queries: projectIds.map((projectId) => ({
      // Share the device checkout with useProjectBranch in the Issue thread.
      queryKey: [
        "project-checkout",
        session.workspace.id,
        session.member.id,
        projectId,
      ],
      queryFn: async () =>
        checkout.parse(await localCommand("local.getStatus", { projectId })),
      retry: false,
      refetchInterval: 5000,
    })),
  });
  return new Map(
    projectIds.map((id, index) => {
      const result = checkouts[index];
      return [id, result?.isSuccess ? result.data.branch : undefined];
    }),
  );
}
function uiStatus(status: IssueStatus) {
  return status === "in_progress"
    ? "in-progress"
    : status === "need_review"
      ? "need-review"
      : status;
}
export function issueRow(issue: Issue): IssueRowData {
  const date = issue.dueDate ? new Date(`${issue.dueDate}T00:00:00`) : null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const soon = new Date(today);
  soon.setDate(soon.getDate() + 2);
  return {
    id: issue.identifier,
    title: issue.title,
    isPrivate: issue.isPrivate,
    ...(issue.titlePending ? { titlePending: true } : {}),
    status: uiStatus(issue.status),
    priority: issue.priority,
    due:
      issue.dueDate && date
        ? {
            label: formatDueDate(issue.dueDate),
            state:
              issue.status === "completed" || issue.status === "closed"
                ? "upcoming"
                : date < today
                  ? "overdue"
                  : date <= soon
                    ? "soon"
                    : "upcoming",
          }
        : undefined,
  };
}
export function Issues(p: ScreenProps) {
  useProjectEvents(p.session);
  const placement = useFramePlacement();
  const layout = frameLayouts(placement);
  const notices = useFrameToastManager();
  const [section, setSection] = useState<IssuesSection>("open");
  const mine = p.location.kind === "my-issues",
    projectId = mine ? undefined : p.location.id;
  const roster = useData(p, accountCommands.listMembers, {
    includeDeactivated: true,
  });
  const project = useData(
    p,
    projectCommands.get,
    { projectId: projectId ?? "" },
    !!projectId,
  );
  const visibleProject = !mine && project.isSuccess ? project.data : undefined;
  const tabTitle = visibleProject
    ? `${visibleProject.name} | Issues`
    : project.error instanceof CommandError && project.error.status === 404
      ? "Issues"
      : undefined;
  const { setTitle } = p;
  useLayoutEffect(() => {
    if (projectId && tabTitle) setTitle(tabTitle);
  }, [projectId, tabTitle, setTitle]);
  const membersById = new Map(roster.data?.members.map((m) => [m.id, m]));
  const assignee = (id: string) => {
    const member = membersById.get(id);
    return {
      id,
      name: member ? member.name + (member.active ? "" : " (deactivated)") : id,
      avatarName: member?.name,
      avatarSrc: member?.avatar ?? undefined,
    };
  };
  const eligible = (project.data?.members ?? [])
    .filter(({ userId }) => membersById.get(userId)?.active)
    .map(({ userId }) => assignee(userId))
    .sort(
      (a, b) =>
        Number(b.id === p.session.member.id) -
          Number(a.id === p.session.member.id) || a.name.localeCompare(b.name),
    );
  const list = useIssuePages(p, mine, projectId, section);
  const denied =
    list.error instanceof CommandError &&
    [401, 403, 404].includes(list.error.status);
  const issues = denied ? [] : (list.data?.issues ?? []);
  const rows = new Map(issues.map((i) => [i.identifier, i]));
  const peer = p.oppositeSplitLocation;
  const selectedIssue =
    peer?.kind === "issue" || peer?.kind === "thread"
      ? issues.find((issue) => issue.threadId === peer.id)
      : undefined;
  const currentBranches = useCurrentBranches(p, issues);
  const {
    action,
    update: edit,
    dialog,
    rowPending,
    failureMenu,
  } = useIssueUpdate(p, "row", issues.length > 0);
  const joinProject = useAction(p);
  useEffect(() => {
    if (action.error)
      notices?.add({
        type: "error",
        title: "Couldn't update the issue",
        description: action.error.message,
      });
  }, [action.error, notices]);
  useEffect(() => {
    if (joinProject.error && !githubConnectionCancelled(joinProject.error))
      notices?.add({
        type: "error",
        title: "Couldn't join this project",
        description: joinProject.error.message,
      });
  }, [joinProject.error, notices]);
  const groups: IssuesGroupData[] = statuses
    .filter((s) => ended(s) === (section === "done"))
    .map((s) => ({
      status: uiStatus(s),
      issues: issues
        .filter((i) => i.status === s)
        .map((issue) => ({
          ...issueRow(issue),
          pullRequest: issue.pullRequest,
          reviewSummary: section === "open" ? issue.reviewSummary : undefined,
          endedAt:
            section === "done" && issue.endedAt
              ? relativeTime(issue.endedAt)
              : undefined,
          isCurrent:
            !!issue.branch &&
            currentBranches.get(issue.projectId) === issue.branch,
          pending: rowPending(issue.threadId),
          assignee: issue.assigneeId ? assignee(issue.assigneeId) : null,
        })),
    }));
  function update(
    item: IssueRowData,
    fields: Partial<Pick<Issue, "status" | "priority" | "dueDate">>,
  ) {
    const issue = rows.get(item.id);
    if (issue) edit(issue, fields);
  }
  const writable =
    !!project.data?.role &&
    !project.data.archived &&
    project.data.access === "granted";
  const canEditRows = mine || writable;
  const canJoinPublic =
    !mine &&
    visibleProject &&
    !visibleProject.role &&
    !visibleProject.archived &&
    visibleProject.visibility === "public";
  const rowMenu = useIssueRowMenu(p, {
    rows,
    edit,
    canEdit: mine ? undefined : writable,
    assigneeMenu: writable
      ? (issue) => ({
          members: eligible,
          assigneeId: issue.assigneeId,
          onAssigneeChange: (assigneeId) => edit(issue, { assigneeId }),
          onClearAssignee: () => edit(issue, { assigneeId: null }),
        })
      : undefined,
    isCurrent: (issue) =>
      !!issue.branch && currentBranches.get(issue.projectId) === issue.branch,
    refresh: () => list.refetch(),
  });
  const projectMenu = visibleProject && (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={layout.header === "wide" ? "icon-lg" : "icon-sm"}
            aria-label="More"
          />
        }
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <ProjectIssuesMenuContent
        onAction={(item) => {
          if (item === "project-settings") {
            p.navigate({
              kind: "project",
              id: visibleProject.id,
              title: projectSettingsTitle(visibleProject.name),
            });
          } else {
            void copyText(locationUrl(p.location).href).catch(() =>
              notices?.add({ type: "error", title: "Couldn't copy link." }),
            );
          }
        }}
      />
    </DropdownMenu>
  );
  return (
    <>
      {dialog}
      {rowMenu.overlays}
      {/* Right-clicks are read here to know the row the menu belongs to. */}
      {/* biome-ignore lint/a11y/useSemanticElements: Groups existing controls for shortcuts without applying fieldset form layout. */}
      <div
        role="group"
        aria-label={mine ? "My issues" : "Project issues"}
        className="flex size-full min-h-0 flex-col"
        onContextMenuCapture={rowMenu.onContextMenuCapture}
        onKeyDown={rowMenu.onKeyDown}
      >
        <IssuesScreen
          className="min-h-0 flex-1"
          size={
            layout.body === "narrow"
              ? "floating"
              : placement === "split"
                ? "compact"
                : "standard"
          }
          scope={mine ? "mine" : "project"}
          selectedIssueId={selectedIssue?.identifier}
          sectionAction={
            canJoinPublic ? (
              <Button
                size="sm"
                disabled={joinProject.isPending}
                aria-busy={joinProject.isPending}
                onClick={() =>
                  joinProject.mutate(() =>
                    joinActiveProject(p, visibleProject.id),
                  )
                }
              >
                {joinProject.isPending && <Spinner aria-hidden />}
                {joinProject.isPending ? "Joining project…" : "Join project"}
              </Button>
            ) : undefined
          }
          renderAssigneePicker={
            writable
              ? (item) => {
                  const issue = rows.get(item.id);
                  if (!issue) return null;
                  return (
                    <AssigneePopoverContent
                      assigneeId={issue.assigneeId}
                      members={eligible}
                      onClearAssignee={() => edit(issue, { assigneeId: null })}
                      onAssigneeChange={(assigneeId) =>
                        edit(issue, { assigneeId })
                      }
                    />
                  );
                }
              : undefined
          }
          header={
            <FrameHeader>
              <TabHeader
                layout={layout.header}
                path={visibleProject ? [visibleProject.name] : []}
                current={{
                  label: mine ? "My issues" : "Issues",
                  icon: <ListTodoIcon />,
                }}
                actions={projectMenu}
              />
              {layout.header !== "wide" && projectMenu && (
                <FrameHeaderAction>{projectMenu}</FrameHeaderAction>
              )}
            </FrameHeader>
          }
          section={section}
          onSectionChange={setSection}
          content={
            (list.isError && !list.data) || denied
              ? { state: "error", onRetry: () => void list.refetch() }
              : !list.data
                ? { state: "loading" }
                : {
                    state: "ready",
                    groups,
                    counts: list.data.counts ?? {
                      open: section === "open" ? issues.length : 0,
                      done: section === "done" ? issues.length : 0,
                    },
                  }
          }
          onOpenIssue={(item) => {
            const issue = rows.get(item.id);
            if (issue)
              p.navigate(
                { kind: "issue", id: issue.threadId, title: issue.title },
                { element: "thread" },
              );
          }}
          renderPriorityMenu={
            canEditRows
              ? (item) => (
                  <IssuePriorityMenuContent
                    priority={item.priority}
                    onPriorityChange={(priority) => update(item, { priority })}
                  />
                )
              : undefined
          }
          renderMergeFailureMenu={(item) =>
            failureMenu(rows.get(item.id)?.threadId ?? "")
          }
          renderStatusMenu={
            canEditRows || (!!project.data?.role && !project.data.archived)
              ? (item) => {
                  const issue = rows.get(item.id);
                  return (canEditRows || issue?.hasStandaloneDataPull) &&
                    issue ? (
                    <ProjectIssueStatusMenu
                      p={p}
                      issue={issue}
                      onChange={(status) => edit(issue, { status })}
                    />
                  ) : undefined;
                }
              : undefined
          }
          renderContextMenu={rowMenu.renderContextMenu}
          renderTitleEditor={rowMenu.renderTitleEditor}
          renderDuePicker={
            canEditRows
              ? (item) => (
                  <IssueDueDatePopoverContent
                    dueDate={rows.get(item.id)?.dueDate}
                    onChange={(dueDate) => update(item, { dueDate })}
                  />
                )
              : undefined
          }
        />
        {!denied &&
          list.hasNextPage &&
          (list.isFetchNextPageError ? (
            <RetryButton
              className="mx-auto shrink-0"
              disabled={list.isFetching}
              pending={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage({ cancelRefetch: false })}
            />
          ) : (
            <Button
              variant="ghost"
              className="mx-auto shrink-0"
              disabled={list.isFetching}
              aria-busy={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage({ cancelRefetch: false })}
            >
              {list.isFetchingNextPage && <Spinner aria-hidden />}
              {list.isFetchingNextPage
                ? "Loading more issues…"
                : "Load more issues"}
            </Button>
          ))}
      </div>
    </>
  );
}
