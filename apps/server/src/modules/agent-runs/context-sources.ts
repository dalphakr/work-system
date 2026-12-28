import { members, user } from "@work-system/db/schema/account";
import {
  contextAccess,
  contextBindings,
} from "@work-system/db/schema/agent-context-access";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { projectIssues, projectPulls } from "@work-system/db/schema/projects";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import {
  type Thread,
  visibleChannel,
  visiblePost,
} from "../conversations/access.ts";

export type SourcePolicy = ((source: Thread) => Promise<boolean>) & {
  batch?: (ids: string[]) => Promise<Set<string>>;
  channels?: (ids: string[]) => Promise<Set<string>>;
};
export const requested = (ids: readonly string[]) =>
  sql`${threads.id} = any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))`;

// Both callers already join channels in this workspace and require an
// active reader. Apply the same direct-channel membership test in that
// statement, even when every linked thread is in a different group DM.
// Keep resource-specific authorization in visibleChannel.
export const directMembership = (memberId: string) => sql`(
  ${channels.type} not in ('dm','group_dm','self') or exists (
    select from ${channelMembers} where ${channelMembers.channelId}=${channels.id}
    and ${channelMembers.userId}=${memberId}
  )
)`;
export const requiresResourceCheck = sql<boolean>`(
  ${channels.projectId} is not null or ${channels.type} not in ('workspace','dm','group_dm','self')
)`;

type Live = {
  version: string | null;
  item: string | null;
  answer?: string | null;
};

// Legacy rows retain their exact post version. A verified completed answer
// also has an attempt-specific content version that survives publication.
export function currentVersion(live: Live | undefined, version: string) {
  if (!live?.answer) return version;
  if (version === live.version) return live.answer;
  if (version === `public:${live.version}`) return `public:${live.answer}`;
  return version;
}
export function matches(live: Live | undefined, version: string) {
  return (
    !!live &&
    (live.version === version ||
      live.item === version ||
      (!!live.answer &&
        (live.answer === version || version === `public:${live.answer}`)) ||
      (live.version !== null && version === `public:${live.version}`))
  );
}

// Use the same post and channel checks as findThread, batched by channel.
// A digest covers even same-timestamp edits, a replacement with the same ID,
// a changed share edge, and retry of a run using the same answer post.
export async function liveVersions(
  ctx: CommandContext,
  ids: string[],
  policy?: SourcePolicy,
) {
  const result = new Map<string, Live>();
  if (!ids.length) return result;
  const rows = await ctx.db
    .select({
      id: threads.id,
      channel: threads.channelId,
      resourceCheck: requiresResourceCheck,
      run: agentRuns.id,
      state: agentRuns.state,
      // P-109 freezes a completed item, never the unfinished body. The
      // originating attempt and binding must survive any later revisions.
      item: sql<
        string | null
      >`case when ${agentRuns.state} in ('running','waiting_input','waiting_approval','completed')
        then 'item:' || encode(sha256(convert_to(jsonb_build_array(
          ${agentRuns.id},${agentRuns.ownerId},${contextBindings.accessId},
          ${threads.channelId},${threads.path},${threads.createdAt}
        )::text, 'UTF8')), 'hex') end`,
      // thread.publish clears the last streaming timestamp and changes
      // visibility. Authorization still uses the current post and channel
      // below. A content edit, new attempt or different owner cannot match.
      answer: sql<string | null>`case when ${threads.agentPostKind}='answer'
        and ${agentRuns.state}='completed' and ${agentRuns.ownerId}=${threads.authorId}
        and ${agentRuns.workspaceId}=${ctx.actor.workspaceId}
        then 'answer:' || encode(sha256(convert_to(jsonb_build_array(
          ${threads.id},${agentRuns.id},${agentRuns.ownerId},${threads.channelId},
          ${threads.parentThreadId},${threads.rootId},${threads.path},
          ${threads.sourceThreadId},${threads.dataReviewRdbId},${user.name},
          ${threads.authorAgent},${threads.authorCloudAgentId},${threads.type},
          ${threads.createdAt},${threads.bodyEditedAt},${threads.syncRevision},
          case when not ${threads.isPrivate} then ${threads.editedAt} end,
          ${channels.name},${channels.projectId},${channels.type},${channels.rdbId},
          encode(sha256(convert_to(${threads.body}, 'UTF8')), 'hex')
        )::text,'UTF8')), 'hex') end`,
      version: sql<string>`encode(sha256(convert_to(jsonb_build_array(
      ${threads.channelId}, ${threads.parentThreadId}, ${threads.rootId}, ${threads.path},
      ${threads.sourceThreadId}, ${threads.dataReviewRdbId}, ${threads.authorId}, ${user.name},
      ${threads.authorAgent}, ${threads.authorCloudAgentId}, ${threads.agentPostKind}, ${threads.type},
      ${threads.createdAt}, ${threads.editedAt}, ${threads.bodyEditedAt}, ${threads.syncRevision},
      ${threads.isPrivate}, ${threads.publishedAt}, ${agentRuns.id},
      ${channels.name}, ${channels.projectId}, ${channels.type}, ${channels.rdbId},
      ${projectIssues.number}, ${projectIssues.title}, ${projectIssues.status},
      ${projectPulls.number}, ${projectPulls.title}, ${projectPulls.state},
      encode(sha256(convert_to(${threads.body}, 'UTF8')), 'hex')
    )::text, 'UTF8')), 'hex')`,
    })
    .from(threads)
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .innerJoin(
      members,
      and(
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.id, ctx.actor.memberId),
        eq(members.active, true),
      ),
    )
    .leftJoin(user, eq(user.id, threads.authorId))
    .leftJoin(
      agentRuns,
      and(eq(agentRuns.answerId, threads.id), eq(agentRuns.retired, false)),
    )
    .leftJoin(contextBindings, eq(contextBindings.runId, agentRuns.id))
    .leftJoin(
      projectIssues,
      and(
        eq(projectIssues.threadId, threads.id),
        eq(projectIssues.projectId, channels.projectId),
      ),
    )
    .leftJoin(
      projectPulls,
      and(
        eq(projectPulls.threadId, threads.id),
        eq(projectPulls.projectId, channels.projectId),
      ),
    )
    .where(
      and(
        requested(ids),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        directMembership(ctx.actor.memberId),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
        ctx.pluginPosts,
      ),
    );
  const channelsRead = new Set<string>();
  for (const channel of new Set(
    rows.filter((r) => r.resourceCheck).map((r) => r.channel),
  )) {
    if (await visibleChannel(ctx.db, ctx.actor, channel))
      channelsRead.add(channel);
  }
  for (const row of rows)
    if (!row.resourceCheck || channelsRead.has(row.channel))
      result.set(row.id, {
        version: !row.run || row.state === "completed" ? row.version : null,
        item: row.item,
        answer: row.answer,
      });
  if (policy && result.size) {
    if (policy.batch) {
      const allowed = await policy.batch([...result.keys()]);
      for (const id of result.keys()) if (!allowed.has(id)) result.delete(id);
    } else {
      const sources = await ctx.db
        .select()
        .from(threads)
        .where(requested([...result.keys()]));
      const allowed = new Set<string>();
      for (const source of sources)
        if (await policy(source)) allowed.add(source.id);
      for (const id of result.keys()) if (!allowed.has(id)) result.delete(id);
    }
  }
  return result;
}

