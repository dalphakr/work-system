import { members, user } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgentRequests } from "@work-system/db/schema/cloud-agent-requests";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import {
  channelMembers,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import {
  projectCloudAgents,
  projectIssues,
  projectMembers,
  projectPulls,
  projects,
} from "@work-system/db/schema/projects";
import { accountCommands } from "@work-system/protocol";
import { settingsCommands } from "@work-system/protocol/account-settings";
import {
  type CloudAgentRequest,
  type CloudAgentRequestAction,
  cloudAgentRequestCommands as c,
  cloudAgentRuntimeCommands as r,
} from "@work-system/protocol/cloud-agents";
import { conversationCommands } from "@work-system/protocol/conversations";
import { dataPullCommands } from "@work-system/protocol/data-pulls";
import {
  issueIdentifier,
  managementCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import { and, count, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { threadIsPublic } from "../agent-runs/public-actions.ts";
import {
  findThread,
  missing,
  requireChannel,
  requireThread,
  visibleChannel,
} from "../conversations/access.ts";
import { markdownText } from "../conversations/activity.ts";
import { replyTargets } from "../conversations/agent-mention-reply.ts";
import { managesChannel } from "../conversations/channel-manager.ts";
import {
  cloudAgentActor,
  cloudAgentCanRead,
  cloudAgentChannelOpen,
  requireCloudAgentRead,
} from "../conversations/cloud-agent-access.ts";
import { postThread } from "../conversations/threads.ts";
import { readProject, requireProject } from "../projects/access.ts";
import { lockInlineReviewPull } from "../projects/inline-reply.ts";
import { deletionExcerpt } from "./deletion-excerpt.ts";
import { currentAgent } from "./runtime.ts";

type Row = typeof cloudAgentRequests.$inferSelect;
type Agent = Awaited<ReturnType<typeof currentAgent>>;

// What each request stores when the card is posted: what runs on Allow and
// the names the card shows, so the card reads the same after the target
// changes. A merge keeps the revision and change requests the member allows;
// a data-only pull request has no branches and is merged at its data version
// (08 DR-12).
const storedRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pull.merge"),
    pullId: z.string(),
    issueId: z.string(),
    channelId: z.string(),
    projectId: z.string(),
    projectName: z.string(),
    identifier: z.string(),
    title: z.string(),
    data: z.boolean().optional(),
    head: z.string().optional(),
    base: z.string().optional(),
    headSha: z.string(),
    dataVersion: z.number().int().nonnegative(),
    method: z.enum(["squash", "merge", "rebase"]).optional(),
    requesters: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("thread.delete"),
    threadId: z.string(),
    reply: z.boolean(),
    channelName: z.string(),
    authorName: z.string(),
    postedAt: z.string(),
    excerpt: z.string(),
    moreLines: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("channel.archive"),
    channelId: z.string(),
    channelName: z.string(),
    members: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("project.archive"),
    projectId: z.string(),
    projectName: z.string(),
    members: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("member.setRole"),
    memberId: z.string(),
    memberName: z.string(),
    from: z.enum(["admin", "member"]),
    to: z.enum(["admin", "member"]),
  }),
  z.object({
    kind: z.literal("invitation.create"),
    email: z.string(),
    role: z.enum(["admin", "member"]),
  }),
  z.object({
    kind: z.literal("project.delete"),
    projectId: z.string(),
    projectName: z.string(),
    repository: z.string(),
    members: z.number().int().nonnegative(),
  }),
]);
type Stored = z.infer<typeof storedRequest>;
type StoredMerge = Extract<Stored, { kind: "pull.merge" }>;

function stored(row: Row): Stored {
  return storedRequest.parse({ ...row.input, kind: row.kind });
}

const roleLabel = { admin: "Admin", member: "Member" } as const;

async function memberName(ctx: CommandContext, id: string | null) {
  if (!id) return null;
  const [row] = await ctx.db
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, id));
  return row?.name ?? "Unknown member";
}

function notOpen() {
  return new CommandError(
    "not_mergeable",
    "Only an open pull request can be merged.",
    409,
  );
}

