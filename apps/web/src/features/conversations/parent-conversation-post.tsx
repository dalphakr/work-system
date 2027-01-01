import type { ConversationThread } from "@work-system/protocol/conversations";
import { ParentThread } from "@work-system/ui/patterns/thread/parent-thread";
import { type ComponentProps, useContext } from "react";
import { FrameNavigation, locationUrl } from "../../location-link";
import { threadLocation } from "./data";
import { ThreadBodyLink } from "./thread-actions-menu";
import { threadRowGutter, useThreadRowOpen } from "./thread-row-open";

export function ParentConversationPost({
  thread,
  enabled = true,
  preview = false,
  ...post
}: Omit<ComponentProps<typeof ParentThread>, "className"> & {
  thread: ConversationThread;
  enabled?: boolean;
  preview?: boolean;
}) {
  const location = threadLocation(thread);
  const rowOpen = useThreadRowOpen(location, enabled);
  const frame = useContext(FrameNavigation);
  return (
    <div
      className={
        enabled
          ? "relative shrink-0 select-text hover:bg-thread-selected"
          : "relative shrink-0"
      }
      {...rowOpen}
    >
      {enabled && preview && (
        // Pointer gestures belong to the row. Keep one keyboard destination
        // without the application menu that normally wraps a thread link.
        <a
          href={locationUrl(location).href}
          data-thread-link={thread.id}
          data-thread-row-focus={thread.id}
          className={`${threadRowGutter} pointer-events-none`}
          onClick={(event) => {
            if (!frame) return;
            event.preventDefault();
            frame.navigate(location, {
              element: "thread",
              target: event.metaKey || event.ctrlKey ? "background" : undefined,
            });
          }}
        >
          <span className="sr-only">Open parent thread</span>
        </a>
      )}
      {enabled && !preview && (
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
