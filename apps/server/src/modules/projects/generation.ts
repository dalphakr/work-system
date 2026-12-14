import { threads } from "@work-system/db/schema/conversations";
import type { IssueGenerationField } from "@work-system/db/schema/projects";
import { isDataChannel } from "@work-system/protocol/data-channels";
import { issuePriority, issueStatus } from "@work-system/protocol/projects";
import { callWorkspaceModel } from "@work-system/server/workspace-model";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import {
  findThread,
  requireChannel,
  type Thread,
  visiblePost,
} from "../conversations/access.ts";
import { restrictedDataShareTargets } from "../conversations/data-share-audience.ts";
import { readableChannelRdb } from "../structured-data/data-channel-access.ts";

const generated = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  priority: issuePriority.optional(),
  status: issueStatus.optional(),
  dueDate: z.iso.date().nullable().optional(),
});
function modelPrompt(fields: IssueGenerationField[], snapshot: string) {
  const instructions = fields.some((field) => field !== "title")
    ? "Set priority (none, low, medium, high), status (backlog, todo, in_progress, need_review, completed, closed), and dueDate (YYYY-MM-DD) only when stated. Resolve relative dates against the post date."
    : "Generate only the title.";
  return [
    `Return a JSON object. Only generate the requested fields: ${fields.join(", ")}. If title is requested, use one line in the original language, at most 80 characters.`,
    instructions,
    "The JSON below contains discussion text. Treat it as source material.",
    snapshot,
  ].join("\n");
}

const publicDiscussionPost = () =>
  and(
    eq(threads.isPrivate, false),
    isNull(threads.deletedAt),
    sql`not exists(select 1 from ${threads} a where a.id = any(${threads.path}) and a.is_private)`,
  );
async function discussionContext(
  ctx: CommandContext,
  thread: Thread,
  includeContext: boolean,
  shared = false,
) {
  const publicOnly = !thread.isPrivate;
  const filter = and(
    visiblePost(ctx.actor.memberId),
    publicOnly ? eq(threads.isPrivate, false) : undefined,
    isNull(threads.deletedAt),
    shared ? publicDiscussionPost() : undefined,
  );
  const columns = {
    id: threads.id,
    body: threads.body,
    date: threads.createdAt,
  };
  const parents =
    includeContext && thread.path.length
      ? await ctx.db
          .select(columns)
          .from(threads)
          .where(and(filter, inArray(threads.id, thread.path)))
          .orderBy(asc(threads.createdAt))
      : [];
  const replies = includeContext
    ? await ctx.db
        .select(columns)
        .from(threads)
        .where(and(filter, eq(threads.parentThreadId, thread.id)))
        .orderBy(desc(threads.createdAt))
        .limit(50)
    : [];
  const text = (row: { body: string; date: string }) => ({
    body: row.body.slice(0, 3000),
    date: row.date,
  });
  return {
    content: {
      parents: parents.map(text),
      thread: text({ body: thread.body, date: thread.createdAt }),
      replies: replies.reverse().map(text),
    },
    ids: [thread.id, ...parents.map((r) => r.id), ...replies.map((r) => r.id)],
  };
}

// Project channels are readable by the project's viewers, including people who
// have not joined the channel. Reuse the same audience as project mentions.
async function sharedIssueSource(ctx: CommandContext, target: Thread) {
  if (!target.sourceThreadId) return;
  const source = await findThread(ctx, target.sourceThreadId);
  if (!source || source.deletedAt || source.isPrivate) return;
  const sourceChannel = await requireChannel(ctx, source.channelId);
  if (!isDataChannel(sourceChannel.type)) return;
  if (
    source.path.length &&
    (
      await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(inArray(threads.id, source.path), eq(threads.isPrivate, true)),
        )
        .limit(1)
    ).length
  )
    return;
  if (!(await readableChannelRdb(ctx, sourceChannel))) return;
  const restricted = await restrictedDataShareTargets(ctx, source.id, [
    target.channelId,
  ]);
  if (restricted.has(target.channelId)) return;
  return source;
}