function invalid(message: string): never {
  throw new CommandError("invalid_input", message, 400);
}

// Who may answer is who may take the action now (P-134, P-269). A merge needs
// a project member with access to its repository (03 PJ-03), and GitHub still
// checks the merge itself; a data-only pull request needs no repository, and
// its merge checks the review and database membership (08 DR-12). A post is
// deleted only by its author (01), a channel archived by its managers (01
// C-09), a project by its owner and admins, and a role changed by the
// workspace owner (02). Each command checks again when it runs.
async function canDecide(ctx: CommandContext, input: Stored) {
  if (isAgentActor(ctx.actor)) return false;
  switch (input.kind) {
    case "pull.merge": {
      const project = await readProject(ctx.db, ctx.actor, input.projectId);
      return Boolean(
        project?.role &&
          !project.archived &&
          (input.data || project.access === "granted"),
      );
    }
    case "thread.delete": {
      const post = await findThread(ctx, input.threadId);
      return Boolean(
        post && !post.deletedAt && post.authorId === ctx.actor.memberId,
      );
    }
    case "channel.archive": {
      const channel = await visibleChannel(ctx.db, ctx.actor, input.channelId);
      return Boolean(channel && (await managesChannel(ctx, channel)));
    }
    case "project.archive": {
      const project = await readProject(ctx.db, ctx.actor, input.projectId);
      return project?.role === "owner" || project?.role === "admin";
    }
    case "member.setRole":
      return ctx.actor.role === "owner";
    case "invitation.create":
      return input.role === "admin"
        ? ctx.actor.role === "owner"
        : ctx.actor.role === "owner" || ctx.actor.role === "admin";
    case "project.delete": {
      const project = await readProject(ctx.db, ctx.actor, input.projectId);
      return project?.role === "owner";
    }
  }
}

// The card's words for each action (04 9-17, Patterns/Agent/Cloud Agent
// Approval Card): the question, its action group, what it applies to, who
// may answer, and the start of a failure.
function describe(input: Stored) {
  switch (input.kind) {
    case "pull.merge":
      return {
        title: "Merge " + input.identifier + "?",
        group: "Pull requests",
        target: {
          pullId: input.pullId,
          identifier: input.identifier,
          title: input.title,
          head: input.head,
          base: input.base,
        },
        answerer:
          "a member who can merge pull requests in " + input.projectName,
        failure: "Couldn't merge " + input.identifier + ".",
      };
    case "thread.delete": {
      const noun = input.reply ? "reply" : "thread";
      return {
        title: "Delete this " + noun + "?",
        group: "Posts",
        post: {
          author: input.authorName,
          channel: "#" + input.channelName,
          postedAt: input.postedAt,
          excerpt: input.excerpt,
          ...(input.moreLines && { moreLines: input.moreLines }),
        },
        affected: ["Everyone in #" + input.channelName],
        answerer: input.authorName,
        failure: "Couldn't delete this " + noun + ".",
      };
    }
    case "channel.archive":
      return {
        title: "Archive #" + input.channelName + "?",
        group: "Channels and conversations",
        changes: [{ property: "Channel", from: "Active", to: "Archived" }],
        affected: [
          input.members +
            (input.members === 1 ? " member of #" : " members of #") +
            input.channelName,
        ],
        answerer: "a member who can manage #" + input.channelName,
        failure: "Couldn't archive #" + input.channelName + ".",
      };
    case "project.archive":
      return {
        title: "Archive " + input.projectName + "?",
        group: "Projects",
        changes: [{ property: "Project", from: "Active", to: "Archived" }],
        affected: [
          input.members +
            (input.members === 1 ? " member of " : " members of ") +
            input.projectName,
        ],
        answerer: "an owner or admin of " + input.projectName,
        failure: "Couldn't archive " + input.projectName + ".",
      };
    case "member.setRole":
      return {
        title: "Change " + input.memberName + "'s role?",
        group: "Members",
        changes: [
          {
            property: "Role",
            from: roleLabel[input.from],
            to: roleLabel[input.to],
          },
        ],
        answerer: "the workspace owner",
        failure: "Couldn't change " + input.memberName + "'s role.",
      };
    case "invitation.create":
      return {
        title: "Invite " + input.email + "?",
        group: "Members",
        invitation: {
          email: input.email,
          role: input.role,
        },
        answerer:
          input.role === "admin"
            ? "the workspace owner"
            : "a workspace owner or admin",
        failure: "Couldn't invite " + input.email + ".",
      };
    case "project.delete":
      return {
        title: "Delete " + input.projectName + "?",
        group: "Projects",
        project: {
          id: input.projectId,
          name: input.projectName,
          repository: input.repository,
        },
        affected: [
          "All channels, threads, issues, and pull request threads in " +
            input.projectName +
            " will be permanently deleted. The GitHub repository is not deleted.",
        ],
        confirmName: input.projectName,
        answerer: "the owner of " + input.projectName,
        failure: "Couldn't delete " + input.projectName + ".",
      };
  }
}

