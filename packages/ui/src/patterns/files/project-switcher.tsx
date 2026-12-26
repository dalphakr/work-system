import { Button } from "@work-system/ui/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@work-system/ui/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import {
  ChevronDownIcon,
  FolderKanbanIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  SearchIcon,
} from "lucide-react";
import { useState } from "react";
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

/** Project picker in the Project Files sidebar (06 FS-13). */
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
  const [open, setOpen] = useState(!!defaultOpen);
  function changeOpen(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }
  const selected = projects.find((project) => project.id === selectedId);
  const sorted = [...projects].sort((left, right) =>
    nameCollator.compare(left.name, right.name),
  );
  const local = selected?.source === "local";
  const FolderIcon = local ? FolderOpenIcon : FolderPlusIcon;
  const linkLabel = local ? "Change folder…" : "Connect local folder…";
  const folder = (
    <CommandItem
      value={linkLabel}
      disabled={client !== "desktop"}
      onSelect={() => {
        changeOpen(false);
        onLinkFolder?.();
      }}
    >
      <FolderIcon className="text-muted-foreground" />
      {linkLabel}
    </CommandItem>
  );
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={`Project: ${selected?.name}`}
            className="h-auto min-h-7 w-full min-w-0 shrink justify-start py-0.5"
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                changeOpen(true);
              }
            }}
          />
        }
      >
        <FolderKanbanIcon />
        <span
          className="min-w-0 whitespace-normal wrap-anywhere text-left leading-4"
          title={selected?.name}
        >
          {selected?.name}
        </span>
        <ChevronDownIcon className="ml-auto text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Projects" className="w-72 p-0">
        <Command label="Search projects">
          <CommandInput placeholder="Search projects" />
          <CommandList>
            <CommandGroup heading="Projects">
              {sorted.map((project) => (
                <CommandItem
                  key={project.id}
                  value={`${project.name} ${project.key}`}
                  data-checked={project.id === selectedId}
                  onSelect={() => {
                    changeOpen(false);
                    if (project.id !== selectedId)
                      onSelectProject?.(project.id);
                  }}
                >
                  <FolderKanbanIcon className="text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center gap-2">
                      <span
                        className="min-w-0 flex-1 truncate"
                        title={project.name}
                      >
                        {project.name}
                      </span>
                      <span className="text-muted-foreground">
                        {project.key}
                      </span>
                    </span>
                    <span
                      className="truncate text-xs text-muted-foreground"
                      title={project.branch}
                    >
                      {project.source === "local" ? "Local" : "GitHub"} ·{" "}
                      {project.branch}
                    </span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandEmpty>No projects found</CommandEmpty>
            <CommandSeparator alwaysRender />
            <CommandGroup forceMount>
              <CommandItem
                value="Browse projects"
                onSelect={() => {
                  changeOpen(false);
                  onBrowseProjects?.();
                }}
              >
                <SearchIcon className="text-muted-foreground" />
                Browse projects…
              </CommandItem>
              {client === "desktop" ? (
                folder
              ) : (
                <RuntimeDisconnected>{folder}</RuntimeDisconnected>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
