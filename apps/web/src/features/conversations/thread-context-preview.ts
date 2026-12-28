import type {
  ContextExcerpt,
  contextCommands,
} from "@work-system/protocol/context";
import {
  formatPostDate,
  formatTime,
  relativeTime,
} from "@work-system/ui/lib/date-time.ts";
import type {
  ThreadContextExcerpt,
  ThreadContextPart,
  ThreadContextPartData,
} from "@work-system/ui/patterns/agent/thread-context-dialog";
import type { ReactNode } from "react";

export const sections = {
  earlier: "preceding",
  body: "body",
  replies: "following",
} as const;
type Response = ReturnType<typeof contextCommands.getThread.output.parse>;
type Saved = NonNullable<Response["summaries"]["body"]>;

export interface ContextPreview {
  rows: ContextExcerpt[];
  saved?: Saved;
  changesSinceEdit?: number;
}

// Keep delivery envelopes out of both the query cache and the editor. Older
// servers assembled the automatic Earlier value by concatenating wire records.
export function contextPreview(
  result: Response,
  part: ThreadContextPart,
): ContextPreview {
  const key = sections[part];
  const rows = result.sections?.[key];
  const saved = result.summaries[key] ?? undefined;
  if (!rows) {
    if (!saved || (part === "earlier" && !saved.editedBy)) {
      return { rows: [] };
    }
    return {
      saved,
      rows: saved.summary
        ? [
            {
              kind: saved.editedBy ? "edited" : "summary",
              text: saved.summary,
              threadIds: part === "body" ? [result.threadId] : [],
            },
          ]
        : [],
      changesSinceEdit: result.summaries.preceding?.changesSinceEdit,
    };
  }
  return {
    rows,
    saved,
    changesSinceEdit: result.summaries.preceding?.changesSinceEdit,
  };
}

function isSaved(row: ContextExcerpt, saved: Saved | undefined) {
  return (
    !!saved &&
    !row.shared &&
    !row.private &&
    row.kind === (saved.editedBy ? "edited" : "summary") &&
    row.text === saved.summary &&
    (!row.at || Date.parse(row.at) === Date.parse(saved.updatedAt))
  );
}

function sourceTime(at: string | undefined, outside: boolean) {
  if (!at || !Number.isFinite(Date.parse(at))) return;
  if (!outside) return formatPostDate(at);
  const day = new Date(at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `${day} · ${formatTime(at)}`;
}

// A single post's Body summary can also appear in Replies. With only one
// source, require a matching saved Replies version before claiming coverage.
function replyMembership(
  rows: ContextExcerpt[],
  saved: Saved | undefined,
  threadId: string,
) {
  const counts = new Map<ContextExcerpt, number>();
  const covered = new Set<string>();
  for (const row of rows) {
    if (
      row.shared ||
      row.private ||
      (row.kind !== "summary" && row.kind !== "edited")
    )
      continue;
    const ids = new Set(row.threadIds);
    if (
      !ids.size ||
      ids.has(threadId) ||
      (ids.size === 1 && !isSaved(row, saved))
    )
      continue;
    counts.set(row, ids.size);
    for (const id of ids) covered.add(id);
  }
  return { counts, covered };
}

export function presentContext(
  { rows, saved, changesSinceEdit }: ContextPreview,
  part: ThreadContextPart,
  threadId: string,
  memberName: (id: string) => string | undefined,
  render: (markdown: string) => ReactNode,
  open: (id: string) => void,
): ThreadContextPartData {
  const membership =
    part === "replies" ? replyMembership(rows, saved, threadId) : undefined;
  const hasEdit = !!saved?.editedBy;
  const excerpts = rows.map((row, index): ThreadContextExcerpt => {
    const { kind, shared } = row;
    const id = String(index);
    const afterEdit =
      part === "earlier" &&
      hasEdit &&
      !shared &&
      (kind === "change" || kind === "removed")
        ? row.afterEdit
        : undefined;
    if (kind === "removed") return { id, kind, shared, afterEdit };
    const target = row.threadIds[0];
    const ownEdit = kind === "edited" && isSaved(row, saved);
    const count = membership?.counts.get(row);
    const outsideSummary = !!(
      membership?.covered.size &&
      !shared &&
      kind === "original" &&
      target &&
      row.threadIds.length === 1 &&
      target !== threadId &&
      !membership.covered.has(target)
    );
    return {
      id,
      kind,
      shared,
      afterEdit,
      ownEdit,
      private: row.private,
      content: render(row.text),
      author: row.author,
      at: sourceTime(row.at, outsideSummary),
      count,
      coversReplies: !!count,
      outsideSummary,
      // The selected Earlier edit is not itself one of its source posts.
      // Its ancestors are linked under Built from.
      onOpen:
        target && !(ownEdit && part === "earlier")
          ? () => open(target)
          : undefined,
    };
  });
  return {
    excerpts,
    hasEdit,
    hasEditableText: !!saved && (part === "earlier" || !!saved.summary.trim()),
    editedBy: saved?.editedBy ? memberName(saved.editedBy) : undefined,
    updatedAt: saved?.updatedAt
      ? relativeTime(saved.updatedAt).toLowerCase()
      : undefined,
    changesSinceEdit:
      part === "earlier" && hasEdit ? changesSinceEdit : undefined,
  };
}
