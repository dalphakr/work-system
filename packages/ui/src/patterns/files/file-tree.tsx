import { Menu } from "@base-ui/react/menu";
import {
  type FileTreeDirectoryHandle,
  type FileTreeSortEntry,
  type FileTreeVisibleRow,
  FileTree as TreeModel,
} from "@pierre/trees";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { SIDEBAR_ROW_GAP_PX } from "@work-system/ui/shell/sidebar-menu";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisVerticalIcon,
  FolderIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { FileIcon } from "./file-icon";
import { FileTreeMenuContent } from "./file-tree-menu";
import type {
  CustomFileType,
  FilesClient,
  FilesSource,
  FileTreeAction,
  FileTreeTarget,
  LocalChange,
  LocalChangeStatus,
} from "./files-types";

/** Row height of the tree, the same as a sidebar item. */
const ROW_HEIGHT = 32;
const TABLET_ROW_HEIGHT = 44;

// Same folder: folders first, then names in ascending order. Case is ignored
// and numbers in names compare as numbers, so "2. a.md" comes before "10. b.md" (06 FS-08).
const nameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

function compareEntries(left: FileTreeSortEntry, right: FileTreeSortEntry) {
  const shared = Math.min(left.segments.length, right.segments.length);
  for (let index = 0; index < shared; index += 1) {
    const leftName = left.segments[index] ?? "";
    const rightName = right.segments[index] ?? "";
    if (leftName === rightName) continue;
    const leftIsFolder = index < left.segments.length - 1 || left.isDirectory;
    const rightIsFolder =
      index < right.segments.length - 1 || right.isDirectory;
    if (leftIsFolder !== rightIsFolder) return leftIsFolder ? -1 : 1;
    return nameCollator.compare(leftName, rightName);
  }
  return left.segments.length - right.segments.length;
}

const changeLetters: Record<LocalChangeStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
};

const changeColors: Record<LocalChangeStatus, string> = {
  added: "text-success-foreground",
  modified: "text-badge-amber-foreground",
  deleted: "text-destructive",
  renamed: "text-success-foreground",
};

/** The tree model names a folder "docs/". Callers see "docs". */
function withoutSlash(path: string) {
  return path.endsWith("/") ? path.slice(0, -1) : path;
}

function parentOf(path: string) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

