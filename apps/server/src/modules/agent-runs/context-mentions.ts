import { members } from "@work-system/db/schema/account";
import {
  contextAccess as access,
  contextBindings as bindings,
} from "@work-system/db/schema/agent-context-access";
import { agentMentionReplies as requests } from "@work-system/db/schema/agent-mention-replies";
import { channels, threads } from "@work-system/db/schema/conversations";
import { projectMembers, projects } from "@work-system/db/schema/projects";
import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { CloudAgentActor, type CommandContext } from "../../registry.ts";
import { missing, type Thread, visiblePost } from "../conversations/access.ts";
import { projectAgentRole } from "../projects/access.ts";
import {
  changed,
  loadGroups,
  maxSources,
  saveAccess,
  unavailableAnswerIds,
} from "./context-access.ts";
import { verifyAccess } from "./context-bindings.ts";
import { requested, type SourcePolicy } from "./context-sources.ts";

// P-249. Cloud reads are narrower than an ordinary member's. In addition to
// the connector, check the active mentioner, public ancestry and project at
// every hop. A self-chat cannot follow a share or leave this specific root.
export function mentionPolicy(
  ctx: CommandContext,
  mention: Thread,
  self: boolean,
): SourcePolicy {
  // A share into another project or a workspace channel cannot carry private
  // sources with it, even if the Agent belongs to both projects.
  const invitedProject =
    ctx.actor instanceof CloudAgentActor
      ? and(
          isNotNull(projectAgentRole(ctx.actor)),
          sql`exists (select from ${channels} origin
          join ${projectMembers} pm on pm.project_id = origin.project_id
          where origin.id = ${mention.channelId} and origin.project_id = ${projects.id}
            and pm.user_id = ${members.id})`,
        )
      : undefined;
  const channelReach = or(
    and(eq(channels.type, "workspace"), isNull(channels.projectId)),
    and(
      eq(channels.type, "project"),
      or(eq(projects.visibility, "public"), invitedProject),
      eq(projects.archived, false),
    ),
  );
  // An invocation in a self-chat is confined to its exact root. Channel
  // links and independently stored notes are outside that grant.
  const readableChannels = async (ids: string[]) => {
    if (self || !mention.authorId || !ids.length) return new Set<string>();
    const rows = await ctx.db
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        members,
        and(
          eq(members.id, mention.authorId),
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.active, true),
        ),
      )
      .leftJoin(
        projects,
        and(
          eq(projects.id, channels.projectId),
          eq(projects.workspaceId, ctx.actor.workspaceId),
        ),
      )
      .where(
        and(
          eq(channels.workspaceId, ctx.actor.workspaceId),
          eq(channels.archived, false),
          channelReach,
          sql`${channels.id}=any(array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)))`,
        ),
      );
    return new Set(rows.map((row) => row.id));
  };
  const batch = async (ids: string[]) => {
    if (!mention.authorId || !ids.length) return new Set<string>();
    const rows = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(channels, eq(channels.id, threads.channelId))
      .innerJoin(
        members,
        and(
          eq(members.id, mention.authorId),
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.active, true),
        ),
      )
      .leftJoin(
        projects,
        and(
          eq(projects.id, channels.projectId),
          eq(projects.workspaceId, ctx.actor.workspaceId),
        ),
      )
      .where(
        and(
          requested(ids),
          eq(channels.workspaceId, ctx.actor.workspaceId),
          eq(channels.archived, false),
          eq(threads.isPrivate, false),
          isNull(threads.deletedAt),
          ne(threads.type, "activity"),
          isNull(threads.dataReviewRdbId),
          sql`not exists (select from ${threads} p where p.id=any(${threads.path}) and (p.is_private or p.data_review_rdb_id is not null))`,
          visiblePost(ctx.actor.memberId),
          visiblePost(mention.authorId),
          self
            ? and(
                eq(channels.type, "self"),
                eq(channels.creatorId, ctx.actor.memberId),
                eq(threads.rootId, mention.rootId),
                eq(channels.id, mention.channelId),
                eq(members.id, ctx.actor.memberId),
              )
            : channelReach,
        ),
      );
    return new Set(rows.map((r) => r.id));
  };
  return Object.assign(
    async (source: Thread) =>
      !self && (await batch([source.id])).has(source.id),
    { batch, channels: readableChannels },
  );
}

