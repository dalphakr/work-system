import type { Database, Transaction } from "@work-system/db";
import { lockTarget } from "@work-system/db";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channelMembers,
  channels,
} from "@work-system/db/schema/conversations";
import {
  projectMembers,
  projects,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { firstLine } from "@work-system/markdown/first-line";
import {
  type CloudAgentChannel,
  cloudAgentRuntimeCommands as r,
} from "@work-system/protocol/cloud-agents";
import { conversationCommands } from "@work-system/protocol/conversations";
import {
  and,
  asc,
  eq,
  exists,
  isNotNull,
  isNull,
  or,
  type SQL,
} from "drizzle-orm";
import { hidePrivateConversationLinks } from "../../agent-private-links.ts";
import { commandContext, context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { hash, type RequestState } from "../account/auth.ts";
import { requests } from "../account/request.ts";
import { assemble } from "../context/assemble.ts";
import { findThread, requireChannel } from "../conversations/access.ts";
import { replyTargets } from "../conversations/agent-mention-reply.ts";
import {
  cloudAgentCanRead,
  settleAgentMentions,
} from "../conversations/cloud-agent-access.ts";
import { agentInstructions, cliUpdateNotice, cliVersion } from "./cli.ts";
import {
  cloudAgentOrigin,
  cloudAgentRole,
  credentialPrefix,
  secret,
  view,
} from "./index.ts";
import {
  checkCloudAgentProjectCommand,
  cloudAgentProjectCommands,
} from "./project-actions.ts";

type Row = typeof cloudAgents.$inferSelect;

// The only commands an Agent credential reaches (P-249). Each one checks
// where the Agent may read and write itself.
const allowed = new Set<string>([
  r.listMentions.name,
  r.getInstructions.name,
  r.getMentionContext.name,
  r.listChannels.name,
  r.requestAction.name,
  conversationCommands.replyToAgentMention.name,
  conversationCommands.createThread.name,
  conversationCommands.shareThread.name,
  conversationCommands.addReaction.name,
  conversationCommands.removeReaction.name,
  ...cloudAgentProjectCommands,
]);

const unauthorized = () =>
  new CommandError(
    "unauthorized",
    "This agent was disconnected. Ask the member who added it to add it again.",
    401,
  );

export function cloudAgentToken(state: RequestState) {
  return state.headers
    .get("authorization")
    ?.match(
      new RegExp("^Bearer (" + credentialPrefix + "[A-Za-z0-9_-]+)$", "i"),
    )?.[1];
}

// Exchanges the one-time code. It works once, before it expires, and only
// while the member who issued it is still active.
export async function connectCloudAgent(db: Transaction, input: unknown) {
  const { code } = r.connect.input.parse(input);
  const [row] = await db
    .select({ agent: cloudAgents, member: members, workspace: workspaces })
    .from(cloudAgents)
    .innerJoin(members, eq(members.id, cloudAgents.memberId))
    .innerJoin(workspaces, eq(workspaces.id, cloudAgents.workspaceId))
    .where(eq(cloudAgents.connectCodeHash, hash(code)))
    .for("no key update", { of: lockTarget(cloudAgents) });
  if (
    !row ||
    !row.member.active ||
    row.member.workspaceId !== row.agent.workspaceId ||
    !row.agent.connectCodeExpiresAt ||
    Date.parse(row.agent.connectCodeExpiresAt) <= Date.now()
  )
    throw new CommandError(
      "not_found",
      "This connection code is invalid or expired. Create a new one in Work System.",
      404,
    );
  const credential = secret(credentialPrefix);
  const now = new Date().toISOString();
  const [agent] = await db
    .update(cloudAgents)
    .set({
      status: "connected",
      credentialHash: hash(credential),
      connectCodeHash: null,
      connectCodeExpiresAt: null,
      connectedAt: now,
      lastActiveAt: now,
    })
    .where(eq(cloudAgents.id, row.agent.id))
    .returning();
  if (!agent) throw new Error("Agent update returned no row");
  const origin = cloudAgentOrigin();
  await context(db, {
    workspaceId: agent.workspaceId,
    memberId: agent.memberId,
    role: row.member.role,
  }).emit("cloudAgent.changed", { agent: view(agent) }, { type: "workspace" });
  return r.connect.output.parse({
    credential,
    agent: { id: agent.id, alias: agent.alias, service: agent.service },
    workspace: { id: row.workspace.id, name: row.workspace.name },
    ...(origin && {
      instructionsVersion: agentInstructions(origin, agent.alias).version,
    }),
  });
}

// Locks the Agent row so a disconnect waits for a running call and the next
// call sees the revoked credential.
async function authenticate(db: Transaction, agent: SQL | undefined) {
  const [row] = await db
    .select({ agent: cloudAgents, member: members })
    .from(cloudAgents)
    .innerJoin(members, eq(members.id, cloudAgents.memberId))
    .where(and(agent, eq(cloudAgents.status, "connected")))
    .for("no key update", { of: lockTarget(cloudAgents) });
  if (
    !row ||
    !row.member.active ||
    row.member.workspaceId !== row.agent.workspaceId
  )
    throw unauthorized();
  const last = row.agent.lastActiveAt ? Date.parse(row.agent.lastActiveAt) : 0;
  if (Date.now() - last > 60_000)
    await db
      .update(cloudAgents)
      .set({ lastActiveAt: new Date().toISOString() })
      .where(eq(cloudAgents.id, row.agent.id));
  return row;
}

// The same check for an Agent an OAuth grant names.
export function authenticateCloudAgent(db: Transaction, agentId: string) {
  return authenticate(db, eq(cloudAgents.id, agentId));
}

export async function dispatchCloudAgent(
  root: Database,
  db: Transaction,
  registry: Registry,
  state: RequestState,
  token: string,
  name: string,
  input: unknown,
  rollbacks: (() => Promise<void>)[],
) {
  const row = await authenticate(
    db,
    eq(cloudAgents.credentialHash, hash(token)),
  );
  if (!allowed.has(name))
    throw new CommandError("not_found", "Command not found.", 404);
  return runCloudAgentCommand(
    root,
    db,
    registry,
    state,
    row,
    name,
    input,
    rollbacks,
  );
}

// Runs a command as an authenticated cloud Agent, with its own reach.
export async function runCloudAgentCommand(
  root: Database,
  db: Transaction,
  registry: Registry,
  state: RequestState,
  { agent, member }: Awaited<ReturnType<typeof authenticate>>,
  name: string,
  input: unknown,
  rollbacks: (() => Promise<void>)[],
) {
  const command = registry.commands.get(name);
  if (!command) throw new CommandError("not_found", "Command not found.", 404);
  const actor = {
    workspaceId: agent.workspaceId,
    memberId: agent.memberId,
    agentId: agent.id,
    role: cloudAgentRole(member.role, agent.permission),
  };
  const ctx: CommandContext = {
    ...commandContext(root, db, actor, rollbacks),
    authenticatedMentionAgent: {
      workspaceId: agent.workspaceId,
      memberId: agent.memberId,
      agentId: agent.id,
      name: agent.alias,
    },
  };
  await checkCloudAgentProjectCommand(ctx, agent, name, input);
  const result = await requests.run(
    { ...state, sessionId: "cloud-agent:" + agent.id },
    () => command.run(input, ctx),
  );
  return hidePrivateConversationLinks(ctx, result);
}

export async function currentAgent(ctx: CommandContext): Promise<Row> {
  const verified = ctx.authenticatedMentionAgent;
  const [row] = verified
    ? await ctx.db
        .select()
        .from(cloudAgents)
        .where(
          and(
            eq(cloudAgents.id, verified.agentId),
            eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
            eq(cloudAgents.memberId, ctx.actor.memberId),
            eq(cloudAgents.status, "connected"),
          ),
        )
    : [];
  if (!row || ctx.actor.agentId !== row.id)
    throw new CommandError("not_found", "Command not found.", 404);
  return row;
}

// Mentions come from member posts. A post without an author reads as Work System.
async function memberName(ctx: CommandContext, id: string | null) {
  if (!id) return "Work System";
  const [row] = await ctx.db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, id));
  return row?.name ?? "Unknown member";
}

