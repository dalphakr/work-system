import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import {
  OpenPlacementMenu,
  placementMenuActions,
} from "@work-system/ui/shell/open-placement-menu";
import {
  ArrowUpRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  FilePlusIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  LinkIcon,
  type LucideIcon,
  MessageCircleIcon,
  PencilIcon,
  RotateCwIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import type { ReactNode } from "react";
import type {
  CustomFileType,
  FilesClient,
  FilesSource,
  FileTreeAction,
  FileTreeTarget,
  LocalChangeStatus,
} from "./files-types";

/** Tooltip of a file operation while the local runtime is disconnected (06 FL-10, 03 LF-02). */
export const RUNTIME_DISCONNECTED_HINT = "Restart Work System and try again.";

export type FileMenuProps = {
  target: FileTreeTarget;
  source: FilesSource;
  client: FilesClient;
  /** A pinned commit can be inspected on desktop but cannot change the working tree. */
  readOnlySnapshot?: boolean;
  /** Local change of the file, for View changes, Discard changes, and Restore file. */
  change?: LocalChangeStatus;
  /** Adds Open in drawer. 02 S-91 shows it only inside main and floating tabs. */
  openInDrawer?: boolean;
  onAction?: (action: FileTreeAction, target: FileTreeTarget) => void;
  /** Items above the file items, such as the plugin's Open with and Reload with a separator. */
  extraItems?: ReactNode;
  documentItems?: ReactNode;
  /** The Open with item of a file with more than one view (07 CF-05), placed after Open comments. */
  openWith?: ReactNode;
  /** Adds `New {name}…` to the folder and empty area menus (07 CF-13). */
  customFileTypes?: readonly CustomFileType[];
  onNewCustomFile?: (extension: string, target: FileTreeTarget) => void;
};

export type FileTreeMenuContentProps = FileMenuProps & {
  /** Whether the closing menu returns focus to the tree. */
  finalFocus?: () => boolean;
};

/**
 * The right-click menu of a tree row or of the empty tree area (06 Project
 * Files 사이드바 메뉴). Files start with the common items of 02 S-91.
 */
export function FileTreeMenuContent({
  finalFocus,
  ...props
}: FileTreeMenuContentProps) {
  return (
    <ContextMenuContent className="w-56" finalFocus={finalFocus}>
      <FileMenuItems
        {...props}
        Item={ContextMenuItem}
        Separator={ContextMenuSeparator}
      />
    </ContextMenuContent>
  );
}

/** The same menu under a more button (02 S-93), such as the one in the file tab header. */
export function FileMenuContent(props: FileMenuProps) {
  return (
    <DropdownMenuContent align="end" className="w-56">
      <FileMenuItems
        {...props}
        menu="dropdown"
        Item={DropdownMenuItem}
        Separator={DropdownMenuSeparator}
      />
    </DropdownMenuContent>
  );
}

const actionIcons: Partial<Record<FileTreeAction, LucideIcon>> = {
  open: ArrowUpRightIcon,
  "copy-link": LinkIcon,
  "new-file": FilePlusIcon,
  "new-folder": FolderPlusIcon,
  "copy-path": CopyIcon,
  refresh: RotateCwIcon,
  rename: PencilIcon,
  delete: Trash2Icon,
  "open-comments": MessageCircleIcon,
  "view-changes": FileDiffIcon,
  "restore-file": Undo2Icon,
  "discard-changes": Undo2Icon,
  "reveal-in-finder": FolderOpenIcon,
  "open-in-default-app": ExternalLinkIcon,
  "open-on-github": ExternalLinkIcon,
};

type MenuItemProps = {
  variant?: "default" | "destructive";
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
};

function FileMenuItems({
  target,
  source,
  client,
  readOnlySnapshot,
  change,
  openInDrawer = false,
  onAction,
  extraItems,
  documentItems,
  openWith,
  customFileTypes = [],
  onNewCustomFile,
  menu = "context",
  Item,
  Separator,
}: FileMenuProps & {
  menu?: "context" | "dropdown";
  Item: (props: MenuItemProps) => ReactNode;
  Separator: (props: { className?: string }) => ReactNode;
}) {
  const runtimeDisconnected = client === "runtime-disconnected";
  const local = source === "local";

  function labelWithIcon(action: FileTreeAction, label: string) {
    const Icon = actionIcons[action];
    return (
      <>
        {Icon && <Icon aria-hidden />}
        {label}
      </>
    );
  }

  function item(action: FileTreeAction, label: string) {
    return (
      <Item onClick={() => onAction?.(action, target)}>
        {labelWithIcon(action, label)}
      </Item>
    );
  }

  // File operations change the local folder, so they show disabled while the local runtime is disconnected (FL-10).
  function fileOperation(
    action: FileTreeAction,
    label: string,
    variant: "default" | "destructive" = "default",
  ) {
    if (readOnlySnapshot)
      return (
        <Item variant={variant} disabled>
          {labelWithIcon(action, label)}
        </Item>
      );
    if (!runtimeDisconnected) {
      return (
        <Item variant={variant} onClick={() => onAction?.(action, target)}>
          {labelWithIcon(action, label)}
        </Item>
      );
    }
    return (
      <RuntimeDisconnected>
        <Item variant={variant} disabled>
          {labelWithIcon(action, label)}
        </Item>
      </RuntimeDisconnected>
    );
  }

  const newCustomFiles = customFileTypes.map((type) =>
    runtimeDisconnected ? (
      <RuntimeDisconnected key={type.extension}>
        <Item disabled>
          <FilePlusIcon aria-hidden />
          New {type.name}…
        </Item>
      </RuntimeDisconnected>
    ) : (
      <Item
        key={type.extension}
        onClick={() => onNewCustomFile?.(type.extension, target)}
      >
        <FilePlusIcon aria-hidden />
        New {type.name}…
      </Item>
    ),
  );

  if (target.kind === "root") {
    return (
      <>
        {fileOperation("new-file", "New file…")}
        {fileOperation("new-folder", "New folder…")}
        {newCustomFiles}
        <Separator />
        {item("refresh", "Refresh")}
      </>
    );
  }

  if (target.kind === "folder") {
    return (
      <>
        {fileOperation("new-file", "New file…")}
        {fileOperation("new-folder", "New folder…")}
        {newCustomFiles}
        <Separator />
        {item("copy-path", "Copy path")}
        {fileOperation("rename", "Rename")}
        {local && item("reveal-in-finder", "Reveal in Finder")}
        {item("open-on-github", "Open on GitHub")}
        <Separator />
        {fileOperation("delete", "Delete…", "destructive")}
      </>
    );
  }

  return (
    <>
      {!documentItems && extraItems}
      {!documentItems && item("open", "Open")}
      <OpenPlacementMenu
        menu={menu}
        drawer={openInDrawer}
        onSelect={(place) => onAction?.(placementMenuActions[place], target)}
      />
      {item("copy-link", "Copy link")}
      {documentItems && item("copy-path", "Copy path")}
      <Separator />
      {item("open-comments", "Open comments")}
      {openWith}
      {documentItems ? extraItems : item("copy-path", "Copy path")}
      {change !== undefined && item("view-changes", "View changes")}
      {change === "deleted"
        ? item("restore-file", "Restore file")
        : change !== undefined && item("discard-changes", "Discard changes…")}
      {documentItems}
      <Separator />
      {fileOperation("rename", "Rename")}
      {local && item("reveal-in-finder", "Reveal in Finder")}
      {local && item("open-in-default-app", "Open in default app")}
      {item("open-on-github", "Open on GitHub")}
      <Separator />
      {fileOperation("delete", "Delete…", "destructive")}
    </>
  );
}

/** Shows the runtime Tooltip over a disabled control, which takes no pointer events itself. */
export function RuntimeDisconnected({ children }: { children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<div />}>{children}</TooltipTrigger>
      <TooltipContent side="right">{RUNTIME_DISCONNECTED_HINT}</TooltipContent>
    </Tooltip>
  );
}
