import { isDeepStrictEqual } from "node:util";
import { threads } from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  privateReviewDrafts as drafts,
  projectPulls,
} from "@work-system/db/schema/projects";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  privateReviewCommands as c,
  type PrivateReview,
  pullCommands,
} from "@work-system/protocol/projects";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import {
  emitThread,
  missing,
  requireThread,
  visiblePost,
} from "../conversations/access.ts";
import { bindAttachments } from "../conversations/attachments.ts";
import { deleteThreadContent } from "../conversations/thread-deletion.ts";
import { postThread } from "../conversations/threads.ts";
import { dataPull, submitPrivateDataReview } from "./data-only-pulls.ts";
import { changedPull } from "./merge-policy.ts";
import { authorizePull, pullAccess, submitReview } from "./pulls.ts";
import { prepareDataReviewComments } from "./review-data-comments.ts";
import {
  conversionParent,
  conversionSource,
  ineligible,
} from "./thread-conversion.ts";

type Row = typeof drafts.$inferSelect;
type Save = z.output<typeof c.save.input>;
type Content = Omit<Save, "expectedVersion" | "pullId" | "id">;

/**
 * The pull request a private review belongs to. A data-only pull request has
 * no Git head; its review carries only a decision for one data version.
 */
type ReviewedPull =
  | {
      kind: "git";
      pull: typeof projectPulls.$inferSelect;
      authorId: string | null;
    }
  | {
      kind: "data";
      pull: typeof dataOnlyPulls.$inferSelect;
      authorId: string | null;
    };

async function reviewedPull(
  ctx: CommandContext,
  pullId: string,
  write = false,
): Promise<ReviewedPull | undefined> {
  const [gitPull] = await ctx.db
    .select({ id: projectPulls.threadId })
    .from(projectPulls)
    .where(eq(projectPulls.threadId, pullId));
  if (gitPull) {
    const { pull, thread } = write
      ? await pullAccess(ctx, pullId, true)
      : await authorizePull(ctx, pullId);
    return { kind: "git", pull, authorId: thread.authorId };
  }
  const [dataOnly] = await ctx.db
    .select({ id: dataOnlyPulls.threadId })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, pullId));
  if (!dataOnly) return undefined;
  const { pull, thread } = await dataPull(ctx, pullId, write);
  return { kind: "data", pull, authorId: thread.authorId };
}

async function requireReviewedPull(
  ctx: CommandContext,
  pullId: string,
  write = false,
) {
  return (await reviewedPull(ctx, pullId, write)) ?? missing();
}

function dataOnlyContent(): never {
  throw new CommandError(
    "invalid_input",
    "A data-only pull request review takes a body and a decision for its data version.",
  );
}

function conflict(): never {
  throw new CommandError(
    "conflict",
    "The private review has changed. Reload it before continuing.",
    409,
  );
}

