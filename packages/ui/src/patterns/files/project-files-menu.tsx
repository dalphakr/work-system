import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";

import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import {
  EllipsisVerticalIcon,
  FilePlusIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  LockIcon,
  type LucideIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  TriangleAlertIcon,
} from "lucide-react";
import {
  FileIssueSelector,
  type FileIssueSelectorProps,
} from "./file-issue-selector";
import { FileTree, type FileTreeProps } from "./file-tree";
import { RuntimeDisconnected } from "./file-tree-menu";
import type { FilesClient, FileTreeAction, LocalChange } from "./files-types";
import { type ProjectFilesProject, ProjectSwitcher } from "./project-switcher";

/**
 * ready: the tree. loading: skeleton rows. error: the tree could not be read.
 * folder-missing: the linked local folder is gone (03 LF-06).
 */
export type ProjectFilesState =
  | "ready"
  | "loading"
  | "error"
  | "folder-missing";

/** FileTree props such as `renderFileIcon` are forwarded to the ready tree. */
export type ProjectFilesMenuProps = Omit<
  FileTreeProps,
  "paths" | "changes" | "filter" | "source" | "client" | "className"
> &
  Omit<FileIssueSelectorProps, "branch" | "client"> & {
    /** Projects the member takes part in. A successful empty result shows No projects yet. */
    projects: readonly ProjectFilesProject[];
    /** The project to show (06 FS-13). */
    projectId: string;
    client: FilesClient;
    onOpenSettings?: () => void;
    onOpenRepository?: () => void;
    state: ProjectFilesState;
    /** Paths of the tree. See FileTree. */
    paths: readonly string[];
    changes?: readonly LocalChange[];
    /** GitHub sent only part of the tree of a remote source. */
    truncated?: boolean;
    /** Description of the error state, such as the GitHub error of 03 GH-09. */
    errorDescription?: string;
    filter: string;
    onFilterChange?: (filter: string) => void;
    onSwitcherOpenChange?: (open: boolean) => void;
    onSelectProject?: (projectId: string) => void;
    onBrowseProjects?: () => void;
    onCreateProject?: () => void;
    /** Connect local folder… or Change folder…, and the folder-missing state (03 LF-04). */
    onLinkFolder?: () => void;
    onRetry?: () => void;
    retrying?: boolean;
  };

const skeletonWidths = [
  "w-24",
  "w-32",
  "w-20",
  "w-36",
  "w-28",
  "w-16",
  "w-32",
  "w-24",
];

