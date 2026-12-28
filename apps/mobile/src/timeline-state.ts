import { indexText } from "@work-system/markdown/quote-index";
import type { conversationCommands } from "@work-system/protocol/conversations";
import type { TextAnchor } from "@work-system/protocol/file-comments";
import type { Channel, CommandOutput, Thread } from "./api";
import { tokens, visibleText } from "./composer-text";
import { firstLine } from "./navigation";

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

// A reply anchored by search or by the opening read cursor remains the
// pagination target even when a later arrival moves the visible divider.
type Arrival = Pick<Thread, "id" | "authorId" | "deletedAt" | "isPrivate"> & {
  authorCloudAgent?: { id: string } | null;
};

export function firstIncomingReply(
  rows: readonly Arrival[],
  previousLast: string,
  memberId: string,
) {
  const index = rows.findLastIndex((row) => row.id === previousLast);
  if (index < 0) return;
  for (let i = index + 1; i < rows.length; i++) {
    const row = rows[i];
    if (
      row &&
      !row.deletedAt &&
      !row.isPrivate &&
      (row.authorId !== memberId || row.authorCloudAgent)
    )
      return row.id;
  }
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
