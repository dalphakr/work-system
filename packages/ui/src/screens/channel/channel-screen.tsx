import { cn } from "@work-system/ui/lib/utils";
import { ThreadList } from "@work-system/ui/patterns/thread/thread-list";
import type * as React from "react";

export interface ChannelScreenProps {
  /** Tab Header of the channel, from the shell. */
  header: React.ReactNode;
  /** ThreadRow and DateDivider items, oldest first. */
  children: React.ReactNode;
  /** Composer for a new thread. */
  composer: React.ReactNode;
  /** Shows the New threads button and handles its press (01 L-03). */
  onShowNewThreads?: () => void;
  className?: string;
}

/** Inside of a channel tab: header, thread list, and composer. */
export function ChannelScreen({
  header,
  children,
  composer,
  onShowNewThreads,
  className,
}: ChannelScreenProps) {
  return (
    <div
      data-slot="channel-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <ThreadList onShowNewThreads={onShowNewThreads}>{children}</ThreadList>
      {composer}
    </div>
  );
}
