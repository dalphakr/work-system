import { agentRuns } from "@work-system/db/schema/agent-runs";
import { channels, threads } from "@work-system/db/schema/conversations";
import { threadFileMentions as mentions } from "@work-system/db/schema/file-comments";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { and, desc, eq, exists, isNull, notExists, or, sql } from "drizzle-orm";
import { delegatedRead } from "../../delegated-posts.ts";
import type { Registry } from "../../registry.ts";
import { requireProject } from "../projects/access.ts";
import { readThread, sharedBranch, visiblePost } from "./access.ts";
import { readableFileMentions } from "./file-mention-records.ts";
import { scope } from "./scope.ts";
import { notTranscriptPost } from "./transcript-views.ts";
import { threadViews } from "./views.ts";

export function registerFileMentions(registry: Registry) {
  registry.register(c.listFiles, async (input, ctx) => {
    const { threadId, excludePrivateThreads } = input;
    const root = await readThread(ctx, threadId, excludePrivateThreads);
    const access = delegatedRead(ctx);
    await access?.require(root.id);
    const rows = await ctx.db
      .select({
        id: threads.id,
        body: threads.body,
        agentPostKind: threads.agentPostKind,
        projectId: channels.projectId,
      })
      .from(threads)
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .where(
        and(
          eq(channels.id, root.channelId),
          visiblePost(ctx.actor.memberId),
          sharedBranch(excludePrivateThreads),
          isNull(threads.deletedAt),
          ctx.pluginPosts,
          notTranscriptPost,
          or(eq(threads.id, root.id), sql`${root.id}=any(${threads.path})`),
        ),
      );
    await access?.check(rows.map((r) => r.id));
    const resolved = await readableFileMentions(
      ctx,
      rows.filter((r) => !access?.hidden(r.id)),
      true,
    );
    const files = new Map<
      string,
      { projectId: string; project: string; path: string; mentionCount: number }
    >();
    for (const row of rows) {
      if (resolved.has(row.id)) access?.record(row.id, row.body);
      const seen = new Set<string>();
      for (const file of resolved.get(row.id) ?? []) {
        const key = JSON.stringify([file.projectId, file.path]);
        if (seen.has(key)) continue;
        seen.add(key);
        const current = files.get(key);
        if (current) current.mentionCount++;
        else
          files.set(key, {
            projectId: file.projectId,
            project: file.project,
            path: file.path,
            mentionCount: 1,
          });
      }
    }
    return {
      files: [...files.values()].sort(
        (a, b) =>
          a.project.localeCompare(b.project) || a.path.localeCompare(b.path),
      ),
    };
  });
  registry.register(c.fileMentions, async (input, ctx) => {
    const { projectId, path, excludePrivateThreads } = input;
    await requireProject(ctx, projectId);
    // Older posts and body writers outside thread.update may have no current
    // index. Resolve those only when their body can contain a file reference.
    const indexed = ctx.db
      .select({ ordinal: mentions.ordinal })
      .from(mentions)
      .where(
        and(
          eq(mentions.threadId, threads.id),
          eq(
            mentions.bodyHash,
            sql`encode(sha256(convert_to(${threads.body},'UTF8')),'hex')`,
          ),
        ),
      );
    const runOrigin = ctx.db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.answerId, threads.id),
          eq(agentRuns.retired, false),
          eq(agentRuns.projectId, projectId),
        ),
      );
    const target = ctx.db
      .select({ ordinal: mentions.ordinal })
      .from(mentions)
      .where(
        and(
          eq(mentions.threadId, threads.id),
          eq(mentions.projectId, projectId),
          eq(mentions.path, path),
        ),
      );
    const rows = await ctx.db
      .select({ thread: threads, projectId: channels.projectId })
      .from(threads)
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .where(
        and(
          await scope(ctx, { excludePrivateThreads }),
          notTranscriptPost,
          or(
            exists(target),
            and(
              sql`(position('[' in ${threads.body}) > 0 or position('【' in ${threads.body}) > 0 or position('<' in ${threads.body}) > 0)`,
              or(notExists(indexed), exists(runOrigin)),
            ),
          ),
        ),
      )
      .orderBy(
        desc(sql`coalesce(${threads.publishedAt},${threads.createdAt})`),
        desc(threads.id),
      );
    const resolved = await readableFileMentions(
      ctx,
      rows.map((row) => ({
        id: row.thread.id,
        body: row.thread.body,
        agentPostKind: row.thread.agentPostKind,
        projectId: row.projectId,
      })),
      true,
    );
    const hits = rows.filter((row) =>
      resolved
        .get(row.thread.id)
        ?.some((file) => file.projectId === projectId && file.path === path),
    );
    return {
      threads: await threadViews(
        ctx,
        hits.map((r) => r.thread),
        { excludePrivateThreads },
      ),
    };
  });
}
