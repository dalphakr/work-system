import { ContextMenuContent } from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  type FileMenuProps,
  FileTreeMenuContent,
} from "@work-system/ui/patterns/files/file-tree-menu";
import {
  OpenMenuItems,
  type OpenMenuItemsProps,
} from "@work-system/ui/shell/open-menu-items";
import { useId } from "react";
import { createPortal } from "react-dom";
import { type PluginInputRect, pluginViewportRect } from "./plugin-picker";

export type PluginContextMenuProps = {
  iframe: HTMLIFrameElement;
  point: Pick<PluginInputRect, "x" | "y">;
  frame: Exclude<OpenMenuItemsProps["frame"], "sidebar">;
  target:
    | ({ kind: "link" } & Omit<OpenMenuItemsProps, "frame">)
    | ({ kind: "file"; path: string } & Pick<
        FileMenuProps,
        "source" | "client" | "change" | "onAction" | "openWith"
      >);
  onDismiss: () => void;
};

/** PB-11. Mount after the host accepts a context-menu request from this iframe. */
export function PluginContextMenu({
  iframe,
  point,
  frame,
  target,
  onDismiss,
}: PluginContextMenuProps) {
  const anchorId = useId();
  const { left, top } = pluginViewportRect(iframe, {
    ...point,
    width: 0,
    height: 0,
  });
  return createPortal(
    <DropdownMenu
      open
      triggerId={anchorId}
      onOpenChange={(open, details) => {
        if (open) return;
        onDismiss();
        if (details.reason === "escape-key" && iframe.isConnected)
          iframe.focus({ preventScroll: true });
      }}
    >
      {/* The pointer was inside another document. Give the existing menu its host-side anchor. */}
      <DropdownMenuTrigger
        id={anchorId}
        tabIndex={-1}
        aria-hidden
        className="pointer-events-none invisible fixed size-0 border-0 p-0"
        style={{ left, top }}
      />
      {target.kind === "file" ? (
        <FileTreeMenuContent
          {...target}
          target={{ kind: "file", path: target.path }}
          openInDrawer={frame !== "drawer"}
          finalFocus={() => false}
        />
      ) : (
        <ContextMenuContent className="w-56" finalFocus={false}>
          <OpenMenuItems
            frame={frame}
            onOpen={target.onOpen}
            onCopyLink={target.onCopyLink}
          />
        </ContextMenuContent>
      )}
    </DropdownMenu>,
    iframe.ownerDocument.body,
  );
}
