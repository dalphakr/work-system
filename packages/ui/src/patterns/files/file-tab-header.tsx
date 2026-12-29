import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import {
  ChevronRightIcon,
  EllipsisIcon,
  EllipsisVerticalIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  MessageCircleIcon,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { fileNameOf } from "./file-format";
import { FileIcon } from "./file-icon";
import { FileMenuContent } from "./file-tree-menu";
import type {
  FilesClient,
  FilesSource,
  FileTreeAction,
  FileTreeTarget,
  LocalChange,
  LocalChangeStatus,
} from "./files-types";

const changeBadges: Record<
  LocalChangeStatus,
  { label: string; variant: "green" | "amber" | "destructive" }
> = {
  added: { label: "Added", variant: "green" },
  modified: { label: "Modified", variant: "amber" },
  deleted: { label: "Deleted", variant: "destructive" },
  renamed: { label: "Renamed", variant: "green" },
};

export type FileTabHeaderProps = {
  /** wide: main and split tabs. narrow: floating tab. drawer: Drawer tab. */
  layout: TabHeaderLayout;
  /** Use the tablet file title and move the change badge next to the breadcrumb. */
  tablet?: boolean;
  projectName: string;
  /** Path from the project root, such as `docs/spec.md`. */
  path: string;
  source: FilesSource;
  client: FilesClient;
  /** Local: the checked-out branch. Remote: the default branch. */
  branch: string;
  /** Full SHA of a pinned revision, including when a local folder is connected (FS-03). */
  commitSha?: string;
  /** A local folder without a current issue shows the branch beside the file name (06 FB-01, P-046). */
  hasCurrentIssue: boolean;
  /** Local change of the file (06 FL-01). */
  change?: LocalChange;
  /** Top-level threads in the file's comments. */
  commentCount: number | null;
  /** The project ("") or a folder in the path. It shows that folder in the Project Files tree. */
  onOpenFolder?: (folderPath: string) => void;
  /** Comments (`open-comments`) and the items of the more menu. */
  onAction?: (action: FileTreeAction, target: FileTreeTarget) => void;
  /** The icon of a custom file's type (07 PE-03). Built-in views use the FV-07 icon. */
  icon?: ReactNode;
  /** Items above the file items of the more menu, such as the plugin's Open with and Reload. */
  menuItems?: ReactNode;
  /** Native file actions contributed by the active view. No guest markup. */
  toolbar?: ReactNode;
  /** Host-rendered document navigation between the breadcrumb and tools. */
  center?: ReactNode;
  /** The grouped command layout is opt-in and follows the file frame width. */
  commandLayout?: "regular" | "compact";
  documentItems?: ReactNode;
  /**
   * A compare tab (07 CF-21): the versions of both sides beside the file name,
   * and the action that opens the file by itself. Each side shows its own Read
   * only in the tab body, so the header has none.
   */
  compare?: FileCompareHeader;
};

export type FileCompareHeader = {
  /** Full SHA of Before: the PR's merge base, or the last commit of the current branch. */
  base: string;
  /** Full SHA of After, or `working` for the working copy. */
  head: string;
  /** `Open file` from a local change, `Open in {display name}` from a PR. */
  open: { label: string; onSelect: () => void };
};

function versionLabel(revision: string) {
  return revision === "working" ? "Working copy" : revision.slice(0, 7);
}

/**
 * The tab header of a file tab (06 파일 탭): project, folders, and the file,
 * then Read only, the local change, Comments, and the more menu.
 */
export function FileTabHeader(props: FileTabHeaderProps) {
  return (
    <FileHeaderContent
      {...props}
      moreAction={<FileTabMoreAction {...props} />}
    />
  );
}

/** Supplies the two header slots of FloatingTabDialog and DrawerTab (02 S-43, S-53). */
export function fileTabWindowHeader(
  props: FileTabHeaderProps & { layout: "narrow" | "drawer" },
) {
  return {
    header: <FileHeaderContent {...props} />,
    moreAction: <FileTabMoreAction {...props} />,
  };
}

function FileTabMoreAction({
  layout,
  path,
  source,
  client,
  change,
  commitSha,
  onAction,
  menuItems,
  documentItems,
  toolbar,
  compare,
}: FileTabHeaderProps) {
  const snapshot = Boolean(commitSha) || compare !== undefined;
  const fileSource = snapshot ? "remote" : source;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={layout !== "wide" ? "icon-sm" : toolbar ? "icon" : "icon-lg"}
            aria-label="More"
          />
        }
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <FileMenuContent
        target={{ kind: "file", path }}
        source={fileSource}
        client={client}
        change={fileSource === "local" ? change?.status : undefined}
        readOnlySnapshot={snapshot}
        openInDrawer={layout !== "drawer"}
        onAction={onAction}
        extraItems={menuItems}
        documentItems={documentItems}
      />
    </DropdownMenu>
  );
}

