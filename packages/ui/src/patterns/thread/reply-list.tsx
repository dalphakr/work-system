import { Empty, EmptyDescription } from "@work-system/ui/components/ui/empty";
import { cn } from "@work-system/ui/lib/utils";
import type * as React from "react";

import { postSeparators } from "./thread-parts";

export interface ReplyListProps {
  /** Reply rows, oldest first. Fragments and arrays are fine. */
  children: React.ReactNode;
  className?: string;
}

/**
 * List of replies under the RootPost, with a separator between posts. It
 * fills the rest of the thread body and scrolls with it.
 */
export function ReplyList({ children, className }: ReplyListProps) {
  return (
    <div
      data-slot="reply-list"
      className={cn(
        "flex-1 has-[>[data-slot$=empty]]:flex has-[>[data-slot$=empty]]:flex-col",
        postSeparators,
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * Message in place of an empty section, such as `No replies yet`,
 * `Not shared yet`, or `Shared in channels you can't view.`
 */
export function ReplyListEmpty({ children }: { children: React.ReactNode }) {
  return (
    <Empty data-slot="reply-list-empty">
      <EmptyDescription>{children}</EmptyDescription>
    </Empty>
  );
}