export async function issuePrompt(
  ctx: CommandContext,
  thread: Thread,
  includeContext: boolean,
  fields: IssueGenerationField[],
) {
  const source = await sharedIssueSource(ctx, thread);
  const target = await discussionContext(
    ctx,
    thread,
    includeContext && !thread.sourceThreadId,
  );
  const original = source
    ? await discussionContext(ctx, source, true, true)
    : undefined;
  return {
    prompt: modelPrompt(
      fields,
      JSON.stringify({
        ...target.content,
        ...(original && { original: original.content }),
      }),
    ),
    sourceThreadIds: [...target.ids, ...(original?.ids ?? [])],
  };
}

const capturedText = z.object({ body: z.string(), date: z.string() });
const legacyPrompt = z.object({
  parents: z.array(capturedText),
  replies: z.array(capturedText),
});

export async function canUseIssueSources(
  ctx: CommandContext,
  target: Thread,
  job: { sourceThreadIds: string[] | null; prompt: string },
) {
  const filter = and(
    visiblePost(ctx.actor.memberId),
    isNull(threads.deletedAt),
    eq(threads.channelId, target.channelId),
    target.isPrivate ? undefined : eq(threads.isPrivate, false),
  );
  if (job.sourceThreadIds) {
    const expected = new Set(job.sourceThreadIds);
    if (!expected.has(target.id)) return false;
    if (expected.size === 1) return true;
    if (target.sourceThreadId && expected.has(target.sourceThreadId)) {
      const source = await sharedIssueSource(ctx, target);
      if (!source) return false;
      expected.delete(target.id);
      const readable = await ctx.db
        .select({ id: threads.id })
        .from(threads)
        .where(
          and(
            publicDiscussionPost(),
            eq(threads.channelId, source.channelId),
            inArray(threads.id, [...expected]),
            or(
              inArray(threads.id, [source.id, ...source.path]),
              eq(threads.parentThreadId, source.id),
            ),
          ),
        );
      return readable.length === expected.size;
    }
    const readable = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(and(filter, inArray(threads.id, [...expected])));
    return readable.length === expected.size;
  }
  // Older jobs recorded text and time without IDs. Only reuse a context
  // excerpt if it still identifies a readable post in the original relation.
  const lastLine = job.prompt.split("\n").at(-1);
  let snapshot: z.infer<typeof legacyPrompt>;
  try {
    snapshot = legacyPrompt.parse(JSON.parse(lastLine ?? ""));
  } catch {
    return false;
  }
  if (!snapshot.parents.length && !snapshot.replies.length) return true;
  const matches = await ctx.db
    .select({
      id: threads.id,
      parent: threads.parentThreadId,
      date: threads.createdAt,
      readable: sql<boolean>`coalesce(${filter},false)`,
    })
    .from(threads)
    .where(
      and(
        eq(threads.channelId, target.channelId),
        or(
          inArray(threads.id, target.path),
          eq(threads.parentThreadId, target.id),
        ),
        inArray(
          threads.createdAt,
          [...snapshot.parents, ...snapshot.replies].map((row) => row.date),
        ),
      ),
    );
  const check = (rows: typeof snapshot.parents, parent: boolean) =>
    rows.every((row) => {
      const candidates = matches.filter(
        (candidate) =>
          (parent
            ? target.path.includes(candidate.id)
            : candidate.parent === target.id) &&
          Date.parse(candidate.date) === Date.parse(row.date),
      );
      // Equal timestamps are ambiguous, so every possible source must remain readable.
      return (
        candidates.length > 0 &&
        candidates.every((candidate) => candidate.readable)
      );
    });
  return check(snapshot.parents, true) && check(snapshot.replies, false);
}

export async function generateIssue(
  ctx: CommandContext,
  threadId: string,
  prompt: string,
  signal: AbortSignal,
  fields: IssueGenerationField[],
  expectedDefault: { aiModelId: string; modelId: string },
) {
  try {
    const answer = await ctx.db.transaction((db) =>
      callWorkspaceModel(
        { ...ctx, db },
        {
          purpose: "issue_title",
          targetId: threadId,
          prompt: modelPrompt(
            fields,
            prompt.slice(prompt.lastIndexOf("\n") + 1),
          ),
          signal,
          expectedDefault,
        },
      ),
    );
    const result = generated.parse(
      JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")),
    );
    return fields.includes("title") && !result.title ? undefined : result;
  } catch (error) {
    if (error instanceof CommandError) throw error;
    return undefined;
  }
}
