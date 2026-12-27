import {
  type channelMembers,
  threads,
} from "@work-system/db/schema/conversations";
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
export function isUnreadAfterCursor(
  cursor:
    | ChannelReadCursor
    | Pick<typeof channelMembers, keyof ChannelReadCursor>,
) {
  const afterTime = sql`${threads.publishedAt} > ${cursor.lastReadAt}::timestamptz`;
  if (!cursor.lastReadCreatedAt || !cursor.lastReadId) return afterTime;
  const post = sql`(${threads.publishedAt}, ${threads.createdAt}, ${threads.id})`;
  const position = sql`(${cursor.lastReadAt}::timestamptz, ${cursor.lastReadCreatedAt}::timestamptz, ${cursor.lastReadId})`;
  const after = sql`${post} > ${position}`;
  const from = sql`${post} >= ${position}`;
  if (typeof cursor.lastReadExclusive === "boolean")
    return cursor.lastReadExclusive ? from : after;
  // A joined membership supplies columns, so choose the boundary per row.
  return sql`case
    when ${cursor.lastReadCreatedAt} is null or nullif(${cursor.lastReadId}, '') is null then ${afterTime}
    when ${cursor.lastReadExclusive} then ${from}
    else ${after} end`;
}
