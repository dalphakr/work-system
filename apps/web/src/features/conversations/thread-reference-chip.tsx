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
  type ThreadPerson,
  ThreadStackAvatar,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";

/**
 * A thread reference the viewer can see (01 T-10): the author's avatar and the
 * first line of the thread. It has the shape of PrivateConversationChip, and
 * the stored link text isn't shown.
 */
export function ThreadReferenceChip({
  author,
  firstLine,
  frame,
  onOpen,
  onLongPress,
  onMenuOpen,
  onCopyLink,
}: ChipActivationProps & {
  author: ThreadPerson;
  firstLine: string;
  onMenuOpen: (target: OpenMenuTarget) => void;
  onCopyLink: () => void;
}) {
  return (
    <ContextMenu>
      <ChipActivation frame={frame} onOpen={onOpen} onLongPress={onLongPress}>
        <ContextMenuTrigger
          render={
            <button
              type="button"
              data-slot="thread-reference-chip"
              className="inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1 align-bottom text-sm font-medium text-foreground outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          <ThreadStackAvatar person={author} />
          <span className="truncate">{firstLine}</span>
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
