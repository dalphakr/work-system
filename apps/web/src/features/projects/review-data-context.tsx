import { MarkdownView } from "@work-system/markdown";
import type { ConversationThread } from "@work-system/protocol/conversations";
import type { dataPullSummary } from "@work-system/protocol/data-pulls";
import type { reviewDetails } from "@work-system/protocol/projects";
import { sqlCell } from "@work-system/protocol/row-key";
import { Badge } from "@work-system/ui/components/ui/badge";
import { HiddenDataComments } from "@work-system/ui/patterns/pr/data-changes";
import { DiffCommentThread } from "@work-system/ui/patterns/pr/diff";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import {
  DiffValue,
  dataTargetPath,
} from "@work-system/ui/patterns/structured-data/data-diff";
import {
  ThreadAuthorName,
  type ThreadPerson,
} from "@work-system/ui/patterns/thread/thread-parts";
import { ArrowUpRight, KeyRound, MessageCircle, Table2 } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { z } from "zod";
import { LocationLink } from "../../location-link";
import { activityTimestamp } from "../timestamps";
import { projectAuthor } from "./github-author";
import "./review-data-context.css";

type Timeline = z.output<typeof reviewDetails.timeline.output>;
type Saved = NonNullable<Timeline["dataComments"]>[number];
type Summary = z.output<typeof dataPullSummary>;
type Value = z.core.util.JSONType;
type ReviewByline = {
  author?: ThreadPerson;
  postedAt: string;
};
type Note = {
  byline?: ReviewByline;
  comment: Saved;
  databaseName: string;
  targetId?: string;
  previous?: Record<string, Value>;
};

export function reviewDataNotes(
  pullId: string,
  summary: Summary | undefined,
  comments: Timeline["dataComments"],
  source?: {
    replies?: readonly ConversationThread[];
    reviews?: Timeline["reviews"];
    person: (id: string) => ThreadPerson;
  },
): Note[] {
  if (!summary || !comments?.length) return [];
  const replies = new Map(source?.replies?.map((reply) => [reply.id, reply]));
  const reviews = new Map(
    source?.reviews?.map((review) => [review.threadId, review]),
  );
  return comments.flatMap((comment) => {
    const { data_anchor: anchor, currentChange } = comment;
    const db = summary.databases.find(
      (db) => db.access === "visible" && db.rdbId === anchor.rdb,
    );
    if (db?.access !== "visible") return [];
    // A private review can be published long after it was drafted. Prefer its
    // visible post's publication time and use the timeline for off-page reviews.
    const reply = replies.get(comment.reviewId);
    if (
      reply &&
      (reply.deletedAt || reply.isPrivate || reply.parentThreadId !== pullId)
    )
      return [];
    const review = reply ?? reviews.get(comment.reviewId);
    let byline: ReviewByline | undefined;
    if (review && source) {
      const author =
        review.authorId || review.githubAuthor || review.authorCloudAgent
          ? projectAuthor(review, source.person)
          : undefined;
      byline = {
        author:
          author?.name && author.name !== review.authorId ? author : undefined,
        postedAt: reply?.publishedAt ?? review.createdAt,
      };
    }
    const targets = db.targets.filter(
      (target) =>
        target.targetKind === "table" &&
        target.schemaName === anchor.schema &&
        target.name === anchor.table &&
        (!currentChange ||
          (currentChange.pullId === pullId &&
            currentChange.dataVersion === summary.dataVersion &&
            currentChange.targetId === target.targetId)),
    );
    const targetId =
      !comment.outdated && targets.length === 1
        ? targets[0]?.targetId
        : undefined;
    return [
      {
        comment,
        byline,
        databaseName: db.displayName,
        targetId,
        previous: targetId ? currentChange?.previousValues : undefined,
      },
    ];
  });
}

function cell(value: Value | undefined) {
  if (value === undefined) return { value, numeric: false };
  const typed = sqlCell.safeParse(value);
  if (typed.success)
    return {
      value: typed.data.text,
      numeric:
        /^(?:smallint|integer|bigint|int[248]|real|double precision|float[48]|decimal|numeric)(?:\(.*\))?$/i.test(
          typed.data.type,
        ),
    };
  return {
    value:
      value !== null && typeof value === "object"
        ? JSON.stringify(value)
        : value,
    numeric: typeof value === "number",
  };
}

