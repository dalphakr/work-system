import type { Database, Transaction } from "@work-system/db";
import { lockTarget } from "@work-system/db";
import { members, user, workspaces } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgentEventSubscriptions as subscriptions } from "@work-system/db/schema/cloud-agent-events";
import { cloudAgentOAuthGrants as grants } from "@work-system/db/schema/cloud-agent-oauth";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelAgents,
  channelMembers,
  channels,
} from "@work-system/db/schema/conversations";
import {
  projectCloudAgents,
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
  gt,
  isNotNull,
  isNull,
  or,
  type SQL,
} from "drizzle-orm";
import { hidePrivateConversationLinks } from "../../agent-private-links.ts";
import { commandContext, context } from "../../context.ts";
import {
  CloudAgentActor,
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { hash, type RequestState } from "../account/auth.ts";
import { requests } from "../account/request.ts";
import {
  mentionPolicy,
  rememberMention,
} from "../agent-runs/context-mentions.ts";
import { assemble } from "../context/assemble.ts";
import { findThread, requireChannel } from "../conversations/access.ts";
import { replyTargets } from "../conversations/agent-mention-reply.ts";
import {
  actingCloudAgent,
  cloudAgentCanRead,
  settleAgentMentions,
} from "../conversations/cloud-agent-access.ts";
import {
  agentInstructions,
  cliUpdateNotice,
  cliVersion,
  mcpPath,
} from "./cli.ts";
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
  r.deliveryStatus.name,
  r.listMentions.name,
  r.getInstructions.name,
  r.getMentionContext.name,
  r.completeMention.name,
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
  const actor = new CloudAgentActor(
    agent,
    cloudAgentRole(member.role, agent.permission),
  );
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
  const row = await actingCloudAgent(ctx);
  if (!(ctx.actor instanceof CloudAgentActor) || !row)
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
    ...(request.followUp && { followUp: true as const }),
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

async function readableMention(ctx: CommandContext, requestId: string) {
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
  return { request, thread, scope };
}

export function registerCloudAgentRuntime(registry: Registry) {
  // A connected CLI can poll even if ChatGPT is authorized on another server.
  // Report only this Agent's active leases, never the webhook or its secret.
  registry.register(r.deliveryStatus, async (_, ctx) => {
    const agent = await currentAgent(ctx);
    const origin = cloudAgentOrigin();
    const mcpUrl = origin && origin + mcpPath;
    const now = new Date().toISOString();
    const [workspace] = await ctx.db
      .select({ id: workspaces.id, name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, agent.workspaceId));
    if (!workspace) throw unauthorized();
    const authorized = mcpUrl
      ? (await ctx.db.$count(
          grants,
          and(
            eq(grants.cloudAgentId, agent.id),
            eq(grants.resource, mcpUrl),
            or(
              gt(grants.accessExpiresAt, now),
              gt(grants.refreshExpiresAt, now),
            ),
          ),
        )) > 0
      : false;
    const live = await ctx.db
      .select({ id: subscriptions.id, expiresAt: subscriptions.expiresAt })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.workspaceId, agent.workspaceId),
          eq(subscriptions.cloudAgentId, agent.id),
          eq(subscriptions.event, "mention.requested"),
          gt(subscriptions.expiresAt, now),
        ),
      )
      .orderBy(subscriptions.expiresAt);
    return {
      workspace,
      agent: { id: agent.id, alias: agent.alias },
      mcpUrl,
      authorized,
      subscriptions: live.map(({ id, expiresAt }) => ({
        id,
        refreshBefore: new Date(expiresAt).toISOString(),
      })),
    };
  });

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

  // A reaction or a decision to stay quiet needs no public reply. Keep the
  // receipt so retries cannot reopen it or replace a concurrent reply.
  registry.register(r.completeMention, async ({ requestId }, ctx) => {
    const { request } = await readableMention(ctx, requestId);
    if (!request.completed)
      await ctx.db
        .update(agentMentionReplies)
        .set({ completed: true })
        .where(
          and(
            eq(agentMentionReplies.requestId, requestId),
            eq(agentMentionReplies.completed, false),
            isNull(agentMentionReplies.cancelledAt),
          ),
        );
    return { completed: true as const };
  });

  registry.register(r.getMentionContext, async ({ requestId }, ctx) => {
    const { request, thread, scope } = await readableMention(ctx, requestId);
    const source = mentionPolicy(ctx, thread, scope.scope === "self");
    const withChannel = !request.followUp && scope.scope === "public";
    const assembled = await assemble(
      ctx,
      { threadId: thread.id, excludeThreadIds: [] },
      {
        channelContext: withChannel,
        post: (p) => p.public && (withChannel || p.rootId === thread.rootId),
        source,
      },
    );
    await rememberMention(
      ctx,
      requestId,
      thread,
      assembled.cursor.accessId,
      source,
    );
    return {
      requestId,
      threadId: thread.id,
      ...(request.followUp && { followUp: true as const }),
      ...(request.completed && { completed: true as const }),
      context: assembled.context,
      replyTargets: replyTargets(thread),
    };
  });

  // Where a post or share by this Agent is accepted now, read in one query so
  // a member can name a channel ("post a summary in #design") and the Agent
  // finds its ID (P-265). An explicit project invitation uses only the
  // Agent's own channels. Uninvited public projects keep the original rules.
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
        projectCloudAgents,
        and(
          eq(projectCloudAgents.projectId, projects.id),
          eq(projectCloudAgents.cloudAgentId, agent.id),
        ),
      )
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
            and(
              isNull(projectCloudAgents.cloudAgentId),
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
            and(eq(channels.type, "workspace"), isNull(channels.projectId)),
            and(
              eq(channels.type, "self"),
              isNull(channels.projectId),
              eq(channels.creatorId, agent.memberId),
            ),
            and(
              eq(channels.type, "project"),
              eq(projects.workspaceId, agent.workspaceId),
              eq(projects.archived, false),
              or(
                isNotNull(projectCloudAgents.cloudAgentId),
                and(
                  eq(projects.visibility, "public"),
                  isNotNull(projectMembers.userId),
                  eq(repositoryGrants.state, "granted"),
                ),
              ),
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
