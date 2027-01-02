import { members } from "@work-system/db/schema/account";
import { agentMentionReplies as requests } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import {
  projectCloudAgents,
  projectMembers,
  projects,
} from "@work-system/db/schema/projects";
import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { CloudAgentActor, type CommandContext } from "../../registry.ts";
import { queueMentionEvent } from "../cloud-agents/events.ts";
import { cloudAgentRole } from "../cloud-agents/index.ts";
import { readProject } from "../projects/access.ts";
import {
  type Channel,
  denied,
  findThread,
  missing,
  type Thread,
} from "./access.ts";

export type CloudAgent = typeof cloudAgents.$inferSelect;

const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;
export const isCloudAgentId = (id: string) => uuidPattern.test(id);

// How a cloud Agent appears as an author (01 T-07): its current alias, service
// and whether it is still connected. Like a member's name, a renamed Agent
// shows its new alias on earlier posts too (P-249). The alias stored on the
// post is used only when the Agent can't be read.
export async function cloudAgentAuthors(
  ctx: CommandContext,
  ids: readonly (string | null | undefined)[],
) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  const rows = wanted.length
    ? await ctx.db
        .select({
          id: cloudAgents.id,
          alias: cloudAgents.alias,
          service: cloudAgents.service,
          status: cloudAgents.status,
        })
        .from(cloudAgents)
        .where(
          and(
            inArray(cloudAgents.id, wanted),
            eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
          ),
        )
    : [];
  const authors = new Map(rows.map((row) => [row.id, row]));
  return (id: string | null | undefined, storedAlias: string | null) => {
    const row = id ? authors.get(id) : undefined;
    return {
      authorAgent: row?.alias ?? storedAlias,
      authorCloudAgent: row
        ? {
            id: row.id,
            service: row.service,
            disconnected: row.status === "disconnected",
          }
        : null,
    };
  };
}

// The cloud Agent writing with its own credential, as the authenticator proved
// it. Its posts name it as the author (01 T-07); a delegated run never does.
export async function actingCloudAgent(ctx: CommandContext) {
  const { agentId, runId, memberId, workspaceId } = ctx.actor;
  const verified = ctx.authenticatedMentionAgent;
  if (
    !agentId ||
    runId !== undefined ||
    verified?.agentId !== agentId ||
    verified.memberId !== memberId ||
    verified.workspaceId !== workspaceId ||
    !isCloudAgentId(agentId)
  )
    return undefined;
  const [row] = await ctx.db
    .select({ agent: cloudAgents })
    .from(cloudAgents)
    .innerJoin(members, eq(members.id, cloudAgents.memberId))
    .where(
      and(
        eq(cloudAgents.id, agentId),
        eq(cloudAgents.workspaceId, workspaceId),
        eq(cloudAgents.memberId, memberId),
        eq(cloudAgents.status, "connected"),
        eq(members.workspaceId, workspaceId),
        eq(members.active, true),
      ),
    );
  return row?.agent;
}

export async function authenticatedCloudAgent(ctx: CommandContext) {
  return (await actingCloudAgent(ctx))?.id;
}

// A cloud Agent reacts to or shares only a post it may read. Anything else
// reads as missing, like a post the member can't see.
export async function requireCloudAgentRead(
  ctx: CommandContext,
  agent: CloudAgent,
  thread: Thread,
) {
  if (!(await cloudAgentCanRead(ctx, agent, thread))) missing();
}

// A cloud Agent writes only where it can be called (04 9-17).
export async function requireCloudAgentChannel(
  ctx: CommandContext,
  agent: CloudAgent,
  channel: Channel,
) {
  if (!(await cloudAgentChannelOpen(ctx, channel, agent)))
    denied(
      "Cloud agents can post only in accessible channels and their connector's own chat.",
    );
}

