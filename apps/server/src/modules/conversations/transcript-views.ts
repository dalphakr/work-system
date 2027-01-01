import { members, models, session, user } from "@work-system/db/schema/account";
import {
  threads,
  transcriptPosts,
  transcriptTopics,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import type {
  TranscriptionPost,
  TranscriptionSpeaker,
  TranscriptTurn,
} from "@work-system/protocol/transcriptions";
import {
  and,
  eq,
  getTableColumns,
  inArray,
  isNull,
  not,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { delegatedRead } from "../../delegated-posts.ts";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";
import { requests } from "../account/request.ts";
import { hasAddress } from "../context/conversation-content.ts";
import { requireChannel, visiblePost } from "./access.ts";

type Turn = typeof transcriptTurns.$inferSelect;
export const transcriptionReceipt = "Transcribed conversation";
export const unknownSpeaker = "Unknown speaker";

// Older watchdogs failed unbound Stops after a day. Project only that exact
// failure as pending until the recorder supplies a valid choice. The database
// binding constraint ensures a null scope has no model or prior consent.
export function recordingStatus(
  post: Pick<
    typeof transcriptPosts.$inferSelect,
    "status" | "error" | "modelScope" | "source" | "stopPermitHash"
  >,
) {
  if (
    post.status === "failed" &&
    post.modelScope === null &&
    post.error === "The recording expired before a model was selected." &&
    (post.source !== "mac" || post.stopPermitHash !== null)
  )
    return "selecting";
  return post.status;
}

// Marker rows, never the author or ancestry, distinguish generated replies.
export const notTranscriptReply = sql<boolean>`(not exists (
  select from ${transcriptTopics} where ${transcriptTopics.threadId} = ${threads.id}
) and not exists (
  select from ${transcriptTurns} where ${transcriptTurns.threadId} = ${threads.id}
))`;

// File mention fallback must not interpret a spoken filename or a pasted
// command in the generated title or utterances as a user-created link.
export const notTranscriptPost = sql<boolean>`(${notTranscriptReply} and not exists (
  select from ${transcriptPosts} where ${transcriptPosts.rootId} = ${threads.id}
))`;

export const transcriptByline = sql<string | null>`case
  when ${transcriptTurns.threadId} is null then ${user.name}
  else concat(${transcriptTurns.speakerName}, ' (transcribed',
    case when ${transcriptTurns.uncertain} then ', uncertain' else '' end,
    ', ', ${transcriptTurns.startMs}, ' ms, recorded by ', ${user.name}, ')')
end`;

export function personalSession(ctx: CommandContext) {
  return (
    !isAgentActor(ctx.actor) &&
    !delegatedRead(ctx) &&
    !ctx.authenticatedMentionAgent &&
    !ctx.onBehalfOfCloudAgent &&
    !ctx.pluginPosts &&
    !ctx.pluginSqlView
  );
}

export function speaker(
  turn: Pick<Turn, "speakerId" | "speakerName" | "memberId">,
): TranscriptionSpeaker {
  return {
    id: turn.speakerId,
    name: turn.speakerName,
    ...(turn.memberId && { memberId: turn.memberId }),
  };
}

export function originalTurn(
  turn: Turn,
  topicThreadId: string,
  includeSource = true,
): TranscriptTurn {
  return {
    id: turn.threadId,
    threadId: turn.threadId,
    topicThreadId,
    startMs: turn.startMs,
    endMs: turn.endMs,
    topic: turn.topic,
    ...(turn.topicTitle && { topicTitle: turn.topicTitle }),
    text: turn.original,
    speaker: speaker(turn),
    ...(includeSource &&
      turn.originalSpeaker !== turn.modelSpeaker && {
        originalSpeaker: turn.originalSpeaker,
      }),
    ...(turn.uncertain && { uncertain: true }),
  };
}

async function canWrite(ctx: CommandContext, channelId: string) {
  try {
    await requireChannel(ctx, channelId, true);
    return true;
  } catch (error) {
    if (error instanceof CommandError) return false;
    throw error;
  }
}

// Accept only IDs already authorized by the calling feed, including a separate
// channel check for shared sources. Never expand a page to the whole transcript.
export async function transcriptionViews(
  ctx: CommandContext,
  ids: string[],
  surface: "thread" | "search" = "thread",
) {
  // A suppressed projection still marks an inert generated post. It must
  // never fall back to attachment parsing or ordinary author actions.
  const views = new Map<string, TranscriptionPost | undefined>();
  if (!ids.length) return views;
  const root = alias(threads, "recording_root");
  // Scoped plugin search runs the same registered command as the workspace
  // before it filters the results. A search hit is never an original reader.
  const personal = surface === "thread" && personalSession(ctx);
  const rows = await ctx.db
    .select({
      id: threads.id,
      authorId: root.authorId,
      channelId: root.channelId,
      post: transcriptPosts,
      topic: transcriptTopics.topic,
      parentId: threads.parentThreadId,
      // The byline and posted words are visible with the post. Delegated
      // reads never select the private recognition text from the database.
      turn: {
        ...getTableColumns(transcriptTurns),
        original: personal
          ? transcriptTurns.original
          : sql<string>`case when ${transcriptTurns.threadId} is not null then ${threads.body} end`,
      },
    })
    .from(threads)
    .innerJoin(transcriptPosts, eq(transcriptPosts.rootId, threads.rootId))
    .innerJoin(root, eq(root.id, transcriptPosts.rootId))
    .leftJoin(transcriptTopics, eq(transcriptTopics.threadId, threads.id))
    .leftJoin(transcriptTurns, eq(transcriptTurns.threadId, threads.id))
    .where(
      and(
        inArray(threads.id, ids),
        isNull(threads.deletedAt),
        isNull(root.deletedAt),
        visiblePost(ctx.actor.memberId),
        eq(root.channelId, threads.channelId),
        eq(root.authorId, threads.authorId),
        eq(root.isPrivate, transcriptPosts.isPrivate),
        eq(threads.isPrivate, transcriptPosts.isPrivate),
        or(
          eq(threads.id, root.id),
          eq(transcriptTopics.rootId, root.id),
          eq(transcriptTurns.rootId, root.id),
        ),
      ),
    );
  if (!rows.length) return views;
  // A private plugin may start at a single utterance. Check the actual
  // range of the root and topic in one batch, including shared sources.
  const access = delegatedRead(ctx);
  const references =
    access || ctx.pluginPosts
      ? [
          ...new Set(
            rows.flatMap(({ id, post, parentId }) =>
              parentId ? [id, post.rootId, parentId] : [id, post.rootId],
            ),
          ),
        ]
      : [];
  await access?.check(references);
  const scoped = ctx.pluginPosts
    ? new Set(
        (
          await ctx.db
            .select({ id: threads.id })
            .from(threads)
            .where(
              and(
                inArray(threads.id, references),
                isNull(threads.deletedAt),
                ctx.pluginPosts,
              ),
            )
        ).map((row) => row.id),
      )
    : undefined;
  const hidden = (id: string) =>
    access?.hidden(id) || (scoped && !scoped.has(id));
  const writable = new Map<string, boolean>();
  for (const { id, authorId, channelId, post, topic, parentId, turn } of rows) {
    if (hidden(id) || hidden(post.rootId) || (parentId && hidden(parentId))) {
      views.set(id, undefined);
      continue;
    }
    access?.record(post.rootId);
    if (parentId) access?.record(parentId);
    // A plain topic name may accompany the byline. A Markdown address
    // belongs to the authorized topic body, never a second raw preview.
    if (turn?.topicTitle && hasAddress(turn.topicTitle)) turn.topicTitle = null;
    if (authorId === ctx.actor.memberId && personal && !writable.has(channelId))
      writable.set(channelId, await canWrite(ctx, channelId));
    const status = recordingStatus(post);
    const canManage =
      authorId === ctx.actor.memberId &&
      !!writable.get(channelId) &&
      !(status === "failed" && !post.modelScope);
    views.set(id, {
      rootId: post.rootId,
      source: post.source,
      status,
      durationMs: post.durationMs,
      ...(post.recordedAt && {
        recordedAt: new Date(post.recordedAt).toISOString(),
      }),
      speakerCount: post.speakerCount,
      ...(topic !== null && { topic }),
      revision: post.revision,
      canManage,
      ...(status === "failed" && post.error && { error: post.error }),
      ...(post.incomplete && { incomplete: true }),
      ...(turn?.threadId &&
        parentId && { turn: originalTurn(turn, parentId, personal) }),
    });
  }
  return views;
}

// Keep recorder-only details out of the common projection. A feed can
// include both the actual root and an embedded share of that same root.
export async function failedTranscriptModels(
  ctx: CommandContext,
  direct: readonly { id: string }[],
  views: Map<string, TranscriptionPost | undefined>,
) {
  const failures = new Map<string, TranscriptionPost>();
  const sessionId = requests.getStore()?.sessionId;
  if (!sessionId || !personalSession(ctx) || ctx.approvedAction)
    return failures;
  const ids = direct.flatMap(({ id }) => {
    const post = views.get(id);
    return post?.status === "failed" && post.canManage && post.rootId === id
      ? [id]
      : [];
  });
  if (!ids.length) return failures;
  const { memberId, workspaceId } = ctx.actor;
  const rows = await ctx.db
    .select({
      id: transcriptPosts.rootId,
      scope: transcriptPosts.modelScope,
      target: transcriptPosts.modelId,
      modelId: models.modelId,
      alias: models.alias,
      choices: models.choices,
    })
    .from(transcriptPosts)
    .innerJoin(threads, eq(threads.id, transcriptPosts.rootId))
    .innerJoin(members, eq(members.id, threads.authorId))
    .innerJoin(session, eq(session.userId, members.id))
    .innerJoin(models, eq(models.id, transcriptPosts.aiModelId))
    .where(
      and(
        inArray(transcriptPosts.rootId, ids),
        eq(transcriptPosts.status, "failed"),
        eq(transcriptPosts.modelFailed, true),
        isNull(threads.deletedAt),
        eq(members.id, memberId),
        eq(members.workspaceId, workspaceId),
        eq(members.active, true),
        eq(session.id, sessionId),
        sql`${session.expiresAt} > clock_timestamp()`,
        eq(models.workspaceId, workspaceId),
        eq(models.scope, transcriptPosts.modelScope),
        or(eq(models.scope, "workspace"), eq(models.creatorId, memberId)),
      ),
    );
  for (const row of rows) {
    const post = views.get(row.id);
    const name = (
      row.choices.length
        ? row.choices.find((choice) => choice.modelId === row.target)?.alias
        : row.modelId === row.target
          ? row.alias
          : undefined
    )?.trim();
    if (post && name && row.scope)
      failures.set(row.id, {
        ...post,
        modelFailure: { scope: row.scope, name },
      });
  }
  return failures;
}

export async function isTranscriptPost(ctx: CommandContext, threadId: string) {
  const [row] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.id, threadId), not(notTranscriptPost)));
  return !!row;
}

// A mixed, unassigned interval is evidence of speech, not a new person.
// Explicitly linked account IDs count once, even across multiple voice clusters.
export const countedSpeaker = sql<string | null>`case
  when ${transcriptTurns.memberId} is not null then 'member:' || ${transcriptTurns.memberId}
  when ${transcriptTurns.uncertain} and ${transcriptTurns.speakerName} = ${unknownSpeaker} then null
  else ${transcriptTurns.speakerId} end`;
