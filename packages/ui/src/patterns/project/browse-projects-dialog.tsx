import {
  Alert,
  AlertAction,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { FieldError } from "@work-system/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import type { createToastManager } from "@work-system/ui/components/ui/toast";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import {
  EllipsisVerticalIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UserRoundIcon,
} from "lucide-react";
import { useEffect, useRef } from "react";
import type { ProjectVisibility } from "./new-project-dialog";

export type ProjectRole = "owner" | "admin" | "member";

export type BrowseProject = {
  id: string;
  name: string;
  identifier: string;
  /** `{owner}/{repo}` */
  repository: string;
  memberCount: number;
  visibility: ProjectVisibility;
  /** The viewer's role, or null when the viewer hasn't joined. */
  role: ProjectRole | null;
};

export type BrowseProjectsSection = "active" | "archived";

/** One transient notice per open directory, even when several projects are joining. */
export function projectJoinWarning(
  description?: string,
): Parameters<ReturnType<typeof createToastManager>["add"]>[0] {
  return {
    id: "directory-join",
    type: "warning",
    title: (
      <span data-directory-join-warning="">Couldn't join this project.</span>
    ),
    description,
  };
}

/** Directory visibility alone never grants a destination, even in settings. */
export function canOpenBrowseProject(
  project: BrowseProject,
  archived: boolean,
) {
  return (
    project.role !== null || (!archived && project.visibility === "public")
  );
}

export type BrowseProjectsDialogProps = {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  section: BrowseProjectsSection;
  onSectionChange?: (section: BrowseProjectsSection) => void;
  status: "ready" | "loading" | "error";
  actionError?: string;
  /** Projects of the section that match the search. */
  projects: BrowseProject[];
  query: string;
  onQueryChange?: (query: string) => void;
  /** Closes the Dialog and opens the project's default channel. */
  onOpenProject?: (projectId: string) => void;
  /** Joins through PJ-08 and keeps the Dialog open. The row turns to `Joined`. */
  onJoin?: (projectId: string) => void;
  isJoining?: (projectId: string) => boolean;
  onUnarchive?: (projectId: string) => void;
  isUnarchiving?: (projectId: string) => boolean;
  /** Opens the Delete Alert Dialog. */
  onDelete?: (projectId: string) => void;
  onNewProject?: () => void;
  onRetry?: () => void;
  retrying?: boolean;
};

const SECTIONS: ReadonlyArray<{ value: BrowseProjectsSection; label: string }> =
  [
    { value: "active", label: "Active" },
    { value: "archived", label: "Archived" },
  ];

const skeletonRows = ["first", "second", "third"];

