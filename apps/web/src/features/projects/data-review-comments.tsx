import { gitCommitSha } from "@work-system/protocol/git-ref";
import type { reviewDetails } from "@work-system/protocol/projects";
import { reviewDataComments } from "@work-system/protocol/review-data-comments";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import { Textarea } from "@work-system/ui/components/ui/textarea";
import { DiffValue } from "@work-system/ui/patterns/structured-data/data-diff";
import { useState } from "react";
import { z } from "zod";
import { LocationLink } from "../../location-link";

export const draftDataComment = reviewDataComments.element.extend({
  rdb: z.uuid(),
  head: gitCommitSha,
  version: z.int().positive(),
  id: z.uuid(),
  location: z.string().optional(),
});
export type DraftDataComment = z.output<typeof draftDataComment>;
export type CommentAnchor = DraftDataComment["data_anchor"];
type Saved = NonNullable<
  z.output<typeof reviewDetails.timeline.output>["dataComments"]
>[number];
export function displayValue(value: z.core.util.JSONType): string {
  if (value === null) return "NULL";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return value.map(displayValue).join(", ");
  if (
    typeof value.type === "string" &&
    (value.text === null || typeof value.text === "string")
  )
    return value.text ?? "NULL";
  return Object.entries(value)
    .map(([name, cell]) => name + " = " + displayValue(cell))
    .join(", ");
}
export function SavedReviewDataComment({ comment }: { comment: Saved }) {
  const { data_anchor: anchor } = comment;
  const label = (
    <>
      {anchor.schema}.{anchor.table} · {displayValue(anchor.primaryKey)}
      {anchor.column !== undefined && " · " + anchor.column}
    </>
  );
  return (
    <div className="min-w-0 space-y-1 break-words text-sm">
      {comment.threadId ? (
        <LocationLink
          location={{ kind: "thread", id: comment.threadId }}
          className="font-medium hover:underline"
        >
          {label}
        </LocationLink>
      ) : (
        <span className="font-medium">{label}</span>
      )}{" "}
      {comment.outdated && <Badge variant="amber">Outdated</Badge>}
      <p className="text-muted-foreground">
        <DiffValue
          value={
            anchor.newValue === null
              ? undefined
              : typeof anchor.newValue === "object" &&
                  "type" in anchor.newValue &&
                  typeof anchor.newValue.type === "string" &&
                  "text" in anchor.newValue &&
                  (anchor.newValue.text === null ||
                    typeof anchor.newValue.text === "string")
                ? anchor.newValue.text
                : displayValue(anchor.newValue)
          }
        />
      </p>
      <p className="whitespace-pre-wrap">{comment.body}</p>
    </div>
  );
}
export function DataReviewCommentInput({
  anchor,
  onSave,
  onCancel,
  initial,
  draft,
}: {
  anchor: CommentAnchor;
  initial?: string;
  draft?: { body: string; onChange: (body: string) => void };
  onSave: (body: string) => void;
  onCancel: () => void;
}) {
  const [localBody, setLocalBody] = useState(initial ?? "");
  const body = draft?.body ?? localBody;
  const setBody = draft?.onChange ?? setLocalBody;
  return (
    <div className="grid gap-2">
      {anchor.column !== undefined && (
        <span className="text-paragraph-mini font-medium text-muted-foreground">
          {anchor.column}
        </span>
      )}
      <Textarea
        aria-label={
          anchor.column === undefined
            ? "Row review comment"
            : "Cell review comment on " + anchor.column
        }
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={64000}
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() => onSave(body.trim())}
          disabled={!body.trim()}
        >
          {initial === undefined ? "Add to review" : "Save comment"}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function PendingDataComment({
  note,
  update,
  remove,
}: {
  note: Pick<DraftDataComment, "data_anchor" | "body">;
  update: (body: string) => void;
  remove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing)
    return (
      <DataReviewCommentInput
        anchor={note.data_anchor}
        initial={note.body}
        onSave={(body) => {
          update(body);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {note.data_anchor.column !== undefined && (
        <span className="basis-full text-paragraph-mini font-medium text-muted-foreground">
          {note.data_anchor.column}
        </span>
      )}
      <Badge variant="outline">Pending</Badge>
      <span className="min-w-0 whitespace-pre-wrap break-words">
        {note.body}
      </span>
      <Button variant="link" size="xs" onClick={() => setEditing(true)}>
        Edit comment
      </Button>
      <Button variant="ghost" size="xs" onClick={remove}>
        Remove comment
      </Button>
    </div>
  );
}