// Mentions and deliveries start with a member or a background worker. Resolve
// the actual connection before checking access as the Agent, not the sender.
export async function cloudAgentActor(
  ctx: CommandContext,
  agent: CloudAgent,
): Promise<CloudAgentActor | null> {
  if (
    agent.workspaceId !== ctx.actor.workspaceId ||
    agent.status !== "connected"
  )
    return null;
  const [row] = await ctx.db
    .select({ role: members.role, permission: cloudAgents.permission })
    .from(cloudAgents)
    .innerJoin(members, eq(members.id, cloudAgents.memberId))
    .where(
      and(
        eq(cloudAgents.id, agent.id),
        eq(cloudAgents.memberId, agent.memberId),
        eq(cloudAgents.workspaceId, agent.workspaceId),
        eq(cloudAgents.status, "connected"),
        eq(members.workspaceId, agent.workspaceId),
        eq(members.active, true),
      ),
    );
  return row
    ? new CloudAgentActor(agent, cloudAgentRole(row.role, row.permission))
    : null;
}

export async function cloudAgentChannelOpen(
  ctx: CommandContext,
  channel: Channel,
  agent: CloudAgent,
) {
  if (channel.archived || channel.workspaceId !== ctx.actor.workspaceId)
    return false;
  const actor = await cloudAgentActor(ctx, agent);
  if (!actor) return false;
  if (channel.type === "workspace") return !channel.projectId;
  if (channel.type === "self")
    return !channel.projectId && channel.creatorId === agent.memberId;
  if (channel.type !== "project" || !channel.projectId) return false;
  const project = await readProject(ctx.db, actor, channel.projectId);
  return !!project && !project.archived;
}

// What the Agent may read for this post: the accessible channel, or in its
// connector's own chat only the thread (root and replies) it was called to.
export type CloudAgentReadScope =
  | { scope: "public" }
  | { scope: "self"; rootId: string };

export async function cloudAgentCanRead(
  ctx: CommandContext,
  agent: CloudAgent,
  thread: Thread,
  mentioned = false,
): Promise<CloudAgentReadScope | null> {
  if (
    thread.deletedAt ||
    thread.isPrivate ||
    thread.dataReviewRdbId ||
    thread.type === "activity"
  )
    return null;
  const actor = await cloudAgentActor(ctx, agent);
  if (!actor) return null;
  const readable = await findThread({ ...ctx, actor }, thread.id);
  if (!readable) return null;
  const [channel] = await ctx.db
    .select()
    .from(channels)
    .where(eq(channels.id, readable.channelId));
  if (!channel || channel.archived) return null;
  if (mentioned && channel.projectId) {
    const [authorized] = await ctx.db
      .select({ id: projects.id })
      .from(projects)
      .leftJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, projects.id),
          eq(projectMembers.userId, readable.authorId ?? ""),
        ),
      )
      .where(
        and(
          eq(projects.id, channel.projectId),
          or(
            eq(projects.visibility, "public"),
            isNotNull(projectMembers.userId),
          ),
        ),
      );
    if (!authorized) return null;
  }
  if (channel.type !== "self") return { scope: "public" };
  const scope = { scope: "self", rootId: readable.rootId } as const;
  if (mentioned) return scope;
  // In the connector's own chat the Agent reads only the thread it was called to.
  const [request] = await ctx.db
    .select({ id: requests.requestId })
    .from(requests)
    .innerJoin(threads, eq(threads.id, requests.threadId))
    .where(
      and(
        eq(requests.agentId, agent.id),
        isNull(requests.cancelledAt),
        eq(threads.rootId, readable.rootId),
      ),
    )
    .limit(1);
  return request ? scope : null;
}

// A completed mention still identifies a participant. An automatic follow-up
// never enrolls anyone, even if the original mention is later deleted.
async function discussionAgents(
  ctx: CommandContext,
  thread: Thread,
  channel: Channel,
) {
  const seen = await ctx.db
    .selectDistinct({ id: requests.agentId })
    .from(requests)
    .innerJoin(threads, eq(threads.id, requests.threadId))
    .where(
      and(
        eq(requests.workspaceId, ctx.actor.workspaceId),
        eq(requests.followUp, false),
        isNull(requests.cancelledAt),
        eq(threads.rootId, thread.rootId),
        eq(threads.channelId, channel.id),
        isNull(threads.deletedAt),
        eq(threads.isPrivate, false),
        isNull(threads.dataReviewRdbId),
        // Removing an Agent ends its participation. A later invitation
        // must not silently resume old discussions.
        channel.type === "self"
          ? undefined
          : sql`exists (
              select 1 from ${channelAgents} ca
              where ca.channel_id = ${channel.id}
                and ca.cloud_agent_id::text = ${requests.agentId}
                and ca.joined_at <= ${requests.createdAt}
            )`,
      ),
    );
  return seen.map(({ id }) => id).filter(isCloudAgentId);
}