function Fields({ note }: { note: Note }) {
  const { primaryKey, column, newValue, table } = note.comment.data_anchor;
  // SQL NULL is a typed cell with text: null. A null snapshot marks a deletion.
  const row = column === undefined;
  const values: Record<string, Value | undefined> = {
    ...primaryKey,
    ...(column !== undefined
      ? { [column]: newValue === null ? undefined : newValue }
      : newValue && typeof newValue === "object" && !Array.isArray(newValue)
        ? newValue
        : {}),
  };
  const fields = Object.entries(values);
  return (
    <dl
      className="review-fields"
      data-kind={row ? "row" : "cell"}
      data-count={fields.length}
      aria-label={row ? "Row in " + table : "Cell in " + column}
    >
      {fields.map(([name, value]) => {
        const key = Object.hasOwn(primaryKey, name);
        const current = cell(value);
        const previous =
          note.previous && Object.hasOwn(note.previous, name)
            ? cell(note.previous[name]).value
            : undefined;
        return (
          <div key={name} data-numeric={(!key && current.numeric) || undefined}>
            <dt>
              {key && <KeyRound size={12} aria-label="Primary key" />}
              {name}
            </dt>
            <dd>
              {previous !== undefined && previous !== current.value ? (
                <span className="review-transition">
                  <del>
                    <DiffValue value={previous} />
                  </del>
                  <ins>
                    <DiffValue value={current.value} />
                  </ins>
                </span>
              ) : (
                <DiffValue value={current.value} />
              )}
            </dd>
          </div>
        );
      })}
      {row && newValue === null && (
        <div>
          <dt className="sr-only">Row</dt>
          <dd>
            <DiffValue value={undefined} />
          </dd>
        </div>
      )}
    </dl>
  );
}

function Discussion({ comment }: { comment: Saved }) {
  if (!comment.threadId) return null;
  const { primaryKey, column } = comment.data_anchor;
  const subject = Object.values(primaryKey)
    .map((value) => cell(value).value)
    .join(", ");
  return (
    <LocationLink
      location={{ kind: "thread", id: comment.threadId }}
      className="review-discussion"
    >
      <MessageCircle size={14} aria-hidden />
      <span className="review-caption">Open thread</span>
      <span className="sr-only">
        {" "}
        for {subject}
        {column && " " + column}
      </span>
    </LocationLink>
  );
}

function Words({ comment }: { comment: Saved }) {
  return (
    <div className="min-w-0 space-y-3 text-sm wrap-anywhere">
      <MarkdownView source={comment.body} requireSelectedFiles />
    </div>
  );
}

// Measure the actual author, timestamp and column with the full label. A
// viewport breakpoint alone misses changes in the split and long names.
function fitDiscussionAction(container: HTMLElement) {
  const box = container.querySelector<HTMLElement>(
    '[data-slot="diff-comment-thread"]',
  );
  const link = box?.querySelector<HTMLAnchorElement>("a.review-discussion");
  const header = box?.querySelector("header");
  if (!box || !link || !header) return;
  const avatar = box.querySelector('[data-slot="avatar"]');
  function fit() {
    if (!box?.clientWidth || !link || !header) return;
    link.removeAttribute("data-compact");
    const style = window.getComputedStyle(box);
    const available =
      box.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight);
    header.style.width = "max-content";
    header.style.flexWrap = "nowrap";
    const needed =
      (avatar?.getBoundingClientRect().width ?? 0) +
      header.getBoundingClientRect().width +
      link.getBoundingClientRect().width +
      (avatar ? 2 : 1) * parseFloat(style.columnGap);
    header.style.removeProperty("width");
    header.style.removeProperty("flex-wrap");
    link.toggleAttribute("data-compact", needed > available);
    if (needed > available) link.title = "Open thread";
    else link.removeAttribute("title");
  }
  fit();
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(fit);
  observer.observe(box);
  let mounted = true;
  void document.fonts?.ready.then(() => {
    if (mounted) fit();
  });
  return () => {
    mounted = false;
    observer.disconnect();
  };
}

