import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";

// The name a delegated Agent writes under: "{Prefix} {alias}" kept on its run's
// answer when the run started (04 1-6). Delegations without a run of this
// member keep the delegated agent ID.
export async function actingAgentName(ctx: CommandContext) {
  const { agentId, runId, memberId } = ctx.actor;
  if (!agentId) return null;
  if (!runId) {
    const identity = ctx.authenticatedMentionAgent;
    return identity?.agentId === agentId &&
      identity.workspaceId === ctx.actor.workspaceId &&
      identity.memberId === memberId
      ? identity.name
      : agentId;
  }
  const [run] = await ctx.db
    .select({ name: threads.authorAgent })
    .from(agentRuns)
    .innerJoin(threads, eq(threads.id, agentRuns.answerId))
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.ownerId, memberId)));
  return run?.name ?? agentId;
}
