export type ChannelReadCursor = {
  at: string;
  createdAt?: string | null;
  id?: string | null;
  exclusive?: boolean;
};

export function channelReadCursorOf(
  room:
    | {
        lastReadAt: string | null;
        lastReadCreatedAt?: string | null;
        lastReadId?: string | null;
        lastReadExclusive?: boolean;
      }
    | null
    | undefined,
): ChannelReadCursor | null {
  if (!room?.lastReadAt) return null;
  return {
    at: room.lastReadAt,
    createdAt: room.lastReadCreatedAt ?? null,
    id: room.lastReadId ?? null,
    exclusive: room.lastReadExclusive ?? false,
  };
}

/**
 * 05 UR-01, UR-04: true when `post` is unread relative to `cursor`.
 * Compares the full (publishedAt, createdAt, id) tuple when cursor has ID+createdAt,
 * and falls back to timestamp-only comparison for legacy rows.
 */
export function isPostAfterReadCursor(
  post: { publishedAt?: string | null; createdAt: string; id: string },
  cursor: ChannelReadCursor | null | undefined,
): boolean {
  if (!cursor) return false;
  const postAt = Date.parse(post.publishedAt ?? post.createdAt);
  const curAt = Date.parse(cursor.at);
  if (postAt !== curAt) return postAt > curAt;
  if (!cursor.createdAt || !cursor.id) return false;
  const postCreated = Date.parse(post.createdAt);
  const curCreated = Date.parse(cursor.createdAt);
  if (postCreated !== curCreated) return postCreated > curCreated;
  if (post.id !== cursor.id) return post.id > cursor.id;
  return Boolean(cursor.exclusive);
}

/**
 * Returns true if cursor `next` is strictly earlier than `prev` (e.g., Mark as unread).
 */
export function isReadCursorEarlier(
  next: ChannelReadCursor,
  prev: ChannelReadCursor,
): boolean {
  const nextAt = Date.parse(next.at);
  const prevAt = Date.parse(prev.at);
  if (nextAt !== prevAt) return nextAt < prevAt;
  const nextCreated = next.createdAt
    ? Date.parse(next.createdAt)
    : Number.POSITIVE_INFINITY;
  const prevCreated = prev.createdAt
    ? Date.parse(prev.createdAt)
    : Number.POSITIVE_INFINITY;
  if (nextCreated !== prevCreated) return nextCreated < prevCreated;
  const nextId = next.id ?? "";
  const prevId = prev.id ?? "";
  if (nextId !== prevId) return nextId < prevId;
  return Boolean(next.exclusive) && !prev.exclusive;
}
