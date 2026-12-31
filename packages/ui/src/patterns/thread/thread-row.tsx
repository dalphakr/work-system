import { Separator } from "@work-system/ui/components/ui/separator";
import { cn } from "@work-system/ui/lib/utils";
import type * as React from "react";
import type { AgentRunStatus } from "./agent-reply";
import type { PendingRequestCounts } from "./agent-run-badge";
import {
  ThreadAvatar,
  ThreadHeader,
  type ThreadPerson,
  type ThreadSize,
  type ThreadStatus,
  threadPaddingX,
} from "./thread-parts";
import { ThreadPostContent } from "./thread-post-content";

export interface ThreadRowProps {
  size?: ThreadSize;
  author: ThreadPerson;
  /** For a reply sent to the channel (T-50). Omit in reply lists or when the viewer cannot read the parent. */
  parentThreadLink?: {
    /** The first line of the direct parent's body. */
    firstLine: string;
    /** Render the host's link to that parent, with the supplied label and styles. */
    render: (props: { children: string; className: string }) => React.ReactNode;
  };
  /**
   * The author wrote the post with a local Agent. Adds the bot badge to the avatar. Pass the
   * Agent's name to show it in the avatar's Tooltip (04 3-1).
   */
  withAgent?: boolean | string;
  /** Already formatted, for example `January 9, 2024` or `1 day ago`. */
  timestamp: string;
  /** Exact local date and time for the Tooltip (01 T-08). */
  timestampTitle?: string;
  afterTimestamp?: React.ReactNode;
  /** Where the post is, such as `# general`. Shown on shared threads in the Shares section. */
  location?: string;
  status?: ThreadStatus;
  /** Run state badge after the Private badge, shared with the tab header. */
  runStatus?: AgentRunStatus;
  pendingRequests?: PendingRequestCounts;
  /** Saved for later (v0.1 05 HV-07). A bookmark follows the time. */
  saved?: boolean;
  /** Saved on this device only, not on the server yet (04 13-4). */
  notSynced?: boolean;
  /** A queued post uses the standard layout while its send is pending. */
  sending?: boolean;
  /**
   * A small button at the right end of the header line, such as Mark as
   * completed on a Later row (v0.1 05). Usually an Icon Button Ghost Small.
   */
  headerAction?: React.ReactNode;
  /** Rendered Markdown body. A shared thread without a message has none. */
  children?: React.ReactNode;
  openLink?: React.ReactNode;
  /** ThreadEditor while the author edits the post. It takes the body's place (01 I-16). */
  editor?: React.ReactNode;
  /**
   * Folds a body taller than 20 lines behind Show more, which opens the whole
   * body in place (01 T-09). Channel feeds and reply lists set it; a thread's
   * root post always shows the whole body.
   */
  collapseLongBody?: boolean;
  /** Objects attached to the post, such as an Issue item. */
  attachments?: React.ReactNode;
  /** Usually ThreadActions. */
  actions?: React.ReactNode;
  /**
   * NestedReply rows under this post, such as comments on a PR review. A rail
   * under the avatar leads into them.
   */
  nestedReplies?: React.ReactNode;
  /** A sibling reply surface continues this post’s rail. */
  continued?: boolean;
  /** The thread is open in the other tab of a split. */
  selected?: boolean;
  className?: string;
}

/** One post in a channel's thread list or a thread's reply list. */
export function ThreadRow({
  size = "standard",
  author,
  parentThreadLink,
  withAgent = false,
  timestamp,
  timestampTitle,
  afterTimestamp,
  location,
  status,
  runStatus,
  pendingRequests,
  saved = false,
  notSynced = false,
  sending = false,
  headerAction,
  children,
  openLink,
  editor,
  collapseLongBody = false,
  attachments,
  actions,
  nestedReplies,
  continued,
  selected = false,
  className,
}: ThreadRowProps) {
  const hasNestedReplies = Boolean(nestedReplies) || continued;
  const avatar = (
    <ThreadAvatar person={author} size={size} withAgent={withAgent} />
  );
  const header = (
    <ThreadHeader
      name={author.name}
      isGitHub={author.isGitHub}
      cloudAgent={author.cloudAgent}
      viaPlugin={author.viaPlugin}
      timestampContent={author.timestampContent}
      transcribed={author.transcribed}
      timestamp={timestamp}
      timestampTitle={timestampTitle}
      afterTimestamp={afterTimestamp}
      location={location}
      status={status}
      runStatus={runStatus}
      pendingRequests={pendingRequests}
      saved={saved}
      notSynced={notSynced}
      sending={sending}
      className={headerAction ? "grow" : undefined}
    />
  );

  return (
    <>
      <article
        data-slot="thread-row"
        data-selected={selected || undefined}
        data-sending={sending || undefined}
        className={cn(
          "flex items-start gap-2.5 py-4",
          threadPaddingX[size],
          parentThreadLink && "flex-wrap gap-y-2",
          hasNestedReplies && "pb-0",
          selected && "bg-thread-selected",
          sending &&
            "[&>[data-slot=avatar]]:opacity-80 [&_[data-slot=thread-header]>:first-child]:opacity-80 [&_[data-slot=thread-body]]:opacity-80 [&_[data-slot=thread-row-actions]]:opacity-80",
          className,
        )}
      >
        {openLink}
        {parentThreadLink && (
          <div
            data-slot="thread-row-parent-link"
            className="relative flex w-full min-w-0"
          >
            {parentThreadLink.render({
              children: `Replied to a thread: ${parentThreadLink.firstLine}`,
              className:
                "max-w-full truncate text-paragraph-mini text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
            })}
          </div>
        )}
        {hasNestedReplies ? (
          <div
            data-slot="thread-row-rail"
            className="flex shrink-0 flex-col items-center gap-2 self-stretch"
          >
            {avatar}
            {/* self-center keeps the 1px line on the avatar's center axis. */}
            <Separator
              orientation="vertical"
              className="flex-1 data-vertical:self-center"
            />
          </div>
        ) : (
          avatar
        )}
        <div
          data-slot="thread-row-content"
          className={cn(
            "flex max-w-300 min-w-0 flex-1 flex-col",
            hasNestedReplies && "pb-4",
          )}
        >
          {headerAction ? (
            <div
              data-slot="thread-row-header"
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2"
            >
              {header}
              {/* The negative margin keeps the header line as tall as without the button.
                  When the whole header doesn't fit beside the action, the action wraps
                  to its own line at the right end instead of covering the name and Badges. */}
              <div className="-my-1 ml-auto shrink-0">{headerAction}</div>
            </div>
          ) : (
            header
          )}
          <ThreadPostContent
            slot="thread-row"
            editor={editor}
            attachments={attachments}
            actions={actions}
            collapseLongBody={collapseLongBody}
          >
            {children}
          </ThreadPostContent>
        </div>
      </article>
      {nestedReplies}
    </>
  );
}