// One request per post and Agent; an edit adds only newly mentioned Agents
// because the earlier ones already hold their row (01 I-09). A cloud Agent's
// own post calls no cloud Agent, so two Agents can't keep calling each other
// (P-249). Posts by members and by local Agents under their owner still do.
export async function requestCloudAgentMentions(
  ctx: CommandContext,
  thread: Thread,
  channel: Channel,
  agentIds: ReadonlySet<string>,
  action: "created" | "edited" | "published",
) {
  if (
    thread.authorCloudAgentId ||
    thread.isPrivate ||
    thread.dataReviewRdbId ||
    thread.type !== "thread"
  )
    return;
  const direct = new Set(
    [...agentIds].filter(isCloudAgentId).map((id) => id.toLowerCase()),
  );
  const ids = new Set(direct);
  if (
    action !== "edited" &&
    thread.parentThreadId &&
    thread.authorId === ctx.actor.memberId &&
    !thread.authorAgent &&
    !thread.agentPostKind &&
    !ctx.actor.agentId &&
    !ctx.actor.runId &&
    !ctx.onBehalfOfCloudAgent &&
    (channel.type === "workspace" ||
      channel.type === "project" ||
      channel.type === "self")
  ) {
    for (const id of await discussionAgents(ctx, thread, channel)) ids.add(id);
  }
  if (!ids.size) return;
  const mentioned = await ctx.db
    .select()
    .from(cloudAgents)
    .where(
      and(
        inArray(cloudAgents.id, [...ids]),
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        eq(cloudAgents.status, "connected"),
      ),
    )
    .orderBy(cloudAgents.id);
  for (const agent of mentioned) {
    if (!(await cloudAgentCanRead(ctx, agent, thread, true))) continue;
    const followUp = !direct.has(agent.id);
    const [created] = await ctx.db
      .insert(requests)
      .values({
        requestId: crypto.randomUUID(),
        workspaceId: ctx.actor.workspaceId,
        threadId: thread.id,
        memberId: agent.memberId,
        agentId: agent.id,
        followUp,
      })
      .onConflictDoNothing({ target: [requests.threadId, requests.agentId] })
      .returning({ requestId: requests.requestId });
    // The Agent's service learns of it through MCP Events (P-271).
    if (created) await queueMentionEvent(ctx.db, agent.id, created.requestId);
    if (followUp || channel.type === "self") continue;
    const [joined] = await ctx.db
      .insert(channelAgents)
      .values({ channelId: channel.id, cloudAgentId: agent.id })
      .onConflictDoNothing()
      .returning();
    if (joined)
      await ctx.emit(
        "channel.memberJoined",
        { channelId: channel.id, cloudAgentId: agent.id },
        { type: "channel", id: channel.id },
      );
  }
}

export async function cancelAgentMentions(
  ctx: CommandContext,
  scope: { agentId: string } | { threadId: string },
) {
  await ctx.db
    .update(requests)
    .set({ cancelledAt: sql`now()` })
    .where(
      and(
        eq(requests.workspaceId, ctx.actor.workspaceId),
        eq(requests.completed, false),
        isNull(requests.cancelledAt),
        "agentId" in scope
          ? eq(requests.agentId, scope.agentId)
          : eq(requests.threadId, scope.threadId),
      ),
    );
}

