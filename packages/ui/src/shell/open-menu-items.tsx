import { ContextMenuItem } from "@work-system/ui/components/ui/context-menu";
import { ArrowUpRightIcon, LinkIcon } from "lucide-react";
import { type OpenPlacement, OpenPlacementMenu } from "./open-placement-menu";

/** How an open item opens its target (S-61, S-91). "default" is the same as a click. */
export type OpenMenuTarget = "default" | OpenPlacement;

/**
 * Where the opening element is: a main tab, a floating tab, a Drawer tab, or
 * the sidebar, which is outside every tab.
 */
export type OpenMenuFrame = "main" | "floating" | "drawer" | "sidebar";

export type OpenMenuItemsProps = {
  /** Open in drawer only shows in main and floating tabs (S-91). */
  frame: OpenMenuFrame;
  onOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
};

/**
 * The first items of the right-click menu of every opening element (S-91).
 * Put a separator and the target's own actions after them. Base UI context menu
 * items are menu items, so the same items also work in the more menu (S-93).
 */
export function OpenMenuItems({
  frame,
  onOpen,
  onCopyLink,
}: OpenMenuItemsProps) {
  return (
    <>
      <ContextMenuItem onClick={() => onOpen?.("default")}>
        <ArrowUpRightIcon aria-hidden />
        Open
      </ContextMenuItem>
      <OpenPlacementMenu
        drawer={frame === "main" || frame === "floating"}
        onSelect={onOpen}
      />
      <ContextMenuItem onClick={onCopyLink}>
        <LinkIcon aria-hidden />
        Copy link
      </ContextMenuItem>
    </>
  );
}
