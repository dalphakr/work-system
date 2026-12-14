import { user } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import { fileThreadActivity as activity } from "@work-system/db/schema/file-activity";
import { fileChannels } from "@work-system/db/schema/file-comments";
import { firstLine } from "@work-system/markdown/first-line";
import { listFileActivity } from "@work-system/protocol/file-activity";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { rewriteConversationLinksForPreview } from "../../agent-private-links.ts";
import type { Registry } from "../../registry.ts";
import { requireChannel, visiblePost } from "../conversations/access.ts";
import {
  type TimelineSide,
  timelineWindow,
} from "../conversations/timeline-window.ts";

export function registerFileActivity(registry: Registry) {
  registry.register(
    listFileActivity,
    async ({ channelId, before, after, around, limit }, ctx) => {
      const parent = await requireChannel(ctx, channelId);
      const windowed = !!(after || around);
      if (parent.type !== "project" || !parent.projectId)
        return {
          items: [],
          nextBefore: null,
          ...(windowed && { nextAfter: null }),
        };
      const projectId = parent.projectId;
      const rowKey = sql`(${activity.postedAt},${activity.threadId})`;
      const cursor = before ?? after;
      const anchor = cursor
        ? sql`(${cursor.postedAt}::timestamptz,${cursor.threadId})`
        : undefined;
      const bound = (side: TimelineSide) => {
        if (!side) return undefined;
        if (around)
          return side === "before"
            ? sql`${activity.postedAt} < ${around}::timestamptz`
            : sql`${activity.postedAt} >= ${around}::timestamptz`;
        if (!anchor) return undefined;
        return side === "before"
          ? sql`${rowKey} < ${anchor}`
          : sql`${rowKey} > ${anchor}`;
      };
      const read = (side: TimelineSide, count: number) =>
        ctx.db
          .select({
            threadId: threads.id,
            fileChannelId: fileChannels.channelId,
            projectId: fileChannels.projectId,
            path: fileChannels.path,
            authorId: threads.authorId,
            authorName: sql<string>`coalesce(${user.name}, ${threads.githubAuthor}->>'login', '')`,
            body: threads.body,
            postedAt: activity.postedAt,
          })
          .from(activity)
          .innerJoin(threads, eq(activity.threadId, threads.id))
          .innerJoin(
            fileChannels,
            eq(threads.channelId, fileChannels.channelId),
          )
          .leftJoin(user, eq(user.id, threads.authorId))
          .where(
            and(
              eq(activity.channelId, parent.id),
              eq(fileChannels.projectId, projectId),
              eq(threads.isPrivate, false),
              isNull(threads.deletedAt),
              visiblePost(ctx.actor.memberId),
              bound(side),
            ),
          )
          .orderBy(
            ...(side === "after" || side === "from"
              ? [asc(activity.postedAt), asc(activity.threadId)]
              : [desc(activity.postedAt), desc(activity.threadId)]),
          )
          .limit(count);
      const window = await timelineWindow(
        { before, after, around },
        limit,
        read,
        (row) => ({
          postedAt: row.postedAt.toISOString(),
          threadId: row.threadId,
        }),
      );
      // 01 D-45, M-09: rewrite conversation links before extracting the first line.
      const previews = await rewriteConversationLinksForPreview(
        ctx,
        window.items.map(({ body }) => body),
      );
      const items = [];
      for (const { postedAt, body, ...row } of window.items) {
        items.push({
          ...row,
          firstLine: firstLine(previews.get(body) ?? body),
          kind: "thread_posted" as const,
          postedAt: postedAt.toISOString(),
        });
      }
      return {
        items: items.reverse(),
        nextBefore: window.nextBefore,
        ...(windowed && { nextAfter: window.nextAfter ?? null }),
      };
    },
  );
}