async function requestView(
  ctx: CommandContext,
  row: Row,
): Promise<CloudAgentRequest> {
  const input = stored(row);
  const decides = row.status === "pending" && (await canDecide(ctx, input));
  const { answerer, failure: _failure, ...words } = describe(input);
  return {
    id: row.id,
    threadId: row.threadId,
    kind: row.kind,
    ...words,
    requestedBy: (await memberName(ctx, row.requestedBy)) ?? "Work System",
    reason: row.reason,
    status: row.status,
    canDecide: decides,
    waitingFor:
      row.status === "pending" && !decides
        ? "Waiting for " + answerer + "."
        : null,
    respondedBy: await memberName(ctx, row.respondedBy),
    respondedAt: row.respondedAt
      ? new Date(row.respondedAt).toISOString()
      : null,
    failure: row.failure,
  };
}

// Keep the card's audience and the target bound to the original invitations.
// A removed Agent must not fall back to public access on an old card. Cards
// predating invitations could only have been made in public projects.
const projectScope = z.array(
  z.object({
    id: z.string(),
    visibility: z.enum(["public", "private"]),
    joinedAt: z.string().nullable(),
  }),
);

async function lockProjects(ctx: CommandContext, ids: string[]) {
  if (!ids.length) return;
  await ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.workspaceId, ctx.actor.workspaceId),
        inArray(projects.id, ids),
      ),
    )
    .orderBy(projects.id)
    .for("no key update");
}

async function requestTarget(
  ctx: CommandContext,
  agent: Agent,
  sourceChannelId: string,
  action: CloudAgentRequestAction | Stored,
) {
  switch (action.kind) {
    case "project.delete":
    case "project.archive":
      return action.projectId;
    case "channel.archive": {
      const [channel] = await ctx.db
        .select()
        .from(channels)
        .where(
          and(
            eq(channels.id, action.channelId),
            eq(channels.workspaceId, ctx.actor.workspaceId),
            inArray(channels.type, ["workspace", "project"]),
          ),
        );
      if (!channel) missing();
      // The public workspace response predates project invitations. Do not
      // disclose an inaccessible project channel's archive status.
      if (channel.archived && channel.type === "workspace")
        invalid("This channel is already archived.");
      if (!(await cloudAgentChannelOpen(ctx, channel, agent))) missing();
      return channel.projectId;
    }
    case "pull.merge":
    case "thread.delete": {
      const post = await requireThread(
        ctx,
        action.kind === "pull.merge" ? action.pullId : action.threadId,
      );
      await requireCloudAgentRead(ctx, agent, post);
      if (action.kind === "thread.delete" && post.type !== "thread") missing();
      const channel = await requireChannel(ctx, post.channelId);
      if (channel.type === "self" && channel.id !== sourceChannelId) missing();
      if (action.kind === "pull.merge" && "projectId" in action) {
        if (
          action.projectId !== channel.projectId ||
          action.channelId !== channel.id
        )
          missing();
        if (!action.data) await requireProject(ctx, action.projectId, true);
      }
      return channel.projectId;
    }
    case "member.setRole":
    case "invitation.create":
      return null;
  }
}

