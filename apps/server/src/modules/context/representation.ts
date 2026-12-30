import { createHash } from "node:crypto";
import type { ContextFact } from "@work-system/db/schema/context";
import type {
  ContextByline,
  ContextExcerpt,
  DataContextLocation,
} from "@work-system/protocol/context";
import { postTimes } from "../../post-times.ts";
import type { ContextDependency } from "../agent-runs/context-access.ts";
import { type LinkRange, neutralMarkdown } from "./conversation-content.ts";
import { type Activity, iso, type Post } from "./data.ts";
import { publicBody } from "./memory-sources.ts";
import { priority, type Role } from "./scope.ts";

export type Piece = {
  text: string;
  kind:
    | "post"
    | "recent"
    | "event"
    | "summary"
    | "discussion"
    | "channel"
    | "file";
  ids: string[];
  priority: number;
  version?: string;
  summarized?: boolean;
  // Bounds for abridging text without cutting tags or source attributes.
  content?: { start: number; end: number };
  shared?: string;
  // Only a verified receiving card can point to a separate source block.
  forwards?: string;
  sharedOpening?: string;
  protectedIds?: string[];
  journalIds?: string[];
  editHolder?: string;
  // Internal only. A range is relative to content, before budget clipping.
  links?: LinkRange[];
  location?: DataContextLocation;
  edit?: ContextDependency;
  additionalEdits?: ContextDependency[];
  excerptKind?: ContextExcerpt["kind"];
  author?: string;
  at?: string;
  changeHolder?: string;
  changes?: ContextExcerpt[];
  omission?: string;
  part?: "earlier" | "body" | "replies";
  abridged?: boolean;
  viewerPrivate?: boolean;
  leftOutCount?: number;
  // Request-local alternative for member previews only. Both strings
  // pass through the same link authorization before either can be read.
  previewText?: string;
  selectedFacts?: ContextFact[];
  changedSummaries?: string[];
};
export const attr = (value: string | number) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

export function wrapped(
  head: string,
  body: string,
  tail: string,
  meta: Omit<Piece, "text" | "content">,
): Piece {
  return {
    ...meta,
    text: head + body + tail,
    content: { start: head.length, end: head.length + body.length },
  };
}

export function postPiece(
  p: Post,
  role: Role,
  options: {
    summary?: string | null;
    revision?: Date | null;
    edited?: boolean;
    direct?: boolean;
    visibleIds?: ReadonlySet<string>;
  } = {},
) {
  const { summary, revision, edited, direct } = options;
  const times = postTimes(p);
  const values: Record<string, string | number | null> = {
    id: p.id,
    // A visible reply may remain after its protected parent was removed
    // from this reader's scope. Do not reconstruct that reference.
    parent:
      p.parentId && options.visibleIds?.has(p.parentId) ? p.parentId : null,
    depth: p.path.length,
    author: p.author ?? p.authorId,
    posted_at: iso(times.posted_at),
    updated_at: times.updated_at ? iso(times.updated_at) : null,
    visibility: p.public ? "public" : "private",
    type: p.type,
    agent: p.agent,
    issue: p.issueNumber,
    issue_title: p.issueTitle ? neutralMarkdown(p.issueTitle) : null,
    issue_status: p.issueStatus,
    pr: p.prNumber,
    pr_title: p.prTitle ? neutralMarkdown(p.prTitle) : null,
    pr_state: p.prState,
    relation: role === "later" ? "later_update" : null,
    summarized: summary ? "true" : null,
  };
  const head = Object.entries(values)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}="${attr(v ?? "")}"`)
    .join(" ");
  return wrapped(
    `<thread ${head}>\n`,
    p.deletedAt ? "[deleted]" : (summary ?? publicBody(p)),
    "\n</thread>",
    {
      kind: role === "recent" ? "recent" : "post",
      ids: [p.id],
      version: digest([p, revision]),
      priority: priority(role, p, direct),
      summarized: Boolean(summary),
      excerptKind: p.deletedAt
        ? "removed"
        : role === "later"
          ? "change"
          : summary
            ? edited
              ? "edited"
              : "summary"
            : "original",
      author:
        p.deletedAt || summary ? undefined : (p.agent ?? p.author ?? undefined),
      at: iso(p.deletedAt ?? revision ?? times.updated_at ?? times.posted_at),
    },
  );
}

export function eventPiece(
  e: Activity,
  represented: boolean,
  live: boolean,
): Piece {
  const channel = e.channelName ? `#${e.channelName}` : e.channelId;
  const parent = e.parentId ? ` to ${e.parentId}` : "";
  const title =
    !represented && e.title
      ? ` [${attr(e.titlePrefix ? `${e.titlePrefix}: ${e.title}` : e.title)}]`
      : "";
  return {
    kind: "event",
    excerptKind: !live ? "removed" : undefined,
    priority: 8,
    ids: e.threadId ? [e.threadId] : [],
    version: digest([
      e.sequence,
      e.action,
      e.threadId,
      e.preview,
      e.title,
      e.channelId,
    ]),
    text: `${e.at} ${attr(e.author)} ${e.action} ${e.threadId ?? "summary"}${parent} in ${attr(channel)}${title}${!represented && e.preview ? `: ${attr(e.preview)}` : ""}`,
  };
}