function nameOf(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** "docs/img/diagram.png" gives "docs" and "docs/img". */
function foldersAbove(path: string) {
  const segments = path.split("/").slice(0, -1);
  return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
}

/** The model's handle of a folder, by its path without the trailing slash. */
function folderOf(
  model: TreeModel,
  path: string,
): FileTreeDirectoryHandle | null {
  const item = model.getItem(`${path}/`);
  return item !== null && "expand" in item ? item : null;
}

function targetOf(row: FileTreeVisibleRow): FileTreeTarget {
  return row.kind === "directory"
    ? { kind: "folder", path: withoutSlash(row.path) }
    : { kind: "file", path: row.path };
}

// One empty list, so leaving out `changes` does not make new tree paths on every render.
const noChanges: readonly LocalChange[] = [];

/**
 * Opens the folders one by one. The model's initialExpandedPaths skips some
 * folders when the sort puts names of other scripts, such as Hangul, first.
 */
function expandFolders(model: TreeModel, paths: Iterable<string>) {
  for (const path of paths) folderOf(model, path)?.expand();
}

export type FileTreeProps = {
  /** Reserve a touch target for each row and its persistent action menu. */
  tablet?: boolean;
  /**
   * File paths from the project root, such as `docs/spec.md`. A path ending
   * with "/" is a folder that shows nothing inside: an empty folder (06 FL-12)
   * or a submodule (06 FS-10).
   */
  paths: readonly string[];
  /** Local changes (06 FL-01). Deleted files show even when `paths` leaves them out. */
  changes?: readonly LocalChange[];
  /** Filter text (06 FS-11). Only matching files and their folders stay, all open. */
  filter?: string;
  /** The file of the focused frame (06 FS-14). Its folders open and the tree scrolls to it. */
  activePath?: string;
  /** Open folders, such as `docs` (06 FS-12). Keep them per project on the device. */
  expandedPaths: readonly string[];
  onExpandedPathsChange?: (paths: string[]) => void;
  /** The file or folder whose name is being edited in its row (06 FL-13). */
  renamingPath?: string;
  renamePending?: boolean;
  /** The host's reason the last rename failed, shown under the row that keeps the name (06 FL-16). */
  renameError?: string;
  source: FilesSource;
  client: FilesClient;
  /** Click or Enter. "background" is ⌘ click or ⌘Enter: a new main tab that leaves focus where it is. */
  onOpenFile?: (path: string, target: "default" | "background") => void;
  /** Double-click. It keeps the preview tab open (02 S-06, P-038). */
  onKeepFile?: (path: string) => void;
  /** Enter in the rename field. `newPath` is in the same folder. */
  onRename?: (path: string, newPath: string) => void;
  onRenameCancel?: () => void;
  /** A file or folder dropped on a folder (06 FL-14). The root folder is "". */
  onMove?: (path: string, folderPath: string) => void;
  /** Right-click menu items, F2 (`rename`), and ⌘⌫ (`delete`). */
  onAction?: (action: FileTreeAction, target: FileTreeTarget) => void;
  /**
   * Default plugin types for the New menu. Also supplies icons by extension
   * when `renderFileIcon` is omitted.
   */
  customFileTypes?: readonly CustomFileType[];
  /**
   * Icon resolved for a project-relative file path (07 CF-03).
   * Return null or undefined to use the regular file icon.
   */
  renderFileIcon?: (path: string) => ReactNode;
  /** Selected template in the folder and empty area menus (07 CF-13). */
  onNewCustomFile?: (extension: string, target: FileTreeTarget) => void;
  /** The Open with item of a file's right-click menu, when it has more than one view (07 CF-05). */
  renderOpenWith?: (path: string) => ReactNode;
  className?: string;
};

/**
 * The file tree of the Project Files menu. The Trees model (@pierre/trees)
 * sorts, merges single-child folders, and filters the paths, and only the rows
 * in view are drawn, in the sidebar item style.
 */
export function FileTree({
  tablet = false,
  paths,
  changes = noChanges,
  filter = "",
  activePath,
  expandedPaths,
  onExpandedPathsChange,
  renamingPath,
  renamePending,
  renameError,
  source,
  client,
  onOpenFile,
  onKeepFile,
  onRename,
  onRenameCancel,
  onMove,
  onAction,
  customFileTypes = [],
  renderFileIcon = (path) =>
    customFileTypes.find((type) => path.endsWith(`.${type.extension}`))?.icon,
  onNewCustomFile,
  renderOpenWith,
  className,
}: FileTreeProps) {
  const treePaths = useMemo(() => {
    const deleted = changes
      .filter((change) => change.status === "deleted")
      .map((change) => change.path);
    return Array.from(new Set([...paths, ...deleted]));
  }, [paths, changes]);

  const [model] = useState(() => {
    const tree = new TreeModel({
      paths: treePaths,
      flattenEmptyDirectories: true,
      initialExpansion: "closed",
      fileTreeSearchMode: "hide-non-matches",
      sort: compareEntries,
    });
    expandFolders(tree, expandedPaths);
    return tree;
  });
  const [, rerender] = useReducer((version: number) => version + 1, 0);
  useEffect(() => model.subscribe(rerender), [model]);

  const appliedPaths = useRef(treePaths);
  const appliedExpanded = useRef(new Set(expandedPaths));
  const query = filter.trim();
  useEffect(() => {
    const previous = appliedPaths.current;
    appliedPaths.current = treePaths;
    if (
      previous !== treePaths &&
      (previous.length !== treePaths.length ||
        previous.some((path, index) => path !== treePaths[index]))
    ) {
      // resetPaths retains the active search and its matches from the old tree.
      model.setSearch(null);
      model.resetPaths(treePaths);
      expandFolders(model, appliedExpanded.current);
    }
    model.setSearch(query || null);
  }, [model, treePaths, query]);

  useEffect(() => {
    const next = new Set(expandedPaths);
    for (const path of next) {
      if (appliedExpanded.current.has(path)) continue;
      folderOf(model, path)?.expand();
    }
    for (const path of appliedExpanded.current) {
      if (next.has(path)) continue;
      folderOf(model, path)?.collapse();
    }
    appliedExpanded.current = next;
  }, [model, expandedPaths]);

  const filtering = query !== "";
  const noMatches = filtering && model.getSearchMatchingPaths().length === 0;

  // Open the folders above the active file once per file (FS-14).
  // Only a new active file opens its folders. Folders closed later stay closed.
  useEffect(() => {
    if (activePath === undefined) return;
    const closed = foldersAbove(activePath).filter(
      (folder) => !appliedExpanded.current.has(folder),
    );
    if (closed.length > 0) {
      onExpandedPathsChange?.([...appliedExpanded.current, ...closed]);
    }
  }, [activePath]);

  const changeByPath = useMemo(
    () => new Map(changes.map((change) => [change.path, change.status])),
    [changes],
  );
  const changedFolders = useMemo(
    () => new Set(changes.flatMap((change) => foldersAbove(change.path))),
    [changes],
  );
  const existingPaths = useMemo(
    () =>
      new Set(
        treePaths.flatMap((path) => [
          withoutSlash(path),
          ...foldersAbove(withoutSlash(path)),
        ]),
      ),
    [treePaths],
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const rowHeight = tablet ? TABLET_ROW_HEIGHT : ROW_HEIGHT;
  // The virtualized triggers share one menu, including Open with and Rename.
  const actionMenu = useMemo(
    () => (tablet ? Menu.createHandle<FileTreeTarget>() : undefined),
    [tablet],
  );
  const count = noMatches ? 0 : model.getVisibleCount();
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    gap: tablet ? 0 : SIDEBAR_ROW_GAP_PX,
    overscan: 10,
  });
  const virtualRows = virtualizer.getVirtualItems();
  const firstIndex = virtualRows[0]?.index ?? 0;
  const lastIndex = virtualRows.at(-1)?.index ?? -1;
  const rows =
    lastIndex >= firstIndex ? model.getVisibleRows(firstIndex, lastIndex) : [];

  // Scroll the active file into view when it changes (FS-14).
  const revealedPath = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (activePath === undefined || revealedPath.current === activePath) {
      return;
    }
    const all = model.getVisibleRows(0, model.getVisibleCount() - 1);
    const index = all.findIndex((row) => row.path === activePath);
    if (index === -1) return;
    revealedPath.current = activePath;
    virtualizer.scrollToIndex(index, { align: "auto" });
  }, [model, virtualizer, activePath, count, expandedPaths]);

  const canChangeFiles = client === "desktop";
  const [menuTarget, setMenuTarget] = useState<FileTreeTarget>({
    kind: "root",
  });
  // Rename puts focus in the row's name field, so the closing menu must not take it back.
  const renameChosen = useRef(false);
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropFolder, setDropFolder] = useState<string | null>(null);

  function setExpanded(path: string, open: boolean) {
    if (filtering) {
      // While filtering, folders open and close only in the filtered view (FS-11).
      const folder = folderOf(model, path);
      if (open) folder?.expand();
      else folder?.collapse();
      return;
    }
    const next = expandedPaths.filter((expanded) => expanded !== path);
    onExpandedPathsChange?.(open ? [...next, path] : next);
  }

  function focusRow(path: string) {
    model.focusPath(path);
    const index = model.getFocusedIndex();
    virtualizer.scrollToIndex(index, { align: "auto" });
    requestAnimationFrame(() => {
      scrollRef.current
        ?.querySelector<HTMLElement>(`[data-index="${index}"]`)
        ?.focus();
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const focusedPath = model.getFocusedPath();
    if (focusedPath === null) return;
    const focused = model
      .getVisibleRows(model.getFocusedIndex(), model.getFocusedIndex())
      .at(0);
    if (focused === undefined) return;
    const target = targetOf(focused);
    const isFolder = focused.kind === "directory";

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (event.key === "ArrowDown") model.focusNextItem();
      else model.focusPreviousItem();
      const next = model.getFocusedPath();
      if (next !== null) focusRow(next);
    } else if (event.key === "ArrowRight" && isFolder) {
      event.preventDefault();
      if (!focused.isExpanded && focused.hasChildren) {
        setExpanded(target.kind === "root" ? "" : target.path, true);
      } else if (focused.isExpanded) {
        model.focusNextItem();
        const next = model.getFocusedPath();
        if (next !== null) focusRow(next);
      }
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (isFolder && focused.isExpanded) {
        setExpanded(withoutSlash(focused.path), false);
      } else {
        model.focusParentItem();
        const next = model.getFocusedPath();
        if (next !== null) focusRow(next);
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (isFolder) {
        setExpanded(withoutSlash(focused.path), !focused.isExpanded);
      } else {
        onOpenFile?.(
          focused.path,
          event.metaKey || event.ctrlKey ? "background" : "default",
        );
      }
    } else if (event.key === "F2" && canChangeFiles) {
      event.preventDefault();
      onAction?.("rename", target);
    } else if (event.key === "Backspace" && event.metaKey && canChangeFiles) {
      event.preventDefault();
      onAction?.("delete", target);
    }
  }

  function handleRowClick(row: FileTreeVisibleRow, event: MouseEvent) {
    model.focusPath(row.path);
    if (row.kind === "directory") {
      setExpanded(withoutSlash(row.path), !row.isExpanded);
      return;
    }
    onOpenFile?.(
      row.path,
      event.metaKey || event.ctrlKey ? "background" : "default",
    );
  }

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>("[data-tree-path]");
    const path = row?.dataset.treePath;
    if (row === null || path === undefined) {
      setMenuTarget({ kind: "root" });
    } else if (row.dataset.treeKind === "folder") {
      setMenuTarget({ kind: "folder", path });
    } else {
      setMenuTarget({ kind: "file", path });
    }
  }

  // FL-14: no dragging while filtering, and never into the item itself or a folder below it.
  const canDrag = canChangeFiles && !filtering && renamingPath === undefined;
  function canDropInto(folder: string) {
    if (dragged === null) return false;
    if (folder === dragged || folder.startsWith(`${dragged}/`)) return false;
    return parentOf(dragged) !== folder;
  }

  function handleDragOver(event: DragEvent, folder: string) {
    if (!canDropInto(folder)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setDropFolder(folder);
  }

  function handleDrop(event: DragEvent, folder: string) {
    if (dragged === null || !canDropInto(folder)) return;
    event.preventDefault();
    event.stopPropagation();
    onMove?.(dragged, folder);
    setDragged(null);
    setDropFolder(null);
  }

  if (noMatches) {
    return (
      <p
        data-slot="file-tree-no-matches"
        className={cn(
          "truncate px-3 py-2 text-sm text-muted-foreground",
          className,
        )}
      >
        No files match "{query}"
      </p>
    );
  }

  const focusedIndex = model.getFocusedIndex();
  function menuFor(target: FileTreeTarget) {
    return (
      <FileTreeMenuContent
        target={target}
        source={source}
        client={client}
        change={
          target.kind === "file" ? changeByPath.get(target.path) : undefined
        }
        customFileTypes={customFileTypes}
        onNewCustomFile={onNewCustomFile}
        openWith={
          target.kind === "file" ? renderOpenWith?.(target.path) : undefined
        }
        finalFocus={() => {
          const restore = !renameChosen.current;
          renameChosen.current = false;
          return restore;
        }}
        onAction={(action, target) => {
          if (target.kind !== "root") model.focusPath(rowIdOf(target));
          renameChosen.current = action === "rename";
          onAction?.(action, target);
        }}
      />
    );
  }
  const tree = (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            ref={scrollRef}
            role="tree"
            aria-label="Files"
            data-slot="file-tree"
            data-drop-target={dropFolder === "" || undefined}
            className={cn(
              "min-h-0 flex-1 overflow-y-auto rounded-md px-1 outline-hidden data-drop-target:ring-1 data-drop-target:ring-ring data-drop-target:ring-inset",
              className,
            )}
            onKeyDown={handleKeyDown}
            onContextMenu={handleContextMenu}
            onDragOver={(event) => handleDragOver(event, "")}
            onDrop={(event) => handleDrop(event, "")}
          />
        }
      >
        <div
          role="none"
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {rows.map((row, offset) => {
            const target = targetOf(row);
            const path = target.kind === "root" ? "" : target.path;
            // A file passes the drop to its folder.
            const dropPath = row.kind === "directory" ? path : parentOf(path);
            const start = virtualRows[offset]?.start ?? 0;
            return (
              <FileTreeRow
                key={row.path}
                row={row}
                actionMenu={actionMenu}
                rowHeight={rowHeight}
                measureElement={virtualizer.measureElement}
                path={path}
                customIcon={
                  row.kind === "file" ? renderFileIcon(row.path) : undefined
                }
                style={{ transform: `translateY(${start}px)` }}
                active={row.path === activePath}
                tabbable={
                  focusedIndex === row.index ||
                  (focusedIndex === -1 && row.index === 0)
                }
                change={changeByPath.get(row.path)}
                hasChangesInside={
                  row.kind === "directory" && changedFolders.has(path)
                }
                dropTarget={dropFolder === path}
                draggable={canDrag}
                renaming={renamingPath === path}
                renamePending={renamePending}
                renameError={renameError}
                isNameTaken={(name) =>
                  existingPaths.has(
                    parentOf(path) === "" ? name : `${parentOf(path)}/${name}`,
                  )
                }
                onClick={(event) => handleRowClick(row, event)}
                onDoubleClick={() => {
                  if (row.kind === "file") onKeepFile?.(row.path);
                }}
                onRename={(name) => {
                  const parent = parentOf(path);
                  onRename?.(path, parent === "" ? name : `${parent}/${name}`);
                }}
                onRenameCancel={() => onRenameCancel?.()}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", path);
                  setDragged(path);
                }}
                onDragEnd={() => {
                  setDragged(null);
                  setDropFolder(null);
                }}
                onDragOver={(event) => handleDragOver(event, dropPath)}
                onDrop={(event) => handleDrop(event, dropPath)}
              />
            );
          })}
        </div>
      </ContextMenuTrigger>
      {menuFor(menuTarget)}
    </ContextMenu>
  );
  if (!actionMenu) return tree;
  return (
    <>
      {tree}
      <Menu.Root handle={actionMenu}>
        {({ payload }) => payload && menuFor(payload)}
      </Menu.Root>
    </>
  );
}

