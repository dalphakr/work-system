import { cn } from "@work-system/ui/lib/utils";

import { type ThreadSize, threadPaddingX } from "./thread-parts";
import { ThreadRow, type ThreadRowProps } from "./thread-row";

/**
 * The connector column is as wide as the avatar, so its line continues the
 * parent's rail on the avatar's center axis. The curve ends at the vertical
 * center of this reply's avatar.
 */
const connectors: Record<ThreadSize, { column: string; path: string }> = {
  standard: { column: "w-8", path: "M16 0V16A16 16 0 0 0 32 32" },
  compact: { column: "w-8", path: "M16 0V16A16 16 0 0 0 32 32" },
  floating: { column: "w-6", path: "M12 0V16A12 12 0 0 0 24 28" },
};

export interface NestedReplyProps
  extends Omit<ThreadRowProps, "nestedReplies"> {
  /** The last reply under its parent. Ends the connector at the curve. */
  last?: boolean;
}

/**
 * A reply indented one level under a review or comment. The connector
 * continues the parent's rail and bends into this reply's avatar.
 */
export function NestedReply({
  last = false,
  size = "standard",
  className,
  ...rowProps
}: NestedReplyProps) {
  const connector = connectors[size];
  return (
    <div
      data-slot="nested-reply"
      className={cn("flex gap-1", threadPaddingX[size], className)}
    >
      <div
        data-slot="nested-reply-connector"
        aria-hidden="true"
        className={cn(
          "relative shrink-0 self-stretch text-border",
          connector.column,
        )}
      >
        {last ? null : (
          <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border" />
        )}
        <svg
          aria-hidden="true"
          className="absolute inset-0 overflow-visible"
          width="100%"
          height="100%"
          fill="none"
        >
          <path d={connector.path} stroke="currentColor" />
        </svg>
      </div>
      <ThreadRow {...rowProps} size={size} className="min-w-0 flex-1 px-0" />
    </div>
  );
}
