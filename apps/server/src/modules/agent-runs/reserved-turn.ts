import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { pluginPromptRequests as requests } from "@work-system/db/schema/plugins";
import { and, eq, or } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";

type Reservation = typeof requests.$inferSelect;
type Turn = { runId: string; answerId: string };
const conflict = () =>
  new CommandError(
    "conflict",
    "The turn does not match its original reservation.",
    409,
  );

function checkTurn(request: Reservation, turn: Turn) {
  const ids = [turn.runId, turn.answerId];
  if (
    turn.runId === turn.answerId ||
    ids.some(
      (id) =>
        id === request.promptId ||
        id === request.threadId ||
        id === request.parentThreadId,
    )
  )
    throw conflict();
  if (
    request.turnRunId !== null &&
    (request.turnRunId !== turn.runId || request.turnAnswerId !== turn.answerId)
  )
    throw conflict();
}

async function saveTurn(
  ctx: CommandContext,
  request: Reservation,
  turn: Turn,
  bound: boolean,
) {
  try {
    await ctx.db
      .update(requests)
      .set({
        turnRunId: turn.runId,
        turnAnswerId: turn.answerId,
        turnBound: bound,
      })
      .where(eq(requests.requestId, request.requestId));
  } catch (err) {
    if (
      err instanceof Error &&
      err.cause &&
      typeof err.cause === "object" &&
      "code" in err.cause &&
      err.cause.code === "23505"
    )
      throw conflict();
    throw err;
  }
}

// The caller already locked the reservation and checked the prompt body, origin and parent.
export async function confirmReservedPrompt(
  ctx: CommandContext,
  request: Reservation,
  turn: Turn,
  replay: boolean,
) {
  checkTurn(request, turn);
  if (request.turnRunId !== null) return;
  if (replay) throw conflict();
  const [prior] = await ctx.db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      or(eq(agentRuns.id, turn.runId), eq(agentRuns.answerId, turn.answerId)),
    )
    .limit(1);
  if (prior) throw conflict();
  await saveTurn(ctx, request, turn, false);
}

export async function bindReservedTurn(
  ctx: CommandContext,
  requestId: string,
  input: Turn & { threadId: string; parentThreadId?: string },
  replay: boolean,
) {
  const [request] = await ctx.db
    .select()
    .from(requests)
    .where(
      and(
        eq(requests.requestId, requestId),
        eq(requests.workspaceId, ctx.actor.workspaceId),
        eq(requests.memberId, ctx.actor.memberId),
      ),
    )
    .for("update");
  if (!request)
    throw new CommandError("not_found", "Prompt reservation not found.", 404);
  if (
    request.threadId !== input.threadId ||
    request.parentThreadId !== (input.parentThreadId ?? input.threadId)
  )
    throw conflict();
  checkTurn(request, input);
  if (replay) {
    if (!request.turnBound) throw conflict();
    return;
  }
  if (request.turnBound) throw conflict();
  if (request.turnRunId === null) {
    // An old prompt ACK contains no server-side proof of which run it belonged to.
    const [prior] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, request.promptId));
    if (prior) throw conflict();
  }
  await saveTurn(ctx, request, input, true);
}