function FileHeaderContent({
  layout,
  tablet,
  projectName,
  path,
  source,
  branch,
  commitSha,
  hasCurrentIssue,
  change,
  commentCount,
  onOpenFolder,
  onAction,
  icon,
  compare,
  moreAction,
  toolbar,
  center,
  commandLayout,
}: FileTabHeaderProps & { moreAction?: ReactNode }) {
  const target: FileTreeTarget = { kind: "file", path };
  const segments = path.split("/").slice(0, -1);
  const folders = segments.map((name, index) => ({
    name,
    path: segments.slice(0, index + 1).join("/"),
  }));
  const pinned = Boolean(commitSha) || compare !== undefined;
  const fileSource = pinned ? "remote" : source;
  const localChange = fileSource === "local" ? change : undefined;
  const showBranch = fileSource === "local" && !hasCurrentIssue;

  // The wide header drops the folders into a … menu when the whole path does not fit.
  const navRef = useRef<HTMLElement>(null);
  const fullWidth = useRef(0);
  const [tooNarrow, setTooNarrow] = useState(false);
  const collapsed = layout !== "wide" || tooNarrow;

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (nav === null || layout !== "wide") return;
    setTooNarrow(false);
    let narrow = false;
    const measure = () => {
      if (!narrow && nav.scrollWidth > nav.clientWidth) {
        fullWidth.current = nav.scrollWidth;
        narrow = true;
        setTooNarrow(true);
      } else if (narrow && nav.clientWidth >= fullWidth.current) {
        narrow = false;
        setTooNarrow(false);
      }
    };
    if (commandLayout) measure();
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [layout, path, commandLayout, branch, projectName]);

  const small = layout === "narrow";
  const compactActions = layout !== "wide";
  const titleOnly = tablet && small && !compare;
  const inlineChange = tablet && !compactActions && !compare;
  // A pinned revision keeps its hash and badge. Reserve room for the current
  // filename before the project takes the spare space in compact frames.
  const compactRevision = collapsed && pinned;
  const collapsedItem = compactRevision
    ? "min-w-8 max-w-max flex-1"
    : collapsed && "min-w-0 max-w-max flex-1";
  const separator = (
    <ChevronRightIcon
      className={cn(
        "shrink-0 text-muted-foreground",
        small || compactRevision || commandLayout === "compact"
          ? "size-3"
          : "size-4",
      )}
    />
  );

  function pathItem(label: string, folderPath: string) {
    if (small) {
      return (
        <button
          type="button"
          title={label}
          className={cn(
            "flex h-5.5 items-center pr-1 text-xs font-medium text-muted-foreground outline-hidden hover:text-foreground focus-visible:text-foreground",
            collapsedItem,
          )}
          onClick={() => onOpenFolder?.(folderPath)}
        >
          <span className="truncate">{label}</span>
        </button>
      );
    }
    // The same look as the disabled path buttons of TabHeader, but they open the folder.
    return (
      <Button
        variant="ghost"
        size="lg"
        title={label}
        className={cn(
          "opacity-50 hover:opacity-100 focus-visible:opacity-100",
          compactActions && "px-1",
          commandLayout &&
            "border-0 px-2 font-normal text-muted-foreground opacity-100 hover:text-foreground",
          commandLayout === "compact" && "h-6 px-1 text-xs",
          collapsedItem,
        )}
        onClick={() => onOpenFolder?.(folderPath)}
      >
        <span className="truncate">{label}</span>
      </Button>
    );
  }

  const folderMenu = folders.length > 0 && (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            small ? (
              <button
                type="button"
                aria-label="Folders"
                className="flex h-5.5 shrink-0 items-center px-0.5 text-muted-foreground outline-hidden hover:text-foreground"
              />
            ) : (
              <Button
                variant="ghost"
                size={compactActions ? "icon-xs" : "icon-lg"}
                aria-label="Folders"
                className="opacity-50 hover:opacity-100"
              />
            )
          }
        >
          <EllipsisIcon className={small ? "size-3" : undefined} />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-56">
          {folders.map((folder) => (
            <DropdownMenuItem
              key={folder.path}
              onClick={() => onOpenFolder?.(folder.path)}
            >
              {folder.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {separator}
    </>
  );

  const breadcrumb = (
    <>
      {!titleOnly && (
        <>
          {pathItem(projectName, "")}
          {separator}
          {collapsed
            ? folderMenu
            : folders.map((folder) => (
                <Fragment key={folder.path}>
                  {pathItem(folder.name, folder.path)}
                  {separator}
                </Fragment>
              ))}
        </>
      )}
      <Button
        variant="ghost"
        size={small ? "xs" : "lg"}
        aria-current="page"
        title={fileNameOf(path)}
        className={cn(
          "min-w-0",
          compactRevision ? "max-w-max flex-auto shrink" : collapsedItem,
          compactActions && "gap-1 px-0.5",
          commandLayout && "h-8 shrink border-0 px-2",
          commandLayout === "compact" && "gap-1 px-1",
        )}
      >
        {icon ?? (
          <FileIcon path={path} className={small ? "size-3" : undefined} />
        )}
        <span className="truncate">{fileNameOf(path)}</span>
      </Button>
    </>
  );

  return (
    <header
      data-slot="tab-header"
      data-layout={layout}
      className={cn(
        "flex w-full shrink-0 items-center justify-between",
        small ? "p-4" : toolbar && layout === "wide" ? "h-12 px-2" : "p-2",
        layout === "wide" && "border-b border-border",
      )}
    >
      <nav
        ref={navRef}
        aria-label="Breadcrumb"
        className={cn(
          "flex min-w-0 flex-1 items-center",
          commandLayout && "overflow-clip",
          // Keep both sides of the comparison together when the path needs its own line.
          compare && collapsed && "flex-wrap gap-y-0.5",
        )}
      >
        {compare && collapsed ? (
          <div className="flex min-w-0 max-w-full items-center">
            {breadcrumb}
          </div>
        ) : (
          breadcrumb
        )}
        {inlineChange && localChange && <ChangeBadge change={localChange} />}
        {showBranch && !titleOnly && (
          <span
            className={cn(
              "flex items-center gap-1 text-muted-foreground",
              collapsed ? "min-w-0 max-w-max flex-1" : "shrink-0",
              small ? "text-xs" : "pl-1 text-sm",
              commandLayout && "pr-2",
              commandLayout === "compact" && "pr-1 text-xs",
            )}
          >
            <GitBranchIcon
              className={cn(
                "shrink-0",
                small || commandLayout === "compact" ? "size-3" : "size-4",
              )}
            />
            <span className="truncate" title={branch}>
              {branch}
            </span>
          </span>
        )}
        {commitSha && (
          <span className="flex shrink-0 items-center gap-1 px-1 font-mono text-xs text-muted-foreground">
            {!compactActions && (
              <GitCommitHorizontalIcon aria-hidden className="size-3" />
            )}
            {commitSha.slice(0, 7)}
          </span>
        )}
        {compare && (
          <span
            title={`${versionLabel(compare.base)} → ${versionLabel(compare.head)}`}
            className="flex shrink-0 items-center gap-1 px-1 font-mono text-xs whitespace-nowrap text-muted-foreground"
          >
            {!compactActions && (
              <GitCommitHorizontalIcon aria-hidden className="size-3" />
            )}
            <span>
              {versionLabel(compare.base)} →{" "}
              <span className={cn(compare.head === "working" && "font-sans")}>
                {versionLabel(compare.head)}
              </span>
            </span>
          </span>
        )}
      </nav>
      {center}
      {toolbar}
      <div
        data-slot="file-header-actions"
        className={cn(
          "flex shrink-0 items-center",
          compactActions ? "gap-0.5" : commandLayout ? "gap-1" : "gap-1 px-1",
        )}
      >
        {fileSource === "remote" && compare === undefined && (
          <Tooltip>
            <TooltipTrigger render={<Badge variant="secondary" tabIndex={0} />}>
              Read only
            </TooltipTrigger>
            <TooltipContent>
              {commitSha
                ? `Viewing commit ${commitSha}`
                : `You're viewing ${branch} from GitHub.`}
            </TooltipContent>
          </Tooltip>
        )}
        {!inlineChange && localChange && <ChangeBadge change={localChange} />}
        {compare && (
          <Button
            variant="outline"
            size={compactActions ? "xs" : "sm"}
            onClick={compare.open.onSelect}
          >
            {compare.open.label}
          </Button>
        )}
        {!titleOnly && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size={compactActions ? "xs" : toolbar ? "default" : "lg"}
                  className={
                    commandLayout
                      ? "border-0 pl-2 font-normal tabular-nums"
                      : undefined
                  }
                  aria-label={commentCount === null ? "Comments" : undefined}
                  onClick={() => onAction?.("open-comments", target)}
                />
              }
            >
              <MessageCircleIcon />
              <span className="sr-only">Comments</span>
              {commentCount}
            </TooltipTrigger>
            <TooltipContent>
              Open comments
              <Kbd>⇧⌘M</Kbd>
            </TooltipContent>
          </Tooltip>
        )}
        {moreAction}
      </div>
    </header>
  );
}

function ChangeBadge({ change }: { change: LocalChange }) {
  const { label, variant } = changeBadges[change.status];
  if (change.status !== "renamed" || change.originalPath === undefined) {
    return <Badge variant={variant}>{label}</Badge>;
  }
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant={variant} />}>
        {label}
      </TooltipTrigger>
      <TooltipContent>{change.originalPath}</TooltipContent>
    </Tooltip>
  );
}
