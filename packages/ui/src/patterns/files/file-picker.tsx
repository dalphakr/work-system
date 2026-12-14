import {
  Command,
  CommandEmpty,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { splitFilePath } from "@work-system/ui/patterns/pr/pr-types";
import {
  OpenPlacementMenu,
  placementMenuActions,
} from "@work-system/ui/shell/open-placement-menu";
import {
  ArrowUpRightIcon,
  CopyIcon,
  LinkIcon,
  type LucideIcon,
  MessageCircleIcon,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { fileNameOf } from "./file-format";
import { FileIcon } from "./file-icon";
import type { FileTreeAction } from "./files-types";

export type FilePickerFile = {
  /** Path from the project root. */
  path: string;
  /** Project name, for channels outside a project (FN-04). It goes before the folder. */
  project?: string;
  /** The icon of a custom file's type (07 CF-03). */
  icon?: ReactNode;
};

export type FilePickerMenuProps = {
  /** loading: one Spinner row. error: Couldn't load files. */
  state: "ready" | "loading" | "error";
  /**
   * Up to 8 files: matches of the typed text with name matches first, or the
   * files opened recently before anything is typed (FN-01).
   */
  files: readonly FilePickerFile[];
  /** The row the arrow keys point at. The editor moves it and picks it with Enter or Tab. */
  highlighted?: FilePickerFile;
  onHighlightedChange?: (file: FilePickerFile) => void;
  onSelect?: (file: FilePickerFile) => void;
  onRetry?: () => void;
  className?: string;
};

export function FilePickerError({
  onRetry,
}: Pick<FilePickerMenuProps, "onRetry">) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 text-sm">
      <span role="alert" className="text-muted-foreground">
        Couldn't load files.
      </span>
      {onRetry && (
        <RetryButton
          size="xs"
          onClick={onRetry}
          onKeyDown={(event) => {
            // Let the button handle Enter instead of selecting a command row.
            if (event.key === "Enter") event.stopPropagation();
          }}
        />
      )}
    </div>
  );
}

function keyOf(file: FilePickerFile) {
  return `${file.project ?? ""}:${file.path}`;
}

/**
 * The file menu that `[[` or Link to file opens under the cursor (06 파일 선택
 * 메뉴). 320 wide. Each row has the file icon, the name, and the folder.
 */
export function FilePickerMenu({
  state,
  files,
  highlighted,
  onHighlightedChange,
  onSelect,
  onRetry,
  className,
}: FilePickerMenuProps) {
  return (
    <Command
      data-slot="file-picker-menu"
      shouldFilter={false}
      value={highlighted ? keyOf(highlighted) : ""}
      onValueChange={(value) => {
        const file = files.find((candidate) => keyOf(candidate) === value);
        if (file) onHighlightedChange?.(file);
      }}
      className={cn("h-auto w-80 shadow-md ring-1 ring-border", className)}
    >
      {state === "error" && <FilePickerError onRetry={onRetry} />}
      <CommandList>
        {state === "loading" && (
          <div className="flex items-center justify-center py-2">
            <Spinner />
          </div>
        )}
        {state === "ready" && (
          <>
            <CommandEmpty className="px-2 py-1.5 text-left text-sm text-muted-foreground">
              No files found
            </CommandEmpty>
            {files.map((file) => {
              const { name, folder } = splitFilePath(file.path);
              const location = [file.project, folder]
                .filter((part) => part !== undefined && part !== "")
                .join(" / ");
              return (
                <CommandItem
                  key={keyOf(file)}
                  value={keyOf(file)}
                  className="[&>svg:last-child]:hidden"
                  onSelect={() => onSelect?.(file)}
                >
                  {file.icon ?? <FileIcon path={file.path} />}
                  <span
                    title={file.path}
                    className="min-w-0 truncate font-medium"
                  >
                    {name}
                  </span>
                  <span
                    title={location}
                    className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                  >
                    {location}
                  </span>
                </CommandItem>
              );
            })}
          </>
        )}
      </CommandList>
    </Command>
  );
}

export type FileMentionChipProps = {
  /** Path from the project root. */
  path: string;
  /** The name after `|` of a wikilink. The file name without it (FN-05). */
  label?: string;
  /** The icon of a custom file's type (07 PW, 파일 언급). */
  icon?: ReactNode;
  /** Adds Open in drawer to the right-click menu. 02 S-91 shows it inside main and floating tabs. */
  openInDrawer?: boolean;
  /**
   * Click and keyboard activation open the file (FV-12). ⌘/Ctrl click and
   * middle click open a background tab. Older hosts also receive "drawer"
   * for a hold when they have not supplied onLongPress.
   */
  onOpen?: (target: "default" | "background" | "drawer") => void;
  /** Resolve the frame's long-press preference (S-64). The explicit menu item uses onAction. */
  onLongPress?: () => void;
  /** Right-click menu items. */
  onAction?: (action: FileTreeAction) => void;
};