/** Browse projects. Same composition as Browse channels of 01. */
export function BrowseProjectsDialog({
  open,
  onOpenChange,
  section,
  onSectionChange,
  status,
  actionError,
  projects,
  query,
  onQueryChange,
  onOpenProject,
  onJoin,
  isJoining,
  onUnarchive,
  isUnarchiving,
  onDelete,
  onNewProject,
  onRetry,
  retrying,
}: BrowseProjectsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="browse-projects-dialog"
        // token-check-ignore-next-line: Match the dialog's horizontal viewport inset on short screens.
        className="max-h-[calc(100dvh-2rem)] sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>Browse projects</DialogTitle>
        </DialogHeader>
        <DialogBody className="min-h-0">
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search projects"
              placeholder="Search projects"
              value={query}
              onChange={(event) => onQueryChange?.(event.target.value)}
            />
          </InputGroup>
          <Tabs
            value={section}
            onValueChange={(next) => {
              const selected = SECTIONS.find((item) => item.value === next);
              if (selected) {
                onSectionChange?.(selected.value);
              }
            }}
          >
            <TabsList variant="line">
              {SECTIONS.map((item) => (
                <TabsTrigger key={item.value} value={item.value}>
                  {item.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div
            data-slot="browse-projects-list"
            className="@container flex h-96 min-h-0 flex-col overflow-y-auto"
          >
            {status === "loading" &&
              skeletonRows.map((row) => (
                <div key={row} className="flex flex-col gap-1.5 px-3 py-2.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-56" />
                </div>
              ))}
            {status === "error" && (
              <Alert>
                <TriangleAlertIcon />
                <AlertTitle>Couldn't load projects.</AlertTitle>
                <AlertAction>
                  <RetryButton size="xs" pending={retrying} onClick={onRetry} />
                </AlertAction>
              </Alert>
            )}
            {status === "ready" && projects.length === 0 && (
              <NoProjects
                section={section}
                query={query}
                onNewProject={onNewProject}
              />
            )}
            {status === "ready" &&
              projects.map((project) => (
                <BrowseProjectRow
                  key={project.id}
                  project={project}
                  archived={section === "archived"}
                  onOpen={onOpenProject}
                  onJoin={onJoin}
                  joining={isJoining?.(project.id)}
                  onUnarchive={onUnarchive}
                  unarchiving={isUnarchiving?.(project.id)}
                  onDelete={onDelete}
                />
              ))}
          </div>
          {actionError && <FieldError>{actionError}</FieldError>}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onNewProject}>
            <PlusIcon />
            New project
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NoProjects({
  section,
  query,
  onNewProject,
}: {
  section: BrowseProjectsSection;
  query: string;
  onNewProject?: () => void;
}) {
  if (query !== "" || section === "archived") {
    return (
      <Empty>
        <EmptyTitle>
          {query ? `No projects match "${query}"` : "No archived projects"}
        </EmptyTitle>
      </Empty>
    );
  }
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>No projects yet</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={onNewProject}>
          <PlusIcon data-icon="inline-start" />
          New project
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function BrowseProjectRow({
  project,
  archived,
  onOpen,
  onJoin,
  joining,
  onUnarchive,
  unarchiving,
  onDelete,
}: {
  project: BrowseProject;
  archived: boolean;
  onOpen?: (projectId: string) => void;
  onJoin?: (projectId: string) => void;
  joining?: boolean;
  onUnarchive?: (projectId: string) => void;
  unarchiving?: boolean;
  onDelete?: (projectId: string) => void;
}) {
  const canOpen = canOpenBrowseProject(project, archived);
  const name = useRef<HTMLButtonElement>(null);
  const join = useRef<HTMLButtonElement>(null);
  const requested = useRef(false);
  useEffect(() => {
    if (!requested.current || (joining && !project.role)) return;
    const frame = requestAnimationFrame(() => {
      requested.current = false;
      const target = project.role ? name.current : join.current;
      const doc = target?.ownerDocument;
      // Leave focus alone if the user moved to search or another project.
      if (
        doc &&
        (doc.activeElement === doc.body || doc.activeElement === join.current)
      )
        target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [joining, project.role]);
  return (
    <Item
      data-slot="browse-project"
      size="sm"
      className={cn(
        "relative min-w-0 shrink-0 flex-col items-stretch gap-1",
        canOpen &&
          "hover:bg-muted has-[button[data-slot=browse-project-open]:focus-visible]:ring-3 has-[button[data-slot=browse-project-open]:focus-visible]:ring-ring",
      )}
    >
      <div className="flex w-full min-w-0 items-center gap-2.5 @max-sm:flex-col @max-sm:items-start @max-sm:gap-1">
        <ItemContent className="w-full min-w-0">
          <ItemTitle className="flex w-full min-w-0 items-center gap-2">
            {canOpen ? (
              <button
                ref={name}
                type="button"
                title={project.name}
                data-slot="browse-project-open"
                className="min-w-0 truncate outline-none after:absolute after:inset-0"
                onClick={() => onOpen?.(project.id)}
              >
                {project.name}
              </button>
            ) : (
              <span className="min-w-0 truncate" title={project.name}>
                {project.name}
              </span>
            )}
            <span className="shrink-0 font-normal text-muted-foreground">
              {project.identifier}
            </span>
            {project.visibility === "private" && (
              <LockIcon
                aria-label="Private"
                className="size-4 shrink-0 text-muted-foreground"
              />
            )}
          </ItemTitle>
          <ItemDescription
            title={project.repository}
            className="block truncate"
          >
            {project.repository}
          </ItemDescription>
        </ItemContent>
        <ItemActions className="relative shrink-0 @max-sm:w-full">
          <span className="flex items-center gap-1 text-paragraph-small text-muted-foreground @max-sm:mr-auto">
            <UserRoundIcon aria-hidden className="size-4" />
            {project.memberCount}
            <span className="sr-only">members</span>
          </span>
          {archived ? (
            <ArchivedActions
              project={project}
              onUnarchive={onUnarchive}
              unarchiving={unarchiving}
              onDelete={onDelete}
            />
          ) : project.role === null ? (
            <Button
              ref={join}
              variant="outline"
              size="sm"
              className="min-w-20 disabled:border-input disabled:text-muted-foreground disabled:opacity-100"
              aria-label={`${joining ? "Joining" : "Join"} ${project.name}`}
              aria-busy={joining}
              disabled={joining}
              onClick={() => {
                requested.current = true;
                onJoin?.(project.id);
              }}
            >
              {joining && <Spinner aria-hidden data-icon="inline-start" />}
              {joining ? "Joining project…" : "Join"}
            </Button>
          ) : (
            <span className="w-20 text-center text-paragraph-small text-muted-foreground">
              Joined
            </span>
          )}
        </ItemActions>
      </div>
    </Item>
  );
}

/** Unarchive for project admins and the owner, Delete project for the owner (PJ-11). */
function ArchivedActions({
  project,
  onUnarchive,
  unarchiving,
  onDelete,
}: {
  project: BrowseProject;
  onUnarchive?: (projectId: string) => void;
  unarchiving?: boolean;
  onDelete?: (projectId: string) => void;
}) {
  const canUnarchive = project.role === "owner" || project.role === "admin";
  return (
    <>
      {canUnarchive && (
        <Button
          variant="outline"
          size="sm"
          aria-busy={unarchiving}
          disabled={unarchiving}
          onClick={() => onUnarchive?.(project.id)}
        >
          {unarchiving && <Spinner aria-hidden />}
          {unarchiving ? "Unarchiving…" : "Unarchive"}
        </Button>
      )}
      {project.role === "owner" && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="icon-sm" aria-label="More" />}
          >
            <EllipsisVerticalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto">
            <DropdownMenuItem
              variant="destructive"
              onClick={() => onDelete?.(project.id)}
            >
              <Trash2Icon aria-hidden />
              Delete project
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}
