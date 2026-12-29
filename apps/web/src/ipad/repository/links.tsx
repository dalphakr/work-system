import { useQueryClient } from "@tanstack/react-query";
import { type Issue, pullCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { OpenPlacementMenu } from "@work-system/ui/shell/open-placement-menu";
import {
  EllipsisVertical,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  ListTodo,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import type { ScreenLocation, Session, SidebarProps } from "../../feature";
import { localCommand, msg, type Project } from "../../features/local/client";
import { listKey } from "../../features/local/file-data";
import { showLinkFolder } from "../../features/local/link-folder";
import { useData } from "../../features/projects/data";
import { useGitHubConnected } from "../../features/projects/github-gate";
import { useFrameToastManager } from "../../frame-toast";
import { account } from "./identity";

export function useLinkRepository(
  session: Session,
  project: Project | undefined,
  linked: boolean,
) {
  const connected = useGitHubConnected();
  const query = useQueryClient();
  const toast = useFrameToastManager();
  return async () => {
    if (!project) return;
    try {
      if (
        !(await showLinkFolder(
          project,
          linked ? "existing" : "clone",
          false,
          connected,
          { session },
        ))
      )
        return;
      await Promise.all([
        query.invalidateQueries({ queryKey: listKey(session, project.id) }),
        query.invalidateQueries({
          queryKey: [
            "ipad-repository",
            session.workspace.id,
            session.member.id,
            project.id,
          ],
        }),
      ]);
    } catch (error) {
      toast?.add({ type: "error", title: msg(error) });
    }
  };
}

export function useBranchPull(p: SidebarProps, issue?: Issue) {
  const pulls = useData(
    p,
    pullCommands.list,
    { issueId: issue?.threadId, includeDataPull: true },
    !!issue,
  );
  const active =
    pulls.isSuccess && issue
      ? pulls.data.pulls.find(
          (pr) =>
            pr.issueId === issue.threadId &&
            pr.projectId === issue.projectId &&
            pr.headBranch === issue.branch &&
            (pr.state === "draft" ||
              pr.state === "open" ||
              pr.state === "files_merged"),
        )
      : undefined;
  const data = pulls.isSuccess && issue ? pulls.data.dataPull : undefined;
  const pull = active ?? data;
  return {
    pull,
    query: pulls,
    label: active ? `#${active.number}` : "Data pull request",
  };
}

export function repositoryLocation(
  project: Pick<Project, "id" | "name">,
): ScreenLocation {
  return {
    kind: "ipad-repository",
    id: JSON.stringify({ projectId: project.id }),
    title: `Git · ${project.name}`,
  };
}

export function RepositoryLinks({
  p,
  project,
  issue,
  linked,
  link,
  branch,
}: {
  p: SidebarProps;
  project: Project;
  issue?: Issue;
  linked: boolean;
  link: () => Promise<void>;
  branch: string;
}) {
  const { pull, label } = useBranchPull(p, issue);
  const toast = useFrameToastManager();
  const git = repositoryLocation(project);
  const show = async () => {
    const input = {
      ...account(p.session),
      projectId: project.id,
      repository: project.repository,
      expectedBranch: branch,
      checkoutOnly: true,
    };
    try {
      await localCommand("local.getStatus", input);
      await localCommand("local.revealFolder", input);
    } catch (error) {
      toast?.add({ type: "error", title: msg(error) });
    }
  };
  const entry = (
    place: ScreenLocation,
    Icon: LucideIcon,
    name: string,
    menu?: ReactNode,
  ) => (
    <div className="flex shrink-0 items-center rounded-lg has-[[aria-current=page]]:bg-sidebar-accent">
      <button
        type="button"
        aria-current={
          p.location.kind === place.kind && p.location.id === place.id
            ? "page"
            : undefined
        }
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-2 text-left text-sm aria-[current=page]:font-medium"
        onClick={() => p.navigate(place)}
      >
        <Icon className="size-4 shrink-0" />
        <span className="truncate">{name}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              size="icon"
              variant="ghost"
              className="size-11 text-muted-foreground"
              aria-label={`Actions for ${name}`}
            />
          }
        >
          <EllipsisVertical />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {menu}
          <OpenPlacementMenu
            menu="dropdown"
            onSelect={(target) => p.navigate(place, { target })}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
  return (
    <nav
      aria-label="Project actions"
      className="mx-1 mt-3 shrink-0 border-t pt-4 pb-2"
    >
      <h2
        className="truncate px-2 pb-1.5 text-xs font-medium text-muted-foreground"
        title={project.name}
      >
        {project.name}
      </h2>
      {entry(
        git,
        GitBranch,
        "Git",
        <>
          <DropdownMenuItem onClick={() => p.navigate(git)}>
            <GitBranch />
            Git · Changes and commits
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void link()}>
            <FolderOpen />
            {linked ? "Change folder…" : "Link local folder…"}
          </DropdownMenuItem>
          {linked && (
            <DropdownMenuItem onClick={() => void show()}>
              <FolderOpen />
              Show in Files
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
        </>,
      )}
      {issue &&
        entry(
          { kind: "issue", id: issue.threadId, title: issue.title },
          ListTodo,
          issue.identifier,
        )}
      {pull &&
        entry(
          { kind: "pull-request", id: pull.threadId },
          GitPullRequest,
          "number" in pull ? `PR ${label}` : label,
        )}
    </nav>
  );
}
