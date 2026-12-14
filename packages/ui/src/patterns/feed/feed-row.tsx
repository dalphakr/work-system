import { cn } from "@work-system/ui/lib/utils";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import type * as React from "react";

export interface FeedRowProps {
  size?: ThreadSize;
  /** The location text of 05 용어, such as `Project A > # 논의` or `Anna`. */
  location: string;
  /** Opens the channel or DM, by the button rule of 02 S-61. */
  onOpenLocation?: () => void;
  /** For a reply: the first line of the parent thread's body (01 T-50). */
  repliedTo?: React.ReactNode;
  /** Opens the parent thread. */
  onOpenParent?: () => void;
  /** The ThreadRow, laid out and acting as in a channel feed. */
  children: React.ReactNode;
  className?: string;
}

/**
 * A row of Threads, Sent, and Later (05 Threads, Sent, Later 화면): the
 * location line, the Replied to line of a reply, and the thread row.
 */
export function FeedRow({
  size = "standard",
  location,
  onOpenLocation,
  repliedTo,
  onOpenParent,
  children,
  className,
}: FeedRowProps) {
  return (
    <div data-slot="feed-row" className={cn("flex flex-col", className)}>
      {/* The thread row's 16px top padding follows; -mb-2 leaves 8px under these lines. */}
      <div
        data-slot="feed-row-location"
        className={cn(
          "relative -mb-2 flex min-w-0 flex-col items-start gap-1 pt-4",
          threadPaddingX[size],
        )}
      >
        <button
          type="button"
          className="max-w-full truncate text-paragraph-mini font-medium text-muted-foreground outline-hidden hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onOpenLocation}
        >
          {location}
        </button>
        {repliedTo !== undefined && (
          <button
            type="button"
            className="max-w-full truncate text-paragraph-mini text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onOpenParent}
          >
            Replied to a thread: {repliedTo}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}