async function readBinding(ctx: CommandContext, requestId: string) {
  const [row] = await ctx.db
    .select({ access })
    .from(bindings)
    .innerJoin(access, eq(access.id, bindings.accessId))
    .where(eq(bindings.requestId, requestId));
  return row?.access;
}

// MCP and CLI share a request. A later, narrower read must never silently
// discard evidence from a previous read. Retain the first version on edit:
// an ambiguous reply to that request cannot be published as a fresh answer.
export async function rememberMention(
  ctx: CommandContext,
  requestId: string,
  mention: Thread,
  accessId: string | undefined,
  policy: SourcePolicy,
) {
  const [request] = await ctx.db
    .select()
    .from(requests)
    .where(
      and(
        eq(requests.requestId, requestId),
        eq(requests.workspaceId, ctx.actor.workspaceId),
        eq(requests.threadId, mention.id),
        eq(requests.memberId, ctx.actor.memberId),
        eq(requests.agentId, ctx.actor.agentId ?? ""),
        isNull(requests.cancelledAt),
      ),
    )
    .for("update");
  if (
    !request ||
    !policy.batch ||
    !(await policy.batch([mention.id])).has(mention.id)
  )
    missing();
  // A managed read always includes the active mention, even in an
  // ordinary workspace. Never return an untracked generation input.
  if (!accessId) changed();
  const [row] = await ctx.db
    .select()
    .from(access)
    .where(eq(access.id, accessId));
  if (
    !row ||
    row.threadId !== mention.id ||
    row.channelId !== mention.channelId
  )
    changed();
  const { initial } = await verifyAccess(ctx, row, policy);
  if (!initial.some(([id]) => id === mention.id)) changed();
  if (request.completed) return;
  const previous = await readBinding(ctx, requestId);
  if (previous?.id === row.id) return;
  if (previous) {
    if (
      previous.threadId !== mention.id ||
      previous.channelId !== mention.channelId ||
      previous.memberId !== row.memberId ||
      previous.agentId !== row.agentId ||
      previous.role !== row.role
    )
      changed();
    const prior = (await loadGroups(ctx, [previous.versions]))(
      previous.versions,
    ).flat();
    if (!prior.length) changed();
    const versions = new Map(prior);
    for (const [id, version] of initial) {
      const old = versions.get(id);
      // Preserve a superseded original until this request is abandoned.
      // The same revision reached later through a restricted route must
      // also retain that restriction, even if initially read in public.
      if (!old || old === `public:${version}`) versions.set(id, version);
    }
    if (versions.size > maxSources) changed();
    accessId = await saveAccess(
      ctx,
      { threadId: mention.id, channelId: mention.channelId },
      versions,
      previous.id,
    );
  }
  await ctx.db
    .insert(bindings)
    .values({ requestId, accessId })
    .onConflictDoUpdate({ target: bindings.requestId, set: { accessId } });
}

// Called with the request locked, including retries returning an existing
// answer. An access ID is never accepted from the CLI or included in a reply.
export async function checkMentionAccess(
  ctx: CommandContext,
  requestId: string,
  mention: Thread,
  self: boolean,
  replyId: string | null,
) {
  const policy = mentionPolicy(ctx, mention, self);
  if (!policy.batch || !(await policy.batch([mention.id])).has(mention.id))
    missing();
  const row = await readBinding(ctx, requestId);
  if (!row) {
    // A pre-migration completion can still be retried through the CLI.
    // Never use its idempotency receipt as permission to return a quote.
    if (
      replyId &&
      (await unavailableAnswerIds(ctx, [replyId], policy)).has(replyId)
    )
      changed();
    return;
  }
  if (
    (!replyId && row.expiresAt.getTime() <= Date.now()) ||
    row.threadId !== mention.id ||
    row.channelId !== mention.channelId
  )
    changed();
  const recheck = async () => {
    await verifyAccess(ctx, row, policy);
    if (!replyId && row.expiresAt.getTime() <= Date.now()) changed();
  };
  await recheck();
  return recheck;
}

export async function finishMention(
  ctx: CommandContext,
  requestId: string,
  answerId: string,
) {
  await ctx.db
    .update(bindings)
    .set({ answerId })
    .where(and(eq(bindings.requestId, requestId), isNull(bindings.answerId)));
}