async function requestScope(
  ctx: CommandContext,
  agent: Agent,
  sourceChannelId: string,
  action: CloudAgentRequestAction | Stored,
  previous?: Row,
) {
  const source = await requireChannel(ctx, sourceChannelId);
  const targetId = await requestTarget(ctx, agent, sourceChannelId, action);
  const ids = [...new Set([source.projectId, targetId])].filter(
    (id): id is string => id !== null,
  );
  const before = projectScope.optional().parse(previous?.input.projectScope);
  if (
    before &&
    (before.length !== ids.length || before.some((p) => !ids.includes(p.id)))
  )
    missing();
  if (!ids.length) return [];
  if (!before) await lockProjects(ctx, ids);
  const invitations = await ctx.db
    .select({
      projectId: projectCloudAgents.projectId,
      joinedAt: projectCloudAgents.joinedAt,
    })
    .from(projectCloudAgents)
    .where(
      and(
        eq(projectCloudAgents.cloudAgentId, agent.id),
        inArray(projectCloudAgents.projectId, ids),
      ),
    )
    .orderBy(projectCloudAgents.projectId)
    .for("share");
  const scope = [];
  for (const id of ids) {
    const joinedAt =
      invitations.find((p) => p.projectId === id)?.joinedAt ?? null;
    const prior = before?.find((p) => p.id === id);
    if (prior?.joinedAt && prior.joinedAt !== joinedAt) missing();
    const project = await readProject(ctx.db, ctx.actor, id);
    if (
      previous &&
      prior?.visibility !== "private" &&
      (!project || project.visibility === "private")
    )
      throw new CommandError(
        "conflict",
        "This project is no longer public.",
        409,
      );
    if (!project) missing();
    if (prior && project.visibility !== prior.visibility)
      throw new CommandError(
        "conflict",
        "The project visibility changed.",
        409,
      );
    if (
      project.visibility === "private" &&
      (!project.agentRole ||
        source.projectId !== id ||
        (targetId !== null && targetId !== id) ||
        action.kind === "project.delete")
    )
      missing();
    if (project.archived && action.kind !== "project.delete")
      invalid("This project is already archived.");
    if (
      id === targetId &&
      (action.kind === "project.archive" ||
        action.kind === "channel.archive") &&
      project.agentRole === "member"
    )
      throw new CommandError(
        "forbidden",
        "Only project admins can request this change.",
        403,
      );
    scope.push({ id, visibility: project.visibility, joinedAt });
  }
  return scope;
}

// Plan the exact revision and changes a human will review.
async function planMerge(
  registry: Registry,
  ctx: CommandContext,
  { pullId, method }: Extract<CloudAgentRequestAction, { kind: "pull.merge" }>,
): Promise<StoredMerge> {
  const pullThread = await requireThread(ctx, pullId);
  const [pull] = await ctx.db
    .select({ pull: projectPulls, issueNumber: projectIssues.number })
    .from(projectPulls)
    .innerJoin(projectIssues, eq(projectIssues.threadId, projectPulls.issueId))
    .where(eq(projectPulls.threadId, pullId));
  if (pull) {
    const project = await readProject(ctx.db, ctx.actor, pull.pull.projectId);
    if (!project) missing();
    if (pull.pull.state !== "open" && pull.pull.state !== "files_merged")
      throw notOpen();
    // The revision and change requests the member allows are the ones now.
    const options = registry.commands.get(pullCommands.mergeOptions.name);
    if (!options) throw new Error("projects.pull.mergeOptions is missing");
    const current = z
      .object(pullCommands.mergeOptions.output.shape)
      .parse(await options.run({ pullId }, ctx));
    return {
      kind: "pull.merge",
      pullId,
      issueId: pull.pull.issueId,
      channelId: pullThread.channelId,
      projectId: project.id,
      projectName: project.name,
      identifier: issueIdentifier(project.identifier, pull.issueNumber),
      title: pull.pull.title,
      head: pull.pull.headBranch,
      base: pull.pull.baseBranch,
      headSha: current.headSha,
      dataVersion: current.dataVersion,
      method,
      requesters: current.requesters.map((requester) => requester.id),
    };
  }
  const [data] = await ctx.db
    .select({
      pull: dataOnlyPulls,
      projectId: projectIssues.projectId,
      issueNumber: projectIssues.number,
    })
    .from(dataOnlyPulls)
    .innerJoin(projectIssues, eq(projectIssues.threadId, dataOnlyPulls.issueId))
    .where(eq(dataOnlyPulls.threadId, pullId));
  if (!data) missing();
  const project = await readProject(ctx.db, ctx.actor, data.projectId);
  if (!project) missing();
  if (data.pull.state !== "open") throw notOpen();
  // The member allows the data version the Agent saw.
  return {
    kind: "pull.merge",
    pullId,
    issueId: data.pull.issueId,
    channelId: pullThread.channelId,
    projectId: project.id,
    projectName: project.name,
    identifier: issueIdentifier(project.identifier, data.issueNumber),
    title: data.pull.title,
    data: true,
    headSha: "",
    dataVersion: data.pull.version,
    requesters: [],
  };
}