// One waiting mention as the CLI's mentions and the mention.requested event
// show it (P-249, P-271).
export async function mentionView(
  ctx: CommandContext,
  request: typeof agentMentionReplies.$inferSelect,
  thread: { id: string; authorId: string | null; body: string },
  channel: { id: string; name: string },
) {
  return {
    requestId: request.requestId,
    threadId: thread.id,
    channel: { id: channel.id, name: channel.name },
    mentionedBy: {
      id: thread.authorId ?? "",
      name: await memberName(ctx, thread.authorId),
    },
    createdAt: new Date(request.createdAt).toISOString(),
    excerpt: firstLine(thread.body).slice(0, 200),
  };
}

export function registerCloudAgentRuntime(registry: Registry) {
  registry.register(r.listMentions, async (_, ctx) => {
    const agent = await currentAgent(ctx);
    const waiting = await settleAgentMentions(ctx, agent);
    const mentions = [];
    for (const { request, thread } of waiting) {
      const channel = await requireChannel(ctx, thread.channelId);
      mentions.push(await mentionView(ctx, request, thread, channel));
    }
    // A connected Agent keeps its CLI and instructions current through this
    // call, so the member doesn't reconnect it when the server gains commands.
    const origin = cloudAgentOrigin();
    if (!origin) return { mentions, cli: { version: cliVersion } };
    return {
      mentions,
      cli: { version: cliVersion },
      instructions: {
        version: agentInstructions(origin, agent.alias).version,
      },
      notice: cliUpdateNotice(origin),
    };
  });

  registry.register(r.getInstructions, async (_, ctx) => {
    const agent = await currentAgent(ctx);
    const origin = cloudAgentOrigin();
    if (!origin)
      throw new CommandError(
        "conflict",
        "This Work System server has no public HTTPS address. Keep following the instructions you were given.",
        409,
      );
    return agentInstructions(origin, agent.alias);
  });

  registry.register(r.getMentionContext, async ({ requestId }, ctx) => {
    const agent = await currentAgent(ctx);
    const [request] = await ctx.db
      .select()
      .from(agentMentionReplies)
      .where(
        and(
          eq(agentMentionReplies.requestId, requestId),
          eq(agentMentionReplies.workspaceId, agent.workspaceId),
          eq(agentMentionReplies.memberId, agent.memberId),
          eq(agentMentionReplies.agentId, agent.id),
          isNull(agentMentionReplies.cancelledAt),
        ),
      );
    const thread = request ? await findThread(ctx, request.threadId) : null;
    const scope =
      thread && !thread.deletedAt
        ? await cloudAgentCanRead(ctx, agent, thread, true)
        : null;
    if (!request || !thread || !scope)
      throw new CommandError("not_found", "Mention not found.", 404);
    const mentioner = await mentionerContext(ctx, thread.authorId);
    const assembled = await assemble(
      ctx,
      { threadId: thread.id, excludeThreadIds: [] },
      {
        channelContext: scope.scope === "public",
        post: (p) =>
          p.public && (scope.scope === "public" || p.rootId === scope.rootId),
        source: async (source) =>
          scope.scope === "public" &&
          (await cloudAgentCanRead(ctx, agent, source))?.scope === "public" &&
          mentioner !== null &&
          (await findThread(mentioner, source.id)) !== null,
      },
    );
    return {
      requestId,
      threadId: thread.id,
      context: assembled.context,
      replyTargets: replyTargets(thread),
    };
  });

  // Where a post or share by this Agent is accepted now, read in one query so
  // a member can name a channel ("post a summary in #design") and the Agent
  // finds its ID (P-265). These are the places cloudAgentChannelOpen allows,
  // narrowed to what requireChannel and requireProject accept for a write:
  // the connector or the Agent has joined the channel, and in a project the
  // connector is a member with repository access.
  registry.register(r.listChannels, async (_, ctx) => {
    const agent = await currentAgent(ctx);
    const rows = await ctx.db
      .select({
        id: channels.id,
        name: channels.name,
        type: channels.type,
        projectId: projects.id,
        projectName: projects.name,
      })
      .from(channels)
      .leftJoin(projects, eq(projects.id, channels.projectId))
      .leftJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, projects.id),
          eq(projectMembers.userId, agent.memberId),
        ),
      )
      .leftJoin(
        repositoryGrants,
        and(
          eq(repositoryGrants.projectId, projects.id),
          eq(repositoryGrants.memberId, agent.memberId),
        ),
      )
      .where(
        and(
          eq(channels.workspaceId, agent.workspaceId),
          eq(channels.archived, false),
          or(
            exists(
              ctx.db
                .select({ id: channelMembers.channelId })
                .from(channelMembers)
                .where(
                  and(
                    eq(channelMembers.channelId, channels.id),
                    eq(channelMembers.userId, agent.memberId),
                  ),
                ),
            ),
            exists(
              ctx.db
                .select({ id: channelAgents.channelId })
                .from(channelAgents)
                .where(
                  and(
                    eq(channelAgents.channelId, channels.id),
                    eq(channelAgents.cloudAgentId, agent.id),
                  ),
                ),
            ),
          ),
          or(
            eq(channels.type, "workspace"),
            and(
              eq(channels.type, "self"),
              eq(channels.creatorId, agent.memberId),
            ),
            and(
              eq(channels.type, "project"),
              eq(projects.workspaceId, agent.workspaceId),
              eq(projects.visibility, "public"),
              eq(projects.archived, false),
              isNotNull(projectMembers.userId),
              eq(repositoryGrants.state, "granted"),
            ),
          ),
        ),
      )
      .orderBy(asc(channels.type), asc(projects.name), asc(channels.name));
    return {
      channels: rows.map(
        ({ id, name, type, projectId, projectName }): CloudAgentChannel =>
          type === "project" && projectId && projectName !== null
            ? { id, name, type, project: { id: projectId, name: projectName } }
            : { id, name, type: type === "self" ? "self" : "workspace" },
      ),
    };
  });
}

// The mentioning member's own reach, used so the Agent never reads a shared
// source the member who called it can't read.
async function mentionerContext(ctx: CommandContext, memberId: string | null) {
  if (!memberId) return null;
  const [row] = await ctx.db
    .select()
    .from(members)
    .where(
      and(
        eq(members.id, memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
  return row
    ? {
        ...ctx,
        actor: {
          workspaceId: row.workspaceId,
          memberId: row.id,
          role: row.role,
        },
      }
    : null;
}
