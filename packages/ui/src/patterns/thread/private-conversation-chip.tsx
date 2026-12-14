import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  ChipActivation,
  type ChipActivationProps,
} from "@work-system/ui/patterns/plugin/app-chip";
import {
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import { LockIcon } from "lucide-react";

export type PrivateConversationChipProps = ChipActivationProps & {
  /** The opening items of the right-click menu (02 S-91). */
  onMenuOpen?: (target: OpenMenuTarget) => void;
  onCopyLink?: () => void;
};

/**
 * A link to a thread, DM, or self chat that the viewer can't see or that
 * doesn't exist (01 T-10, D-43, P-137). It has the shape of the file mention
 * chip (06 FN-05) with `lock` and `Private conversation`, and never shows
 * the link's stored text. A click opens the address like any link, and the
 * opened tab shows the no-access state (02 P-09). Documents use the same chip
 * (06 FV-11, 07 PD-62).
 */
export function PrivateConversationChip({
  frame,
  onOpen,
  onLongPress,
  onMenuOpen,
  onCopyLink,
}: PrivateConversationChipProps) {
  return (
    <ContextMenu>
      <ChipActivation frame={frame} onOpen={onOpen} onLongPress={onLongPress}>
        <ContextMenuTrigger
          render={
            <button
              type="button"
              data-slot="private-conversation-chip"
              className="inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1 align-bottom text-sm font-medium text-foreground outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          <LockIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">Private conversation</span>
        </ContextMenuTrigger>
      </ChipActivation>
      <ContextMenuContent className="w-56">
        <OpenMenuItems
          frame={frame}
          onOpen={onMenuOpen}
          onCopyLink={onCopyLink}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
