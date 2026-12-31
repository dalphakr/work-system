import { isDataChannel } from "@work-system/protocol/data-channels";
import type { Channel, Thread } from "./api";
import { tokens, visibleText } from "./composer-text";

type Message = Pick<
  Thread,
  | "publishedAt"
  | "parentThreadId"
  | "sendToChannel"
  | "subChannel"
  | "channelId"
  | "deletedAt"
  | "isPrivate"
  | "type"
>;

// The member who connected an Agent is not the author of its messages.
export function canEdit(
  post: Pick<
    Thread,
    | "authorId"
    | "transcription"
    | "authorAgent"
    | "authorCloudAgent"
    | "githubAuthor"
    | "type"
    | "deletedAt"
    | "isPrivate"
  >,
  memberId: string,
) {
  return (
    post.authorId === memberId &&
    !post.transcription &&
    !post.githubAuthor &&
    (!post.authorAgent || post.isPrivate) &&
    !post.authorCloudAgent &&
    !post.deletedAt &&
    post.type === "thread"
  );
}

// channel.markRead needs a real position in the source channel. Authorship
// is irrelevant. File and data discussions have separate read positions.
export function canMarkUnread(
  post: Message,
  channel?: Pick<Channel, "id" | "type" | "joined">,
) {
  return (
    !!channel &&
    channel.id === post.channelId &&
    (channel.joined ||
      channel.type === "file" ||
      isDataChannel(channel.type)) &&
    !post.isPrivate &&
    !post.deletedAt &&
    post.type !== "activity" &&
    !!post.publishedAt &&
    !post.subChannel &&
    (!post.parentThreadId || post.sendToChannel)
  );
}

export function messageExcerpt(body: string, origin: string) {
  const line = body.trim().split(/\r?\n/, 1)[0];
  if (!line) return "";
  const first = line.includes("](attachment://")
    ? tokens(line, origin)[0]
    : undefined;
  if (
    first?.kind === "attachment" &&
    first.start === 0 &&
    first.end === line.length
  )
    return line.startsWith("!") ? "Image" : first.label;
  return visibleText(line, origin)
    .replace(/^(?:>\s*|#+\s+)|[*_~`]/g, "")
    .trim();
}

// Count visible characters before truncation. Titles elsewhere are already
// clipped in UTF-16 units, which can split emoji and hide the ellipsis.
function quoteTarget(line: string) {
  if (line.length <= 80) return line;
  if (typeof Intl.Segmenter === "function") {
    const parts = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    }).segment(line);
    let count = 0;
    let end = 0;
    for (const part of parts) {
      if (++count === 80) end = part.index;
      if (count === 81) return `${line.slice(0, end).trimEnd()}…`;
    }
    return line;
  }
  const chars = Array.from(line);
  return chars.length > 80 ? `${chars.slice(0, 79).join("").trimEnd()}…` : line;
}

export function deleteDescription(
  post: Pick<Thread, "body" | "replyCount">,
  origin: string,
) {
  const line = messageExcerpt(post.body, origin);
  const snippet = quoteTarget(line);
  return (
    (snippet ? `“${snippet}”\n` : "") +
    (post.replyCount
      ? "This can't be undone. Replies will stay, and this thread will show as deleted."
      : "This can't be undone.")
  );
}

// Keep the start of a long post visible. The actual dialog and scrollport
// bounds already account for text scaling, keyboard and system insets.
export function deleteScrollOffset(
  row: Pick<DOMRect, "top" | "bottom" | "height">,
  alert: Pick<DOMRect, "top" | "bottom">,
  port: Pick<DOMRect, "top" | "bottom">,
  remaining: number,
) {
  const above = alert.top - 12;
  const below = alert.bottom + 12;
  if (row.bottom <= above || row.top >= below) return 0;
  const height = Math.min(row.height, 160);
  const up = row.top + height - above;
  if (above - port.top - 8 >= height && up >= 0 && remaining >= up) return up;
  if (row.top < above && up < 0) return 0;
  return row.top - Math.min(below, port.bottom - 8 - height);
}