async function plan(
  registry: Registry,
  ctx: CommandContext,
  agent: Agent,
  action: CloudAgentRequestAction,
): Promise<Stored> {
  switch (action.kind) {
    case "pull.merge":
      return planMerge(registry, ctx, action);
    case "thread.delete": {
      const post = (await findThread(ctx, action.threadId)) ?? missing();
      if (post.deletedAt || post.type !== "thread") missing();
      const channel = await requireChannel(ctx, post.channelId);
      return {
        kind: "thread.delete",
        threadId: post.id,
        reply: post.parentThreadId !== null,
        channelName: channel.name,
        authorName: (await memberName(ctx, post.authorId)) ?? "Unknown member",
        postedAt: post.publishedAt ?? post.createdAt,
        ...deletionExcerpt(markdownText(post.body).text),
      };
    }
    case "channel.archive": {
      const channel = await requireChannel(ctx, action.channelId);
      const [joined] = await ctx.db
        .select({ n: count() })
        .from(channelMembers)
        .where(eq(channelMembers.channelId, channel.id));
      return {
        kind: "channel.archive",
        channelId: channel.id,
        channelName: channel.name,
        members: joined?.n ?? 0,
      };
    }
    case "project.archive": {
      const project = await readProject(ctx.db, ctx.actor, action.projectId);
      if (!project) missing();
      const [joined] = await ctx.db
        .select({ n: count() })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, project.id));
      return {
        kind: "project.archive",
        projectId: project.id,
        projectName: project.name,
        members: joined?.n ?? 0,
      };
    }
    case "member.setRole": {
      const [member] = await ctx.db
        .select({ role: members.role, active: members.active, name: user.name })
        .from(members)
        .innerJoin(user, eq(user.id, members.id))
        .where(
          and(
            eq(members.id, action.memberId),
            eq(members.workspaceId, agent.workspaceId),
          ),
        );
      if (!member?.active) missing();
      if (member.role === "owner")
        invalid("The workspace owner's role can't change.");
      if (member.role === action.role)
        invalid(member.name + " is already " + roleLabel[action.role] + ".");
      return {
        kind: "member.setRole",
        memberId: action.memberId,
        memberName: member.name,
        from: member.role,
        to: action.role,
      };
    }
    case "invitation.create": {
      const [existing] = await ctx.db
        .select({ active: members.active })
        .from(user)
        .innerJoin(members, eq(user.id, members.id))
        .where(eq(user.email, action.email));
      if (existing)
        throw new CommandError(
          existing.active ? "already_a_member" : "member_deactivated",
          existing.active
            ? "Already a workspace member."
            : "Reactivate this member instead.",
          409,
        );
      return {
        kind: "invitation.create",
        email: action.email,
        role: action.role,
      };
    }
    case "project.delete": {
      const project = await readProject(ctx.db, ctx.actor, action.projectId);
      if (!project || project.visibility !== "public") missing();
      if (!project.archived)
        invalid("Archive this project before deleting it.");
      const [joined] = await ctx.db
        .select({ n: count() })
        .from(projectMembers)
        .where(eq(projectMembers.projectId, project.id));
      return {
        kind: "project.delete",
        projectId: project.id,
        projectName: project.name,
        repository: project.repository,
        members: joined?.n ?? 0,
      };
    }
  }
}

