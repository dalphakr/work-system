import { user } from "@work-system/db/schema/account";
import type { SourceVersion } from "@work-system/db/schema/agent-context-access";
import { channels, threads } from "@work-system/db/schema/conversations";
import { firstLine } from "@work-system/markdown/first-line";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { CommandContext } from "../../registry.ts";
import {
  hasAddress,
  neutralMarkdown,
} from "../context/conversation-content.ts";
import { visiblePost } from "../conversations/access.ts";
import { directMembership, requested } from "./context-sources.ts";

const prefixLimit = 512;

function preview(prefix: string) {
  // A link target or reference definition can occur beyond the prefix.
  // Do not show a possible label when the complete Markdown is unavailable.
  const clipped = Array.from(prefix).length > prefixLimit;
  const text = clipped ? (prefix.split("[", 1)[0] ?? "") : prefix;
  const line = firstLine(neutralMarkdown(text)).replace(/\s+/gu, " ").trim();
  // Bare addresses and malformed links can survive Markdown projection.
  if (hasAddress(line)) return "Private conversation";
  return line.length <= 320 ? line : "";
}

// The owner proof has already checked the complete version manifest. Only
// project requested posts from its original snapshot. No frozen tool items,
// section keys, tool additions, or automatic expansion of dependencies.
export async function journalSources(
  ctx: CommandContext,
  initial: readonly SourceVersion[],
  sourceThreadIds: readonly string[],
) {
  const eligible = new Set<string>();
  for (const [id, version] of initial)
    if (/^(?:public:)?(?:answer:)?[0-9a-f]{64}$/.test(version))
      eligible.add(id);
  const ids = [...new Set(sourceThreadIds)].filter((id) => eligible.has(id));
  if (!ids.length) return [];
  const rows = await ctx.db
    .select({
      threadId: threads.id,
      author: sql<string>`left(coalesce(nullif(${threads.authorAgent}, ''),
        ${user.name}, ${threads.githubAuthor}->>'login', 'Work System'), 128)`,
      private: threads.isPrivate,
      prefix: sql<string>`left(${threads.body}, ${prefixLimit + 1})`,
    })
    .from(threads)
    .innerJoin(channels, eq(channels.id, threads.channelId))
    .leftJoin(user, eq(user.id, threads.authorId))
    .where(
      and(
        requested(ids),
        eq(channels.workspaceId, ctx.actor.workspaceId),
        directMembership(ctx.actor.memberId),
        isNull(threads.deletedAt),
        visiblePost(ctx.actor.memberId),
      ),
    );
  if (rows.length !== ids.length) return;
  const posts = new Map(rows.map((p) => [p.threadId, p]));
  return ids.flatMap((id) => {
    const post = posts.get(id);
    if (!post) return [];
    return {
      threadId: id,
      author: post.author.replace(/\s+/gu, " ").trim(),
      preview: preview(post.prefix),
      private: post.private,
    };
  });
}
