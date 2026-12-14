import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { ChevronDownIcon } from "lucide-react";
import { RuntimeDisconnected } from "./file-tree-menu";
import type { FilesClient, FilesSource } from "./files-types";

/** A project the member takes part in, as the Project Files app reads it. */
export type ProjectFilesProject = {
  id: string;
  name: string;
  /** Issue ID prefix, such as `PRA`. */
  key: string;
  /** Local when this device has the project's local folder (06 FS-03). */
  source: FilesSource;
  /** Local: the checked-out branch. Remote: the default branch. */
  branch: string;
};

export type ProjectSwitcherProps = {
  projects: readonly ProjectFilesProject[];
  selectedId: string;
  client: FilesClient;
  onSelectProject?: (projectId: string) => void;
  onBrowseProjects?: () => void;
  /** Connect local folder… or Change folder… for the selected project (03 LF-04). */
  onLinkFolder?: () => void;
  onOpenChange?: (open: boolean) => void;
  /** For stories. */
  defaultOpen?: boolean;
};

const nameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/**
 * The project switch button of the Project Files menu and its Dropdown Menu
 * (06 프로젝트 전환 메뉴). Laid out like the workspace switch button.
 */
export function ProjectSwitcher({
  projects,
  selectedId,
  client,
  onSelectProject,
  onBrowseProjects,
  onLinkFolder,
  defaultOpen,
  onOpenChange,
}: ProjectSwitcherProps) {
  const selected = projects.find((project) => project.id === selectedId);
  const sorted = [...projects].sort((left, right) =>
    nameCollator.compare(left.name, right.name),
  );
  const linkLabel =
    selected?.source === "local" ? "Change folder…" : "Connect local folder…";

  return (
    <DropdownMenu defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="lg"
            className="w-full min-w-0 justify-start"
          />
        }
      >
        <span className="truncate" title={selected?.name}>
          {selected?.name}
        </span>
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuRadioGroup
          value={selectedId}
          onValueChange={(projectId: string) => onSelectProject?.(projectId)}
        >
          {sorted.map((project) => (
            <DropdownMenuRadioItem key={project.id} value={project.id}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2">
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={project.name}
                  >
                    {project.name}
                  </span>
                  <span className="text-muted-foreground">{project.key}</span>
                </span>
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={project.branch}
                >
                  {project.source === "local" ? "Local" : "GitHub"} ·{" "}
                  {project.branch}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={onBrowseProjects}>
          Browse projects…
        </DropdownMenuItem>
        {client === "desktop" ? (
          <DropdownMenuItem onClick={onLinkFolder}>
            {linkLabel}
          </DropdownMenuItem>
        ) : (
          <RuntimeDisconnected>
            <DropdownMenuItem disabled>{linkLabel}</DropdownMenuItem>
          </RuntimeDisconnected>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