// The command Allow runs, as the member who allows it.
function execution(
  input: Stored,
  requestId: string,
  confirmName?: string,
): { name: string; input: unknown } {
  switch (input.kind) {
    case "pull.merge":
      return input.data
        ? {
            name: dataPullCommands.merge.name,
            input: {
              pullRequestId: input.pullId,
              expectedDataVersion: input.dataVersion,
            },
          }
        : {
            name: pullCommands.merge.name,
            input: {
              pullId: input.pullId,
              headSha: input.headSha,
              expectedDataVersion: input.dataVersion || undefined,
              method: input.method,
              confirmedRequesters: input.requesters,
            },
          };
    case "thread.delete":
      return {
        name: conversationCommands.deleteThread.name,
        input: { threadId: input.threadId },
      };
    case "channel.archive":
      return {
        name: conversationCommands.archiveChannel.name,
        input: { channelId: input.channelId },
      };
    case "project.archive":
      return {
        name: managementCommands.archive.name,
        input: { projectId: input.projectId, archived: true },
      };
    case "member.setRole":
      return {
        name: settingsCommands.setRole.name,
        input: { memberId: input.memberId, role: input.to },
      };
    case "invitation.create":
      return {
        name: accountCommands.createInvite.name,
        input: {
          email: input.email,
          role: input.role,
          request_id: requestId,
        },
      };
    case "project.delete":
      return {
        name: managementCommands.delete.name,
        input: {
          projectId: input.projectId,
          confirmName: confirmName ?? "",
        },
      };
  }
}

async function emitChanged(ctx: CommandContext, row: Row) {
  const [card] = await ctx.db
    .select({ channelId: threads.channelId })
    .from(threads)
    .where(eq(threads.id, row.threadId));
  if (card)
    await ctx.emit(
      "cloudAgentRequest.changed",
      { id: row.id, threadId: row.threadId },
      { type: "channel", id: card.channelId },
    );
}

/** Cancels an Agent's waiting requests when it is disconnected (P-253). */
export async function cancelCloudAgentRequests(
  ctx: CommandContext,
  agentId: string,
) {
  const rows = await ctx.db
    .update(cloudAgentRequests)
    .set({ status: "canceled" })
    .where(
      and(
        eq(cloudAgentRequests.cloudAgentId, agentId),
        eq(cloudAgentRequests.status, "pending"),
      ),
    )
    .returning();
  for (const row of rows) await emitChanged(ctx, row);
}

