import type { QuoteIndex, Span } from "@work-system/markdown/quote-index";
import {
  pluginBridge,
  pluginBridgeResults,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import type { connectHost } from "./bridge";

const list = "work-system/comments.list";
const compose = "work-system/comments.compose";
const open = "work-system/comments.open";
const setOutdated = "work-system/comments.setOutdated";
type Host = Pick<ReturnType<typeof connectHost>, "request">;
export type FileComment = z.output<
  (typeof pluginBridgeResults)[typeof list]
>["comments"][number];
export type CommentSelection = z.input<(typeof pluginBridge)[typeof compose]>;
export type CommentGesture = z.input<
  (typeof pluginBridge)[typeof open]
>["gesture"];

export function locateComments(
  comments: readonly FileComment[],
  index: QuoteIndex,
) {
  const located: { comment: FileComment; span: Span }[] = [];
  const outdated: string[] = [];
  for (const comment of comments) {
    if (!comment.anchor || !("text" in comment.anchor)) continue;
    const span = index.find(comment.anchor.text);
    if (span) located.push({ comment, span });
    else outdated.push(comment.id);
  }
  return { located, outdated };
}

export type ClientRectLike = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export type CommentTooltipPreview = {
  author: string;
  baseAuthor: string;
  firstLine: string | null;
  primaryId: string;
  additionalCount: number;
};

export function hitCommentsAt<
  T extends {
    range: {
      getClientRects(): ArrayLike<ClientRectLike> | Iterable<ClientRectLike>;
    };
  },
>(
  hits: readonly T[],
  x: number,
  y: number,
): { hit: T; rect: ClientRectLike }[] {
  const matched: { hit: T; rect: ClientRectLike }[] = [];
  for (const hit of hits) {
    for (const rect of Array.from(hit.range.getClientRects())) {
      if (
        x >= rect.left &&
        x <= rect.right &&
        y >= rect.top &&
        y <= rect.bottom
      ) {
        matched.push({ hit, rect });
        break;
      }
    }
  }
  return matched;
}

export function overlapRect(rects: readonly ClientRectLike[]): ClientRectLike {
  if (!rects.length) return { left: 0, top: 0, right: 0, bottom: 0 };
  let left = Number.NEGATIVE_INFINITY;
  let top = Number.NEGATIVE_INFINITY;
  let right = Number.POSITIVE_INFINITY;
  let bottom = Number.POSITIVE_INFINITY;
  for (const rect of rects) {
    if (rect.left > left) left = rect.left;
    if (rect.top > top) top = rect.top;
    if (rect.right < right) right = rect.right;
    if (rect.bottom < bottom) bottom = rect.bottom;
  }
  return {
    left,
    top,
    right: Math.max(left, right),
    bottom: Math.max(top, bottom),
  };
}

function commentTimestamp(createdAt: string): number {
  const time = Date.parse(createdAt);
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

export function compareMostRecentComment(
  left: Pick<FileComment, "id" | "createdAt">,
  right: Pick<FileComment, "id" | "createdAt">,
): number {
  const leftTime = commentTimestamp(left.createdAt);
  const rightTime = commentTimestamp(right.createdAt);
  if (leftTime !== rightTime) return rightTime > leftTime ? 1 : -1;
  if (left.id === right.id) return 0;
  return right.id > left.id ? 1 : -1;
}

export function commentAuthorDisplayName(
  comment: Pick<FileComment, "authorName" | "githubAuthor">,
): string {
  const name = comment.authorName?.trim();
  if (name) return name;
  const login = comment.githubAuthor?.login?.trim();
  if (login) return login;
  return "";
}

export function commentTooltipPreview(
  comments: readonly Pick<
    FileComment,
    "id" | "createdAt" | "authorName" | "githubAuthor" | "firstLine"
  >[],
): CommentTooltipPreview | null {
  if (!comments.length) return null;
  const unique = new Map<
    string,
    Pick<
      FileComment,
      "id" | "createdAt" | "authorName" | "githubAuthor" | "firstLine"
    >
  >();
  for (const item of comments) {
    if (!unique.has(item.id)) unique.set(item.id, item);
  }
  const ordered = [...unique.values()].sort(compareMostRecentComment);
  const primary = ordered[0];
  if (!primary) return null;
  const additionalCount = ordered.length - 1;
  const baseAuthor = commentAuthorDisplayName(primary);
  const author =
    additionalCount > 0
      ? baseAuthor
        ? `${baseAuthor} +${additionalCount}`
        : `+${additionalCount}`
      : baseAuthor;
  const rawFirstLine = primary.firstLine.replace(/\r$/, "").trim();
  const firstLine = rawFirstLine.length > 0 ? rawFirstLine : null;
  if (!author && !firstLine) return null;
  return {
    author,
    baseAuthor,
    firstLine,
    primaryId: primary.id,
    additionalCount,
  };
}

export function fileComments(
  bridge: Host,
  apply: (rows: readonly FileComment[] | null, reason?: "unavailable") => void,
) {
  let generation = 0;
  let retired = false;
  let reported = "";
  let reporting = false;
  let pending: string[] | undefined;

  function clear() {
    generation++;
    pending = undefined;
    apply(null);
  }

  async function sendOutdated() {
    if (retired || reporting || !pending) return;
    const threadIds = pending;
    pending = undefined;
    const key = JSON.stringify(threadIds);
    if (key === reported) return;
    reporting = true;
    try {
      await bridge.request(
        setOutdated,
        pluginBridge[setOutdated].parse({ threadIds }),
      );
      reported = key;
    } catch {
      // The host retires its frame state when the read grant closes.
    } finally {
      reporting = false;
      if (pending) void sendOutdated();
    }
  }

  return {
    async refresh() {
      if (retired) return;
      clear();
      const requested = generation;
      try {
        const response = await bridge.request(list, {});
        if (requested === generation)
          apply(pluginBridgeResults[list].parse(response).comments);
      } catch {
        if (requested === generation) apply(null, "unavailable");
      }
    },
    report(threadIds: readonly string[]) {
      pending = [...new Set(threadIds)].sort();
      void sendOutdated();
    },
    async compose(selection: CommentSelection) {
      if (!retired)
        await bridge.request(compose, pluginBridge[compose].parse(selection));
    },
    open(
      threadIds: readonly string[],
      gesture: CommentGesture,
      x: number,
      y: number,
    ) {
      if (!retired && threadIds.length)
        void bridge
          .request(open, pluginBridge[open].parse({ threadIds, gesture, x, y }))
          .catch(() => {});
    },
    clear,
    dispose() {
      retired = true;
      clear();
    },
  };
}