// Read only the current attempt. A previous, retired attempt with this post
// ID cannot supply a receipt or change the current answer's eligibility.
export async function deliveries(ctx: CommandContext, ids: readonly string[]) {
  return ctx.db
    .select({
      id: threads.id,
      kind: threads.agentPostKind,
      privateTree: sql<boolean>`${threads.isPrivate} or ${threads.dataReviewRdbId} is not null or exists (
        select from ${threads} p where p.id = any(${threads.path}) and (p.is_private or p.data_review_rdb_id is not null))`,
      agent: threads.authorAgent,
      cloud: threads.authorCloudAgentId,
      author: threads.authorId,
      channel: threads.channelId,
      resourceCheck: requiresResourceCheck,
      deleted: threads.deletedAt,
      run: agentRuns.id,
      state: agentRuns.state,
      owner: agentRuns.ownerId,
      binding: contextBindings.id,
      receipt: contextAccess.id,
      member: contextAccess.memberId,
      boundAgent: contextAccess.agentId,
      destination: contextAccess.channelId,
      versions: contextAccess.versions,
      toolVersions: contextBindings.toolVersions,
      workspaceChannel: sql<boolean>`${channels.type}='workspace' and ${channels.projectId} is null`,
      // Old clients have no receipts. A visible card is not evidence that an
      // answer derived below it is safe, even if its source still exists.
      legacyShare: sql<boolean>`exists (select from ${threads} p
      where p.id = any(${threads.path}) and p.source_thread_id is not null)`,
    })
    .from(threads)
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .innerJoin(
      members,
      and(
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    )
    .leftJoin(
      agentRuns,
      and(eq(agentRuns.answerId, threads.id), eq(agentRuns.retired, false)),
    )
    .leftJoin(
      contextBindings,
      and(
        eq(contextBindings.answerId, threads.id),
        or(
          eq(contextBindings.runId, agentRuns.id),
          and(isNull(agentRuns.id), isNull(contextBindings.runId)),
        ),
      ),
    )
    .leftJoin(
      contextAccess,
      and(
        eq(contextAccess.id, contextBindings.accessId),
        eq(contextAccess.workspaceId, ctx.actor.workspaceId),
      ),
    )
    .where(
      and(
        requested(ids),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        directMembership(ctx.actor.memberId),
        visiblePost(ctx.actor.memberId),
        ctx.pluginPosts,
      ),
    );
}
