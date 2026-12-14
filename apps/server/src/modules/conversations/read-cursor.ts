import { threads } from "@work-system/db/schema/conversations";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { sql } from "drizzle-orm";

export type ChannelReadCursor = {
  lastReadAt: string;
  lastReadCreatedAt: string | null;
  lastReadId: string | null;
  lastReadExclusive: boolean;
};

/** 01 C-02, 05 UR-11, UR-12: file and data comment channels track reads outside channel_members. */
export function usesSeparateChannelReads(type: string) {
  return type === "file" || isDataChannel(type);
}

/**
 * 05 UR-01, UR-04: matches published timeline posts strictly after an inclusive
 * cursor (or at/after an exclusive Mark-as-unread cursor). Legacy time-only rows
 * (null created_at/id) compare published_at > last_read_at.
 */
export function isUnreadAfterCursor(cursor: ChannelReadCursor) {
  if (cursor.lastReadCreatedAt && cursor.lastReadId) {
    return cursor.lastReadExclusive
      ? sql`(${threads.publishedAt}, ${threads.createdAt}, ${threads.id}) >= (${cursor.lastReadAt}::timestamptz, ${cursor.lastReadCreatedAt}::timestamptz, ${cursor.lastReadId})`
      : sql`(${threads.publishedAt}, ${threads.createdAt}, ${threads.id}) > (${cursor.lastReadAt}::timestamptz, ${cursor.lastReadCreatedAt}::timestamptz, ${cursor.lastReadId})`;
  }
  return sql`${threads.publishedAt} > ${cursor.lastReadAt}::timestamptz`;
}