// Cancels the Agent's waiting requests whose post it can no longer read and
// returns the rest, oldest first. The pending-mention list reads through this.
export async function settleAgentMentions(
  ctx: CommandContext,
  agent: CloudAgent,
) {
  const pending = await ctx.db
    .select({ request: requests, thread: threads })
    .from(requests)
    .innerJoin(threads, eq(threads.id, requests.threadId))
    .where(
      and(
        eq(requests.workspaceId, agent.workspaceId),
        eq(requests.agentId, agent.id),
        eq(requests.completed, false),
        isNull(requests.cancelledAt),
      ),
    )
    .orderBy(requests.createdAt, requests.requestId);
  const open = [];
  for (const row of pending) {
    if (
      agent.status === "connected" &&
      (await cloudAgentCanRead(ctx, agent, row.thread, true))
    ) {
      open.push(row);
      continue;
    }
    await ctx.db
      .update(requests)
      .set({ cancelledAt: sql`now()` })
      .where(eq(requests.requestId, row.request.requestId));
  }
  return open;
}

// Why no cloud Agent can be called here, for the mention menu's note (P-249):
// a DM, a reply in a Private thread, or a private project.
async function cloudAgentMentionBlock(
  ctx: CommandContext,
  channel: Channel,
  parent: Thread | null,
) {
  if (channel.type === "dm" || channel.type === "group_dm") return "dm";
  if (parent?.isPrivate || parent?.dataReviewRdbId) return "private-post";
  if (parent?.path.length) {
    const [hidden] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          inArray(threads.id, parent.path),
          or(eq(threads.isPrivate, true), isNotNull(threads.dataReviewRdbId)),
        ),
      )
      .limit(1);
    if (hidden) return "private-post";
  }
  return null;
}

// The Agents a member can call where they are writing (01 I-08). Pending Agents
// stay listed so the menu can say why they can't be chosen yet. Disconnected
// Agents are gone for good and leave the menu (P-249), while their posts keep
// their author. Where none can be called, withBlocked lists the connected
// Agents that can't be with the reason, so the menu can tell why.
export async function mentionableCloudAgents(
  ctx: CommandContext,
  channel: Channel,
  parent: Thread | null,
  withBlocked: boolean,
) {
  if (
    parent?.deletedAt ||
    channel.archived ||
    channel.workspaceId !== ctx.actor.workspaceId ||
    (parent && parent.channelId !== channel.id)
  )
    return [];
  const blocked = await cloudAgentMentionBlock(ctx, channel, parent);
  if (blocked && !withBlocked) return [];
  let privateProject = false;
  if (channel.type === "project") {
    if (!channel.projectId) return [];
    const project = await readProject(ctx.db, ctx.actor, channel.projectId);
    if (!project || project.archived) return [];
    privateProject = project.visibility === "private";
  } else if (
    !blocked &&
    channel.type !== "workspace" &&
    channel.type !== "self"
  )
    return [];
  // An Agent whose connector left the workspace can no longer act for anyone.
  const rows = await ctx.db
    .select({
      id: cloudAgents.id,
      alias: cloudAgents.alias,
      service: cloudAgents.service,
      status: cloudAgents.status,
      memberId: cloudAgents.memberId,
      invited: projectCloudAgents.role,
    })
    .from(cloudAgents)
    .innerJoin(
      members,
      and(
        eq(members.id, cloudAgents.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    )
    .leftJoin(
      projectCloudAgents,
      and(
        eq(projectCloudAgents.projectId, channel.projectId ?? ""),
        eq(projectCloudAgents.cloudAgentId, cloudAgents.id),
      ),
    )
    .where(
      and(
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        ne(cloudAgents.status, "disconnected"),
      ),
    )
    .orderBy(sql`lower(${cloudAgents.alias})`, cloudAgents.id);
  const listed = ({ memberId, invited, ...agent }: (typeof rows)[number]) =>
    agent;
  const connected = rows.filter((agent) => agent.status === "connected");
  if (blocked) return connected.map((agent) => ({ ...listed(agent), blocked }));
  if (channel.type === "self") {
    // Another member's Agent could not read this member's own chat.
    const own = rows.filter((agent) => agent.memberId === ctx.actor.memberId);
    if (own.length || !withBlocked) return own.map(listed);
    return connected.map((agent) => ({
      ...listed(agent),
      blocked: "self-others" as const,
    }));
  }
  if (!privateProject) return rows.map(listed);
  return connected
    .filter((agent) => agent.invited || withBlocked)
    .map((agent) =>
      agent.invited
        ? listed(agent)
        : { ...listed(agent), blocked: "private-project" as const },
    );
}
