import { z } from "zod";
import { defineCommand } from "./command.ts";
import { mergeMethod } from "./projects.ts";

// Cloud Agents such as a member's personal ChatGPT Dot (04 9-17, P-249).
export const cloudAgentService = z.enum(["chatgpt_dot"]);
// "user" acts with a member's reach, "admin" with the connecting Owner or Admin's.
export const cloudAgentPermission = z.enum(["user", "admin"]);
export const cloudAgentStatus = z.enum([
  "pending",
  "connected",
  "disconnected",
]);
// Unique among the workspace's connected and pending Agents regardless of case.
export const cloudAgentAlias = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{N}](?:[\p{L}\p{N} ._-]*[\p{L}\p{N}])?$/u);

export const cloudAgent = z.object({
  id: z.uuid(),
  service: cloudAgentService,
  alias: z.string(),
  permission: cloudAgentPermission,
  status: cloudAgentStatus,
  // The member who connected the Agent and manages it.
  memberId: z.string(),
  lastActiveAt: z.string().nullable(),
  // When the latest connection code was exchanged. A new value after Reconnect
  // means the Agent used the new code.
  connectedAt: z.string().nullable(),
  // The Agent's service keeps an MCP Events subscription, so a mention wakes
  // it instead of waiting for its scheduled check (P-271, P-302).
  wakesOnMention: z.boolean(),
  createdAt: z.string(),
});

// Returned once when a connection code is issued. The code is single use and
// short lived. publicUrl is null when the server has no address the Agent's
// cloud computer can reach, and then instructions is null too.
export const cloudAgentConnection = z.object({
  code: z.string(),
  expiresAt: z.string(),
  publicUrl: z.string().nullable(),
  // Text the member pastes to the Agent: address, code, how to get the CLI,
  // and the standing instructions for mentions.
  instructions: z.string().nullable(),
});

const agentId = z.strictObject({ id: z.uuid() });
const issued = z.object({
  agent: cloudAgent,
  connection: cloudAgentConnection,
});

export const cloudAgentCommands = {
  list: defineCommand({
    name: "cloudAgent.list",
    description: "Read the workspace's Cloud Agents",
    input: z.strictObject({}),
    output: z.object({
      agents: z.array(cloudAgent),
      publicUrl: z.string().nullable(),
      // The read-only MCP address a member adds to the Agent's service, null
      // without a public HTTPS address.
      mcpUrl: z.string().nullable(),
    }),
  }),
  create: defineCommand({
    name: "cloudAgent.create",
    description: "Add a Cloud Agent and issue its one-time connection code",
    input: z.strictObject({
      service: cloudAgentService,
      alias: cloudAgentAlias,
      permission: cloudAgentPermission.optional(),
    }),
    output: issued,
  }),
  update: defineCommand({
    name: "cloudAgent.update",
    description: "Rename a Cloud Agent or change its permission",
    input: agentId
      .extend({
        alias: cloudAgentAlias.optional(),
        permission: cloudAgentPermission.optional(),
      })
      .refine((v) => v.alias !== undefined || v.permission !== undefined),
    output: cloudAgent,
  }),
  reconnect: defineCommand({
    name: "cloudAgent.reconnect",
    description:
      "Issue a new connection code. The previous credential stops working once the code is used",
    input: agentId,
    output: issued,
  }),
  disconnect: defineCommand({
    name: "cloudAgent.disconnect",
    description:
      "Revoke a Cloud Agent's credential and cancel its waiting mentions. Its posts remain",
    input: agentId,
    output: cloudAgent,
  }),
};

export const cloudAgentMention = z.object({
  requestId: z.uuid(),
  // The triggering post. A follow-up continues an existing discussion.
  followUp: z.literal(true).optional(),
  threadId: z.string(),
  channel: z.object({ id: z.string(), name: z.string() }),
  mentionedBy: z.object({ id: z.string(), name: z.string() }),
  createdAt: z.string(),
  excerpt: z.string(),
});

// Where a reply to this mention may go (04 9-17). "below_mention" replies under
// the mentioning post. "same_discussion" continues the discussion a mentioning
// reply belongs to.
export const cloudAgentReplyTarget = z.object({
  parentThreadId: z.string(),
  position: z.enum(["below_mention", "same_discussion"]),
});

