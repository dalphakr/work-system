import { members } from "@work-system/db/schema/account";
import { agentMentionReplies as requests } from "@work-system/db/schema/agent-mention-replies";
import { cloudAgents } from "@work-system/db/schema/cloud-agents";
import { and, eq } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import {
  checkMentionAccess,
  finishMention,
} from "../agent-runs/context-mentions.ts";
import { threadIsPublic } from "../agent-runs/public-actions.ts";
import { cloudAgentRole } from "../cloud-agents/index.ts";
import {
  lockInlineReviewPull,
  prepareInlineReviewReply,
} from "../projects/inline-reply.ts";
import { missing, requireThread } from "./access.ts";
import { cloudAgentCanRead, isCloudAgentId } from "./cloud-agent-access.ts";
import { postThread } from "./threads.ts";

// 04 "다양한 채널에서 클라우드 AI Agent 호출": a top-level post is always
// answered below it. A mentioning reply may also be continued in its discussion.
export function replyTargets(thread: {
  id: string;
  parentThreadId: string | null;
}) {
  return thread.parentThreadId
    ? [
        {
          parentThreadId: thread.parentThreadId,
          position: "same_discussion" as const,
        },
        { parentThreadId: thread.id, position: "below_mention" as const },
      ]
    : [{ parentThreadId: thread.id, position: "below_mention" as const }];
}

// A Cloud Agent acts with the role its permission lends (P-249). Other agents
// act with the member's own role.
async function expectedRole(
  ctx: CommandContext,
  role: CommandContext["actor"]["role"],
  agentId: string,
) {
  const [agent] = await ctx.db
    .select({ permission: cloudAgents.permission, status: cloudAgents.status })
    .from(cloudAgents)
    .where(
      and(
        eq(cloudAgents.id, agentId),
        eq(cloudAgents.workspaceId, ctx.actor.workspaceId),
        eq(cloudAgents.memberId, ctx.actor.memberId),
      ),
    );
  if (!agent) return role;
  return agent.status === "connected"
    ? cloudAgentRole(role, agent.permission)
    : null;
}

// Only the server-side authenticator may supply this identity and its canonical
// display name. The request ID identifies work; possession of it grants no access.
export async function postAgentMentionReply(
  ctx: CommandContext,
  requestId: string,
  body: string,
  parentThreadId?: string,
) {
  const verified = ctx.authenticatedMentionAgent;
  const { memberId, workspaceId, agentId, runId } = ctx.actor;
  if (
    !verified ||
    !agentId ||
    runId ||
    verified.workspaceId !== workspaceId ||
    verified.memberId !== memberId ||
    verified.agentId !== agentId ||
    !verified.name.trim()
  )
    throw new CommandError(
      "forbidden",
      "An authenticated mention recipient is required.",
      403,
    );
  const scope = and(
    eq(requests.requestId, requestId),
    eq(requests.workspaceId, workspaceId),
    eq(requests.memberId, memberId),
    eq(requests.agentId, agentId),
  );
  const [binding] = await ctx.db
    .select({ threadId: requests.threadId })
    .from(requests)
    .where(scope);
  if (!binding) missing();
  const [member] = await ctx.db
    .select({ role: members.role })
    .from(members)
    .where(
      and(
        eq(members.id, memberId),
        eq(members.workspaceId, workspaceId),
        eq(members.active, true),
      ),
    );
  if (
    !member ||
    (await expectedRole(ctx, member.role, agentId)) !== ctx.actor.role
  )
    missing();
  const mentioned = await requireThread(ctx, binding.threadId);
  const targets = replyTargets(mentioned).map((t) => t.parentThreadId);
  const parent = parentThreadId ?? binding.threadId;
  if (!targets.includes(parent))
    throw new CommandError(
      "invalid_input",
      "Reply below the mention or in the discussion it belongs to.",
      400,
    );
  // Match PR sync: Issue and PR first, then ancestor threads and the receipt.
  const inline = await lockInlineReviewPull(ctx, parent);
  if (!(await threadIsPublic(ctx, binding.threadId, "write")).isPublic)
    missing();
  const [receipt] = await ctx.db
    .select()
    .from(requests)
    .where(scope)
    .for("update");
  if (!receipt || receipt.threadId !== binding.threadId || receipt.cancelledAt)
    missing();
  // A cloud Agent answers only while connected and still able to read the post
  // (04 9-17); a request it lost access to is cancelled, never answered.
  let recheck: (() => Promise<void>) | undefined;
  if (isCloudAgentId(agentId)) {
    const [agent] = await ctx.db
      .select()
      .from(cloudAgents)
      .where(
        and(
          eq(cloudAgents.id, agentId),
          eq(cloudAgents.workspaceId, workspaceId),
        ),
      );
    if (agent) {
      const thread = await requireThread(ctx, binding.threadId);
      const read =
        agent.status === "connected" &&
        (await cloudAgentCanRead(ctx, agent, thread, true));
      if (!read) missing();
      recheck = await checkMentionAccess(
        ctx,
        requestId,
        thread,
        read.scope === "self",
        receipt.replyId,
      );
    }
  }
  if (receipt.completed) {
    if (!receipt.replyId) missing();
    const reply = await requireThread(ctx, receipt.replyId);
    if (
      reply.deletedAt ||
      reply.isPrivate ||
      reply.authorId !== memberId ||
      !reply.authorAgent ||
      !reply.parentThreadId ||
      !targets.includes(reply.parentThreadId)
    )
      missing();
    return reply;
  }
  const publication = inline
    ? await prepareInlineReviewReply(ctx, {
        id: receipt.deliveryId,
        parentThreadId: parent,
        body,
      })
    : undefined;
  if (inline && !publication) missing();
  const reply = await postThread(ctx, {
    parentThreadId: parent,
    id: receipt.deliveryId,
    requireNew: true,
    body: publication?.body ?? body,
    // Preparation can wait for an inline review or a concurrent writer.
    // Recheck before any external send. For a local post the uncommitted
    // insert and its events are still reversible at onCreated.
    publishReviewReply: publication
      ? async () => {
          await recheck?.();
          return publication.publish();
        }
      : undefined,
    onCreated: publication ? undefined : recheck,
    authorAgent: verified.name,
  });
  await finishMention(ctx, requestId, reply.id);
  await ctx.db
    .update(requests)
    .set({ completed: true, replyId: reply.id })
    .where(scope);
  return reply;
}
