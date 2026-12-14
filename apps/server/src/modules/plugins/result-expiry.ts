import { pluginToolResults } from "@work-system/db/schema/plugins";
import { lt, sql } from "drizzle-orm";

const retentionMs = 168 * 60 * 60 * 1000;

export function unboundDeadline(createdAt: Date) {
  return createdAt.getTime() + retentionMs;
}

export function expiredUnboundResult() {
  // Older PG timestamps can contain microseconds. The host deadline uses milliseconds.
  const firstLiveMillisecond = new Date(Date.now() - retentionMs + 1);
  return sql`(${pluginToolResults.postId} is null and ${lt(pluginToolResults.createdAt, firstLiveMillisecond)})`;
}
