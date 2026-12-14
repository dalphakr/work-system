import type { agentRuns } from "@work-system/db/schema/agent-runs";
import type { CommandContext } from "../../registry.ts";

type Run = typeof agentRuns.$inferSelect;
export function ack(r: Run) {
  return {
    runId: r.id,
    updateSeq: r.updateSeq,
    lastSeq: r.lastSeq,
    cursor: r.cursor,
    state: r.state,
  };
}
export function emit(ctx: CommandContext, r: Run) {
  return ctx.emit(
    "agentRun.updated",
    {
      runId: r.id,
      answerId: r.answerId,
      cursor: r.cursor,
      updateSeq: r.updateSeq,
      state: r.state,
    },
    { type: "agentRun", id: r.id },
  );
}