export function registerCloudAgentRequests(registry: Registry) {
  // The Agent asks in the mention's discussion, where it may reply (04 9-17).
  // The card post is its answer to the mention, so the mention leaves its list.
  registry.register(r.requestAction, async (input, ctx) => {
    const agent = await currentAgent(ctx);
    const [existing] = await ctx.db
      .select()
      .from(cloudAgentRequests)
      .where(eq(cloudAgentRequests.id, input.id));
    if (existing) {
      if (existing.cloudAgentId !== agent.id) missing();
      return {
        id: existing.id,
        threadId: existing.threadId,
        status: existing.status,
        failure: existing.failure,
      };
    }
    const [receipt] = await ctx.db
      .select()
      .from(agentMentionReplies)
      .where(
        and(
          eq(agentMentionReplies.requestId, input.requestId),
          eq(agentMentionReplies.workspaceId, agent.workspaceId),
          eq(agentMentionReplies.memberId, agent.memberId),
          eq(agentMentionReplies.agentId, agent.id),
        ),
      );
    if (!receipt || receipt.cancelledAt) missing();
    const mentioned = await requireThread(ctx, receipt.threadId);
    const parentThreadId = input.parentThreadId ?? mentioned.id;
    if (
      !replyTargets(mentioned).some((t) => t.parentThreadId === parentThreadId)
    )
      throw new CommandError(
        "invalid_input",
        "Ask below the mention or in the discussion it belongs to.",
        400,
      );
    const scope = await requestScope(
      ctx,
      agent,
      mentioned.channelId,
      input.action,
    );
    // Lock the projects before the Issue, PR and discussion rows.
    if (await lockInlineReviewPull(ctx, parentThreadId))
      throw new CommandError(
        "invalid_input",
        "Ask below the mention instead of in an inline review comment.",
        400,
      );
    if (
      !(await cloudAgentCanRead(ctx, agent, mentioned, true)) ||
      !(await threadIsPublic(ctx, mentioned.id, "write")).isPublic
    )
      missing();

    const planned = await plan(registry, ctx, agent, input.action);

    const card = await postThread(ctx, {
      parentThreadId,
      id: input.id,
      requireNew: true,
      body: input.body,
      authorAgent: agent.alias,
    });
    if (!receipt.completed)
      await ctx.db
        .update(agentMentionReplies)
        .set({ completed: true, replyId: card.id })
        .where(eq(agentMentionReplies.requestId, receipt.requestId));
    const [row] = await ctx.db
      .insert(cloudAgentRequests)
      .values({
        id: input.id,
        workspaceId: agent.workspaceId,
        cloudAgentId: agent.id,
        mentionRequestId: receipt.requestId,
        threadId: card.id,
        requestedBy: mentioned.authorId,
        kind: planned.kind,
        input: { ...planned, projectScope: scope },
        reason: input.reason,
      })
      .returning();
    if (!row) throw new Error("Request insert returned no row");
    await emitChanged(ctx, row);
    return {
      id: row.id,
      threadId: row.threadId,
      status: row.status,
      failure: null,
    };
  });

  registry.register(c.get, async ({ threadId }, ctx) => {
    const thread = await findThread(ctx, threadId);
    if (!thread || thread.deletedAt) return { request: null };
    const [row] = await ctx.db
      .select()
      .from(cloudAgentRequests)
      .where(
        and(
          eq(cloudAgentRequests.threadId, threadId),
          eq(cloudAgentRequests.workspaceId, ctx.actor.workspaceId),
        ),
      );
    return { request: row ? await requestView(ctx, row) : null };
  });

  // Agents never answer (D-46). Allow runs the action as the member who allows
  // it, with what the card showed (a merge at the revision it was posted for),
  // and records the Agent as the actor with the member who allowed it (P-269).
  registry.register(c.respond, async ({ id, decision, confirmName }, ctx) => {
    if (isAgentActor(ctx.actor))
      throw new CommandError(
        "forbidden",
        "Only members can answer an agent's request.",
        403,
      );
    const [visible] = await ctx.db
      .select()
      .from(cloudAgentRequests)
      .where(
        and(
          eq(cloudAgentRequests.id, id),
          eq(cloudAgentRequests.workspaceId, ctx.actor.workspaceId),
        ),
      );
    if (!visible) missing();
    const seen = await requireThread(ctx, visible.threadId);
    if (seen.deletedAt) missing();
    if (visible.status !== "pending") return requestView(ctx, visible);
    // Disconnect and project membership changes take the Agent lock first.
    // Lock the projects before the card, including when deletion can cascade
    // to a pending card. Check the human's access again after waiting.
    const [agent] = await ctx.db
      .select()
      .from(cloudAgents)
      .where(
        and(
          eq(cloudAgents.id, visible.cloudAgentId),
          eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        ),
      )
      .for("share");
    if (!agent) missing();
    const scope = projectScope.optional().parse(visible.input.projectScope);
    if (scope)
      await lockProjects(
        ctx,
        scope.map((p) => p.id),
      );
    const [row] = await ctx.db
      .select()
      .from(cloudAgentRequests)
      .where(eq(cloudAgentRequests.id, id))
      .for("update");
    if (!row || row.cloudAgentId !== agent.id) missing();
    const card = await requireThread(ctx, row.threadId);
    if (card.deletedAt) missing();
    if (row.status !== "pending") return requestView(ctx, row);
    const input = stored(row);
    const words = describe(input);
    if (!(await canDecide(ctx, input)))
      throw new CommandError(
        "forbidden",
        "Only " + words.answerer + " can answer.",
        403,
      );
    const respondedAt = new Date().toISOString();
    if (decision === "deny") {
      const [denied] = await ctx.db
        .update(cloudAgentRequests)
        .set({ status: "denied", respondedBy: ctx.actor.memberId, respondedAt })
        .where(eq(cloudAgentRequests.id, id))
        .returning();
      if (!denied) throw new Error("Request update returned no row");
      await emitChanged(ctx, denied);
      return requestView(ctx, denied);
    }
    if (input.kind === "project.delete" && confirmName !== input.projectName)
      throw new CommandError(
        "invalid_input",
        "Type " + input.projectName + " to confirm.",
        400,
      );
    const action = execution(input, row.id, confirmName);
    const command = registry.commands.get(action.name);
    if (!command) throw new Error("Agent request is incomplete");
    let failure: string | null = null;
    try {
      await ctx.db.transaction(async (tx) => {
        const actor =
          (await cloudAgentActor({ ...ctx, db: tx }, agent)) ?? missing();
        const requester = { ...ctx, db: tx, actor };
        const [receipt] = await tx
          .select()
          .from(agentMentionReplies)
          .where(
            and(
              eq(agentMentionReplies.requestId, row.mentionRequestId),
              eq(agentMentionReplies.workspaceId, agent.workspaceId),
              eq(agentMentionReplies.agentId, agent.id),
              eq(agentMentionReplies.memberId, agent.memberId),
            ),
          );
        if (!receipt || receipt.cancelledAt) missing();
        const mention = await requireThread(requester, receipt.threadId);
        if (
          mention.channelId !== card.channelId ||
          !replyTargets(mention).some(
            (t) => t.parentThreadId === card.parentThreadId,
          ) ||
          !(await cloudAgentCanRead(requester, agent, mention, true))
        )
          missing();
        await requireCloudAgentRead(requester, agent, card);
        await requestScope(requester, agent, card.channelId, input, row);
        if (input.kind === "project.delete") {
          const current = await readProject(tx, ctx.actor, input.projectId);
          if (!current) missing();
          if (current.role !== "owner")
            throw new CommandError(
              "forbidden",
              "Only the owner of this project can delete it.",
              403,
            );
          if (current.visibility !== "public")
            throw new CommandError(
              "conflict",
              "This project is no longer public.",
              409,
            );
          if (!current.archived)
            throw new CommandError(
              "project_not_archived",
              "Archive this project before deleting it.",
              409,
            );
          if (current.name !== input.projectName)
            throw new CommandError(
              "conflict",
              "The project was renamed after this request.",
              409,
            );
        }
        await command.run(action.input, {
          ...ctx,
          db: tx,
          onBehalfOfCloudAgent: { id: row.cloudAgentId, alias: agent.alias },
        });
      });
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      failure = words.failure + " " + error.message;
      // A merge's own end event rolled back with it.
      if (input.kind === "pull.merge" && !input.data)
        await ctx.emit(
          "projects.pull.mergeFinished",
          { pullId: input.pullId, issueId: input.issueId },
          { type: "channel", id: input.channelId },
        );
    }
    const [allowed] = await ctx.db
      .update(cloudAgentRequests)
      .set({
        status: "allowed",
        respondedBy: ctx.actor.memberId,
        respondedAt,
        failure,
      })
      .where(eq(cloudAgentRequests.id, id))
      .returning();
    if (!allowed) throw new Error("Request update returned no row");
    await emitChanged(ctx, allowed);
    return requestView(ctx, allowed);
  });
}
