import { Button } from "@work-system/ui/components/ui/button";
import {
  Tabs,
  TabsCounter,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import {
  FilesIcon,
  ListTodoIcon,
  MessageCircleIcon,
  SendIcon,
  SmilePlusIcon,
} from "lucide-react";
import type * as React from "react";

import { DescribedTooltip } from "./described-tooltip";
import {
  ThreadAvatar,
  ThreadHeader,
  type ThreadPerson,
  type ThreadSize,
  type ThreadStatus,
  threadPaddingX,
} from "./thread-parts";
import { ThreadPostContent } from "./thread-post-content";

export type ThreadSection = "replies" | "shares" | "issues" | "files";

/** The counter of each section tab. */
export interface ThreadSectionCounts {
  replies: number;
  shares: number;
  issues?: number;
  /**
   * Related files from `thread.listFiles` (v0.1 06 FN-09). Leave it out while
   * the count is unknown, and the Files tab shows without a counter.
   */
  files?: number;
}

export interface ThreadReaction {
  emoji: string;
  count: number;
  /** The viewer left this reaction. The button shows as pressed (01 T-31). */
  mine?: boolean;
  /**
   * Who left it, most recent first, for the Tooltip (01 T-32). Pass `You` for the viewer and
   * the alias for a cloud Agent. The Tooltip names three and counts the rest from `count`.
   */
  names?: readonly string[];
}

/** `Anna`, `Anna and Ben`, `Anna, Ben and Chris`, `Anna, Ben, Chris and 2 others`. */
function reactorNames(
  names: readonly string[],
  count: number,
): string | undefined {
  if (names.length === 0) return undefined;
  const shown = names.slice(0, 3);
  const others = Math.max(count, names.length) - shown.length;
  if (others > 0) {
    return `${shown.join(", ")} and ${others} ${others === 1 ? "other" : "others"}`;
  }
  if (shown.length === 1) return shown[0];
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

export interface RootPostProps {
  size?: ThreadSize;
  author: ThreadPerson;
  /** The author wrote it with a local Agent: true, or the Agent's name for the Tooltip (04 3-1). */
  withAgent?: boolean | string;
  timestamp: string;
  /** Exact local date and time for the Tooltip (01 T-08). */
  timestampTitle?: string;
  afterTimestamp?: React.ReactNode;
  status?: ThreadStatus;
  /** Saved on this device only, not on the server yet (04 13-4). */
  notSynced?: boolean;
  /** Rendered Markdown body. A shared thread without a message has none. */
  children?: React.ReactNode;
  /** ThreadEditor while the author edits the post. It takes the body's place (01 I-16). */
  editor?: React.ReactNode;
  /** Objects attached to the post, such as an Issue item. */
  attachments?: React.ReactNode;
  reactions?: ThreadReaction[];
  reactionsDisabled?: boolean;
  sectionCounts: ThreadSectionCounts;
  showIssues?: boolean;
  section?: ThreadSection;
  onSectionChange?: (section: ThreadSection) => void;
  /** Called with the emoji of an existing reaction, or without one to add a new reaction. */
  onReact?: (emoji?: string) => void;
  /** @deprecated The thread header and context menu handle Share (01 T-45). */
  onShare?: () => void;
  /** @deprecated Set sharing availability on ThreadMenuItems. */
  canShare?: boolean;
  /** @deprecated The menu provides the Private explanation. */
  shareHint?: string;
  /** Shows `Make public` next to the reactions of a Private post. */
  onMakePublic?: () => void;
  /** A ParentThread sits right above. Its bottom padding replaces this post's top padding. */
  afterParentThread?: boolean;
  className?: string;
}

const sections: {
  value: ThreadSection;
  label: string;
  Icon: typeof MessageCircleIcon;
}[] = [
  { value: "replies", label: "Replies", Icon: MessageCircleIcon },
  { value: "shares", label: "Shares", Icon: SendIcon },
  { value: "issues", label: "Issues", Icon: ListTodoIcon },
  { value: "files", label: "Files", Icon: FilesIcon },
];

/** The opened post at the top of a thread tab, with its reactions and section tabs. */
export function RootPost({
  size = "standard",
  author,
  withAgent = false,
  timestamp,
  timestampTitle,
  afterTimestamp,
  status,
  notSynced = false,
  children,
  editor,
  attachments,
  reactions = [],
  reactionsDisabled = false,
  sectionCounts,
  showIssues = true,
  section = "replies",
  onSectionChange,
  onReact,
  onMakePublic,
  afterParentThread = false,
  className,
}: RootPostProps) {
  return (
    <article
      data-slot="root-post"
      className={cn(
        "flex shrink-0 flex-col",
        afterParentThread ? "pt-0" : "pt-4",
        threadPaddingX[size],
        className,
      )}
    >
      <ThreadHeader
        avatar={
          <ThreadAvatar person={author} size={size} withAgent={withAgent} />
        }
        name={author.name}
        isGitHub={author.isGitHub}
        cloudAgent={author.cloudAgent}
        viaPlugin={author.viaPlugin}
        timestampContent={author.timestampContent}
        transcribed={author.transcribed}
        timestamp={timestamp}
        timestampTitle={timestampTitle}
        afterTimestamp={afterTimestamp}
        status={status}
        notSynced={notSynced}
      />
      <ThreadPostContent
        slot="root-post"
        className="max-w-300"
        editor={editor}
        attachments={attachments}
      >
        {children}
      </ThreadPostContent>
      <div
        data-slot="root-post-reactions"
        className="flex flex-wrap gap-2 pt-4"
      >
        {reactions.map((reaction) => (
          <DescribedTooltip
            key={reaction.emoji}
            title={reactorNames(reaction.names ?? [], reaction.count)}
          >
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={reaction.mine}
              disabled={reactionsDisabled}
              focusableWhenDisabled={reactionsDisabled}
              className="aria-pressed:border-primary/30 aria-pressed:bg-primary/5 dark:aria-pressed:border-primary/20 dark:aria-pressed:bg-primary/10"
              onClick={() => onReact?.(reaction.emoji)}
            >
              {reaction.emoji} {reaction.count}
            </Button>
          </DescribedTooltip>
        ))}
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label="Add reaction"
          disabled={reactionsDisabled}
          onClick={() => onReact?.()}
        >
          <SmilePlusIcon />
        </Button>
        {status === "private" && onMakePublic ? (
          <Button variant="outline" size="sm" onClick={onMakePublic}>
            Make public
          </Button>
        ) : null}
      </div>
      <Tabs
        data-slot="root-post-section-tabs"
        className="pt-4"
        value={!showIssues && section === "issues" ? "replies" : section}
        onValueChange={(value: ThreadSection) => onSectionChange?.(value)}
      >
        <TabsList variant="line">
          {sections.map(({ value, label, Icon }) => {
            if (value === "issues" && !showIssues) return null;
            const count = sectionCounts[value];
            return (
              <TabsTrigger key={value} value={value}>
                <Icon />
                {label}
                {count === undefined ? null : (
                  <TabsCounter>{count}</TabsCounter>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>
    </article>
  );
}
