import type { AgentTodoStep } from "@work-system/ui/patterns/agent/extended-work";
import { z } from "zod";
import type { RunRecord } from "./agent-run-data.ts";

/** Codex's turn/plan/updated, which the local runtime also records for Claude Code's todo tools. */
export const todoMethod = "turn/plan/updated";
const todoPlan = z.object({
  plan: z.array(
    z.object({
      step: z.string(),
      status: z.enum(["pending", "inProgress", "completed"]),
    }),
  ),
});

/** The run's latest todo list, which replaces the earlier ones (04 3-18). */
export function runTodos(
  items: readonly RunRecord[],
): AgentTodoStep[] | undefined {
  const latest = items
    .filter(({ entry }) => entry.method === todoMethod)
    .sort((a, b) => a.cursor - b.cursor)
    .at(-1);
  return todoPlan
    .safeParse(latest?.entry.detail)
    .data?.plan.map(({ step, status }) => ({
      step,
      status: status === "inProgress" ? "in-progress" : status,
    }));
}
