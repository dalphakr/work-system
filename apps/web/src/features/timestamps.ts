import type { ConversationThread } from "@work-system/protocol/conversations";
import {
  type DateTimeInput,
  formatExactDateTime,
  formatPostDate,
  formatTime,
  relativeTime,
} from "@work-system/ui/lib/date-time.ts";

type RowSize = "standard" | "compact" | "floating";
export function postTimestamp(
  value: DateTimeInput,
  edited = false,
  size?: RowSize,
) {
  return {
    timestamp:
      formatPostDate(value, !!size && size !== "standard") +
      (edited ? " (edited)" : ""),
    timestampTitle: formatExactDateTime(value),
  };
}

export function activityTimestamp(value: DateTimeInput, edited = false) {
  return {
    timestamp: relativeTime(value) + (edited ? " (edited)" : ""),
    timestampTitle: formatExactDateTime(value),
  };
}

type PostTime = Pick<
  ConversationThread,
  "isPrivate" | "editedAt" | "publishedAt" | "createdAt"
>;

export function editedAfterPublication(post: PostTime) {
  return (
    !post.isPrivate &&
    !!post.editedAt &&
    Date.parse(post.editedAt) > Date.parse(post.publishedAt ?? post.createdAt)
  );
}

export function threadTimestamp(post: PostTime, size?: RowSize) {
  return postTimestamp(
    post.publishedAt ?? post.createdAt,
    editedAfterPublication(post),
    size,
  );
}

/** A day header already supplies the date, including for queued posts. */
export function timelineTimestamp(
  post: PostTime | Pick<PostTime, "createdAt">,
) {
  const value =
    "publishedAt" in post
      ? (post.publishedAt ?? post.createdAt)
      : post.createdAt;
  return {
    timestamp:
      formatTime(value) +
      ("isPrivate" in post && editedAfterPublication(post) ? " (edited)" : ""),
    timestampTitle: formatExactDateTime(value),
  };
}