function view(row: Row): PrivateReview {
  return c.get.output.parse({
    ...(typeof row.content === "object" && row.content),
    id: row.id,
    pullId: row.pullId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

async function visibleDrafts(
  ctx: CommandContext,
  rows: Row[],
): Promise<PrivateReview[]> {
  const reviews = rows.map(view);
  const ids = reviews.flatMap(
    (review) => review.dataComments?.map((c) => c.id) ?? [],
  );
  if (!ids.length) return reviews;
  const posts = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(inArray(threads.id, ids), visiblePost(ctx.actor.memberId)));
  const visible = new Set(posts.map((post) => post.id));
  return reviews.map(({ dataComments, ...review }) => {
    const notes = dataComments?.filter((c) => visible.has(c.id));
    return notes?.length ? { ...review, dataComments: notes } : review;
  });
}

async function owned(ctx: CommandContext, pullId: string, id: string) {
  const [row] = await ctx.db.select().from(drafts).where(eq(drafts.id, id));
  if (row && (row.pullId !== pullId || row.authorId !== ctx.actor.memberId))
    return missing();
  return row;
}

// Match lockPullRows and thread.publish: lock the Issue and PR before the draft thread.
async function lockDraft(ctx: CommandContext, pullId: string, id: string) {
  const target = await requireReviewedPull(ctx, pullId, true);
  const draft = await owned(ctx, pullId, id);
  if (draft?.state === "private")
    await requireThread(ctx, id, authorAccess(target));
  return target;
}

// A data-only pull request has no repository, so its reviews need data access.
function authorAccess(target: ReviewedPull) {
  return target.kind === "data" ? "data-author" : "author";
}

export async function privateReviewOfDataPull(
  ctx: CommandContext,
  threadId: string,
) {
  const [row] = await ctx.db
    .select({ id: dataOnlyPulls.threadId })
    .from(drafts)
    .innerJoin(dataOnlyPulls, eq(dataOnlyPulls.threadId, drafts.pullId))
    .where(and(eq(drafts.id, threadId), eq(drafts.state, "private")));
  return !!row;
}

function reviewSummary(body: string, verdict: Content["verdict"]) {
  return body || (verdict === "approve" ? "Approved" : "Review comments");
}

function components(
  id: string,
  content: Content,
  databases?: ReadonlyMap<string, string>,
): { id: string; body: string; dataReviewRdbId?: string }[] {
  return [
    {
      id,
      body: reviewSummary(content.body, content.verdict),
    },
    ...content.comments.map(({ id, body }) => ({ id, body })),
    ...(content.dataComments ?? []).map(({ id, body, data_anchor }) => ({
      id,
      body,
      dataReviewRdbId: databases?.get(data_anchor.changeId),
    })),
  ];
}

async function draftThread(
  ctx: CommandContext,
  id: string,
  parentId: string,
  root: boolean,
  target: ReviewedPull,
) {
  const row = await requireThread(ctx, id, authorAccess(target));
  if (
    !row.isPrivate ||
    row.parentThreadId !== parentId ||
    row.type !== "thread" ||
    (row.agentPostKind && !(root && row.agentPostKind === "thread"))
  )
    conflict();
  return row;
}

async function saveThreads(
  ctx: CommandContext,
  id: string,
  pullId: string,
  content: Content,
  target: ReviewedPull,
  databases: ReadonlyMap<string, string> | undefined,
  previous?: PrivateReview,
  convertRoot = false,
) {
  const next = components(id, content, databases);
  const old = new Set(
    previous ? components(id, previous).map((item) => item.id) : [],
  );
  for (const item of next) {
    const parentThreadId = item.id === id ? pullId : id;
    if (!old.delete(item.id) && !(convertRoot && item.id === id)) {
      const [existing] = await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(eq(threads.id, item.id));
      if (existing) conflict();
      await postThread(
        ctx,
        { ...item, parentThreadId, isPrivate: true },
        target.kind === "data" ? "data-only" : true,
      );
      continue;
    }
    const row = await draftThread(
      ctx,
      item.id,
      parentThreadId,
      item.id === id,
      target,
    );
    if (row.dataReviewRdbId !== (item.dataReviewRdbId ?? null)) conflict();
    if (row.body === item.body) continue;
    const [edited] = await ctx.db
      .update(threads)
      .set({ body: item.body })
      .where(eq(threads.id, item.id))
      .returning();
    if (!edited) return missing();
    await indexThreadBody(ctx.db, edited.id, edited.body);
    await bindAttachments(ctx, edited);
    if (!convertRoot || item.id !== id)
      await emitThread(ctx, edited, "thread.updated");
  }
  const now = new Date().toISOString();
  for (const removed of old)
    await deleteThreadContent(
      ctx,
      await draftThread(ctx, removed, id, false, target),
      now,
    );
}

async function changed(ctx: CommandContext, pullId: string, id: string) {
  await ctx.emit(
    "projects.review.privateChanged",
    { pullId, threadId: id },
    { type: "member", id: ctx.actor.memberId },
  );
}

export async function assertPrivateReviewEditableViaThread(
  ctx: CommandContext,
  threadId: string,
) {
  const [reserved] = await ctx.db
    .select({ id: drafts.id })
    .from(drafts)
    .innerJoin(
      threads,
      or(eq(threads.id, drafts.id), eq(threads.parentThreadId, drafts.id)),
    )
    .where(
      and(
        eq(threads.id, threadId),
        eq(drafts.state, "private"),
        or(
          eq(drafts.id, threadId),
          sql`${drafts.content}->'comments' @> ${JSON.stringify([{ id: threadId }])}::jsonb`,
          sql`${drafts.content}->'dataComments' @> ${JSON.stringify([{ id: threadId }])}::jsonb`,
        ),
      ),
    );
  if (reserved)
    throw new CommandError(
      "private_review",
      "Use the private review editor to change this review.",
      409,
    );
}

export async function lockPrivateReviewPull(
  ctx: CommandContext,
  threadId: string,
) {
  const [root] = await ctx.db
    .select({ pullId: drafts.pullId })
    .from(drafts)
    .where(eq(drafts.id, threadId));
  if (root) await requireReviewedPull(ctx, root.pullId, true);
}

export async function preparePrivateReviewPublication(
  ctx: CommandContext,
  input: { threadId: string; scope: "thread_only" | "with_replies" },
) {
  if (input.scope === "with_replies") {
    const [child] = await ctx.db
      .select({ id: drafts.id })
      .from(drafts)
      .innerJoin(threads, eq(threads.id, drafts.id))
      .where(
        and(
          eq(drafts.state, "private"),
          eq(drafts.authorId, ctx.actor.memberId),
          sql`${input.threadId} = any(${threads.path})`,
        ),
      )
      .limit(1);
    if (child)
      throw new CommandError(
        "private_review",
        "Submit the private review separately before publishing these replies.",
        409,
      );
  }
  const [root] = await ctx.db
    .select({ pullId: drafts.pullId })
    .from(drafts)
    .where(eq(drafts.id, input.threadId));
  if (!root) return null;
  const target = await requireReviewedPull(ctx, root.pullId, true);
  const row = await owned(ctx, root.pullId, input.threadId);
  if (row?.state !== "private") return missing();
  const review = view(row);
  const prepared = review.dataComments?.length
    ? await prepareDataReviewComments(
        ctx,
        { ...review, pullId: row.pullId },
        target.kind === "data" ? "data-only" : true,
      )
    : undefined;
  for (const item of components(row.id, review, prepared?.databaseForChange)) {
    const post = await draftThread(
      ctx,
      item.id,
      item.id === row.id ? row.pullId : row.id,
      item.id === row.id,
      target,
    );
    if (
      post.body !== item.body ||
      post.dataReviewRdbId !== (item.dataReviewRdbId ?? null)
    )
      conflict();
  }
  const ids = review.comments.map((item) => item.id);
  const markPublished = async () => {
    await ctx.db
      .update(drafts)
      .set({ state: "published", content: null })
      .where(eq(drafts.id, row.id));
    await changed(ctx, row.pullId, row.id);
  };
  if (target.kind === "data") {
    const version = review.expectedDataVersion;
    if (version === undefined) return dataOnlyContent();
    const dataCommentIds = (review.dataComments ?? []).map((c) => c.id);
    return {
      inlineThreadIds: dataCommentIds,
      verdict: review.verdict,
      submit: async () => {
        await submitPrivateDataReview(ctx, {
          pullId: row.pullId,
          threadId: row.id,
          review: {
            verdict: review.verdict,
            data_version: version,
            data_comments: review.dataComments?.map(
              ({ id, ...comment }) => comment,
            ),
          },
          dataCommentIds,
        });
        await markPublished();
      },
    };
  }
  return {
    inlineThreadIds: [...ids, ...(review.dataComments ?? []).map((c) => c.id)],
    verdict: review.verdict,
    submit: async () => {
      const submitted = await submitReview(
        ctx,
        pullCommands.review.input.parse({
          ...review,
          dataComments: review.dataComments?.map(
            ({ id, ...comment }) => comment,
          ),
        }),
        {
          root: row.id,
          inline: ids,
          dataInline: review.dataComments?.map((c) => c.id),
        },
      );
      if (submitted.threadId !== row.id) conflict();
      await markPublished();
    },
  };
}

async function saveReview(
  ctx: CommandContext,
  { expectedVersion, id, pullId, ...content }: Save,
  convertRoot = false,
) {
  const target = await lockDraft(ctx, pullId, id);
  if (target.authorId === ctx.actor.memberId && content.verdict !== "comment")
    throw new CommandError(
      "own_pull_request",
      "You can only comment on your own pull request.",
      403,
    );
  if (
    content.verdict !== "approve" &&
    !content.body &&
    !content.comments.length &&
    !content.dataComments?.length
  )
    throw new CommandError(
      "empty_review",
      "Write a review or add an inline comment.",
    );
  const row = await owned(ctx, pullId, id);
  if (row && row.state !== "private") conflict();
  if (target.kind === "data") {
    if (
      content.headSha !== undefined ||
      content.comments.length ||
      content.expectedDataVersion === undefined
    )
      dataOnlyContent();
    if (content.expectedDataVersion !== target.pull.version)
      throw changedPull();
  } else if (!content.headSha)
    throw new CommandError(
      "invalid_input",
      "Choose the pull request head for this review.",
    );
  if (row && view(row).dataComments?.length) {
    const [visible] = await visibleDrafts(ctx, [row]);
    if (visible?.dataComments?.length !== view(row).dataComments?.length)
      return missing();
  }
  if (
    content.dataComments?.length &&
    target.kind === "git" &&
    !target.pull.dataVersion
  )
    throw changedPull();
  const prepared = content.dataComments?.length
    ? await prepareDataReviewComments(
        ctx,
        { ...content, pullId },
        target.kind === "data" ? "data-only" : true,
      )
    : undefined;
  if (
    row &&
    row.version === expectedVersion + 1 &&
    isDeepStrictEqual(row.content, content)
  )
    return view(row);
  if (expectedVersion !== (row?.version ?? 0)) conflict();
  await saveThreads(
    ctx,
    id,
    pullId,
    content,
    target,
    prepared?.databaseForChange,
    row && view(row),
    convertRoot,
  );
  const values = {
    content,
    version: expectedVersion + 1,
    updatedAt: new Date(),
  };
  const [saved] = row
    ? await ctx.db
        .update(drafts)
        .set(values)
        .where(eq(drafts.id, id))
        .returning()
    : await ctx.db
        .insert(drafts)
        .values({
          ...values,
          id,
          pullId,
          authorId: ctx.actor.memberId,
          state: "private",
        })
        .returning();
  if (!saved) conflict();
  await changed(ctx, pullId, id);
  return view(saved);
}

export function registerPrivateReviews(registry: Registry) {
  registry.register(c.save, (input, ctx) => saveReview(ctx, input));
  registry.register(c.fromThread, async ({ threadId, review }, ctx) => {
    const pullId = await conversionParent(ctx, threadId);
    const parent = await requireThread(ctx, pullId);
    if (parent.type !== "pr" || parent.deletedAt || parent.isPrivate)
      return ineligible();
    const target = await reviewedPull(ctx, pullId, true);
    if (!target) return ineligible();
    const source = await conversionSource(ctx, threadId, pullId);
    if (source.type !== "thread") return ineligible();
    if (target.kind === "data") {
      if (
        review.head_sha ||
        review.comments.length ||
        review.data_version === undefined
      )
        dataOnlyContent();
      if (review.data_version !== target.pull.version) throw changedPull();
    } else if (
      !review.head_sha ||
      review.head_sha !== target.pull.headSha ||
      (review.data_version ?? 0) !== target.pull.dataVersion
    )
      throw changedPull();
    const previous = await owned(ctx, pullId, threadId);
    if (previous && (previous.state !== "private" || previous.version !== 1))
      conflict();
    const oldReview = previous && view(previous);
    const body = source.body.trim();
    // An empty approval or inline-only review acquires its visible fallback
    // on the source post. Store that same body so redelivery compares equal.
    if (
      !body &&
      review.verdict !== "approve" &&
      !review.comments.length &&
      !review.data_comments?.length
    )
      throw new CommandError(
        "empty_review",
        "Write a review or add an inline comment.",
      );
    const checked = c.save.input.safeParse({
      id: threadId,
      pullId,
      expectedVersion: 0,
      ...(review.head_sha && { headSha: review.head_sha }),
      ...(review.data_version !== undefined && {
        expectedDataVersion: review.data_version,
      }),
      ...(review.data_comments && {
        dataComments: review.data_comments.map((comment, i) => ({
          ...comment,
          id: oldReview?.dataComments?.[i]?.id ?? crypto.randomUUID(),
        })),
      }),
      verdict: review.verdict,
      body: reviewSummary(body, review.verdict),
      comments: review.comments.map(({ id, diff_hunk, ...line }, i) => ({
        ...line,
        id: id ?? oldReview?.comments[i]?.id ?? crypto.randomUUID(),
        hunk: diff_hunk,
      })),
    });
    if (!checked.success)
      throw new CommandError(
        "invalid_input",
        "Check the review body and inline comment IDs.",
      );
    await saveReview(ctx, checked.data, true);
    if (!previous) await emitThread(ctx, source, "thread.updated");
    return { threadId };
  });
  registry.register(c.list, async ({ pullId }, ctx) => {
    await requireReviewedPull(ctx, pullId);
    const rows = await ctx.db
      .select()
      .from(drafts)
      .where(
        and(
          eq(drafts.pullId, pullId),
          eq(drafts.authorId, ctx.actor.memberId),
          eq(drafts.state, "private"),
        ),
      )
      .orderBy(desc(drafts.createdAt), drafts.id);
    return { reviews: await visibleDrafts(ctx, rows) };
  });
  registry.register(c.get, async ({ pullId, id }, ctx) => {
    await requireReviewedPull(ctx, pullId);
    const row = await owned(ctx, pullId, id);
    if (row?.state !== "private") return missing();
    return (await visibleDrafts(ctx, [row]))[0] ?? missing();
  });
  registry.register(c.remove, async ({ pullId, id, expectedVersion }, ctx) => {
    const target = await lockDraft(ctx, pullId, id);
    const row = await owned(ctx, pullId, id);
    if (!row || row.state === "published") return missing();
    if (row.version !== expectedVersion) conflict();
    if (row.state === "private") {
      const now = new Date();
      for (const item of components(id, view(row)).reverse())
        await deleteThreadContent(
          ctx,
          await draftThread(
            ctx,
            item.id,
            item.id === id ? pullId : id,
            item.id === id,
            target,
          ),
          now.toISOString(),
        );
      await ctx.db
        .update(drafts)
        .set({ state: "deleted", content: null, updatedAt: now })
        .where(eq(drafts.id, id));
      await changed(ctx, pullId, id);
    }
    return { ok: true as const };
  });
  registry.register(
    c.publish,
    async ({ pullId, id, expectedVersion, scope, includeWorkLogs }, ctx) => {
      await lockDraft(ctx, pullId, id);
      const row = await owned(ctx, pullId, id);
      if (!row || row.state === "deleted") return missing();
      if (row.version !== expectedVersion) conflict();
      if (row.state === "private") {
        const publish = registry.commands.get(
          conversationCommands.publishThread.name,
        );
        if (!publish)
          throw new CommandError(
            "unavailable",
            "Review publication is unavailable.",
            503,
          );
        await publish.run({ threadId: id, scope, includeWorkLogs }, ctx);
        if ((await owned(ctx, pullId, id))?.state !== "published")
          throw new CommandError(
            "unavailable",
            "Review publication is unavailable.",
            503,
          );
      }
      return { threadId: id };
    },
  );
}
