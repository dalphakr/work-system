import { members } from "@work-system/db/schema/account";
import { agentMentionReplies } from "@work-system/db/schema/agent-mention-replies";
import { and, eq } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  type ResolvedAgentMention,
} from "../../registry.ts";
import { findThread, missing, type Thread } from "./access.ts";

// A server-resolved mention, supplied by the Agent directory/delivery adapter.
// Never infer these IDs from the visible @label or an ordinary member mention.
export async function bindAgentMentions(
  ctx: CommandContext,
  post: Thread,
  mentions: readonly ResolvedAgentMention[],
) {
  if (!mentions.length) return;
  if (post.isPrivate || post.deletedAt || post.type === "activity") missing();
  for (const mention of [...mentions].sort((a, b) =>
    a.requestId.localeCompare(b.requestId),
  )) {
    const [member] = await ctx.db
      .select()
      .from(members)
      .where(
        and(
          eq(members.id, mention.memberId),
          eq(members.workspaceId, ctx.actor.workspaceId),
          eq(members.active, true),
        ),
      );
    if (
      !member ||
      !(await findThread(
        {
          ...ctx,
          actor: {
            workspaceId: member.workspaceId,
            memberId: member.id,
            role: member.role,
          },
        },
        post.id,
      ))
    )
      missing();
    const [saved] = await ctx.db
      .insert(agentMentionReplies)
      .values({
        requestId: mention.requestId,
        memberId: mention.memberId,
        agentId: mention.agentId,
        workspaceId: ctx.actor.workspaceId,
        threadId: post.id,
      })
      .onConflictDoNothing()
      .returning({ id: agentMentionReplies.requestId });
    if (!saved) {
      const [previous] = await ctx.db
        .select({ id: agentMentionReplies.requestId })
        .from(agentMentionReplies)
        .where(
          and(
            eq(agentMentionReplies.requestId, mention.requestId),
            eq(agentMentionReplies.workspaceId, ctx.actor.workspaceId),
            eq(agentMentionReplies.threadId, post.id),
            eq(agentMentionReplies.memberId, mention.memberId),
            eq(agentMentionReplies.agentId, mention.agentId),
          ),
        );
      if (previous) continue;
      throw new CommandError(
        "conflict",
        "The mention request is already bound.",
        409,
      );
    }
  }
}
