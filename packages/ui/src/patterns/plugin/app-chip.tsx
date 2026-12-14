import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import {
  FileMentionChip,
  type FileMentionChipProps,
} from "@work-system/ui/patterns/files/file-picker";
import {
  type OpenMenuFrame,
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import { DownloadIcon, LockIcon } from "lucide-react";
import {
  type ReactNode,
  type SyntheticEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

export type AppChipProps = {
  plugin: PluginIdentity;
  /** The link text of an item link. An app mention shows the display name. */
  label?: string;
  /** The internal path of an item link, such as `/company/42`. */
  path?: string;
  /** PW-05: the plugin is gone or disabled. Only the text shows, muted. */
  unavailable?: boolean;
  /** Where the chip is, for Open in drawer (02 S-91). */
  frame: OpenMenuFrame;
  /**
   * Click opens the plugin view (PW-01). ⌘ click opens a new main tab in the
   * background, and a long press opens a Drawer tab.
   */
  onOpen?: (target: "default" | "background" | "drawer") => void;
  /** The opening items of the right-click menu. */
  onMenuOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
};

function allowsDrawer(frame: OpenMenuFrame) {
  return frame === "main" || frame === "floating";
}

export type ChipActivationProps = {
  frame: OpenMenuFrame;
  onOpen?: (target: "default" | "background") => void;
  /** The host resolves S-64. In a Drawer the completed hold is consumed without this callback. */
  onLongPress: () => void;
};

// A portaled S-91 item bubbles through the React tree. It owns its own activation.
function fromChip(event: SyntheticEvent<HTMLSpanElement>) {
  return event.nativeEvent.composedPath().includes(event.currentTarget);
}

function hasModifier(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
) {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/**
 * One owner for physical input, including when the rendered trigger is a FileMentionChip.
 * Click and ⌘ click follow S-61, and a long press follows S-64. The trigger is the child button.
 */
export function ChipActivation({
  frame,
  onOpen,
  onLongPress,
  children,
}: ChipActivationProps & { children: ReactNode }) {
  const press = useRef<{
    timer: number;
    pointerId: number;
    x: number;
    y: number;
  } | null>(null);
  const consumeClick = useRef(false);
  const touch = useRef(false);
  const handleHold = useRef(onLongPress);
  useLayoutEffect(() => {
    handleHold.current = onLongPress;
  }, [onLongPress]);
  useLayoutEffect(() => () => window.clearTimeout(press.current?.timer), []);

  function clearPress() {
    window.clearTimeout(press.current?.timer);
    press.current = null;
  }
  function cancelPress() {
    if (press.current) consumeClick.current = true;
    clearPress();
  }

  return (
    <span
      onPointerDownCapture={(event) => {
        if (!fromChip(event)) return;
        clearPress();
        touch.current = event.pointerType === "touch";
        if (event.button !== 0) return;
        // Keep the native button's focus and keyboard activation, but never arm a second timer.
        event.stopPropagation();
        consumeClick.current = false;
        if (!event.isPrimary || hasModifier(event)) return;
        press.current = {
          x: event.clientX,
          y: event.clientY,
          pointerId: event.pointerId,
          timer: window.setTimeout(() => {
            press.current = null;
            consumeClick.current = true;
            if (allowsDrawer(frame)) handleHold.current();
          }, 500),
        };
      }}
      onPointerMoveCapture={(event) => {
        const start = press.current;
        if (!start || event.pointerId !== start.pointerId) return;
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8)
          cancelPress();
        else if (hasModifier(event)) clearPress();
      }}
      onPointerUpCapture={(event) => {
        if (event.pointerId === press.current?.pointerId) clearPress();
      }}
      onPointerCancelCapture={cancelPress}
      onLostPointerCapture={cancelPress}
      onPointerLeave={cancelPress}
      onBlurCapture={cancelPress}
      onKeyDownCapture={(event) => {
        if (!fromChip(event)) return;
        touch.current = false;
        if (hasModifier(event)) clearPress();
        if (event.key === "Enter" || event.key === " ")
          consumeClick.current = false;
      }}
      onTouchStartCapture={(event) => {
        // Base UI's touch context menu would compete with the host's long-press preference.
        if (fromChip(event)) event.stopPropagation();
      }}
      onContextMenuCapture={(event) => {
        if (!fromChip(event)) return;
        if (
          touch.current ||
          ("pointerType" in event.nativeEvent &&
            event.nativeEvent.pointerType === "touch")
        ) {
          event.preventDefault();
          event.stopPropagation();
        } else cancelPress();
      }}
      onAuxClickCapture={(event) => {
        if (!fromChip(event) || event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        onOpen?.("background");
      }}
      onClickCapture={(event) => {
        if (!fromChip(event) || event.button !== 0) return;
        event.stopPropagation();
        if (!consumeClick.current)
          onOpen?.(event.metaKey || event.ctrlKey ? "background" : "default");
        consumeClick.current = false;
      }}
    >
      {children}
    </span>
  );
}

function OpenChip({
  slot,
  label,
  icon,
  tooltip,
  menuItems,
  frame,
  onOpen,
  onLongPress,
  onMenuOpen,
  onCopyLink,
}: ChipActivationProps &
  Pick<AppChipProps, "onMenuOpen" | "onCopyLink"> & {
    slot: "app-chip" | "attachment-chip";
    label: string;
    icon: ReactNode;
    tooltip: ReactNode;
    menuItems?: ReactNode;
  }) {
  return (
    <ContextMenu>
      <Tooltip>
        <ChipActivation frame={frame} onOpen={onOpen} onLongPress={onLongPress}>
          <TooltipTrigger
            render={
              <ContextMenuTrigger
                render={
                  <button
                    type="button"
                    data-slot={slot}
                    className="inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1 align-bottom text-sm font-medium text-foreground outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                  />
                }
              />
            }
          >
            {icon}
            <span className="truncate">{label}</span>
          </TooltipTrigger>
        </ChipActivation>
        <TooltipContent className="flex-col items-start gap-0.5">
          {tooltip}
        </TooltipContent>
      </Tooltip>
      <ContextMenuContent className="w-56">
        <OpenMenuItems
          frame={frame}
          onOpen={onMenuOpen}
          onCopyLink={onCopyLink}
        />
        {menuItems}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** An app mention or item link in a body (PW-01). */
export function AppChip({
  plugin,
  label,
  path,
  unavailable = false,
  ...actions
}: AppChipProps) {
  const text = label ?? plugin.displayName;
  if (unavailable)
    return (
      <span data-slot="app-chip" className="text-muted-foreground">
        {text}
      </span>
    );
  return (
    <OpenChip
      key={`${actions.frame}/${plugin.name}/${path ?? ""}`}
      {...actions}
      onLongPress={() => actions.onOpen?.("drawer")}
      slot="app-chip"
      label={text}
      icon={<PluginIcon icon={plugin.icon} className="size-3.5" />}
      tooltip={
        <>
          <span>{plugin.displayName}</span>
          {path && <span className="font-mono text-background/70">{path}</span>}
        </>
      }
    />
  );
}

type AttachmentUri = `attachment://${string}`;

export type FileEmbedChipProps =
  | ({ resource: "project" } & ChipActivationProps &
      Pick<FileMentionChipProps, "path" | "icon" | "onAction">)
  | {
      resource: "attachment";
      /** Use the original post's current T-63 state. On revocation, replace ready props with unavailable immediately. */
      state: "ready";
      name: string;
      uri: AttachmentUri;
      frame: OpenMenuFrame;
      /** Recheck access and open read-only. A drawer target here is the explicit S-91 menu action. */
      onOpen: (
        uri: AttachmentUri,
        target: OpenMenuTarget | "background",
      ) => void;
      /** Resolve the S-64 long-press preference in this frame, then recheck T-63 before opening. */
      onLongPress: (uri: AttachmentUri) => void;
      /** Recheck access before exposing the attachment address. */
      onCopyLink: (uri: AttachmentUri) => void;
      /** Recheck the original post's access on every download. */
      onDownload: (uri: AttachmentUri) => void;
    }
  | {
      resource: "attachment";
      /** A missing or unreadable post is unavailable. Only an authorized post can report deleted. */
      state: "unavailable" | "deleted";
      name?: never;
      uri?: never;
    };

/** PW-01 / PE-10: the actual default File has no Preview for this type. */
export function FileEmbedChip(props: FileEmbedChipProps) {
  if (props.resource === "project") {
    const { frame, path, icon, onOpen, onLongPress, onAction } = props;
    return (
      <ChipActivation
        key={`${frame}/${path}`}
        frame={frame}
        onOpen={onOpen}
        onLongPress={onLongPress}
      >
        <FileMentionChip
          path={path}
          icon={icon}
          openInDrawer={allowsDrawer(frame)}
          onAction={onAction}
        />
      </ChipActivation>
    );
  }
  if (props.state !== "ready") {
    return (
      <span className="inline-flex min-h-5 items-center gap-1 align-bottom text-sm text-muted-foreground">
        {props.state === "unavailable" && (
          <LockIcon aria-hidden className="size-3.5" />
        )}
        {props.state === "unavailable"
          ? "You don't have access to this file."
          : "This file was deleted."}
      </span>
    );
  }
  const { uri, name, frame, onOpen, onLongPress, onCopyLink, onDownload } =
    props;
  const open = (target: OpenMenuTarget | "background") => onOpen(uri, target);
  return (
    <OpenChip
      key={`${frame}/${uri}`}
      slot="attachment-chip"
      frame={frame}
      label={name}
      icon={<FileIcon path={name} className="size-3.5 shrink-0" />}
      tooltip={name}
      onOpen={open}
      onLongPress={() => onLongPress(uri)}
      onMenuOpen={open}
      onCopyLink={() => onCopyLink(uri)}
      menuItems={
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onDownload(uri)}>
            <DownloadIcon aria-hidden />
            Download
          </ContextMenuItem>
        </>
      }
    />
  );
}
