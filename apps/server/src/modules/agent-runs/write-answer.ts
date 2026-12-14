import { threads } from "@work-system/db/schema/conversations";
import { and, eq } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { indexThreadBody } from "../../thread-body-parts.ts";
import { bindAttachments } from "../conversations/attachments.ts";
import { bindPluginWidgetResults } from "../plugins/widget-results.ts";
export async function writeAnswer(
  ctx: CommandContext,
  run: { answerId: string; id: string },
  updateSeq: number,
  body: string,
) {
  const [answer] = await ctx.db
    .update(threads)
    .set({ body, editedAt: new Date().toISOString() })
    .where(
      and(
        eq(threads.id, run.answerId),
        eq(threads.authorId, ctx.actor.memberId),
      ),
    )
    .returning();
  if (!answer)
    throw new CommandError("not_found", "Agent answer not found.", 404);
  await indexThreadBody(ctx.db, answer.id, answer.body);
  await bindAttachments(ctx, answer);
  await bindPluginWidgetResults(ctx, answer, run.id);
  await ctx.emit(
    "thread.updated",
    { threadId: run.answerId, runId: run.id, updateSeq },
    { type: "agentRun", id: run.id },
  );
}
