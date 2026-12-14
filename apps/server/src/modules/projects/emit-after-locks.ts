import type { CommandContext } from "../../registry.ts";

/**
 * Runs GitHub sync work with its events held until it returns. An event locks
 * the workspace sequence row until commit, and the work locks rows it only
 * finds while it runs (replies, review threads, the Issue). Member commands lock
 * such a row and then emit, so emitting in between deadlocks (40P01). The held
 * events keep their order and still commit with the transaction.
 *
 * Creating, deleting or publishing a post still takes the workspace row when it
 * happens (recordChannelEvent), so the work locks the rows it writes after a
 * post before it posts (lockPullRows).
 */
export async function emitAfterLocks<T>(
  ctx: CommandContext,
  work: (held: CommandContext) => Promise<T>,
): Promise<T> {
  const events: Parameters<CommandContext["emit"]>[] = [];
  const result = await work({
    ...ctx,
    emit: async (...event) => {
      events.push(event);
    },
  });
  for (const event of events) await ctx.emit(...event);
  return result;
}