// A place the Agent may post and share to (04 9-17, P-265).
export const cloudAgentChannel = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["workspace", "project", "self"]),
  project: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type CloudAgentChannel = z.infer<typeof cloudAgentChannel>;

// An action a cloud Agent asks members to allow in the thread (P-134, 04
// 9-17). The Agent's post carries it as a card. Only members with the
// permission the action needs answer it, and an Agent never does (D-46).
export const cloudAgentRequestStatus = z.enum([
  "pending",
  "allowed",
  "denied",
  "canceled",
]);
// Merging, deleting, archiving and managing (P-134). The Agent names the
// pull request, post, channel, project or member by its ID.
export const cloudAgentRequestAction = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("pull.merge"),
    pullId: z.string(),
    method: mergeMethod.optional(),
  }),
  z.strictObject({ kind: z.literal("thread.delete"), threadId: z.string() }),
  z.strictObject({
    kind: z.literal("channel.archive"),
    channelId: z.string(),
  }),
  z.strictObject({
    kind: z.literal("project.archive"),
    projectId: z.string(),
  }),
  z.strictObject({
    kind: z.literal("member.setRole"),
    memberId: z.string(),
    role: z.enum(["admin", "member"]),
  }),
  z.strictObject({
    kind: z.literal("invitation.create"),
    email: z.string().trim().toLowerCase().pipe(z.email()),
    role: z.enum(["admin", "member"]).default("member"),
  }),
  z.strictObject({
    kind: z.literal("project.delete"),
    projectId: z.string(),
  }),
]);
export type CloudAgentRequestAction = z.infer<typeof cloudAgentRequestAction>;
export const cloudAgentRequestKind = z.enum([
  "pull.merge",
  "thread.delete",
  "channel.archive",
  "project.archive",
  "member.setRole",
  "invitation.create",
  "project.delete",
]);
export const cloudAgentRequest = z.object({
  id: z.uuid(),
  // The Agent's post that carries the card.
  threadId: z.string(),
  kind: cloudAgentRequestKind,
  // The action as a question, such as "Merge PRA-002?".
  title: z.string(),
  // The action group (04 9-7), such as "Pull requests".
  group: z.string(),
  // The member whose mention led to the request.
  requestedBy: z.string(),
  // The pull request a merge applies to.
  target: z
    .object({
      pullId: z.string(),
      identifier: z.string(),
      title: z.string(),
      // A data-only pull request has no branches.
      head: z.string().optional(),
      base: z.string().optional(),
    })
    .optional(),
  // The post a deletion applies to, as it read when the Agent asked.
  post: z
    .object({
      author: z.string(),
      channel: z.string(),
      postedAt: z.string(),
      excerpt: z.string(),
      moreLines: z.number().int().positive().optional(),
    })
    .optional(),
  // The workspace invitation an invite request creates (P-277).
  invitation: z
    .object({
      email: z.string(),
      role: z.enum(["admin", "member"]),
    })
    .optional(),
  // The archived project a permanent deletion applies to (P-277).
  project: z
    .object({
      id: z.string(),
      name: z.string(),
      repository: z.string(),
    })
    .optional(),
  // Exact target name the responder must type to allow permanent deletion (04 9-17).
  confirmName: z.string().optional(),
  // Values the action changes, such as a role from Member to Admin.
  changes: z
    .array(
      z.object({
        property: z.string(),
        from: z.string().nullable(),
        to: z.string(),
      }),
    )
    .optional(),
  // People and channels the action reaches.
  affected: z.array(z.string()).optional(),
  reason: z.string(),
  status: cloudAgentRequestStatus,
  // Whether the viewer may allow or deny it now.
  canDecide: z.boolean(),
  // Shown instead of the buttons to a member who can't answer.
  waitingFor: z.string().nullable(),
  respondedBy: z.string().nullable(),
  respondedAt: z.string().nullable(),
  // Why the allowed action didn't complete.
  failure: z.string().nullable(),
});
export type CloudAgentRequest = z.infer<typeof cloudAgentRequest>;

