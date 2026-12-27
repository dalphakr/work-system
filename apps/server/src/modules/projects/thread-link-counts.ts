import { channels, threads } from "@work-system/db/schema/conversations";
import {
  privatePullDrafts,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import { sharedBranch, visiblePost } from "../conversations/access.ts";
import { projectVisibility } from "./access.ts";

export type ThreadLinkCounts = {
  issues: number;
  draftPullRequests: number;
  openPullRequests: number;
  mergedPullRequests: number;
};

/** Batch the descendants of rows already visible to this reader. */
export async function threadLinkCounts(
  ctx: CommandContext,
  roots: readonly { id: string; channelId: string }[],
  excludePrivateThreads?: boolean,
): Promise<Map<string, ThreadLinkCounts>> {
  const unique = new Map(roots.map((row) => [row.id, row.channelId]));
  const counts = new Map<string, ThreadLinkCounts>();
  if (!unique.size) return counts;
  const pairs = Array.from(unique, ([id, channelId]) => {
    counts.set(id, {
      issues: 0,
      draftPullRequests: 0,
      openPullRequests: 0,
      mergedPullRequests: 0,
    });
    return sql`(${id}::text, ${channelId}::text)`;
  });
  const rootId = sql<string>`roots.id`;
  const state = sql`case when ${threads.isPrivate} then
    case when ${privatePullDrafts.draft} then 'draft' when not ${privatePullDrafts.draft} then 'open' end
    else ${projectPulls.state} end`;
  const pullCount = (value: "draft" | "open" | "merged") =>
    sql`count(*) filter (where ${threads.type} = 'pr' and ${state} = ${value})`.mapWith(
      Number,
    );
  const rows = await ctx.db
    .select({
      rootId,
      issues: count(projectIssues.threadId),
      draftPullRequests: pullCount("draft"),
      openPullRequests: pullCount("open"),
      mergedPullRequests: pullCount("merged"),
    })
    .from(threads)
    .innerJoin(
      sql`(values ${sql.join(pairs, sql`, `)}) as roots(id, channel_id)`,
      sql`${threads.channelId} = roots.channel_id and ${rootId} = any(${threads.path}) and ${threads.id} <> ${rootId}`,
    )
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .innerJoin(projects, eq(projects.id, channels.projectId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, ctx.actor.memberId),
      ),
    )
    .leftJoin(
      projectIssues,
      and(
        eq(projectIssues.threadId, threads.id),
        eq(projectIssues.projectId, projects.id),
      ),
    )
    .leftJoin(
      projectPulls,
      and(
        eq(projectPulls.threadId, threads.id),
        eq(projectPulls.projectId, projects.id),
      ),
    )
    .leftJoin(privatePullDrafts, eq(privatePullDrafts.threadId, threads.id))
    .where(
      and(
        projectVisibility(ctx.actor),
        visiblePost(ctx.actor.memberId),
        sharedBranch(excludePrivateThreads),
        isNull(threads.deletedAt),
      ),
    )
    .groupBy(rootId);
  for (const { rootId, ...total } of rows) counts.set(rootId, total);
  return counts;
}