export function DataDiffNote({
  comment,
  byline,
}: Pick<Note, "comment" | "byline">) {
  const container = useRef<HTMLElement>(null);
  const { column } = comment.data_anchor;
  const author = byline?.author;
  const postedAt = byline?.postedAt;
  const time = postedAt ? activityTimestamp(postedAt) : undefined;
  useLayoutEffect(() => {
    if (container.current && comment.threadId)
      return fitDiscussionAction(container.current);
  }, [comment.threadId, column, author?.name, time?.timestamp]);
  return (
    <article
      ref={container}
      aria-label={
        column ? `Review comment on ${column}` : "Review comment on this row"
      }
      data-review-note={comment.threadId ?? comment.data_anchor.changeId}
      className="review-diff-note"
    >
      <DiffCommentThread className="m-0 divide-y-0">
        {author && <PersonAvatar person={author} size="sm" aria-hidden />}
        {(author || time || column) && (
          <header className="review-byline">
            {author && (
              <strong>
                <ThreadAuthorName person={author} />
              </strong>
            )}
            {time && (
              <time dateTime={postedAt} title={time.timestampTitle}>
                {time.timestamp}
              </time>
            )}
            {column && <span className="review-column">{column}</span>}
          </header>
        )}
        <Discussion comment={comment} />
        <div className="review-message">
          <Words comment={comment} />
        </div>
      </DiffCommentThread>
    </article>
  );
}

function TableHeading({
  note,
  select,
}: {
  note: Note;
  select: ReviewData["select"];
}) {
  const {
    targetId,
    databaseName,
    comment: {
      data_anchor: { table, schema },
    },
  } = note;
  const path = dataTargetPath({ databaseName, schemaName: schema });
  const title = (
    <>
      <Table2 aria-hidden size={16} />
      <span className="review-table-name">{table}</span>
      <span className="review-table-path">{path}</span>
    </>
  );
  return targetId ? (
    <button
      type="button"
      className="review-table"
      onClick={() =>
        select(
          targetId,
          note.comment.threadId ?? note.comment.data_anchor.changeId,
        )
      }
      aria-label={`View change in ${table}, ${databaseName}, ${schema}`}
      title="View change in Diff"
    >
      {title}
      <ArrowUpRight aria-hidden size={14} className="review-table-arrow" />
    </button>
  ) : (
    <span className="review-table" title={table + ", " + path}>
      {title}
    </span>
  );
}

function groupAdjacent(notes: Note[]) {
  const groups: Note[][] = [];
  for (const note of notes) {
    const prior = groups.at(-1);
    const first = prior?.[0];
    if (
      prior &&
      first &&
      note.targetId &&
      note.targetId === first.targetId &&
      note.comment.data_anchor.rdb === first.comment.data_anchor.rdb
    )
      prior.push(note);
    else groups.push([note]);
  }
  return groups;
}

export type ReviewData = {
  notes: Note[];
  hidden: Timeline["hiddenDataComments"];
  select: (id: string, noteId?: string) => void;
};

export function ReviewDataContent({
  reviewId,
  data,
  children,
}: {
  reviewId: string;
  data?: ReviewData;
  children: ReactNode;
}) {
  if (!data) return children;
  const notes = data.notes.filter((note) => note.comment.reviewId === reviewId);
  const hidden = data.hidden?.find((item) => item.reviewId === reviewId);
  if (!notes.length && !hidden) return children;
  return (
    <section className="review-data-content">
      {children}
      {groupAdjacent(notes).map((group, index) => {
        const first = group[0];
        if (!first) return null;
        const multi = group.length > 1;
        return (
          <section
            className="review-data-note"
            key={first.comment.threadId ?? index}
            data-multi={multi}
          >
            {!multi && <Words comment={first.comment} />}
            <section className="review-context" aria-label="Data change">
              <div className="review-context-head">
                <TableHeading note={first} select={data.select} />
                {first.comment.outdated && (
                  <Badge variant="amber">Outdated</Badge>
                )}
                {!multi && <Discussion comment={first.comment} />}
              </div>
              {group.map((note, i) => (
                <div className="review-entry" key={note.comment.threadId ?? i}>
                  {multi && <Words comment={note.comment} />}
                  <div className="review-reference">
                    <Fields note={note} />
                    {multi && <Discussion comment={note.comment} />}
                  </div>
                </div>
              ))}
            </section>
          </section>
        );
      })}
      {hidden && <HiddenDataComments count={hidden.count} />}
    </section>
  );
}