/** The Project Files menu in the sidebar Menu List (06 Project Files 사이드바 메뉴). */
export function ProjectFilesMenu({
  projects,
  projectId,
  client,
  currentIssue,
  currentIssueTitle,
  defaultBranch,
  writable,
  issues,
  issuesState,
  switching,
  onIssuesOpenChange,
  onIssuesRetry,
  onOpenIssues,
  onSelectIssue,
  onSelectDefaultBranch,
  onOpenSettings,
  onOpenRepository,
  state,
  paths,
  changes,
  truncated = false,
  errorDescription,
  filter,
  onFilterChange,
  onSelectProject,
  onSwitcherOpenChange,
  onBrowseProjects,
  onCreateProject,
  onLinkFolder,
  onRetry,
  retrying,
  onAction,
  ...treeProps
}: ProjectFilesMenuProps) {
  const project = projects.find((candidate) => candidate.id === projectId);
  const feedback =
    state === "loading" ? (
      <div
        data-slot="file-tree-skeleton"
        aria-busy="true"
        className="flex flex-col px-1"
      >
        {skeletonWidths.map((width, index) => (
          // Fixed placeholder rows that never reorder.
          <div
            key={index}
            className={cn(
              "flex items-center gap-2 px-2",
              treeProps.tablet ? "h-11" : "h-8",
            )}
          >
            <Skeleton className="size-4" />
            <Skeleton className={`h-4 ${width}`} />
          </div>
        ))}
      </div>
    ) : state === "error" ? (
      <div className="px-2">
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Couldn't load files.</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            {errorDescription}
            <RetryButton
              className="text-foreground"
              size="xs"
              pending={retrying}
              onClick={onRetry}
            />
          </AlertDescription>
        </Alert>
      </div>
    ) : null;
  if (project === undefined) {
    return (
      <nav
        aria-label="Project files"
        data-slot="project-files-menu"
        className="flex flex-1 flex-col"
      >
        {feedback ?? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No projects yet</EmptyTitle>
              <EmptyDescription>
                Create or join a project to browse its files.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button size="sm" onClick={onCreateProject}>
                <PlusIcon data-icon="inline-start" />
                New project
              </Button>
              <Button size="sm" variant="outline" onClick={onBrowseProjects}>
                <SearchIcon data-icon="inline-start" />
                Browse projects
              </Button>
            </EmptyContent>
          </Empty>
        )}
      </nav>
    );
  }

  const remote = project.source === "remote";
  const issue = remote ? undefined : currentIssue;
  const empty = state === "ready" && paths.length === 0;
  const runRootAction = (action: FileTreeAction) =>
    onAction?.(action, { kind: "root" });

  return (
    <nav
      aria-label="Project files"
      data-slot="project-files-menu"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 items-start gap-1 px-2 pb-1">
        <ProjectSwitcher
          onOpenChange={onSwitcherOpenChange}
          projects={projects}
          selectedId={project.id}
          client={client}
          onSelectProject={onSelectProject}
          onBrowseProjects={onBrowseProjects}
          onLinkFolder={onLinkFolder}
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Project settings"
                onClick={onOpenSettings}
              />
            }
          >
            <SettingsIcon />
          </TooltipTrigger>
          <TooltipContent>Project settings</TooltipContent>
        </Tooltip>
      </div>
      <div
        data-slot="project-files-source"
        className={cn(
          "mx-1 flex h-8 shrink-0 items-center pr-2",
          !issue && "gap-2 pl-1.5",
        )}
      >
        <span
          className={cn("flex min-w-0 flex-1 items-center", !issue && "gap-2")}
        >
          <FileIssueSelector
            client={client}
            branch={project.branch}
            currentIssue={issue}
            currentIssueTitle={currentIssueTitle}
            defaultBranch={defaultBranch}
            writable={writable}
            issues={issues}
            issuesState={issuesState}
            switching={switching}
            onIssuesOpenChange={onIssuesOpenChange}
            onIssuesRetry={onIssuesRetry}
            onOpenIssues={onOpenIssues}
            onSelectIssue={onSelectIssue}
            onSelectDefaultBranch={onSelectDefaultBranch}
          />
          {(remote || (issue && !writable)) && (
            <Tooltip>
              <TooltipTrigger aria-label="Read only" className="shrink-0">
                <LockIcon className="size-4 text-muted-foreground" />
              </TooltipTrigger>
              <TooltipContent>Read only</TooltipContent>
            </Tooltip>
          )}
        </span>
        <span className="-mr-1.5 flex shrink-0 items-center">
          <SourceButton
            label="New file"
            icon={FilePlusIcon}
            runtimeDisconnected={client === "runtime-disconnected"}
            onClick={() => runRootAction("new-file")}
          />
          {treeProps.tablet ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="Folder actions"
                render={
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-11 text-muted-foreground"
                  />
                }
              >
                <EllipsisVerticalIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start" className="w-64">
                {onOpenRepository && (
                  <DropdownMenuItem onClick={onOpenRepository}>
                    <GitBranchIcon />
                    Git · Changes and commits
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  disabled={client === "runtime-disconnected"}
                  onClick={() => runRootAction("new-folder")}
                >
                  <FolderPlusIcon />
                  New folder…
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => runRootAction("refresh")}>
                  <RefreshCwIcon />
                  Refresh
                </DropdownMenuItem>
                {onLinkFolder && (
                  <DropdownMenuItem onClick={onLinkFolder}>
                    <FolderOpenIcon />
                    {remote ? "Link local folder…" : "Change folder…"}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <>
              <SourceButton
                label="New folder"
                icon={FolderPlusIcon}
                runtimeDisconnected={client === "runtime-disconnected"}
                onClick={() => runRootAction("new-folder")}
              />
              <SourceButton
                label="Refresh"
                icon={RefreshCwIcon}
                runtimeDisconnected={false}
                onClick={() => runRootAction("refresh")}
              />
            </>
          )}
        </span>
      </div>
      <div className="shrink-0 px-2 pt-1 pb-2">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Filter files"
            placeholder="Filter files"
            value={filter}
            disabled={state !== "ready" || empty}
            onChange={(event) => onFilterChange?.(event.target.value)}
          />
        </InputGroup>
      </div>
      {feedback}
      {state === "folder-missing" && (
        <div className="px-2">
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>Folder not found</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              <Button
                variant="outline"
                className="text-foreground"
                size="xs"
                onClick={onLinkFolder}
              >
                Link local folder
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      )}
      {empty && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>This repository is empty</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            {client === "runtime-disconnected" ? (
              <RuntimeDisconnected>
                <Button size="sm" disabled>
                  <FilePlusIcon data-icon="inline-start" />
                  New file
                </Button>
              </RuntimeDisconnected>
            ) : (
              <Button size="sm" onClick={() => runRootAction("new-file")}>
                <FilePlusIcon data-icon="inline-start" />
                New file
              </Button>
            )}
          </EmptyContent>
        </Empty>
      )}
      {state === "ready" && !empty && (
        <FileTree
          {...treeProps}
          paths={paths}
          changes={remote ? undefined : changes}
          filter={filter}
          source={project.source}
          client={client}
          onAction={onAction}
        />
      )}
      {state === "ready" && truncated && (
        <p className="shrink-0 px-3 py-2 text-xs text-muted-foreground">
          Some files aren't shown. Connect a local folder to see all files.
        </p>
      )}
    </nav>
  );
}

function SourceButton({
  label,
  icon: Icon,
  runtimeDisconnected,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  runtimeDisconnected: boolean;
  onClick: () => void;
}) {
  if (runtimeDisconnected) {
    return (
      <RuntimeDisconnected>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          aria-label={label}
          disabled
        >
          <Icon />
        </Button>
      </RuntimeDisconnected>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={label}
            onClick={onClick}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
