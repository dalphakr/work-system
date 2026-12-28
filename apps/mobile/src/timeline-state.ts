import { indexText } from "@work-system/markdown/quote-index";
import type { conversationCommands } from "@work-system/protocol/conversations";
import type { TextAnchor } from "@work-system/protocol/file-comments";
import type { Channel, CommandOutput, Thread } from "./api";
import { tokens, visibleText } from "./composer-text";
import { firstLine } from "./navigation";
import { isPostAfterReadCursor } from "./read-cursor";

export type Related = CommandOutput<
  typeof conversationCommands.listFiles
>["files"][number];

// File channels keep the full repository path in name, including after a rename.
// folderPath is already part of that path. Other kinds of channel have no file.
export function discussionFile(
  channel: Pick<Channel, "type" | "name" | "projectId">,
  project?: string,
): Related | undefined {
  if (channel.type !== "file" || !channel.projectId || !channel.name) return;
  return {
    projectId: channel.projectId,
    project: project ?? "",
    path: channel.name,
    mentionCount: 0,
  };
}

export function relatedFiles(
  original: Related | undefined,
  mentions: readonly Related[],
) {
  if (!original) return mentions;
  const others: Related[] = [];
  let source = original;
  for (const file of mentions) {
    if (file.projectId === original.projectId && file.path === original.path)
      source = file;
    else others.push(file);
  }
  return [source, ...others];
}

export function passageLine(anchor: TextAnchor, text: string) {
  const index = indexText(text);
  const match = index.find(anchor);
  return match ? index.lineAt(match.start) : undefined;
}

// First entry into another section keeps the visible original but never skips
// that section's first row. A recorded position, including zero, takes priority.
export function sectionTop(
  saved: number | undefined,
  current: number,
  tabs: number,
) {
  return Math.max(0, saved ?? Math.min(current, tabs));
}

export function tabOffset(
  current: number,
  width: number,
  left: number,
  tabWidth: number,
  gutter: number,
) {
  const start = Math.max(0, left - gutter);
  const end = left + tabWidth + gutter - width;
  return Math.min(Math.max(current, end), start);
}

type Arrival = Pick<Thread, "id" | "authorId" | "deletedAt" | "isPrivate"> & {
  authorCloudAgent?: { id: string } | null;
};

function incoming(row: Arrival, memberId: string) {
  return (
    !row.deletedAt &&
    !row.isPrivate &&
    (row.authorId !== memberId || !!row.authorCloudAgent)
  );
}

export function firstIncomingReply(
  rows: readonly Arrival[],
  previousLast: string,
  memberId: string,
) {
  const index = rows.findLastIndex((row) => row.id === previousLast);
  if (index < 0) return;
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row && incoming(row, memberId)) return row.id;
  }
}

export type TimelinePost = Arrival & Pick<Thread, "publishedAt" | "createdAt">;

// Undefined is an unobserved window (including history), null a live empty
// list. A full page can roll over without retaining the previous last ID.
export function liveArrival(
  rows: readonly TimelinePost[],
  previous: TimelinePost | null | undefined,
  memberId: string,
) {
  if (previous === undefined || previous?.id === rows.at(-1)?.id) return;
  if (!previous) return rows.find((row) => incoming(row, memberId))?.id;
  const cursor = {
    at: previous.publishedAt ?? previous.createdAt,
    createdAt: previous.createdAt,
    id: previous.id,
  };
  const last = rows.at(-1);
  if (!last || !isPostAfterReadCursor(last, cursor)) return;
  if (rows.some((row) => row.id === previous.id))
    return firstIncomingReply(rows, previous.id, memberId);
  return rows.find(
    (row) => isPostAfterReadCursor(row, cursor) && incoming(row, memberId),
  )?.id;
}

export function tabsAtEdge(following: boolean, offset: number, height: number) {
  // Once the label has passed the top edge the strip scrolls away as usual.
  return following && offset >= -height / 2 && offset <= 8;
}

export function readingEnd(
  port: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">,
) {
  return port.scrollHeight - port.clientHeight - port.scrollTop <= 1;
}

// WebKit can clamp the offset at an intermediate, taller viewport and
// deliver only a scroll event once the composer has its original size.
export function readingChange(
  before: { top: number; height: number; extent: number },
  port: Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">,
  composerFrame: boolean,
) {
  if (!port.clientHeight) return "none";
  if (
    before.height !== port.clientHeight ||
    before.extent !== port.scrollHeight
  )
    return "resize";
  if (before.top === port.scrollTop) return "none";
  if (composerFrame && port.scrollTop < before.top && !readingEnd(port))
    return "clamp";
  return "scroll";
}

// Keep the lower reading edge stable as the dock changes size. Zero is an
// intentional stop at the beginning of the stream, even on short screens.
export function readingTop(
  top: number,
  previousHeight: number,
  height: number,
  shift: number,
) {
  return Math.max(0, top + shift + (top <= 1 ? 0 : previousHeight - height));
}

// Reclaim only the slack that makes a whole previously visible passage fit.
// A tall passage can scroll freely across the top edge.
export function passageSlack(height: number, body: number, gap: number) {
  const room = height - body - 8;
  return room >= 8 && gap > room ? gap - room : 0;
}

export function visiblePost(
  row: Pick<DOMRect, "top" | "bottom" | "height">,
  top: number,
  bottom: number,
) {
  return (
    Math.min(row.bottom, bottom) - Math.max(row.top, top) >=
      Math.min(28, row.height * 0.4) && row.height > 0
  );
}

export function threadFirstLine(body: string, origin: string) {
  const line = body.trim().split(/\r?\n/, 1)[0];
  if (!line) return "Thread";
  const first = line.includes("attachment://")
    ? tokens(line, origin)[0]
    : undefined;
  // An attachment's name is already plain text. Keep underscores in names.
  const title =
    first?.kind === "attachment" &&
    first.start === 0 &&
    first.end === line.length
      ? line.startsWith("!")
        ? "Image"
        : first.label
      : firstLine(visibleText(line, origin));
  return Array.from(title).slice(0, 80).join("");
}

export function canSuggestIssue(
  channel: Pick<Channel, "projectId" | "type" | "canPost" | "archived">,
  post: Pick<
    Thread,
    "type" | "deletedAt" | "parentLocationKind" | "dataReviewDiscussion"
  >,
  underPullRequest: boolean,
) {
  return (
    !!channel.projectId &&
    channel.type === "project" &&
    channel.canPost &&
    !channel.archived &&
    !post.deletedAt &&
    post.type === "thread" &&
    !underPullRequest &&
    post.parentLocationKind !== "pull-request" &&
    !post.dataReviewDiscussion
  );
}
