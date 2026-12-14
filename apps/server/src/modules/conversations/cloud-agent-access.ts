import { members } from "@work-system/db/schema/account";
import { agentMentionReplies as requests } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { projects } from "@work-system/db/schema/projects";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Actor, CommandContext } from "../../registry.ts";
import { queueMentionEvent } from "../cloud-agents/events.ts";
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
export async function authenticatedCloudAgent(ctx: CommandContext) {
  const { agentId, runId, memberId, workspaceId } = ctx.actor;
  const verified = ctx.authenticatedMentionAgent;
  if (
    !agentId ||
    runId ||
    verified?.agentId !== agentId ||
    verified.memberId !== memberId ||
    !isCloudAgentId(agentId)
  )
    return undefined;
  const [agent] = await ctx.db
    .select({ id: cloudAgents.id })
    .from(cloudAgents)
    .where(
      and(
        eq(cloudAgents.id, agentId),
        eq(cloudAgents.workspaceId, workspaceId),
        eq(cloudAgents.memberId, memberId),
      ),
    );
  return agent?.id;
}

// The same Agent as a full row, for the commands it runs itself (P-249 phase 2).
export async function actingCloudAgent(ctx: CommandContext) {
  const id = await authenticatedCloudAgent(ctx);
  if (!id) return undefined;
  const [agent] = await ctx.db
    .select()
    .from(cloudAgents)
    .where(eq(cloudAgents.id, id));
  return agent;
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
      "Cloud agents can post only in public channels, public project channels and the chat of the member who connected them.",
    );
}

// The Agent reads as the member who connected it, never with more than that
// member's role, and only Owner/Admin may grant it the admin permission (04 9-17).
export async function cloudAgentActor(
  ctx: CommandContext,
  agent: CloudAgent,
): Promise<Actor | null> {
  const [member] = await ctx.db
    .select({ role: members.role })
    .from(members)
    .where(
      and(
        eq(members.id, agent.memberId),
        eq(members.workspaceId, agent.workspaceId),
        eq(members.active, true),
      ),
    );
  if (!member || agent.workspaceId !== ctx.actor.workspaceId) return null;
  return {
    workspaceId: agent.workspaceId,
    memberId: agent.memberId,
    agentId: agent.id,
    role:
      agent.permission === "admin" && member.role !== "member"
        ? member.role
        : "member",
  };
}

// Where a cloud Agent may be called: public channels, public project channels
// and its connector's own chat. Never DMs, Private posts or private projects.
export async function cloudAgentChannelOpen(
  ctx: CommandContext,
  channel: Channel,
  agent: Pick<CloudAgent, "memberId">,
) {
  if (channel.archived) return false;
  if (channel.type === "workspace") return true;
  if (channel.type === "self") return channel.creatorId === agent.memberId;
  if (channel.type !== "project" || !channel.projectId) return false;
  const [project] = await ctx.db
    .select({ visibility: projects.visibility })
    .from(projects)
    .where(eq(projects.id, channel.projectId));
  return project?.visibility === "public";
}

// What the Agent may read for this post: the public channel, or in its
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
  if (thread.deletedAt || thread.isPrivate || thread.type === "activity")
    return null;
  const actor = await cloudAgentActor(ctx, agent);
  if (!actor) return null;
  const readable = await findThread({ ...ctx, actor }, thread.id);
  if (!readable) return null;
  if (thread.path.length) {
    const [hidden] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(and(inArray(threads.id, thread.path), eq(threads.isPrivate, true)))
      .limit(1);
    if (hidden) return null;
  }
  const [channel] = await ctx.db
    .select()
    .from(channels)
    .where(eq(channels.id, thread.channelId));
  if (!channel || !(await cloudAgentChannelOpen(ctx, channel, agent)))
    return null;
  if (channel.type !== "self") return { scope: "public" };
  const scope = { scope: "self", rootId: thread.rootId } as const;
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
        eq(threads.rootId, thread.rootId),
      ),
    )
    .limit(1);
  return request ? scope : null;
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
) {
  const ids = [...agentIds].filter(isCloudAgentId);
  if (
    !ids.length ||
    thread.authorCloudAgentId ||
    thread.isPrivate ||
    thread.type !== "thread"
  )
    return;
  const mentioned = await ctx.db
    .select()
    .from(cloudAgents)
    .where(
      and(
        inArray(cloudAgents.id, ids),
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        eq(cloudAgents.status, "connected"),
      ),
    )
    .orderBy(cloudAgents.id);
  for (const agent of mentioned) {
    if (!(await cloudAgentCanRead(ctx, agent, thread, true))) continue;
    const [created] = await ctx.db
      .insert(requests)
      .values({
        requestId: crypto.randomUUID(),
        workspaceId: ctx.actor.workspaceId,
        threadId: thread.id,
        memberId: agent.memberId,
        agentId: agent.id,
      })
      .onConflictDoNothing({ target: [requests.threadId, requests.agentId] })
      .returning({ requestId: requests.requestId });
    // The Agent's service learns of it through MCP Events (P-271).
    if (created) await queueMentionEvent(ctx.db, agent.id, created.requestId);
    if (channel.type === "self") continue;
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
  if (parent?.isPrivate) return "private-post";
  if (parent?.path.length) {
    const [hidden] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(and(inArray(threads.id, parent.path), eq(threads.isPrivate, true)))
      .limit(1);
    if (hidden) return "private-post";
  }
  if (channel.type !== "project" || !channel.projectId) return null;
  const [project] = await ctx.db
    .select({ visibility: projects.visibility })
    .from(projects)
    .where(eq(projects.id, channel.projectId));
  return project?.visibility === "private" ? "private-project" : null;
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
  if (parent?.deletedAt || channel.archived) return [];
  const blocked = await cloudAgentMentionBlock(ctx, channel, parent);
  if (blocked && !withBlocked) return [];
  // An Agent whose connector left the workspace can no longer act for anyone.
  const rows = await ctx.db
    .select({ agent: cloudAgents })
    .from(cloudAgents)
    .innerJoin(
      members,
      and(eq(members.id, cloudAgents.memberId), eq(members.active, true)),
    )
    .where(
      and(
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        ne(cloudAgents.status, "disconnected"),
      ),
    )
    .orderBy(sql`lower(${cloudAgents.alias})`, cloudAgents.id);
  const agents = rows.map(({ agent }) => ({
    id: agent.id,
    alias: agent.alias,
    service: agent.service,
    status: agent.status,
    memberId: agent.memberId,
  }));
  const listed = ({ memberId, ...agent }: (typeof agents)[number]) => agent;
  const connected = agents.filter((agent) => agent.status === "connected");
  if (blocked) return connected.map((agent) => ({ ...listed(agent), blocked }));
  if (channel.type === "self") {
    // Another member's Agent could not read this member's own chat.
    const own = agents.filter((agent) => agent.memberId === ctx.actor.memberId);
    if (own.length || !withBlocked) return own.map(listed);
    return connected.map((agent) => ({
      ...listed(agent),
      blocked: "self-others" as const,
    }));
  }
  const open = [];
  for (const agent of agents)
    if (await cloudAgentChannelOpen(ctx, channel, agent))
      open.push(listed(agent));
  return open;
}