function rowIdOf(target: Exclude<FileTreeTarget, { kind: "root" }>) {
  return target.kind === "folder" ? `${target.path}/` : target.path;
}

type FileTreeRowProps = {
  actionMenu?: Menu.Handle<FileTreeTarget>;
  rowHeight: number;
  row: FileTreeVisibleRow;
  measureElement: (element: HTMLDivElement | null) => void;
  /** Path without the trailing slash of a folder. */
  path: string;
  /** The icon of a custom file's type. */
  customIcon?: ReactNode;
  style: CSSProperties;
  active: boolean;
  tabbable: boolean;
  change?: LocalChangeStatus;
  hasChangesInside: boolean;
  dropTarget: boolean;
  draggable: boolean;
  renaming: boolean;
  renamePending?: boolean;
  renameError?: string;
  isNameTaken: (name: string) => boolean;
  onClick: (event: MouseEvent) => void;
  onDoubleClick: () => void;
  onRename: (name: string) => void;
  onRenameCancel: () => void;
  onDragStart: (event: DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
};

/** A tree row: chevron (folders), icon, name, and the local change letter or dot. */
function FileTreeRow({
  row,
  actionMenu,
  rowHeight,
  measureElement,
  path,
  customIcon,
  style,
  active,
  tabbable,
  change,
  hasChangesInside,
  dropTarget,
  draggable,
  renaming,
  renamePending,
  renameError,
  isNameTaken,
  onClick,
  onDoubleClick,
  onRename,
  onRenameCancel,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: FileTreeRowProps) {
  const isFolder = row.kind === "directory";
  const tablet = !!actionMenu;
  const labelRef = useRef<HTMLSpanElement>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  // FS-09: "src / components" for folders that only hold one folder.
  const label = row.flattenedSegments
    ? row.flattenedSegments.map((segment) => segment.name).join(" / ")
    : row.name;

  return (
    <Tooltip
      open={tooltipOpen}
      onOpenChange={(open) => {
        // The path shows only when the name does not fit.
        const label = labelRef.current;
        setTooltipOpen(
          open && label !== null && label.scrollWidth > label.clientWidth,
        );
      }}
    >
      <TooltipTrigger
        render={
          // The tree handles the keys of the focused row (roving focus).
          // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on role="tree".
          <div
            ref={measureElement}
            role="treeitem"
            aria-label={tablet ? label : undefined}
            aria-description={tablet && change ? change : undefined}
            aria-level={row.level + 1}
            aria-posinset={row.posInSet + 1}
            aria-setsize={row.setSize}
            aria-expanded={isFolder ? row.isExpanded : undefined}
            aria-selected={active}
            tabIndex={tabbable ? 0 : -1}
            data-index={row.index}
            data-tree-path={path}
            data-tree-kind={isFolder ? "folder" : "file"}
            data-drop-target={dropTarget || undefined}
            data-renaming={renaming || undefined}
            draggable={draggable && !renaming}
            // Measure the inline error as part of the row so the next item moves with it.
            className={cn(
              "absolute top-0 left-0 flex h-8 w-full items-center gap-2 rounded-md pr-2 text-sm text-sidebar-foreground outline-hidden select-none hover:bg-sidebar-accent/50 aria-selected:font-medium aria-selected:hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-selected:bg-sidebar-accent aria-selected:text-sidebar-accent-foreground data-drop-target:bg-sidebar-accent data-drop-target:ring-1 data-drop-target:ring-ring data-drop-target:ring-inset data-renaming:h-auto data-renaming:items-start data-renaming:py-1 data-renaming:has-data-[above=true]:items-end data-renaming:[&>span]:flex data-renaming:[&>span]:h-6 data-renaming:[&>span]:items-center",
              tablet &&
                "h-11 min-h-11 gap-0 rounded-lg pr-0 data-renaming:gap-2 data-renaming:pr-2 data-renaming:[&>span]:h-9",
            )}
            // Limit indentation on the tablet to leave room for the name and menu.
            style={{
              ...style,
              paddingLeft: tablet
                ? `min(${8 + row.depth * 16}px, 34%)`
                : `calc(var(--spacing) * ${2 + row.depth * 3})`,
            }}
            onClick={onClick}
            onDoubleClick={onDoubleClick}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onDragOver={onDragOver}
            onDrop={onDrop}
          />
        }
      >
        <span className="flex shrink-0 items-center gap-1">
          {(!tablet || (isFolder && row.hasChildren)) && (
            <span className="flex size-4 items-center justify-center text-muted-foreground [&_svg]:size-4">
              {isFolder &&
                row.hasChildren &&
                (row.isExpanded ? <ChevronDownIcon /> : <ChevronRightIcon />)}
            </span>
          )}
          {isFolder ? (
            (!tablet || !row.hasChildren) && (
              <FolderIcon aria-hidden className="size-4" />
            )
          ) : customIcon ? (
            <span className="flex size-4 items-center justify-center [&_svg]:size-4">
              {customIcon}
            </span>
          ) : (
            <FileIcon path={row.path} />
          )}
        </span>
        {renaming ? (
          <RenameField
            rowHeight={rowHeight}
            name={nameOf(path)}
            pending={renamePending}
            error={renameError}
            isNameTaken={isNameTaken}
            onRename={onRename}
            onCancel={onRenameCancel}
          />
        ) : (
          <span
            ref={labelRef}
            className={cn(
              "min-w-0 flex-1 truncate",
              tablet && "ml-2",
              change === "deleted" && "line-through",
            )}
          >
            {label}
          </span>
        )}
        {!tablet && change !== undefined && (
          <span
            className={cn(
              "w-3 shrink-0 text-center text-xs font-medium",
              changeColors[change],
            )}
          >
            {changeLetters[change]}
          </span>
        )}
        {(tablet
          ? change || hasChangesInside
          : change === undefined && hasChangesInside) && (
          <span
            className={cn(
              "flex shrink-0 justify-center",
              tablet ? "ml-1" : "w-3",
            )}
            title={change}
          >
            <span className="size-1.5 rounded-full bg-muted-foreground" />
          </span>
        )}
        {actionMenu && !renaming && (
          <Menu.Trigger
            handle={actionMenu}
            payload={targetOf(row)}
            tabIndex={tabbable ? 0 : -1}
            aria-label={`Actions for ${path}`}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-11 text-muted-foreground"
              />
            }
          >
            <EllipsisVerticalIcon aria-hidden />
          </Menu.Trigger>
        )}
      </TooltipTrigger>
      <TooltipContent side="right">{path}</TooltipContent>
    </Tooltip>
  );
}

/** The name field of a row in rename (06 FL-13). Enter renames and Esc cancels. */
function RenameField({
  rowHeight,
  name,
  pending,
  error,
  isNameTaken,
  onRename,
  onCancel,
}: {
  rowHeight: number;
  name: string;
  pending?: boolean;
  error?: string;
  isNameTaken: (name: string) => boolean;
  onRename: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(name);
  const [taken, setTaken] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [above, setAbove] = useState(false);
  const invalid = taken || Boolean(error);
  const errorId = useId();
  useLayoutEffect(() => {
    const input = inputRef.current;
    const tree = input?.closest('[data-slot="file-tree"]');
    if (!invalid || !input || !tree) return;
    // Pick a side once per error. Scrolling the enlarged row into view must
    // not flip its contents and move the focused input again.
    setAbove(
      tree.getBoundingClientRect().bottom -
        input.getBoundingClientRect().bottom <
        rowHeight,
    );
    const frame = requestAnimationFrame(() => {
      input.closest('[role="treeitem"]')?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [invalid, rowHeight]);

  useEffect(() => {
    const input = inputRef.current;
    if (input === null) return;
    input.focus();
    // Select the name without its extension, as Finder does.
    const dot = name.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : name.length);
  }, [name]);

  function submit() {
    if (pending) return;
    const next = value.trim();
    if (next === "" || next === name) {
      onCancel();
    } else if (isNameTaken(next)) {
      setTaken(true);
    } else {
      onRename(next);
    }
  }

  return (
    // The field takes its own clicks and keys so the row does not open or move.
    // biome-ignore lint/a11y/noStaticElementInteractions: stops events from reaching the row.
    <div
      className="relative flex min-w-0 flex-1 flex-col gap-1"
      data-above={invalid && above}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Input
        ref={inputRef}
        aria-label={`Rename ${name}`}
        aria-busy={pending || undefined}
        readOnly={pending}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        value={value}
        className={cn(
          "rounded-md px-1.5",
          rowHeight === TABLET_ROW_HEIGHT ? "h-9" : "h-6",
          pending && "pr-6",
        )}
        onChange={(event) => {
          setValue(event.target.value);
          setTaken(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
        }}
        onBlur={onCancel}
      />
      {pending && (
        <span
          role="status"
          className="pointer-events-none absolute inset-y-0 right-1.5 flex items-center text-muted-foreground"
        >
          <Spinner aria-hidden className="size-3" />
          <span className="sr-only">Renaming…</span>
        </span>
      )}
      {(taken || error) && (
        <p
          id={errorId}
          role="alert"
          className={cn(
            "text-xs whitespace-normal text-destructive wrap-anywhere",
            above && "order-first",
          )}
        >
          {taken ? "A file with this name already exists." : error}
        </p>
      )}
    </div>
  );
}
