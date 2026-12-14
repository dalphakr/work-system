import { Button } from "@work-system/ui/components/ui/button";
import { cn } from "@work-system/ui/lib/utils";
import { ArrowDownIcon } from "lucide-react";
import type * as React from "react";

import { postSeparators } from "./thread-parts";

export interface ThreadListProps {
  /** ThreadRow and DateDivider items, oldest first. Fragments and arrays are fine. */
  children: React.ReactNode;
  /**
   * Shows the New threads button over the bottom of the list while rows
   * arrived below the part in view (01 L-03). Called when it is pressed.
   */
  onShowNewThreads?: () => void;
  className?: string;
}

/**
 * Scrollable list of a channel's threads. Puts a separator between rows,
 * except next to a DateDivider, and keeps the newest thread at the bottom.
 */
export function ThreadList({
  children,
  onShowNewThreads,
  className,
}: ThreadListProps) {
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        data-slot="thread-list"
        className={cn(
          "flex min-h-0 flex-1 flex-col-reverse overflow-y-auto",
          className,
        )}
      >
        <div
          className={cn(
            postSeparators,
            "has-[>[data-slot=empty]]:flex has-[>[data-slot=empty]]:flex-1 has-[>[data-slot=empty]]:flex-col",
          )}
        >
          {children}
        </div>
      </div>
      {onShowNewThreads && (
        <Button
          data-slot="thread-list-new-threads"
          variant="secondary"
          size="sm"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-sm"
          onClick={onShowNewThreads}
        >
          <ArrowDownIcon data-icon="inline-start" />
          New threads
        </Button>
      )}
    </div>
  );
}
