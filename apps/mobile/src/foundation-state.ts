import type { Channel, FeedPost, Thread } from "./api";

function activity(channel: Pick<Channel, "latestPost">) {
  const time = Date.parse(channel.latestPost?.postedAt ?? "");
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

/** Keep the server's tie break, including when both rooms have no visible post. */
export function recentFirst(
  a: Pick<Channel, "latestPost">,
  b: Pick<Channel, "latestPost">,
) {
  const first = activity(a);
  const second = activity(b);
  return first === second ? 0 : second - first;
}

type Group = Pick<Channel, "joined" | "type" | "participants">;
export function matchesRecipients(room: Group, self: string, ids: string[]) {
  if (!room.joined || room.type !== "group_dm" || ids.length < 2) return false;
  const expected = new Set([self, ...ids]);
  return (
    expected.size === ids.length + 1 &&
    room.participants.length === expected.size &&
    room.participants.every((p) => p.active && expected.delete(p.id))
  );
}

export function supportsSubChannels(
  room: Pick<Channel, "joined" | "type" | "projectId">,
) {
  // channelPages also combines file discussions with project activity, even
  // when there are no child project channels. The setting is per member.
  return room.joined && room.type === "project" && !!room.projectId;
}

export function channelUnread(
  room: Pick<
    Channel,
    "joined" | "unread" | "unreadCount" | "unreadNotifications"
  >,
) {
  return (
    room.joined &&
    (room.unread || room.unreadCount > 0 || room.unreadNotifications > 0)
  );
}

export function locationLabel(value: string) {
  return value.replaceAll(" > ", " › ");
}

type Reply = Pick<Thread, "id" | "parentThreadId" | "deletedAt" | "isPrivate">;
export function lastPublicReply<T extends Reply>(threadId: string, rows: T[]) {
  return rows.findLast(
    (row) =>
      row.parentThreadId === threadId && !row.deletedAt && !row.isPrivate,
  );
}

/** A root mention also sets unread. Only a direct reply count can say how many are new. */
export function newReplies(
  post: Pick<FeedPost, "unread" | "replyCount"> & {
    unreadReplyCount?: number | null;
  },
) {
  const n = post.unreadReplyCount;
  return post.unread &&
    n &&
    Number.isInteger(n) &&
    n > 0 &&
    n <= post.replyCount
    ? n
    : 0;
}
