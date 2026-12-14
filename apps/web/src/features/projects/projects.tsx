import { projectCommands as c } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import { SidebarItemsError } from "@work-system/ui/shell/sidebar-menu";
import { useEffect } from "react";
import type { SidebarProps } from "../../feature";
import { BranchBadge } from "./branch-badge";
import { useData } from "./data";
import { projectSettingsTitle } from "./management";
export function ProjectsSidebar(p: SidebarProps) {
  const q = useData(p, c.list, {});
  useEffect(() => {
    if (q.error) console.error("Couldn't load projects", q.error);
  }, [q.error]);
  return (
    <div className="grid gap-1">
      <Button variant="ghost" onClick={() => p.navigate({ kind: "projects" })}>
        Browse projects
      </Button>
      {q.error && (
        <SidebarItemsError
          message="Couldn't load projects."
          onRetry={() => void q.refetch()}
        />
      )}
      {!q.error &&
        q.data?.projects.map((project) => (
          <div key={project.id}>
            <Button
              variant="ghost"
              onClick={() =>
                p.navigate({
                  kind: "project",
                  id: project.id,
                  title: projectSettingsTitle(project.name),
                })
              }
            >
              {project.name}
            </Button>
            <BranchBadge projectId={project.id} session={p.session} />
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                p.navigate({
                  kind: "project-issues",
                  id: project.id,
                  title: `${project.name} | Issues`,
                })
              }
            >
              Issues
            </Button>
          </div>
        ))}
    </div>
  );
}
export { Browse, ProjectDetail } from "./management";
