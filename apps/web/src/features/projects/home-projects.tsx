import { projectCommands } from "@work-system/protocol/projects";
import type { HomeProjectProviderProps } from "../../home-menu";
import { useData } from "./data";
import { withGitHubConnection } from "./github-gate";
import { useHomeProjectActions } from "./home-actions";

function Projects({ children, ...sidebar }: HomeProjectProviderProps) {
  const list = useData(sidebar, projectCommands.list, {});
  const projects = list.data?.projects ?? [];
  const actions = useHomeProjectActions(sidebar, projects);
  return (
    <>
      {children({
        projects: projects.map(({ id, name }) => ({
          id,
          name,
          channels: [],
          folders: [],
          ...actions.details(id),
        })),
        projectsStatus: list.isError
          ? "error"
          : list.isPending
            ? "loading"
            : "ready",
        onRetryProjects: () => void list.refetch(),
        onNewProject: () => sidebar.navigate({ kind: "project-create" }),
        onBrowseProjects: () => sidebar.navigate({ kind: "projects" }),
        projectActions: actions.projectActions,
        projectMenuItems: actions.projectMenuItems,
      })}
      {actions.dialogs}
    </>
  );
}

export const HomeProjects = withGitHubConnection(Projects);