const longPressDelay = 500;
const dragThreshold = 8;

function hasModifier(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
) {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/**
 * A file mention in a body (06 파일 언급 칩): an inline chip with the file
 * icon and its name. The Tooltip shows the path.
 */
export function FileMentionChip({
  path,
  label,
  icon,
  openInDrawer,
  onOpen,
  onLongPress,
  onAction,
}: FileMentionChipProps) {
  const press = useRef<{
    pointerId: number;
    x: number;
    y: number;
    timer?: number;
  } | null>(null);
  const suppressClick = useRef(false);
  const touch = useRef(false);
  const current = useRef({ path, onLongPress, onOpen, openInDrawer });
  useLayoutEffect(() => {
    current.current = { path, onLongPress, onOpen, openInDrawer };
  }, [path, onLongPress, onOpen, openInDrawer]);
  useLayoutEffect(() => () => window.clearTimeout(press.current?.timer), []);

  function endPress(cancelClick = false) {
    if (!press.current) return;
    window.clearTimeout(press.current.timer);
    press.current = null;
    if (cancelClick) suppressClick.current = true;
  }

  function item(action: FileTreeAction, text: string, Icon?: LucideIcon) {
    return (
      <ContextMenuItem onClick={() => onAction?.(action)}>
        {Icon && <Icon aria-hidden />}
        {text}
      </ContextMenuItem>
    );
  }

  return (
    <ContextMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <ContextMenuTrigger
              onTouchStart={(event) => event.preventBaseUIHandler()}
              onContextMenu={(event) => {
                if (touch.current) {
                  // The host owns touch holds. A native contextmenu can follow pointerdown.
                  event.preventBaseUIHandler();
                  event.preventDefault();
                } else endPress(true);
              }}
              render={
                <button
                  type="button"
                  data-slot="file-mention-chip"
                  className="inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1 align-bottom text-sm font-medium text-foreground outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0"
                  onPointerDown={(event) => {
                    endPress(true);
                    touch.current = event.pointerType === "touch";
                    if (event.button !== 0 || !event.isPrimary) return;
                    suppressClick.current = false;
                    press.current = {
                      pointerId: event.pointerId,
                      x: event.clientX,
                      y: event.clientY,
                    };
                    if (hasModifier(event)) return;
                    press.current.timer = window.setTimeout(() => {
                      endPress(true);
                      const target = current.current;
                      if (target.path !== path) return;
                      if (target.onLongPress) target.onLongPress();
                      else if (target.openInDrawer !== false)
                        target.onOpen?.("drawer");
                    }, longPressDelay);
                  }}
                  onPointerMove={(event) => {
                    const start = press.current;
                    if (!start || start.pointerId !== event.pointerId) return;
                    if (
                      Math.hypot(
                        event.clientX - start.x,
                        event.clientY - start.y,
                      ) > dragThreshold
                    )
                      endPress(true);
                    else if (hasModifier(event))
                      window.clearTimeout(start.timer);
                  }}
                  onPointerUp={(event) => {
                    if (press.current?.pointerId === event.pointerId)
                      endPress();
                  }}
                  onPointerLeave={() => endPress(true)}
                  onPointerCancel={() => endPress(true)}
                  onLostPointerCapture={() => endPress(true)}
                  onBlur={() => endPress(true)}
                  onKeyDown={(event) => {
                    touch.current = false;
                    if (hasModifier(event))
                      window.clearTimeout(press.current?.timer);
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return;
                    event.preventDefault();
                    onOpen?.("background");
                  }}
                  onClick={(event) => {
                    if (event.button !== 0) return;
                    if (!suppressClick.current || event.detail === 0)
                      onOpen?.(
                        event.metaKey || event.ctrlKey
                          ? "background"
                          : "default",
                      );
                    suppressClick.current = false;
                  }}
                />
              }
            />
          }
        >
          {icon ?? <FileIcon path={path} />}
          <span className="truncate">{label ?? fileNameOf(path)}</span>
        </TooltipTrigger>
        <TooltipContent>{path}</TooltipContent>
      </Tooltip>
      <ContextMenuContent className="w-56">
        {item("open", "Open", ArrowUpRightIcon)}
        <OpenPlacementMenu
          drawer={openInDrawer}
          onSelect={(place) => onAction?.(placementMenuActions[place])}
        />
        {item("copy-link", "Copy link", LinkIcon)}
        <ContextMenuSeparator />
        {item("open-comments", "Open comments", MessageCircleIcon)}
        {item("copy-path", "Copy path", CopyIcon)}
      </ContextMenuContent>
    </ContextMenu>
  );
}