export const cloudAgentRequestCommands = {
  get: defineCommand({
    name: "cloudAgent.getRequest",
    description: "Read the approval request a cloud Agent's post carries",
    input: z.strictObject({ threadId: z.string() }),
    output: z.object({ request: cloudAgentRequest.nullable() }),
  }),
  respond: defineCommand({
    name: "cloudAgent.respondToRequest",
    description:
      "Allow or deny a cloud Agent's request. Allow runs the action as the member who allows it",
    input: z.strictObject({
      id: z.uuid(),
      decision: z.enum(["allow", "deny"]),
      confirmName: z.string().optional(),
    }),
    output: cloudAgentRequest,
  }),
};

// Called with the Agent's own credential from its CLI, never with a member session.
export const cloudAgentRuntimeCommands = {
  connect: defineCommand({
    name: "cloudAgent.connect",
    description:
      "Exchange a one-time connection code for the Agent's credential",
    input: z.strictObject({ code: z.string().min(1).max(200) }),
    output: z.object({
      credential: z.string(),
      agent: z.object({
        id: z.uuid(),
        alias: z.string(),
        service: cloudAgentService,
      }),
      workspace: z.object({ id: z.uuid(), name: z.string() }),
      // Version of the instructions the member pasted with the code.
      instructionsVersion: z.string().optional(),
    }),
  }),
  deliveryStatus: defineCommand({
    name: "cloudAgent.deliveryStatus",
    description:
      "Check this CLI's workspace, app authorization and live mention subscriptions",
    input: z.strictObject({}),
    output: z.object({
      workspace: z.object({ id: z.uuid(), name: z.string() }),
      agent: z.object({ id: z.uuid(), alias: z.string() }),
      mcpUrl: z.string().nullable(),
      authorized: z.boolean(),
      subscriptions: z.array(
        z.object({ id: z.string(), refreshBefore: z.string() }),
      ),
    }),
  }),
  listMentions: defineCommand({
    name: "cloudAgent.listMentions",
    description: "Read pending mentions and follow-ups for this Agent",
    input: z.strictObject({}),
    output: z.object({
      mentions: z.array(cloudAgentMention),
      // The CLI updates itself when its own version differs.
      cli: z.object({ version: z.string() }).optional(),
      // The CLI tells the Agent to read its instructions again when this
      // version differs from the one it last read.
      instructions: z.object({ version: z.string() }).optional(),
      // For a CLI that predates self-updating and prints this response as is.
      notice: z.string().optional(),
    }),
  }),
  getInstructions: defineCommand({
    name: "cloudAgent.getInstructions",
    description:
      "Read the Agent's current instructions, for an Agent that is already connected",
    input: z.strictObject({}),
    output: z.object({ instructions: z.string(), version: z.string() }),
  }),
  getMentionContext: defineCommand({
    name: "cloudAgent.getMentionContext",
    description:
      "Read the discussion of a mention, limited to what both the mentioning member and the Agent may read",
    input: z.strictObject({ requestId: z.uuid() }),
    output: z.object({
      requestId: z.uuid(),
      threadId: z.string(),
      followUp: z.literal(true).optional(),
      completed: z.literal(true).optional(),
      context: z.string(),
      replyTargets: z.array(cloudAgentReplyTarget).min(1),
    }),
  }),
  completeMention: defineCommand({
    name: "cloudAgent.completeMention",
    description: "Finish a mention or follow-up without posting a reply",
    input: z.strictObject({ requestId: z.uuid() }),
    output: z.object({ completed: z.literal(true) }),
  }),
  listChannels: defineCommand({
    name: "cloudAgent.listChannels",
    description:
      "List channels where this agent can post, including invited project channels and the connecting member's own chat",
    input: z.strictObject({}),
    output: z.object({ channels: z.array(cloudAgentChannel) }),
  }),
  requestAction: defineCommand({
    name: "cloudAgent.requestAction",
    description:
      "Ask members to allow an action the Agent can't take itself: merging a pull request, deleting a post, archiving a channel or project, permanently deleting an archived project, changing a member's role, or creating a workspace invitation. The reply to the mention carries the request",
    input: z.strictObject({
      // Chosen by the Agent; retrying with the same id posts one card.
      id: z.uuid(),
      requestId: z.uuid(),
      parentThreadId: z.string().optional(),
      body: z.string().trim().min(1).max(100_000),
      reason: z.string().trim().min(1).max(2000),
      action: cloudAgentRequestAction,
    }),
    output: z.object({
      id: z.uuid(),
      threadId: z.string(),
      status: cloudAgentRequestStatus,
      failure: z.string().nullable(),
    }),
  }),
};
