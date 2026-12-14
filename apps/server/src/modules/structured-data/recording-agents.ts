import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { dataRecordingAgents } from "@work-system/db/schema/data-pulls";
import type { dataChange } from "@work-system/protocol/data-pulls";
import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import type { CommandContext } from "../../registry.ts";

// The run's answer post carries the name the Agent used for that run (08 DA-06).
export async function rememberRecordingAgent(
  ctx: CommandContext,
  runId: string,
  agentId: string,
) {
  const [run] = await ctx.db
    .select({ name: threads.authorAgent })
    .from(agentRuns)
    .innerJoin(threads, eq(threads.id, agentRuns.answerId))
    .where(
      and(
        eq(agentRuns.id, runId),
        eq(agentRuns.workspaceId, ctx.actor.workspaceId),
        eq(agentRuns.ownerId, ctx.actor.memberId),
      ),
    );
  const agentName = run?.name?.trim();
  if (!agentName) return;
  await ctx.db
    .insert(dataRecordingAgents)
    .values({
      workspaceId: ctx.actor.workspaceId,
      memberId: ctx.actor.memberId,
      agentId,
      agentName,
    })
    .onConflictDoUpdate({
      target: [
        dataRecordingAgents.workspaceId,
        dataRecordingAgents.memberId,
        dataRecordingAgents.agentId,
      ],
      set: { agentName, updatedAt: new Date().toISOString() },
    });
}

// Changes recorded before a name was kept show no name; readers fall back.
export async function recordedAgentNames(
  ctx: CommandContext,
  changes: z.output<typeof dataChange>[],
) {
  const recorded = changes.filter((change) => change.recordedAgent !== null);
  if (!recorded.length) return {};
  const rows = await ctx.db
    .select({
      memberId: dataRecordingAgents.memberId,
      agentId: dataRecordingAgents.agentId,
      agentName: dataRecordingAgents.agentName,
    })
    .from(dataRecordingAgents)
    .where(
      and(
        eq(dataRecordingAgents.workspaceId, ctx.actor.workspaceId),
        inArray(dataRecordingAgents.memberId, [
          ...new Set(recorded.map((change) => change.recordedBy)),
        ]),
      ),
    );
  const byAgent = new Map(
    rows.map((row) => [
      JSON.stringify([row.memberId, row.agentId]),
      row.agentName,
    ]),
  );
  const names: Record<string, string> = {};
  for (const change of recorded) {
    const name = byAgent.get(
      JSON.stringify([change.recordedBy, change.recordedAgent]),
    );
    if (name) names[change.id] = name;
  }
  return Object.keys(names).length ? { recordedAgentNames: names } : {};
}

// Adds the recording Agents' names to a page of changes.
export function withRecordedAgentNames<
  Input,
  Page extends { changes: z.output<typeof dataChange>[] },
>(read: (input: Input, ctx: CommandContext) => Promise<Page>) {
  return async (input: Input, ctx: CommandContext) => {
    const page = await read(input, ctx);
    return { ...page, ...(await recordedAgentNames(ctx, page.changes)) };
  };
}
