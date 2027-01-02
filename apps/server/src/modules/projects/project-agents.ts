import { members } from "@work-system/db/schema/account";
import { agentMentionReplies as mentions } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgentRequests as approvals } from "@work-system/db/schema/cloud-agent-requests";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { projectCloudAgents, projects } from "@work-system/db/schema/projects";
import { projectAgentCommands as c } from "@work-system/protocol/projects";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { ensureDefaultChannel } from "../conversations/channels.ts";
import { requireProject } from "./access.ts";

type Target = Pick<
  typeof projectCloudAgents.$inferSelect,
  "projectId" | "cloudAgentId"
>;
type Change = "invite" | "remove" | "member" | "admin";
const ok = { ok: true } as const;
const forbidden = () =>
  new CommandError("forbidden", "You cannot manage this project.", 403);
const unavailable = () =>
  new CommandError("not_found", "Cloud Agent not found.", 404);

function requireHuman(ctx: CommandContext) {
  if (
    isAgentActor(ctx.actor) ||
    ctx.authenticatedMentionAgent ||
    ctx.onBehalfOfCloudAgent ||
    ctx.approvedAction ||
    ctx.pluginSqlView ||
    ctx.pluginPosts
  )
    throw forbidden();
}

async function lockParticipants(ctx: CommandContext, connectorId?: string) {
  const { memberId, workspaceId } = ctx.actor;
  const active = await ctx.db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.workspaceId, workspaceId),
        eq(members.active, true),
        inArray(members.id, connectorId ? [memberId, connectorId] : [memberId]),
      ),
    )
    .orderBy(members.id)
    .for("share");
  if (!active.some((m) => m.id === memberId)) throw forbidden();
  if (connectorId && !active.some((m) => m.id === connectorId))
    throw unavailable();
}

async function lockedProject(
  ctx: CommandContext,
  projectId: string,
  mode: "share" | "no key update",
) {
  await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        eq(projects.id, projectId),
      ),
    )
    .for(mode);
  // Human membership, ownership transfers and archive changes use this lock.
  return requireProject(ctx, projectId);
}

function connected(workspaceId: string) {
  return and(
    eq(cloudAgents.workspaceId, workspaceId),
    eq(cloudAgents.status, "connected"),
  );
}

