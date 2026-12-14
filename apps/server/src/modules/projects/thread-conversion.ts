import { agentRuns } from "@work-system/db/schema/agent-runs";
import { projectIssues } from "@work-system/db/schema/projects";
import { eq } from "drizzle-orm";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
} from "../../registry.ts";
import { requireThread } from "../conversations/access.ts";

export function ineligible(): never {
  throw new CommandError(
    "thread_not_eligible",
    "Choose your private thread directly below the intended Issue or pull request.",
    409,
  );
}

// Read the parent first. Callers take the Issue/PR lock before locking the source,
// then recheck the source and parent to match publication's lock order.
export async function conversionParent(ctx: CommandContext, threadId: string) {
  const thread = await requireThread(ctx, threadId);
  if (
    !thread.isPrivate ||
    !thread.parentThreadId ||
    thread.deletedAt ||
    (thread.agentPostKind && thread.agentPostKind !== "thread") ||
    thread.authorId !== ctx.actor.memberId
  )
    return ineligible();
  if (isAgentActor(ctx.actor)) {
    if (!ctx.actor.agentId || !ctx.actor.runId)
      throw new CommandError(
        "forbidden",
        "Use the active local Agent run.",
        403,
      );
    const [run] = await ctx.db
      .select({ threadId: agentRuns.threadId })
      .from(agentRuns)
      .where(eq(agentRuns.id, ctx.actor.runId));
    if (run?.threadId !== thread.id)
      throw new CommandError(
        "forbidden",
        "Convert the current AI thread.",
        403,
      );
  }
  return thread.parentThreadId;
}

export async function conversionSource(
  ctx: CommandContext,
  threadId: string,
  parentId: string,
  dataOnly = false,
) {
  const thread = await requireThread(
    ctx,
    threadId,
    dataOnly ? "data-author" : "author",
  );
  if (
    !thread.isPrivate ||
    thread.parentThreadId !== parentId ||
    thread.type === "activity" ||
    (thread.agentPostKind && thread.agentPostKind !== "thread")
  )
    return ineligible();
  const [issue] = await ctx.db
    .select({ id: projectIssues.threadId })
    .from(projectIssues)
    .where(eq(projectIssues.threadId, thread.id));
  if (issue) return ineligible();
  return thread;
}
