import type {
  pullCommands,
  reviewDetails,
} from "@work-system/protocol/projects";
import { useEffect, useState } from "react";
import type { z } from "zod";
import { relocateReviewLine } from "./review-hunk";

type ReviewFiles = z.output<typeof pullCommands.files.output>;
type Comment = z.output<
  typeof reviewDetails.timeline.output
>["comments"][number];
type Coordinates = Pick<Comment, "headSha" | "path" | "line" | "side">;

// Older servers only have the original coordinates. A missing assessment does
// not establish that GitHub marked the line outdated.
export type LocatedComment = Comment & {
  positionHeadSha?: string;
  position?: Coordinates | null;
  originalHunk?: string;
};

export function reviewPosition(comment: LocatedComment, head: string) {
  if (comment.positionHeadSha === head) {
    if (comment.position === null) return null;
    if (comment.position?.headSha === head) return comment.position;
  }
  if (comment.headSha === head) return comment;
  return undefined;
}

export interface DraftAnchor {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  hunk: string;
  headSha?: string;
  diffPosition?: number;
}

// Project an unpublished anchor for display only. Submissions use its original coordinates.
export function draftPosition(
  anchor: DraftAnchor,
  files: ReviewFiles | undefined,
) {
  if (!files || !anchor.headSha) return undefined;
  if (files.headSha === anchor.headSha) return anchor;
  const file = files.files.find(
    (f) => f.filename === anchor.path || f.previous_filename === anchor.path,
  );
  if (!file?.patch) return undefined;
  const line = relocateReviewLine(file.patch, anchor.side, anchor.hunk);
  if (line !== undefined)
    return { path: file.filename, line, side: anchor.side };
}

interface Snapshot {
  files: ReviewFiles;
  positions: ReadonlyMap<string, Coordinates>;
}

function snapshot(
  files: ReviewFiles,
  comments?: LocatedComment[],
  prior?: Snapshot,
): Snapshot {
  const positions = new Map<string, Coordinates>();
  for (const comment of comments ?? []) {
    const position = reviewPosition(comment, files.headSha);
    const known =
      position === undefined
        ? prior?.positions.get(comment.threadId)
        : position;
    if (known) positions.set(comment.threadId, known);
  }
  return { files, positions };
}

export function useReviewDiff(
  retain: boolean,
  latest: ReviewFiles | undefined,
  comments: LocatedComment[] | undefined,
) {
  const [shown, setShown] = useState<Snapshot>();
  useEffect(() => {
    if (!retain || !latest) {
      setShown(undefined);
      return;
    }
    setShown((previous) => {
      if (previous && previous.files.headSha !== latest.headSha)
        return previous;
      return snapshot(latest, comments, previous);
    });
  }, [retain, latest, comments]);
  const current = retain && latest ? shown : undefined;
  return {
    files: current?.files ?? latest,
    newCommits:
      !!latest && !!current && latest.headSha !== current.files.headSha,
    position(comment: LocatedComment, head: string) {
      const position = reviewPosition(comment, head);
      return position === undefined && current?.files.headSha === head
        ? current.positions.get(comment.threadId)
        : position;
    },
    refresh() {
      if (latest) setShown(snapshot(latest, comments));
    },
  };
}
