import { visibleText } from "./composer-text";
import type { summaryRows } from "./post-data-read";
import type { Discussion } from "./post-issue-links";

type Rows = ReturnType<typeof summaryRows>;
type Stage = Discussion["state"];

export type PullStatus =
  | Stage
  | "applying"
  | "failed"
  | "partial-failure"
  | "partial"
  | "approval"
  | "approved";

export function pullStatus(
  stage: Stage,
  rows?: Rows,
  fileState?: NonNullable<Discussion["file"]>["state"],
) {
  // A file merge can precede the next reply summary. The review state
  // describes the data alone, so it cannot undo a confirmed file merge.
  const file = fileState ?? rows?.state;
  const filesMerged =
    file === "files_merged" ||
    (stage === "data-not-applied" && file !== "merged");
  const status = (): PullStatus => {
    if (file === "merged" || stage === "merged") return "merged";
    if (!filesMerged) {
      if (file === "closed" || stage === "closed") return "closed";
      if (file === "draft" || stage === "draft") return "draft";
    }
    if (rows?.applying) return filesMerged ? "applying" : "merging";
    if (rows?.failed) return rows.applied ? "partial-failure" : "failed";
    if (rows?.receiptConflict || (filesMerged && rows?.conflict))
      return "data-conflicts";
    if (rows?.applied) return "partial";
    if (!filesMerged) return stage;
    if (rows?.awaiting) return "approval";
    if (rows?.approved) return "approved";
    return "data-not-applied";
  };
  const state = status();
  return { filesMerged: filesMerged && state !== "merged", state };
}

// A check on a visible object does not replace a pending review stage.
export function showConflictLine(state: PullStatus, rows?: Rows) {
  return (
    !!rows?.conflicts &&
    !rows.receiptConflict &&
    state !== "data-conflicts" &&
    state !== "merged" &&
    state !== "closed" &&
    !rows.applied &&
    !rows.applying &&
    !rows.failed
  );
}

// Standalone data pulls expose the public post, but no separate title in
// thread.get, replySummaries or getDataChanges. Keep the original Markdown
// renderer and its link, attachment and query bindings intact.
export function pullHeading(body: string, title?: string, origin?: string) {
  const text = body.trim();
  const name = title?.trim();
  const first = text.split(/\r?\n/, 1)[0]?.trim();
  const visible = name && first && origin ? visibleText(first, origin) : first;
  const heading = visible
    ?.replace(/^#{1,6}\s+/, "")
    .replace(/^\*\*(.+)\*\*$/, "$1");
  if (name && first !== name && heading !== name)
    return { title: name, promote: false };
  return { title: undefined, promote: !!text && text === first };
}
