import { contextBindings } from "@work-system/db/schema/agent-context-access";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threads } from "@work-system/db/schema/conversations";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { conversationAddressHintPattern } from "../../agent-private-links.ts";
import type { CommandContext } from "../../registry.ts";
import { unavailableAnswerIds } from "../agent-runs/context-access.ts";
import { type Thread, visiblePost } from "../conversations/access.ts";

type Author = Pick<
  Thread,
  "id" | "agentPostKind" | "authorAgent" | "authorCloudAgentId"
>;

export async function deniedAnswers(
  ctx: CommandContext,
  rows: readonly Author[],
) {
  return unavailableAnswerIds(
    ctx,
    rows
      .filter(
        (row) =>
          row.agentPostKind === "answer" ||
          row.authorCloudAgentId ||
          (row.authorAgent && !row.agentPostKind),
      )
      .map((row) => row.id),
  );
}

// A source can change without any visible workspace event. Include dependent
// answers and link holders in normal checks on every poll so revocation and
// regrant work with the same cursor. Ordinary history stays incremental.
export async function dependentPosts(
  ctx: CommandContext,
  channelIds: string[],
) {
  return ctx.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        inArray(threads.channelId, channelIds),
        isNull(threads.deletedAt),
        or(
          // The historical parts index omits channel:// and legacy documents.
          // Narrow to likely holders here. The Markdown parser decides later.
          sql`strpos(${threads.body}, '[') > 0 and ${threads.body} ~* ${conversationAddressHintPattern}`,
          and(
            or(
              eq(threads.agentPostKind, "answer"),
              isNotNull(threads.authorCloudAgentId),
              and(
                isNotNull(threads.authorAgent),
                isNull(threads.agentPostKind),
              ),
            ),
            or(
              sql`exists (select from ${contextBindings} b where b.answer_id = ${threads.id})`,
              sql`exists (select from ${threads} p where p.id = any(${threads.path}) and p.source_thread_id is not null)`,
              sql`exists (select from ${agentRuns} r where r.answer_id = ${threads.id}
            and not r.retired and r.state <> 'completed')`,
            ),
          ),
        ),
        visiblePost(ctx.actor.memberId),
        ctx.pluginPosts,
      ),
    );
}
