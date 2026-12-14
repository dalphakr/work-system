import type {
  ChannelEventItem,
  ConversationThread,
} from "@work-system/protocol/conversations";
import type { listFileActivity } from "@work-system/protocol/file-activity";
import type { z } from "zod";
import { CommandError, refusedInput } from "../../api.ts";

// 0.1.1221 sends only the Zod message, without its issue path, on the wire.
export function rejectsThreadFeedOption(error: unknown) {
  return (
    error instanceof CommandError &&
    error.status === 400 &&
    error.code === "invalid_input" &&
    refusedInput(error) === 'Invalid option: expected one of "events"|"hidden"'
  );
}

export type FileActivity = z.output<
  typeof listFileActivity.output
>["items"][number];
type FeedItem =
  | { kind: "post"; post: ConversationThread; at: number }
  | { kind: "activity"; activity: FileActivity; at: number }
  | { kind: "channel-event"; event: ChannelEventItem; at: number };

// The channel read cursor and its New divider only count its own posts (C-25, DM-19).
export function isChannelReadPost(
  row: ConversationThread,
  channelId: string | undefined,
): row is ConversationThread & { publishedAt: string } {
  return row.channelId === channelId && !row.activity && !!row.publishedAt;
}

// Both streams start at their newest page, or around the same time after a
// date jump (01 C-14). Render their common loaded window so fetching a page on
// either side never exposes a gap in the middle of the channel.
export function channelFeedItems(
  posts: readonly ConversationThread[],
  activity: readonly FileActivity[],
  morePosts: boolean,
  moreActivity: boolean,
  morePostsAfter = false,
  moreActivityAfter = false,
  channelEvents: readonly ChannelEventItem[] = [],
): FeedItem[] {
  const entries: FeedItem[] = [];
  const seenPosts = new Set<string>();
  const seenActivity = new Set<string>();
  let firstPost = Infinity;
  let firstActivity = Infinity;
  let lastPost = -Infinity;
  let lastActivity = -Infinity;
  for (const post of posts) {
    if (seenPosts.has(post.id)) continue;
    seenPosts.add(post.id);
    const at = Date.parse(post.publishedAt ?? post.createdAt);
    firstPost = Math.min(firstPost, at);
    lastPost = Math.max(lastPost, at);
    entries.push({ kind: "post", post, at });
  }
  // Project events share the thread cursor. Repeated activity on one thread
  // has distinct event IDs and must keep every occurrence.
  const seenEvents = new Set<string>();
  for (const event of channelEvents) {
    if (seenEvents.has(event.id)) continue;
    seenEvents.add(event.id);
    const at = Date.parse(event.postedAt);
    firstPost = Math.min(firstPost, at);
    lastPost = Math.max(lastPost, at);
    entries.push({ kind: "channel-event", event, at });
  }
  for (const event of activity) {
    if (seenActivity.has(event.threadId)) continue;
    seenActivity.add(event.threadId);
    const at = Date.parse(event.postedAt);
    firstActivity = Math.min(firstActivity, at);
    lastActivity = Math.max(lastActivity, at);
    entries.push({ kind: "activity", activity: event, at });
  }
  const from = Math.max(
    morePosts ? firstPost : -Infinity,
    moreActivity ? firstActivity : -Infinity,
  );
  const to = Math.min(
    morePostsAfter ? lastPost : Infinity,
    moreActivityAfter ? lastActivity : Infinity,
  );
  return entries
    .filter((e) => e.at >= from && e.at <= to)
    .sort((a, b) => {
      if (a.at !== b.at) return a.at - b.at;
      if (a.kind === "activity")
        return b.kind === "activity"
          ? a.activity.threadId.localeCompare(b.activity.threadId)
          : -1;
      if (b.kind === "activity") return 1;
      if (a.kind === "post" && b.kind === "post") return 0;
      const created =
        (a.kind === "post" ? Date.parse(a.post.createdAt) : a.at) -
        (b.kind === "post" ? Date.parse(b.post.createdAt) : b.at);
      if (created) return created;
      const aid = a.kind === "post" ? a.post.id : a.event.id;
      const bid = b.kind === "post" ? b.post.id : b.event.id;
      return aid < bid ? -1 : aid > bid ? 1 : 0;
    });
}
