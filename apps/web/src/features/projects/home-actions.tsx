import { skipToken, useQueries } from "@tanstack/react-query";
import {
  type Issue,
  issueCommands,
  managementCommands,
  type Project,
  pullCommands,
} from "@work-system/protocol/projects";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { LeaveProjectDialogContent } from "@work-system/ui/patterns/project/project-alert-dialogs";
import { ProjectMenuItems } from "@work-system/ui/patterns/project/project-menu-items";
import type { HomeMenuProjectActions } from "@work-system/ui/shell/home-menu";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import type { CurrentIssueBadgeProps } from "@work-system/ui/shell/sidebar-menu";
import { useState } from "react";
import { z } from "zod";
import { copyText } from "../../clipboard";
import type { ScreenLocation, SidebarProps } from "../../feature";
import { locationUrl } from "../../location-link";
import {
  connectProjectFolder,
  hasLocalRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client";
import { projectKey, useAction } from "./data";
import { useGitHubConnected } from "./github-gate";
import { currentIssueBadge } from "./issue-pull-stage";
import { useProjectEvents } from "./live";
import { projectSettingsTitle } from "./management";
import { useBranchSwitch } from "./switch-branch";

type Folder =
  | { folder: "unlinked" | "missing" }
  | { folder: "linked"; branch: string };
type Checkout = {
  folder: "linked" | "unlinked" | "missing";
  issue?: Issue;
  badge?: CurrentIssueBadgeProps;
};
async function readFolder(projectId: string): Promise<Folder> {
  try {
    const { branch } = z
      .object({ branch: z.string() })
      .parse(await localCommand("local.getStatus", { projectId }));
    return { folder: "linked", branch };
  } catch (error) {
    if (error instanceof LocalCommandError) {
      if (error.code === "not_connected") return { folder: "unlinked" };
      if (error.code === "folder_missing") return { folder: "missing" };
    }
    throw error;
  }
}
async function readCheckout(
  p: SidebarProps,
  projectId: string,
  folder: Folder,
): Promise<Checkout> {
  if (folder.folder !== "linked") return { folder: folder.folder };
  const { branch } = folder;
  const issue = branch
    ? await p.command(issueCommands.forBranch, { projectId, branch })
    : null;
  if (!issue) return { folder: "linked" };
  const { pulls } = await p.command(pullCommands.list, {
    issueId: issue.threadId,
  });
  return { folder: "linked", issue, badge: currentIssueBadge(issue, pulls) };
}

export function useHomeProjectActions(
  p: SidebarProps,
  projects: readonly Project[],
) {
  const desktop = hasLocalRuntime(),
    action = useAction(p);
  useProjectEvents(p.session);
  // Only the device folder is polled, for a branch switched outside the app.
  // Project events refresh the Issue and pull requests of that branch.
  const folders = useQueries({
    queries: projects.map((project) => ({
      queryKey: [...projectKey(p), "home-folder", project.id],
      queryFn: () => readFolder(project.id),
      enabled: desktop,
      refetchInterval: 30000,
      retry: false,
    })),
  });
  const checkouts = useQueries({
    queries: projects.map((project, index) => {
      const folder = folders[index]?.data;
      return {
        queryKey: [...projectKey(p), "home-checkout", project.id, folder],
        queryFn: folder ? () => readCheckout(p, project.id, folder) : skipToken,
        retry: false,
      };
    }),
  });
  const byId = new Map(
    projects.map((project, index) => [
      project.id,
      { project, query: checkouts[index] },
    ]),
  );
  const connected = useGitHubConnected();
  const [leaving, setLeaving] = useState<Project | null>(null);
  const switching = useBranchSwitch(p, () =>
    Promise.all(folders.map((q) => q.refetch())),
  );
  function clear(id: string) {
    const row = byId.get(id);
    if (row?.query?.data?.issue)
      switching.start(row.project, row.query.data.issue, true);
  }
  const open = (location: ScreenLocation, target: OpenMenuTarget) => {
    p.navigate(location, target === "default" ? undefined : { target });
  };
  const copy = (location: ScreenLocation) =>
    action.mutate(() => copyText(locationUrl(location).href));
  const issues = (id: string) => ({
    kind: "project-issues",
    id,
    title: `${byId.get(id)?.project.name} | Issues`,
  });
  const projectSettings = (project: Project) => ({
    kind: "project",
    id: project.id,
    title: projectSettingsTitle(project.name),
  });
  const projectActions: HomeMenuProjectActions = {
    onOpenSettings: (id) => {
      const row = byId.get(id);
      if (row) p.navigate(projectSettings(row.project));
    },
    onOpenIssues: (id, target) => open(issues(id), target),
    onCopyIssuesLink: (id) => copy(issues(id)),
    onOpenCurrentIssue: (id, target) => {
      const issue = byId.get(id)?.query?.data?.issue;
      if (issue)
        open(
          { kind: "thread", id: issue.threadId, title: issue.title },
          target,
        );
    },
    onCopyCurrentIssueLink: (id) => {
      const issue = byId.get(id)?.query?.data?.issue;
      if (issue) copy({ kind: "thread", id: issue.threadId });
    },
    onClearCurrentIssue: clear,
  };
  const leave = (projectId: string) =>
    action.mutate(async () => {
      await p.command(managementCommands.leave, { projectId });
      setLeaving(null);
    });
  return {
    details(id: string) {
      const checkout = byId.get(id)?.query?.data;
      return {
        currentIssue: checkout?.badge,
        folderNotFound: checkout?.folder === "missing",
      };
    },
    projectActions,
    projectMenuItems(id: string) {
      const row = byId.get(id);
      if (!row) return null;
      const { project, query } = row,
        checkout = query?.data;
      const settings = projectSettings(project);
      return (
        <ProjectMenuItems
          localFolder={
            !desktop || !checkout
              ? "unavailable"
              : checkout.folder === "linked"
                ? "linked"
                : "unlinked"
          }
          hasCurrentIssue={!!checkout?.issue}
          canLeave={
            !!project.role && project.role !== "owner" && !project.archived
          }
          onOpenIssues={() => p.navigate(issues(id))}
          onOpenSettings={() => p.navigate(settings)}
          onCopyLink={() => copy(settings)}
          onRevealLocalFolder={() =>
            action.mutate(() =>
              localCommand("local.revealFolder", { projectId: id }),
            )
          }
          onLinkLocalFolder={() =>
            action.mutate(async () => {
              if (
                await connectProjectFolder(
                  project,
                  "existing",
                  false,
                  connected,
                )
              )
                await query?.refetch();
            })
          }
          onClearCurrentIssue={() => clear(id)}
          onLeave={() =>
            project.visibility === "private" ? setLeaving(project) : leave(id)
          }
        />
      );
    },
    dialogs: (
      <>
        {switching.dialog}
        {leaving && (
          <AlertDialog
            open
            onOpenChange={(v) => {
              if (!v) setLeaving(null);
            }}
          >
            <LeaveProjectDialogContent
              projectName={leaving.name}
              onConfirm={() => leave(leaving.id)}
            />
          </AlertDialog>
        )}
        {action.error && <p role="alert">{action.error.message}</p>}
      </>
    ),
  };
}