export function shareStart(
  id: string,
  destination?: { discussion?: string; card: string },
  forwards = false,
) {
  const role = forwards
    ? ' role="forwarding_discussion"'
    : destination?.discussion
      ? ' role="upstream_discussion"'
      : "";
  const into = destination
    ? ` shared_into="${attr(destination.discussion ?? "current")}"`
    : "";
  const via =
    destination && destination.card !== destination.discussion
      ? ` via="${attr(destination.card)}"`
      : "";
  return `<shared_from thread="${attr(id)}"${role}${into}${via}>`;
}

const shareEnd = "</shared_from>";
export const shareWrapperLength = (opening?: string) =>
  opening ? opening.length + shareEnd.length + 2 : 0;
export const openingOf = (piece: Piece) =>
  piece.shared ? (piece.sharedOpening ?? shareStart(piece.shared)) : undefined;

// A source can span many pieces. Keep one frame around the retained subset,
// even when a budget or a delta removes its first or last piece.
export function renderPieces(items: Piece[]) {
  const lines: string[] = [];
  let shared: string | undefined;
  for (const p of items) {
    const opening = openingOf(p);
    if (shared !== opening) {
      if (shared) lines.push(shareEnd);
      shared = opening;
      if (shared) lines.push(shared);
    }
    lines.push(p.text);
  }
  if (shared) lines.push(shareEnd);
  return lines.join("\n");
}

export function pieceContent(piece: Piece, preview = false) {
  if (preview && piece.previewText !== undefined) return piece.previewText;
  const bounds = piece.content;
  return bounds ? piece.text.slice(bounds.start, bounds.end) : "";
}

// The boundaries come from the serializer, never from parsing user-authored
// markup. In particular, a literal closing tag in Markdown is ordinary text.
export function excerpts(
  pieces: Piece[],
  confirmedEarlier?: string,
  preview = false,
): ContextExcerpt[] {
  return pieces.flatMap((p): ContextExcerpt[] => {
    const shared = p.shared ? { shared: true } : {};
    if (p.changes) {
      // Only an actual diff against this selected holder establishes
      // causality. Shared or inherited changes keep their neutral kind.
      const own =
        !!confirmedEarlier && p.changeHolder === confirmedEarlier && !p.shared;
      return p.changes.map(({ afterEdit: _, ...change }) => ({
        ...change,
        ...shared,
        ...(own &&
          !change.shared &&
          (change.kind === "change" || change.kind === "removed") && {
            afterEdit: true as const,
          }),
      }));
    }
    if (!p.content) return [];
    const text = pieceContent(p, preview);
    if (!text && (p.kind === "channel" || (preview && p.summarized))) return [];
    return [
      {
        kind:
          p.excerptKind ??
          (p.summarized || p.kind === "channel" ? "summary" : "original"),
        text: p.excerptKind === "removed" ? "" : text,
        threadIds: p.ids,
        ...shared,
        ...(p.viewerPrivate && { private: true }),
        author: p.author,
        at: p.at,
      },
    ];
  });
}

// Boundaries refer to the final Markdown, including any link substitutions.
// Never assign a generated, mixed or manually edited range to one author.
export function earlierBylines(pieces: Piece[], posts: Post[]) {
  if (!pieces.length) return;
  const byId = new Map(posts.map((p) => [p.id, p]));
  const bylines: ContextByline[] = [];
  for (const piece of pieces) {
    const id = piece.ids[0];
    const post = id && byId.get(id);
    if (
      !post ||
      piece.ids.length !== 1 ||
      piece.summarized ||
      piece.shared ||
      piece.changes ||
      !post.public ||
      post.deletedAt ||
      post.agent ||
      post.kind === "answer" ||
      post.type === "activity" ||
      !post.author
    )
      return;
    const codeUnits = earlierMarkdown([piece], true).length;
    if (!codeUnits) return;
    bylines.push({
      threadId: post.id,
      author: post.author,
      postedAt: iso(postTimes(post).posted_at),
      codeUnits,
    });
  }
  return bylines;
}

export function earlierMarkdown(pieces: Piece[], preview = false) {
  return excerpts(pieces, undefined, preview)
    .filter((p) => !p.shared && p.kind !== "removed")
    .map((p) => neutralMarkdown(p.text))
    .join("\n\n");
}
