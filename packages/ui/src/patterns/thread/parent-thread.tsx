import { Separator } from "@work-system/ui/components/ui/separator";
import { cn } from "@work-system/ui/lib/utils";
import type * as React from "react";
import {
  ThreadAvatar,
  ThreadHeader,
  type ThreadPerson,
  type ThreadSize,
  type ThreadStatus,
  threadPaddingX,
} from "./thread-parts";
import { ThreadPostContent } from "./thread-post-content";

export interface ParentThreadProps {
  size?: ThreadSize;
  author: ThreadPerson;
  /** Written with a local Agent. Pass the Agent's name to show it in the avatar's Tooltip (04 3-1). */
  withAgent?: boolean | string;
  timestamp: string;
  /** Exact local date and time for the Tooltip (01 T-08). */
  timestampTitle?: string;
  status?: ThreadStatus;
  /** Rendered post body. */
  children: React.ReactNode;
  /** An Issue item when the parent is an Issue thread. */
  attachments?: React.ReactNode;
  editor?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

/**
 * An ancestor post above the opened thread. The rail under the avatar
 * connects it to the next post.
 */
export function ParentThread({
  size = "standard",
  author,
  withAgent = false,
  timestamp,
  timestampTitle,
  status,
  children,
  attachments,
  editor,
  actions,
  className,
}: ParentThreadProps) {
  return (
    <article
      data-slot="parent-thread"
      className={cn(
        "flex shrink-0 gap-2.5 pt-4",
        threadPaddingX[size],
        className,
      )}
    >
      <div
        data-slot="parent-thread-rail"
        className="flex shrink-0 flex-col items-center gap-2 self-stretch pb-2"
      >
        <ThreadAvatar person={author} size={size} withAgent={withAgent} />
        {/* self-center keeps the 1px line on the avatar's center axis. */}
        <Separator
          orientation="vertical"
          className="flex-1 data-vertical:self-center"
        />
      </div>
      <div
        data-slot="parent-thread-content"
        className={cn(
          "flex max-w-300 min-w-0 flex-1 flex-col pb-4",
          attachments && "pb-6",
        )}
      >
        <ThreadHeader
          name={author.name}
          isGitHub={author.isGitHub}
          cloudAgent={author.cloudAgent}
          viaPlugin={author.viaPlugin}
          timestampContent={author.timestampContent}
          transcribed={author.transcribed}
          timestamp={timestamp}
          timestampTitle={timestampTitle}
          status={status}
        />
        <ThreadPostContent
          slot="parent-thread"
          attachments={attachments}
          editor={editor}
          actions={actions}
        >
          {children}
        </ThreadPostContent>
      </div>
    </article>
  );
}
