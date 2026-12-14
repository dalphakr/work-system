import { threads } from "@work-system/db/schema/conversations";
import { sql } from "drizzle-orm";

export const postedAt = sql`coalesce(${threads.publishedAt}, ${threads.createdAt})`;

// Rows written before publication started resetting edited_at can still carry a private edit.
export function postTimes(post: {
  createdAt: string;
  publishedAt: string | null;
  editedAt: string | null;
}) {
  return {
    posted_at: post.publishedAt ?? post.createdAt,
    updated_at:
      post.publishedAt &&
      post.editedAt &&
      Date.parse(post.editedAt) > Date.parse(post.publishedAt)
        ? post.editedAt
        : null,
  };
}