async function list(ctx: CommandContext, projectId: string) {
  requireHuman(ctx);
  await lockParticipants(ctx);
  const project = await lockedProject(ctx, projectId, "share");
  if (!project.role) throw forbidden();
  const invite = !project.archived && project.role !== "member";
  const agents = await ctx.db
    .select({
      id: cloudAgents.id,
      alias: cloudAgents.alias,
      service: cloudAgents.service,
      role: projectCloudAgents.role,
    })
    .from(cloudAgents)
    .innerJoin(members, eq(members.id, cloudAgents.memberId))
    .leftJoin(
      projectCloudAgents,
      and(
        eq(projectCloudAgents.projectId, projectId),
        eq(projectCloudAgents.cloudAgentId, cloudAgents.id),
      ),
    )
    .where(
      and(
        connected(ctx.actor.workspaceId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
        invite ? undefined : isNotNull(projectCloudAgents.cloudAgentId),
      ),
    )
    .orderBy(sql`lower(${cloudAgents.alias})`, cloudAgents.id);
  return { agents };
}

async function joinDefault(ctx: CommandContext, target: Target) {
  const { projectId, cloudAgentId } = target;
  await ctx.db.insert(projectCloudAgents).values({ ...target, role: "member" });
  // An invitation must not join the connector or the inviting manager.
  const { id: channelId } = await ensureDefaultChannel(ctx, projectId, []);
  const [joined] = await ctx.db
    .insert(channelAgents)
    .values({ channelId, cloudAgentId })
    .onConflictDoNothing()
    .returning();
  if (joined)
    await ctx.emit(
      "channel.memberJoined",
      { channelId, cloudAgentId },
      { type: "channel", id: channelId },
    );
}

async function revoke(
  ctx: CommandContext,
  { projectId, cloudAgentId }: Target,
) {
  const { workspaceId } = ctx.actor;
  const rooms = ctx.db
    .select({ id: channels.id })
    .from(channels)
    .where(
      and(
        eq(channels.projectId, projectId),
        eq(channels.workspaceId, workspaceId),
      ),
    );
  const posts = ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(inArray(threads.channelId, rooms));

  // Decisions lock the Agent before the card. Older cards have no projectScope
  // and can be posted in a different discussion from their action target.
  const cards = await ctx.db
    .update(approvals)
    .set({ status: "canceled" })
    .from(threads)
    .where(
      and(
        eq(threads.id, approvals.threadId),
        eq(approvals.workspaceId, workspaceId),
        eq(approvals.cloudAgentId, cloudAgentId),
        eq(approvals.status, "pending"),
        or(
          inArray(threads.channelId, rooms),
          sql`${approvals.input}->'projectScope' @> ${JSON.stringify([{ id: projectId }])}::jsonb`,
          sql`${approvals.input}->>'projectId' = ${projectId}`,
          inArray(sql`${approvals.input}->>'channelId'`, rooms),
          inArray(sql`${approvals.input}->>'threadId'`, posts),
        ),
      ),
    )
    .returning({
      id: approvals.id,
      threadId: approvals.threadId,
      channelId: threads.channelId,
    });
  await ctx.db
    .update(mentions)
    .set({ cancelledAt: sql`now()` })
    .where(
      and(
        eq(mentions.workspaceId, workspaceId),
        eq(mentions.agentId, cloudAgentId),
        eq(mentions.completed, false),
        isNull(mentions.cancelledAt),
        inArray(mentions.threadId, posts),
      ),
    );
  const left = await ctx.db
    .delete(channelAgents)
    .where(
      and(
        eq(channelAgents.cloudAgentId, cloudAgentId),
        inArray(channelAgents.channelId, rooms),
      ),
    )
    .returning({ channelId: channelAgents.channelId });

  for (const { id, threadId, channelId } of cards)
    await ctx.emit(
      "cloudAgentRequest.changed",
      { id, threadId },
      { type: "channel", id: channelId },
    );
  for (const { channelId } of left)
    await ctx.emit(
      "channel.memberLeft",
      { channelId, cloudAgentId },
      { type: "channel", id: channelId },
    );
}

function requireManager(
  project: Awaited<ReturnType<typeof requireProject>>,
  change: Change,
) {
  if (
    project.archived ||
    !project.role ||
    project.role === "member" ||
    (project.role !== "owner" && (change === "admin" || change === "member"))
  )
    throw forbidden();
}

async function change(
  ctx: CommandContext,
  { projectId, cloudAgentId }: Target,
  action: Change,
) {
  requireHuman(ctx);
  requireManager(await requireProject(ctx, projectId), action);
  // Runtime calls and disconnect take the Agent lock first. Deactivation
  // takes member locks in ID order before it locks projects.
  const [agent] = await ctx.db
    .select({ id: cloudAgents.id, memberId: cloudAgents.memberId })
    .from(cloudAgents)
    .where(
      and(connected(ctx.actor.workspaceId), eq(cloudAgents.id, cloudAgentId)),
    )
    .for("no key update");
  if (!agent) throw unavailable();
  await lockParticipants(ctx, agent.memberId);
  const project = await lockedProject(ctx, projectId, "no key update");
  requireManager(project, action);
  const target = { projectId, cloudAgentId: agent.id };
  const where = and(
    eq(projectCloudAgents.projectId, projectId),
    eq(projectCloudAgents.cloudAgentId, agent.id),
  );
  const [current] = await ctx.db
    .select({ role: projectCloudAgents.role })
    .from(projectCloudAgents)
    .where(where);
  if (action === "invite") {
    if (current) return ok;
    await joinDefault(ctx, target);
  } else if (action === "remove") {
    if (!current) return ok;
    if (current.role === "admin" && project.role !== "owner") throw forbidden();
    await ctx.db.delete(projectCloudAgents).where(where);
    await revoke(ctx, target);
  } else {
    if (!current) throw unavailable();
    if (current.role === action) return ok;
    await ctx.db.update(projectCloudAgents).set({ role: action }).where(where);
  }
  await ctx.emit(
    "projects.membershipChanged",
    { projectId, cloudAgentId: agent.id },
    { type: "project", id: projectId },
  );
  return ok;
}

export function registerProjectAgents(registry: Registry) {
  registry.register(c.list, ({ projectId }, ctx) => list(ctx, projectId));
  registry.register(c.invite, (target, ctx) => change(ctx, target, "invite"));
  registry.register(c.setRole, (target, ctx) =>
    change(ctx, target, target.role),
  );
  registry.register(c.remove, (target, ctx) => change(ctx, target, "remove"));
}
