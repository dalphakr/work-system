import { user } from "@work-system/db/schema/account";
import {
  threads,
  transcriptPosts,
  transcriptTurns,
} from "@work-system/db/schema/conversations";
import type {
  TranscriptionPost,
  TranscriptionSpeaker,
  TranscriptTurn,
} from "@work-system/protocol/transcriptions";
import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lte,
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
import { requireChannel, visiblePost } from "./access.ts";

type Turn = typeof transcriptTurns.$inferSelect;
export const transcriptionReceipt = "Transcribed conversation";
export const unknownSpeaker = "Unknown speaker";

export const notTranscriptTurn = sql`not exists (
  select from ${transcriptTurns} where ${transcriptTurns.threadId} = ${threads.id}
)`;

// File mention fallback must not interpret a spoken filename or a pasted
// command in the generated title or utterances as a user-created link.
export const notTranscriptPost = and(
  notTranscriptTurn,
  sql`not exists (select from ${transcriptPosts} where ${transcriptPosts.rootId} = ${threads.id})`,
);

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

export function originalTurn(turn: Turn): TranscriptTurn {
  return {
    id: turn.threadId,
    threadId: turn.threadId,
    startMs: turn.startMs,
    endMs: turn.endMs,
    topic: turn.topic,
    ...(turn.topicTitle && { topicTitle: turn.topicTitle }),
    text: turn.original,
    speaker: speaker(turn),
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
  const views = new Map<string, TranscriptionPost>();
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
        or(eq(threads.id, root.id), eq(transcriptTurns.rootId, root.id)),
      ),
    );
  // The channel card counts every visible post under the meeting. Keep
  // replyCount scoped to direct children for native cursor pagination.
  const roots = personal
    ? rows
        .filter(
          (row) => row.id === row.post.rootId && row.post.status === "ready",
        )
        .map((row) => row.id)
    : [];
  const totals = roots.length
    ? await ctx.db
        .select({ root: threads.rootId, n: sql<number>`count(*)::int` })
        .from(threads)
        .where(
          and(
            inArray(threads.rootId, roots),
            sql`${threads.id} <> ${threads.rootId}`,
            isNull(threads.deletedAt),
            visiblePost(ctx.actor.memberId),
          ),
        )
        .groupBy(threads.rootId)
    : [];
  const postCounts = new Map(totals.map(({ root, n }) => [root, n]));
  const writable = new Map<string, boolean>();
  for (const { id, authorId, channelId, post, turn } of rows) {
    if (authorId === ctx.actor.memberId && personal && !writable.has(channelId))
      writable.set(channelId, await canWrite(ctx, channelId));
    const canManage =
      authorId === ctx.actor.memberId && !!writable.get(channelId);
    views.set(id, {
      rootId: post.rootId,
      source: post.source,
      status: post.status,
      durationMs: post.durationMs,
      ...(post.recordedAt && {
        recordedAt: new Date(post.recordedAt).toISOString(),
      }),
      speakerCount: post.speakerCount,
      ...(postCounts.has(id) && { postCount: postCounts.get(id) }),
      revision: post.revision,
      canManage,
      ...(post.error && { error: post.error }),
      ...(post.incomplete && { incomplete: true }),
      ...(turn?.threadId && { turn: originalTurn(turn) }),
    });
  }
  return views;
}

export async function isTranscriptPost(ctx: CommandContext, threadId: string) {
  const [row] = await ctx.db
    .select({ id: threads.id })
    .from(threads)
    .innerJoin(transcriptPosts, eq(transcriptPosts.rootId, threads.rootId))
    .leftJoin(transcriptTurns, eq(transcriptTurns.threadId, threads.id))
    .where(
      and(
        eq(threads.id, threadId),
        or(
          eq(threads.id, transcriptPosts.rootId),
          eq(transcriptTurns.rootId, transcriptPosts.rootId),
        ),
      ),
    );
  return !!row;
}

// A mixed, unassigned interval is evidence of speech, not a new person.
// Explicitly linked account IDs count once, even across multiple voice clusters.
export const countedSpeaker = sql<string | null>`case
  when ${transcriptTurns.memberId} is not null then 'member:' || ${transcriptTurns.memberId}
  when ${transcriptTurns.uncertain} and ${transcriptTurns.speakerName} = ${unknownSpeaker} then null
  else ${transcriptTurns.speakerId} end`;

// The recording card shows people from all topics. Keep ordinary reply counts
// and pagination scoped to the direct children and never load the original text.
export async function recordingSpeakers(
  ctx: CommandContext,
  rootIds: string[],
) {
  const faces = new Map<string, TranscriptionSpeaker[]>();
  if (!rootIds.length || !personalSession(ctx)) return faces;
  const voices = ctx.db
    .select({
      rootId: transcriptTurns.rootId,
      first: sql<number>`min(${transcriptTurns.ordinal})`.as("first_turn"),
      rank: sql<number>`row_number() over (
      partition by ${transcriptTurns.rootId} order by min(${transcriptTurns.ordinal})
    )`.as("voice_rank"),
    })
    .from(transcriptTurns)
    .innerJoin(threads, eq(threads.id, transcriptTurns.threadId))
    .where(
      and(
        inArray(transcriptTurns.rootId, rootIds),
        visiblePost(ctx.actor.memberId),
        isNull(threads.deletedAt),
        sql`(${countedSpeaker}) is not null`,
      ),
    )
    .groupBy(transcriptTurns.rootId, countedSpeaker)
    .as("recording_voices");
  const rows = await ctx.db
    .select({
      rootId: transcriptTurns.rootId,
      speakerId: transcriptTurns.speakerId,
      speakerName: transcriptTurns.speakerName,
      memberId: transcriptTurns.memberId,
    })
    .from(voices)
    .innerJoin(
      transcriptTurns,
      and(
        eq(transcriptTurns.rootId, voices.rootId),
        eq(transcriptTurns.ordinal, voices.first),
      ),
    )
    .where(lte(voices.rank, 4))
    .orderBy(asc(voices.rank));
  for (const row of rows) {
    const list = faces.get(row.rootId) ?? [];
    list.push(speaker(row));
    faces.set(row.rootId, list);
  }
  return faces;
}
