import { threadContexts } from "@work-system/db/schema/context";
import { and, eq, sql } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.js";
import type { Channel } from "../conversations/access.js";
import { loadPosts, type Post, sharedThreadPolicy } from "./data.js";
import { evidencePreview } from "./evidence-text.ts";
import { excerptLinks } from "./excerpt-links.ts";
import { fingerprint } from "./memory-sources.js";
import { type PrecedingPiece, precedingSources } from "./preceding.ts";
import {
  bodySummary,
  type Cache,
  covered,
  manualEdit,
} from "./thread-memory.js";

export {
  channelRefreshing,
  editSummary,
  markChannelRefreshing,
  planChannel,
  refreshChannel,
  saveChannel,
  summarizeChannel,
} from "./channel-refresh.js";
export { bodySummary, covered, threadSummaries } from "./thread-memory.js";

export function savedSummaries(
  row: Cache | undefined,
  post: Post | undefined,
  posts: Post[],
) {
  const body = post ? bodySummary(row, post) : null;
  return {
    body:
      body && row
        ? {
            summary: body,
            editedBy: row.bodyEditedBy,
            updatedAt: (row.bodyUpdatedAt ?? row.updatedAt).toISOString(),
          }
        : null,
    following:
      post?.public &&
      row?.followingSummary &&
      covered(
        row,
        posts.filter((p) => p.path.includes(post.id)),
      )
        ? {
            summary: row.followingSummary,
            editedBy: row.followingEditedBy,
            updatedAt: (row.followingUpdatedAt ?? row.updatedAt).toISOString(),
          }
        : null,
  };
}
export async function editThread(
  ctx: CommandContext,
  channel: Channel,
  threadId: string,
  rootId: string,
  part: "body" | "following" | "preceding",
  summary: string,
  material: PrecedingPiece[] = [],
) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`context:thread:${threadId}`},0))`,
  );
  const now = new Date();
  if (part === "preceding") {
    // 04 8-14 (3): the edit stays on this thread with the sources it replaced.
    const values = {
      preceding: summary,
      precedingSources: precedingSources(material),
      precedingEditedBy: ctx.actor.memberId,
      precedingUpdatedAt: now,
      updatedAt: now,
    };
    await ctx.db
      .insert(threadContexts)
      .values({ threadId, ...values })
      .onConflictDoUpdate({ target: threadContexts.threadId, set: values });
    await ctx.emit(
      "context.threadUpdated",
      { channelId: channel.id, threadId, part },
      { type: "thread", id: threadId },
    );
    return {
      summary,
      editedBy: ctx.actor.memberId,
      updatedAt: now.toISOString(),
    };
  }
  const posts = await loadPosts(ctx, channel, {
    rootIds: [rootId],
    publicOnly: true,
  });
  const post = posts.find((p) => p.id === threadId && !p.deletedAt);
  const [row] = await ctx.db
    .select()
    .from(threadContexts)
    .where(eq(threadContexts.threadId, threadId));
  if (!row || !post || !savedSummaries(row, post, posts)[part])
    throw new CommandError(
      "summary_unavailable",
      "This part has no saved summary.",
      409,
    );
  const ids = new Set(row.coveredIds);
  const source = part === "body" ? [post] : posts.filter((p) => ids.has(p.id));
  const manual = manualEdit(summary, ctx.actor.memberId, now, source);
  const memory = { versions: manual.versions, facts: [] };
  await ctx.db
    .update(threadContexts)
    .set(
      part === "body"
        ? {
            bodySummary: summary,
            bodyHash: fingerprint(source),
            bodyMemory: memory,
            bodyManual: manual,
            bodyEditedBy: ctx.actor.memberId,
            bodyUpdatedAt: now,
            updatedAt: now,
          }
        : {
            followingSummary: summary,
            followingHash: fingerprint(source),
            followingMemory: memory,
            followingManual: manual,
            coveredIds: manual.ids,
            followingEditedBy: ctx.actor.memberId,
            followingUpdatedAt: now,
            updatedAt: now,
          },
    )
    .where(eq(threadContexts.threadId, threadId));
  await ctx.emit(
    "context.threadUpdated",
    { channelId: channel.id, threadId, part },
    { type: "thread", id: threadId },
  );
  return {
    summary,
    editedBy: ctx.actor.memberId,
    updatedAt: now.toISOString(),
  };
}
// 04 8-14: Reset drops the edit; the next read rebuilds the part from its sources.
export async function resetThread(
  ctx: CommandContext,
  channel: Channel,
  threadId: string,
  part: "body" | "following" | "preceding",
  expected: true | { updatedAt: string; editedBy: string; summary: string },
  excludePrivateThreads?: boolean,
) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`context:thread:${threadId}`},0))`,
  );
  if (expected !== true) {
    // Compare the exact member-visible revision while holding the row lock.
    // Other sections can change independently. The stored text may include
    // citations or a link that was masked in this reader's confirmation.
    const revisions = {
      preceding: [
        threadContexts.preceding,
        threadContexts.precedingEditedBy,
        threadContexts.precedingUpdatedAt,
      ],
      body: [
        threadContexts.bodySummary,
        threadContexts.bodyEditedBy,
        threadContexts.bodyUpdatedAt,
      ],
      following: [
        threadContexts.followingSummary,
        threadContexts.followingEditedBy,
        threadContexts.followingUpdatedAt,
      ],
    } as const;
    const [summary, author, changed] = revisions[part];
    const [row] = await ctx.db
      .select({
        text: summary,
        ids: threadContexts.coveredIds,
        memory: threadContexts.followingMemory,
        manual: threadContexts.followingManual,
      })
      .from(threadContexts)
      .where(
        and(
          eq(threadContexts.threadId, threadId),
          eq(author, expected.editedBy),
          eq(changed, new Date(expected.updatedAt)),
        ),
      )
      .for("update");
    const text =
      part === "following" && row?.text
        ? evidencePreview({
            text: row.text,
            ids: row.ids,
            facts: row.memory?.facts,
            edited: true,
            manual: row.manual?.text,
          })
        : row?.text;
    const projected = text
      ? await excerptLinks(
          ctx,
          text,
          sharedThreadPolicy(ctx, excludePrivateThreads),
        )
      : null;
    if (!projected || projected.text !== expected.summary)
      throw new CommandError(
        "summary_changed",
        "The summary changed. Review the latest edit before resetting.",
        409,
      );
  }
  const now = new Date();
  const cleared = {
    preceding: {
      preceding: null,
      precedingSources: [],
      precedingBuiltAt: null,
      precedingEditedBy: null,
      precedingUpdatedAt: null,
    },
    body: {
      bodySummary: null,
      bodyMemory: null,
      bodyManual: null,
      bodyHash: null,
      bodyEditedBy: null,
      bodyUpdatedAt: null,
    },
    following: {
      followingSummary: null,
      followingMemory: null,
      followingManual: null,
      followingHash: null,
      followingEditedBy: null,
      followingUpdatedAt: null,
      coveredIds: [],
    },
  }[part];
  await ctx.db
    .update(threadContexts)
    .set({ ...cleared, updatedAt: now })
    .where(eq(threadContexts.threadId, threadId));
  await ctx.emit(
    "context.threadUpdated",
    { channelId: channel.id, threadId, part },
    { type: "thread", id: threadId },
  );
}
