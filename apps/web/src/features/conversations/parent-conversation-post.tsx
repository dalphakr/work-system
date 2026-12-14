import type { ConversationThread } from "@work-system/protocol/conversations";
import { ParentThread } from "@work-system/ui/patterns/thread/parent-thread";
import type { ComponentProps } from "react";
import { threadLocation } from "./data";
import { ThreadBodyLink } from "./thread-actions-menu";
import { threadRowGutter, useThreadRowOpen } from "./thread-row-open";

export function ParentConversationPost({
  thread,
  enabled = true,
  ...post
}: Omit<ComponentProps<typeof ParentThread>, "className"> & {
  thread: ConversationThread;
  enabled?: boolean;
}) {
  const location = threadLocation(thread);
  const rowOpen = useThreadRowOpen(location, enabled);
  return (
    <div
      className={
        enabled
          ? "relative shrink-0 select-text hover:bg-thread-selected"
          : "relative shrink-0"
      }
      {...rowOpen}
    >
      {enabled && (
        <ThreadBodyLink
          element="thread"
          location={location}
          className={threadRowGutter}
        >
          <span className="sr-only">Open parent thread</span>
        </ThreadBodyLink>
      )}
      <ParentThread {...post} />
    </div>
  );
}
